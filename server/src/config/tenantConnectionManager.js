import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { auditEventSchema } from "../models/AuditEvent.js";
import { customerSchema } from "../models/Customer.js";
import { invoiceSchema } from "../models/Invoice.js";
import { ledgerEntrySchema } from "../models/LedgerEntry.js";
import { planSchema } from "../models/Plan.js";
import { subscriptionSchema } from "../models/Subscription.js";
import { usageEventSchema } from "../models/UsageEvent.js";
import { usageRecordSchema } from "../models/UsageRecord.js";
import { webhookEndpointSchema } from "../models/WebhookEndpoint.js";

const LEGACY_COPY_ID = "central-tenant-data-v1";
const DEFAULT_MAX_TENANT_CONNECTIONS = 12;
const DEFAULT_TENANT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;

export class TenantConnectionError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "TenantConnectionError";
    this.statusCode = 503;
    this.details = details;
  }
}

function positiveIntegerSetting(name, fallback, minimum = 1) {
  const value = Number.parseInt(process.env[name] || "", 10);
  return Number.isSafeInteger(value) && value >= minimum ? value : fallback;
}

function uriIdentity(uri) {
  const match = uri.match(/^mongodb(?:\+srv)?:\/\/([^/?#]+)(?:\/([^?#]*))?(?:\?.*)?$/i);
  if (!match) {
    throw new TenantConnectionError("Tenant MongoDB URI is not a valid MongoDB connection string.");
  }

  const authority = match[1].split("@").at(-1).toLowerCase();
  const databaseName = decodeURIComponent(match[2] || "");
  return createHash("sha256").update(`${authority}/${databaseName}`).digest("hex");
}

function targetFromUri(uri, mode, fallbackDbName, tenantId) {
  if (typeof uri !== "string" || !uri.trim()) {
    throw new TenantConnectionError("Tenant database connection is not configured.");
  }

  const match = uri.trim().match(/^(mongodb(?:\+srv)?:\/\/[^/?#]+)(?:\/([^?#]*))?(\?.*)?$/i);
  if (!match) {
    throw new TenantConnectionError("Tenant MongoDB URI is not a valid MongoDB connection string.");
  }

  const prefix = match[1];
  const configuredDbName = decodeURIComponent(match[2] || "");
  const query = match[3] || "";
  const dbName = configuredDbName || fallbackDbName;
  const params = new URLSearchParams(query.startsWith("?") ? query.slice(1) : query);

  // If the URI has no database path, preserve the usual admin auth source
  // while directing application data to the tenant's own database.
  if (!configuredDbName && !params.has("authSource")) {
    params.set("authSource", process.env.MONGO_AUTH_SOURCE || "admin");
  }

  const normalizedUri = `${prefix}/${encodeURIComponent(dbName)}${params.size ? `?${params}` : ""}`;
  return {
    uri: normalizedUri,
    mode,
    dbName,
    identity: uriIdentity(normalizedUri),
    tenantId: String(tenantId),
  };
}

/**
 * Derive a per-tenant database while retaining the URI's authentication
 * source and connection options. Atlas SRV URIs use admin by default unless
 * the URI explicitly supplies authSource; standard URIs default to their path.
 */
export function deriveTenantDatabaseUri(baseUri, tenantId) {
  if (!baseUri || typeof baseUri !== "string") {
    throw new TenantConnectionError("Base MONGO_URI is not configured on the central control connection.");
  }
  const cleanId = String(tenantId).trim();
  if (!mongoose.isValidObjectId(cleanId)) {
    throw new TenantConnectionError("Invalid tenant context provided for database routing.");
  }

  const match = baseUri.trim().match(/^(mongodb(?:\+srv)?:\/\/[^/?#]+)(?:\/([^?#]*))?(\?.*)?$/i);
  if (!match) {
    throw new TenantConnectionError("Unable to derive tenant database URI from the central connection string.");
  }

  const prefix = match[1];
  const centralDbName = decodeURIComponent(match[2] || "");
  // Keep generated names below Atlas' 38-byte database-name limit.
  const dbName = `ledgerguard_${cleanId}`;
  const params = new URLSearchParams((match[3] || "").replace(/^\?/, ""));
  if (!params.has("authSource")) {
    const isSrvUri = prefix.toLowerCase().startsWith("mongodb+srv://");
    const defaultAuthSource = isSrvUri ? "admin" : centralDbName || "admin";
    params.set("authSource", process.env.MONGO_AUTH_SOURCE || defaultAuthSource);
  }

  return {
    uri: `${prefix}/${dbName}${params.size ? `?${params}` : ""}`,
    dbName,
  };
}

function parseDedicatedUri(uri, tenantId) {
  return targetFromUri(uri, "dedicated-cluster", `ledgerguard_${tenantId}`, tenantId);
}

/**
 * Resolve a tenant's server-side database target. Dedicated cluster mappings
 * are optional; unmapped tenants use separate databases on the central Atlas
 * cluster. A malformed configured mapping fails closed instead of falling
 * back to the shared-cluster mode.
 */
export function resolveTenantConnectionTarget(tenantId, tenantDoc = null) {
  if (!tenantId || !mongoose.isValidObjectId(tenantId)) {
    throw new TenantConnectionError("Invalid tenant context provided for database routing.");
  }
  const strId = String(tenantId);
  const uriMapSetting = process.env.TENANT_CLUSTER_URI_MAP;
  let uriMap = null;

  if (uriMapSetting) {
    try {
      uriMap = JSON.parse(uriMapSetting);
    } catch {
      throw new TenantConnectionError("TENANT_CLUSTER_URI_MAP must be valid JSON.");
    }
    if (!uriMap || typeof uriMap !== "object" || Array.isArray(uriMap)) {
      throw new TenantConnectionError("TENANT_CLUSTER_URI_MAP must be a JSON object.");
    }
  }

  let mappedUri;
  if (uriMap && Object.hasOwn(uriMap, strId)) {
    mappedUri = uriMap[strId];
  } else if (uriMap && tenantDoc?.slug && Object.hasOwn(uriMap, tenantDoc.slug)) {
    mappedUri = uriMap[tenantDoc.slug];
  }
  if (mappedUri !== undefined) {
    return parseDedicatedUri(mappedUri, strId);
  }

  const envKeyId = `TENANT_CLUSTER_URI_${strId.toUpperCase()}`;
  if (Object.hasOwn(process.env, envKeyId)) {
    return parseDedicatedUri(process.env[envKeyId], strId);
  }

  if (tenantDoc?.slug) {
    const slugEnvKey = `TENANT_CLUSTER_URI_${tenantDoc.slug.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
    if (Object.hasOwn(process.env, slugEnvKey)) {
      return parseDedicatedUri(process.env[slugEnvKey], strId);
    }
  }

  const baseUri = process.env.MONGO_URI || process.env.MONGODB_URI;
  const derived = deriveTenantDatabaseUri(baseUri, strId);
  return {
    uri: derived.uri,
    mode: "same-cluster-isolated-database",
    dbName: derived.dbName,
    identity: uriIdentity(derived.uri),
    tenantId: strId,
  };
}

export function sanitizeMongoUri(uri) {
  if (typeof uri !== "string") return "";
  return uri.replace(/:([^:@]+)@/, ":***@");
}

export function bindTenantModels(connection) {
  return {
    AuditEvent: connection.models.AuditEvent || connection.model("AuditEvent", auditEventSchema),
    Customer: connection.models.Customer || connection.model("Customer", customerSchema),
    Plan: connection.models.Plan || connection.model("Plan", planSchema),
    Subscription: connection.models.Subscription || connection.model("Subscription", subscriptionSchema),
    UsageEvent: connection.models.UsageEvent || connection.model("UsageEvent", usageEventSchema),
    UsageRecord: connection.models.UsageRecord || connection.model("UsageRecord", usageRecordSchema),
    Invoice: connection.models.Invoice || connection.model("Invoice", invoiceSchema),
    LedgerEntry: connection.models.LedgerEntry || connection.model("LedgerEntry", ledgerEntrySchema),
    WebhookEndpoint: connection.models.WebhookEndpoint || connection.model("WebhookEndpoint", webhookEndpointSchema),
  };
}

const tenantConnectionPool = new Map();
const tenantConnectionInitTails = new Map();
const tenantTargetsByTenant = new Map();
const tenantOwnersByTarget = new Map();
let idleSweepTimer = null;

async function lockTenantConnectionInitialization(tenantId) {
  const previous = tenantConnectionInitTails.get(tenantId) || Promise.resolve();
  let unlock;
  const tail = new Promise((resolve) => { unlock = resolve; });
  tenantConnectionInitTails.set(tenantId, tail);
  await previous;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    unlock();
    if (tenantConnectionInitTails.get(tenantId) === tail) tenantConnectionInitTails.delete(tenantId);
  };
}

function idleTimeoutMs() {
  return positiveIntegerSetting("TENANT_DB_IDLE_TIMEOUT_MS", DEFAULT_TENANT_IDLE_TIMEOUT_MS, 1000);
}

function maxTenantConnections() {
  return positiveIntegerSetting("TENANT_DB_POOL_MAX_CONNECTIONS", DEFAULT_MAX_TENANT_CONNECTIONS, 1);
}

async function syncLegacyTenantRecords(tenantId, tenantConn) {
  if (mongoose.connection.readyState !== 1) {
    throw new TenantConnectionError("Central database is unavailable; tenant data migration cannot be checked.");
  }

  const centralDb = mongoose.connection.getClient().db();
  const targetDb = tenantConn.getClient().db(tenantConn.name);
  const migrationCollection = targetDb.collection("ledgerguard_migrations");
  const migrationId = `${LEGACY_COPY_ID}:${tenantId}`;
  if (await migrationCollection.findOne({ _id: migrationId })) return;

  const tenantObjectId = new mongoose.Types.ObjectId(tenantId);
  const collectionNames = ["customers", "plans", "usagerecords", "invoices"];
  for (const collectionName of collectionNames) {
    const documents = await centralDb.collection(collectionName).find({ tenantId: tenantObjectId }).toArray();
    if (!documents.length) continue;

    const operations = documents.map((document) => ({
      updateOne: {
        filter: { _id: document._id },
        update: { $setOnInsert: document },
        upsert: true,
      },
    }));
    await targetDb.collection(collectionName).bulkWrite(operations, { ordered: true });
  }

  try {
    await migrationCollection.insertOne({
      _id: migrationId,
      tenantId: tenantObjectId,
      copiedAt: new Date(),
      sourceDatabase: centralDb.databaseName,
    });
  } catch (error) {
    // A second server instance can finish the same idempotent copy concurrently.
    if (error.code !== 11000) throw error;
  }
}

function leaseConnection(entry) {
  entry.activeRequests += 1;
  entry.lastUsedAt = Date.now();
  let released = false;

  return {
    connection: entry.connection,
    models: entry.models,
    mode: entry.mode,
    dbName: entry.dbName,
    release() {
      if (released) return;
      released = true;
      entry.activeRequests = Math.max(0, entry.activeRequests - 1);
      entry.lastUsedAt = Date.now();
    },
  };
}

async function reuseExistingConnection(tenantId, identity) {
  const entry = tenantConnectionPool.get(tenantId);
  if (!entry || entry.identity !== identity || entry.closing) return null;

  try {
    await entry.readyPromise;
  } catch {
    if (tenantConnectionPool.get(tenantId) === entry) tenantConnectionPool.delete(tenantId);
    return null;
  }

  if (tenantConnectionPool.get(tenantId) !== entry || entry.connection.readyState !== 1) return null;
  return leaseConnection(entry);
}

async function closePoolEntry(tenantId, entry) {
  if (entry.activeRequests > 0 || entry.closing) return false;
  entry.closing = true;
  if (tenantConnectionPool.get(tenantId) === entry) tenantConnectionPool.delete(tenantId);

  try {
    if (entry.connection.readyState === 2 && entry.readyPromise) {
      await entry.readyPromise;
    }
    if (entry.connection.readyState !== 0) {
      await entry.connection.close(false);
    }
  } catch {
    try {
      if (entry.connection.readyState !== 0) await entry.connection.close(true);
    } catch {
      // A disconnected tenant connection is already safe to remove from the pool.
    }
  }
  return true;
}

export async function closeIdleTenantConnections({ force = false } = {}) {
  const now = Date.now();
  for (const [tenantId, entry] of tenantConnectionPool.entries()) {
    if (entry.activeRequests === 0 && entry.connection.readyState === 0) {
      tenantConnectionPool.delete(tenantId);
    }
  }
  const idleEntries = [...tenantConnectionPool.entries()]
    .filter(([, entry]) => entry.activeRequests === 0 && entry.connection.readyState === 1)
    .sort(([, left], [, right]) => left.lastUsedAt - right.lastUsedAt);

  for (const [tenantId, entry] of idleEntries) {
    if (force || now - entry.lastUsedAt >= idleTimeoutMs()) {
      await closePoolEntry(tenantId, entry);
    }
  }
}

function startIdleSweep() {
  if (idleSweepTimer) return;
  const intervalMs = Math.max(30_000, Math.min(idleTimeoutMs(), 60_000));
  idleSweepTimer = setInterval(() => {
    void closeIdleTenantConnections().catch((error) => {
      console.error("[TenantDb] Idle connection cleanup failed:", error.message);
    });
  }, intervalMs);
  idleSweepTimer.unref?.();
}

function registerUniqueTarget(tenantId, target) {
  const controlUri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (controlUri && uriIdentity(controlUri) === target.identity) {
    throw new TenantConnectionError("A tenant data connection cannot point to the central control database.");
  }

  const existingOwner = tenantOwnersByTarget.get(target.identity);
  if (existingOwner && existingOwner !== tenantId) {
    throw new TenantConnectionError(
      "Two workspaces resolve to the same MongoDB database. Configure a unique database target for each workspace."
    );
  }

  const previousTarget = tenantTargetsByTenant.get(tenantId);
  if (previousTarget && previousTarget !== target.identity && tenantOwnersByTarget.get(previousTarget) === tenantId) {
    tenantOwnersByTarget.delete(previousTarget);
  }
  tenantTargetsByTenant.set(tenantId, target.identity);
  tenantOwnersByTarget.set(target.identity, tenantId);
}

async function makePoolRoom() {
  if (tenantConnectionPool.size >= maxTenantConnections()) {
    await closeIdleTenantConnections({ force: true });
  }
  if (tenantConnectionPool.size >= maxTenantConnections()) {
    throw new TenantConnectionError("Tenant database connection capacity is busy. Retry this request shortly.");
  }
}

export async function getTenantConnection(tenantId, tenantDoc = null) {
  if (!tenantId || !mongoose.isValidObjectId(tenantId)) {
    throw new TenantConnectionError("Valid tenant ID required to obtain database connection.");
  }
  const strId = String(tenantId);
  const unlockInitialization = await lockTenantConnectionInitialization(strId);
  try {
  const target = resolveTenantConnectionTarget(strId, tenantDoc);
  registerUniqueTarget(strId, target);

  startIdleSweep();
  const existing = tenantConnectionPool.get(strId);
  const existingLease = await reuseExistingConnection(strId, target.identity);
  if (existingLease) return existingLease;

  if (existing && existing.activeRequests > 0) {
    throw new TenantConnectionError("Tenant database routing changed while requests were active; restart the server to apply it.");
  } else if (existing) {
    await closePoolEntry(strId, existing);
  }

  try {
    await makePoolRoom();
  } catch (error) {
    const concurrentLease = await reuseExistingConnection(strId, target.identity);
    if (concurrentLease) return concurrentLease;
    throw error;
  }

  const concurrentLease = await reuseExistingConnection(strId, target.identity);
  if (concurrentLease) return concurrentLease;

  registerUniqueTarget(strId, target);
  if (tenantConnectionPool.size >= maxTenantConnections()) {
    throw new TenantConnectionError("Tenant database connection capacity is busy. Retry this request shortly.");
  }

  const connection = mongoose.createConnection(target.uri, {
    serverSelectionTimeoutMS: positiveIntegerSetting("TENANT_DB_SERVER_SELECTION_TIMEOUT_MS", 5000, 1000),
    maxPoolSize: positiveIntegerSetting("TENANT_DB_MAX_POOL_SIZE", 5, 1),
    minPoolSize: 0,
  });
  const entry = {
    connection,
    mode: target.mode,
    dbName: target.dbName,
    identity: target.identity,
    activeRequests: 0,
    lastUsedAt: Date.now(),
    closing: false,
    models: null,
    readyPromise: null,
  };

  connection.on("error", (error) => {
    console.error(`[TenantDb] Connection error for tenant ${strId}:`, error.code || error.name);
  });
  connection.on("disconnected", () => {
    if (tenantConnectionPool.get(strId) === entry) tenantConnectionPool.delete(strId);
  });

  tenantConnectionPool.set(strId, entry);
  entry.readyPromise = connection.asPromise().then(async (connected) => {
    entry.models = bindTenantModels(connected);
    await Promise.all(Object.values(entry.models).map((model) => model.init()));
    await syncLegacyTenantRecords(strId, connected);
    return connected;
  }).catch(async (error) => {
    if (tenantConnectionPool.get(strId) === entry) tenantConnectionPool.delete(strId);
    try {
      await connection.close(true);
    } catch {
      // Keep the original connection error for the caller.
    }
    if (error instanceof TenantConnectionError) throw error;
    throw new TenantConnectionError(
      `Failed to establish the database connection for workspace ${strId}. No other workspace database was used.`,
      {
        originalError: error.message,
        originalErrorCode: error.code,
        originalErrorName: error.name,
        originalErrorCodeName: error.codeName,
        mode: target.mode,
        dbName: target.dbName,
      }
    );
  });

  try {
    await entry.readyPromise;
    return leaseConnection(entry);
  } catch (error) {
    if (tenantConnectionPool.get(strId) === entry) tenantConnectionPool.delete(strId);
    throw error;
  }
  } finally {
    unlockInitialization();
  }
}

export async function closeTenantConnection(tenantId) {
  const strId = String(tenantId);
  const entry = tenantConnectionPool.get(strId);
  if (!entry) return;
  await closePoolEntry(strId, entry);
}

export async function closeAllTenantConnections() {
  if (idleSweepTimer) {
    clearInterval(idleSweepTimer);
    idleSweepTimer = null;
  }

  const entries = [...tenantConnectionPool.entries()];
  tenantConnectionPool.clear();
  await Promise.allSettled(entries.map(async ([, entry]) => {
    try {
      const connection = await entry.readyPromise;
      if (connection.readyState !== 0) await connection.close(false);
    } catch {
      try {
        if (entry.connection.readyState !== 0) await entry.connection.close(true);
      } catch {
        // Ignore close errors during shutdown.
      }
    }
  }));
}

export function getTenantConnectionPoolStats() {
  const entries = [...tenantConnectionPool.values()];
  return {
    activeConnections: entries.filter((entry) => entry.connection.readyState === 1).length,
    busyConnections: entries.filter((entry) => entry.activeRequests > 0).length,
    totalTracked: entries.length,
    maximumConnections: maxTenantConnections(),
  };
}
