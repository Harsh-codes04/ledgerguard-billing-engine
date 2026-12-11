import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import mongoose from "mongoose";
import { buildCanonicalRequestString, verifyRsaPayloadSignature } from "../src/middleware/payloadSignatureMiddleware.js";
import { authorizeRoles, canManageBillingRole, VALID_ROLES } from "../src/middleware/rbacMiddleware.js";
import { validateTeamMemberAction } from "../src/controllers/authController.js";
import {
  buildAnalyticsHistory,
  computeTierUtilization,
  formatResourceBreakdown,
  recentPeriods,
  validateAnalyticsPeriod,
} from "../src/routes/analytics.js";
import { buildAuditFilter, parseAuditLimit } from "../src/routes/audit.js";
import {
  buildCustomerFilter,
  buildCustomerPayload,
  buildCustomerBillingSummary,
  getCustomerBillingSummary,
  normalizeEncryptedEnvelope,
} from "../src/routes/customers.js";
import { executePaymentRollbackDemo } from "../src/routes/invoices.js";
import { joinLedgerEntriesWithInvoices } from "../src/routes/ledger.js";
import { togglePlanActive, updatePlanDetails, validatePlanInput } from "../src/routes/plans.js";
import {
  buildSubscriptionFilter,
  runRecurringSubscriptionCycle,
  updateSubscriptionQuantity,
} from "../src/routes/subscriptions.js";
import {
  buildSimulatedWebhookDelivery,
  generateWebhookSigningSecret,
  rotateWebhookSecret,
  toggleWebhookActive,
  validateWebhookEndpointInput,
  verifyWebhookSignatureHeader,
} from "../src/routes/webhooks.js";
import { recordAuditEvent, verifyAuditChain } from "../src/services/auditService.js";

test("runRecurringSubscriptionCycle bills active subscriptions once per period and skips locked periods", async () => {
  const tenantId = new mongoose.Types.ObjectId();
  const customerId = new mongoose.Types.ObjectId();
  const planId = new mongoose.Types.ObjectId();
  const subId = new mongoose.Types.ObjectId();

  const events = [];
  const records = [];
  const subscriptions = [
    {
      _id: subId,
      tenantId,
      customerId,
      planId,
      includedQuantity: 25,
      status: "active",
      startPeriod: "2026-10",
      lastBilledPeriod: null,
      async save() {
        return this;
      },
    },
  ];

  const models = {
    Customer: {
      async findOne({ _id }) {
        return String(_id) === String(customerId) ? { _id: customerId, tenantId, name: "Acme Demo" } : null;
      },
    },
    Plan: {
      async findOne({ _id }) {
        return String(_id) === String(planId)
          ? { _id: planId, tenantId, name: "API Plan", unitLabel: "1k calls", unitPricePaise: 5000, active: true }
          : null;
      },
    },
    Invoice: {
      async exists() {
        return false;
      },
    },
    UsageEvent: {
      async findOne({ eventId }) {
        return events.find((e) => e.eventId === eventId) || null;
      },
      async create(doc) {
        const created = { _id: new mongoose.Types.ObjectId(), ...doc };
        events.push(created);
        return created;
      },
      async deleteOne({ _id }) {
        const idx = events.findIndex((e) => String(e._id) === String(_id));
        if (idx >= 0) events.splice(idx, 1);
      },
    },
    UsageRecord: {
      async findOne({ customerId: cId, planId: pId, period }) {
        return records.find((r) => String(r.customerId) === String(cId) && String(r.planId) === String(pId) && r.period === period) || null;
      },
      async findOneAndUpdate(filter, update) {
        let existing = await this.findOne(filter);
        if (!existing) {
          existing = { _id: new mongoose.Types.ObjectId(), ...update.$setOnInsert, quantity: 0 };
          records.push(existing);
        }
        existing.quantity += update.$inc.quantity;
        return existing;
      },
    },
    Subscription: {
      find() {
        return {
          sort() {
            return Promise.resolve(subscriptions);
          },
        };
      },
    },
  };

  const firstRun = await runRecurringSubscriptionCycle({
    models,
    tenantId: String(tenantId),
    period: "2026-12",
  });
  assert.equal(firstRun.billedCount, 1);
  assert.equal(records[0].quantity, 25);

  const secondRun = await runRecurringSubscriptionCycle({
    models,
    tenantId: String(tenantId),
    period: "2026-12",
  });
  assert.equal(secondRun.billedCount, 0);
  assert.equal(secondRun.skippedCount, 1);
  assert.equal(records[0].quantity, 25);
});

test("auditService builds a valid SHA-256 hash chain and detects tampering", async () => {
  const storedEvents = [];
  const AuditEvent = {
    findOne({ tenantId }) {
      return {
        sort() {
          return {
            select() {
              return {
                lean() {
                  const tenantRows = storedEvents
                    .filter((e) => String(e.tenantId) === String(tenantId))
                    .sort((a, b) => b.sequence - a.sequence);
                  return Promise.resolve(tenantRows[0] || null);
                },
              };
            },
          };
        },
      };
    },
    async create(doc) {
      storedEvents.push(doc);
      return doc;
    },
  };

  const req = {
    tenantId: "675000000000000000000001",
    requestId: "req-123",
    payloadSignatureVerified: true,
    user: { userId: "user-1", email: "admin@demo.test", role: "OrgAdmin" },
  };

  await recordAuditEvent({
    AuditEvent,
    req,
    action: "CUSTOMER_CREATED_ZK",
    resource: "customers",
    resourceId: "cust-1",
    payload: { encrypted: true },
  });
  await recordAuditEvent({
    AuditEvent,
    req,
    action: "INVOICE_CREATED",
    resource: "invoices",
    resourceId: "inv-1",
    payload: { totalPaise: 42000 },
  });

  const validResult = verifyAuditChain(storedEvents);
  assert.equal(validResult.valid, true);
  assert.equal(validResult.totalChecked, 2);

  const tampered = structuredClone(storedEvents);
  tampered[0].payloadHash = "0".repeat(64);
  const invalidResult = verifyAuditChain(tampered);
  assert.equal(invalidResult.valid, false);
  assert.equal(invalidResult.brokenAtSequence, 1);
});

test("verifyRsaPayloadSignature verifies authentic RSA-SHA256 signatures and rejects tampering or expiry", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  const now = 1_796_200_000_000;
  const timestamp = String(now);
  const nonce = "nonce_1234567890abcdef";
  const rawBody = JSON.stringify({ name: "Encrypted Customer", encryptedEnvelope: { version: 1 } });
  const canonical = buildCanonicalRequestString({
    method: "POST",
    path: "/api/customers",
    timestamp,
    nonce,
    rawBody,
  });
  const signatureBase64 = sign("sha256", Buffer.from(canonical, "utf8"), privateKey).toString("base64");

  const valid = verifyRsaPayloadSignature({
    method: "POST",
    path: "/api/customers",
    timestamp,
    nonce,
    rawBody,
    signatureBase64,
    publicKeyPem: publicKey,
    now,
  });
  assert.equal(valid.ok, true);

  const tamperedBody = verifyRsaPayloadSignature({
    method: "POST",
    path: "/api/customers",
    timestamp,
    nonce,
    rawBody: JSON.stringify({ name: "Tampered Name" }),
    signatureBase64,
    publicKeyPem: publicKey,
    now,
  });
  assert.equal(tamperedBody.ok, false);

  const expired = verifyRsaPayloadSignature({
    method: "POST",
    path: "/api/customers",
    timestamp,
    nonce,
    rawBody,
    signatureBase64,
    publicKeyPem: publicKey,
    now: now + 10 * 60 * 1000,
  });
  assert.equal(expired.ok, false);
});

test("normalizeEncryptedEnvelope accepts valid AES-GCM envelopes and rejects malformed inputs", () => {
  assert.equal(normalizeEncryptedEnvelope(null), null);
  assert.equal(normalizeEncryptedEnvelope({ ciphertextBase64: "" }), "invalid");
  assert.deepEqual(
    normalizeEncryptedEnvelope({
      version: 1,
      ciphertextBase64: "abc123==",
      ivBase64: "iv123==",
      blindIndex: "deadbeef",
    }),
    {
      version: 1,
      ciphertextBase64: "abc123==",
      ivBase64: "iv123==",
      blindIndex: "deadbeef",
    }
  );
});

test("executePaymentRollbackDemo rolls back invoice and ledger writes on mid-flight transaction abort", async () => {
  const tenantId = new mongoose.Types.ObjectId();
  const invoiceId = new mongoose.Types.ObjectId();
  const invoiceState = { _id: invoiceId, tenantId, status: "sent", totalPaise: 50000 };
  const ledgerRows = [];

  const models = {
    Invoice: {
      async findOne({ _id }) {
        return String(_id) === String(invoiceId) ? { ...invoiceState } : null;
      },
      async findOneAndUpdate(_filter, update) {
        invoiceState.status = update.$set.status;
        return { ...invoiceState };
      },
    },
    LedgerEntry: {
      async create(docs) {
        ledgerRows.push(...docs);
        return docs;
      },
      async exists({ invoiceId: targetId }) {
        return ledgerRows.some((row) => String(row.invoiceId) === String(targetId));
      },
    },
  };

  const tenantConnection = {
    async startSession() {
      let snapshotStatus = null;
      let snapshotLedgerLen = 0;
      return {
        async withTransaction(fn) {
          snapshotStatus = invoiceState.status;
          snapshotLedgerLen = ledgerRows.length;
          try {
            await fn();
          } catch (error) {
            invoiceState.status = snapshotStatus;
            ledgerRows.length = snapshotLedgerLen;
            throw error;
          }
        },
        async endSession() {},
      };
    },
  };

  const result = await executePaymentRollbackDemo({
    models,
    tenantConnection,
    tenantId: String(tenantId),
    invoiceId: String(invoiceId),
  });
  assert.equal(result.rolledBack, true);
  assert.equal(result.invoiceStatus, "sent");
  assert.equal(result.ledgerEntryWritten, false);
});

test("computeTierUtilization calculates capped percentage utilization for workspace plan tiers", () => {
  const starter = computeTierUtilization("STARTER", 25_000, 2_500_000);
  assert.equal(starter.unitsUtilizationPct, 50);
  assert.equal(starter.budgetUtilizationPct, 50);

  const capped = computeTierUtilization("GROWTH", 999_999, 99_999_999);
  assert.equal(capped.unitsUtilizationPct, 100);
  assert.equal(capped.budgetUtilizationPct, 100);
});

test("togglePlanActive archives and reactivates tenant-scoped plans and validates inputs", async () => {
  const tenantId = new mongoose.Types.ObjectId();
  const planId = new mongoose.Types.ObjectId();
  const storedPlan = { _id: planId, tenantId, name: "Storage GB", unitLabel: "GB", unitPricePaise: 1800, active: true };

  const Plan = {
    findOneAndUpdate(filter, update) {
      return {
        async select() {
          if (String(filter._id) !== String(storedPlan._id) || String(filter.tenantId) !== String(storedPlan.tenantId)) {
            return null;
          }
          storedPlan.active = update.$set.active;
          return { ...storedPlan };
        },
      };
    },
  };

  const archived = await togglePlanActive({ Plan, tenantId: String(tenantId), planId: String(planId), active: false });
  assert.equal(archived.active, false);

  const restored = await togglePlanActive({ Plan, tenantId: String(tenantId), planId: String(planId), active: true });
  assert.equal(restored.active, true);

  await assert.rejects(
    () => togglePlanActive({ Plan, tenantId: String(new mongoose.Types.ObjectId()), planId: String(planId), active: false }),
    (err) => err.statusCode === 404
  );

  await assert.rejects(
    () => togglePlanActive({ Plan, tenantId: String(tenantId), planId: String(planId), active: "invalid" }),
    (err) => err.statusCode === 400
  );
});

test("buildCustomerPayload validates plaintext updates and enforces server blindness for ZK envelopes", () => {
  const plain = buildCustomerPayload({ name: "  Hyperion Ltd ", email: " BILLING@Hyperion.com " });
  assert.deepEqual(plain, {
    name: "Hyperion Ltd",
    email: "billing@hyperion.com",
    encryptedEnvelope: null,
  });

  const zk = buildCustomerPayload({
    name: "Encrypted Customer",
    email: "should-be-cleared@example.com",
    encryptedEnvelope: { version: 1, ciphertextBase64: "cipher==", ivBase64: "iv==", blindIndex: "idx" },
  });
  assert.equal(zk.name, "Encrypted Customer");
  assert.equal(zk.email, "");
  assert.equal(zk.encryptedEnvelope.blindIndex, "idx");

  assert.throws(
    () => buildCustomerPayload({ name: "Test", email: "not-an-email" }),
    (err) => err.statusCode === 400
  );
});

test("buildAuditFilter scopes by tenantId and validates resource, payloadAuth, and cursor parameters", () => {
  assert.deepEqual(buildAuditFilter({ tenantId: "t1", resource: "all" }), { tenantId: "t1" });
  assert.deepEqual(buildAuditFilter({ tenantId: "t1", resource: "invoices" }), {
    tenantId: "t1",
    resource: "invoices",
  });
  assert.deepEqual(
    buildAuditFilter({ tenantId: "t1", resource: "team", payloadAuth: "rsa", beforeSequence: "42" }),
    {
      tenantId: "t1",
      resource: "team",
      payloadSignatureVerified: true,
      sequence: { $lt: 42 },
    }
  );
  assert.deepEqual(
    buildAuditFilter({ tenantId: "t1", resource: "workspace", payloadAuth: "jwt" }),
    {
      tenantId: "t1",
      resource: "workspace",
      payloadSignatureVerified: false,
    }
  );
  assert.throws(
    () => buildAuditFilter({ tenantId: "t1", resource: "users" }),
    (err) => err.statusCode === 400
  );
  assert.throws(
    () => buildAuditFilter({ tenantId: "t1", payloadAuth: "hmac" }),
    (err) => err.statusCode === 400
  );
  assert.throws(
    () => buildAuditFilter({ tenantId: "t1", beforeSequence: "0" }),
    (err) => err.statusCode === 400
  );
  assert.throws(
    () => buildAuditFilter({ tenantId: "t1", beforeSequence: "abc" }),
    (err) => err.statusCode === 400
  );
});

test("parseAuditLimit returns bounded page sizes and rejects invalid limits", () => {
  assert.equal(parseAuditLimit(undefined), 50);
  assert.equal(parseAuditLimit(""), 50);
  assert.equal(parseAuditLimit("25"), 25);
  assert.equal(parseAuditLimit("500"), 100);
  assert.throws(() => parseAuditLimit("0"), (err) => err.statusCode === 400);
  assert.throws(() => parseAuditLimit("-5"), (err) => err.statusCode === 400);
  assert.throws(() => parseAuditLimit("12.5"), (err) => err.statusCode === 400);
});

test("joinLedgerEntriesWithInvoices joins invoice metadata and filters by period", () => {
  const entries = [
    { _id: "le1", invoiceId: "inv1", eventType: "PAYMENT_RECEIVED", amountPaise: 12000, recordedAt: new Date() },
    { _id: "le2", invoiceId: "inv2", eventType: "PAYMENT_RECEIVED", amountPaise: 24000, recordedAt: new Date() },
  ];
  const invoices = [
    { _id: "inv1", customerNameSnapshot: "Alpha", period: "2026-11" },
    { _id: "inv2", customerNameSnapshot: "Beta", period: "2026-12" },
  ];

  const all = joinLedgerEntriesWithInvoices({ entries, invoices });
  assert.equal(all.length, 2);
  assert.equal(all[0].invoice.customerNameSnapshot, "Alpha");

  const decOnly = joinLedgerEntriesWithInvoices({ entries, invoices, period: "2026-12" });
  assert.equal(decOnly.length, 1);
  assert.equal(decOnly[0]._id, "le2");
});

test("validateTeamMemberAction enforces valid ObjectId, non-self target, and allowed roles", () => {
  const actorId = new mongoose.Types.ObjectId().toString();
  const targetId = new mongoose.Types.ObjectId().toString();

  assert.doesNotThrow(() =>
    validateTeamMemberAction({ targetUserId: targetId, actorUserId: actorId, nextRole: "Auditor" })
  );
  assert.doesNotThrow(() => validateTeamMemberAction({ targetUserId: targetId, actorUserId: actorId }));

  assert.throws(
    () => validateTeamMemberAction({ targetUserId: actorId, actorUserId: actorId, nextRole: "BillingManager" }),
    (err) => err.statusCode === 400
  );
  assert.throws(
    () => validateTeamMemberAction({ targetUserId: targetId, actorUserId: actorId, nextRole: "SuperAdmin" }),
    (err) => err.statusCode === 400
  );
  assert.throws(
    () => validateTeamMemberAction({ targetUserId: "bad-id", actorUserId: actorId, nextRole: "Auditor" }),
    (err) => err.statusCode === 404
  );
});

test("validateWebhookEndpointInput normalizes defaults and rejects invalid URLs or unsupported events", () => {
  const defaulted = validateWebhookEndpointInput({
    name: "  Cloudify ERP  ",
    targetUrl: "https://hooks.example.com/ledgerguard",
    events: [],
  });
  assert.equal(defaulted.name, "Cloudify ERP");
  assert.equal(defaulted.events.includes("invoice.created"), true);

  const filtered = validateWebhookEndpointInput({
    name: "Usage Listener",
    targetUrl: "http://localhost:4000/webhook",
    events: ["usage.ingested", "usage.ingested", "unknown.event"],
  });
  assert.deepEqual(filtered.events, ["usage.ingested"]);

  assert.throws(
    () => validateWebhookEndpointInput({ name: "Bad URL", targetUrl: "ftp://example.com/hook" }),
    (err) => err.statusCode === 400
  );
  assert.throws(
    () => validateWebhookEndpointInput({ name: "Bad Events", targetUrl: "https://example.com/hook", events: ["nope"] }),
    (err) => err.statusCode === 400
  );
});

test("toggleWebhookActive pauses and resumes tenant-scoped endpoints and validates inputs", async () => {
  const tenantId = new mongoose.Types.ObjectId();
  const webhookId = new mongoose.Types.ObjectId();
  const stored = {
    _id: webhookId,
    tenantId,
    name: "Cloudify Listener",
    targetUrl: "https://example.com/hook",
    events: ["invoice.created"],
    signingSecretPreview: "whsec_1234…abcd",
    active: true,
  };

  const WebhookEndpoint = {
    findOneAndUpdate(filter, update) {
      return {
        async select() {
          if (String(filter._id) !== String(stored._id) || String(filter.tenantId) !== String(stored.tenantId)) {
            return null;
          }
          stored.active = update.$set.active;
          return { ...stored };
        },
      };
    },
  };

  const paused = await toggleWebhookActive({ WebhookEndpoint, tenantId: String(tenantId), webhookId: String(webhookId), active: false });
  assert.equal(paused.active, false);

  const resumed = await toggleWebhookActive({ WebhookEndpoint, tenantId: String(tenantId), webhookId: String(webhookId), active: true });
  assert.equal(resumed.active, true);

  await assert.rejects(
    () => toggleWebhookActive({ WebhookEndpoint, tenantId: String(new mongoose.Types.ObjectId()), webhookId: String(webhookId), active: false }),
    (err) => err.statusCode === 404
  );
  await assert.rejects(
    () => toggleWebhookActive({ WebhookEndpoint, tenantId: String(tenantId), webhookId: String(webhookId), active: "paused" }),
    (err) => err.statusCode === 400
  );
});

test("buildSimulatedWebhookDelivery signs active endpoints, blocks paused endpoints, and verifies HMAC headers", () => {
  const now = 1_796_200_000_000;
  const endpoint = {
    _id: new mongoose.Types.ObjectId(),
    name: "Cloudify Listener",
    events: ["usage.ingested", "payment.recorded"],
    signingSecretHash: "a".repeat(64),
    active: true,
  };

  const delivery = buildSimulatedWebhookDelivery({
    endpoint,
    tenantId: "tenant-1",
    eventType: "payment.recorded",
    now,
    deliveryId: "del_sim_test01",
  });
  assert.equal(delivery.eventType, "payment.recorded");
  assert.equal(delivery.payload.type, "payment.recorded");
  assert.match(delivery.signatureHeader, /^t=1796200000,v1=[0-9a-f]{64}$/);

  const verified = verifyWebhookSignatureHeader({
    payload: delivery.payload,
    signatureHeader: delivery.signatureHeader,
    signingSecretHash: endpoint.signingSecretHash,
    now,
  });
  assert.equal(verified.ok, true);
  assert.equal(verified.timestamp, 1796200000);

  const tampered = verifyWebhookSignatureHeader({
    payload: { ...delivery.payload, workspaceId: "attacker-tenant" },
    signatureHeader: delivery.signatureHeader,
    signingSecretHash: endpoint.signingSecretHash,
    now,
  });
  assert.equal(tampered.ok, false);

  const expired = verifyWebhookSignatureHeader({
    payload: delivery.payload,
    signatureHeader: delivery.signatureHeader,
    signingSecretHash: endpoint.signingSecretHash,
    now: now + 600_000,
  });
  assert.equal(expired.ok, false);

  assert.throws(
    () => buildSimulatedWebhookDelivery({ endpoint: { ...endpoint, active: false }, tenantId: "tenant-1", now }),
    (err) => err.statusCode === 409
  );
  assert.throws(
    () => buildSimulatedWebhookDelivery({ endpoint, tenantId: "tenant-1", eventType: "bad.event", now }),
    (err) => err.statusCode === 400
  );
});

test("authorizeRoles enforces role-based access control and validates role configuration", () => {
  assert.throws(() => authorizeRoles("SuperAdmin"), /Unknown role/);
  assert.deepEqual([...VALID_ROLES].sort(), ["Auditor", "BillingManager", "OrgAdmin"]);
  assert.equal(canManageBillingRole("OrgAdmin"), true);
  assert.equal(canManageBillingRole("BillingManager"), true);
  assert.equal(canManageBillingRole("Auditor"), false);
  assert.equal(canManageBillingRole("Guest"), false);

  const createMockRes = () => {
    const res = { statusCode: 200, body: null };
    res.status = (code) => {
      res.statusCode = code;
      return res;
    };
    res.json = (payload) => {
      res.body = payload;
      return res;
    };
    return res;
  };

  const billingGuard = authorizeRoles("OrgAdmin", "BillingManager");
  let nextCalled = false;

  const unauthRes = createMockRes();
  billingGuard({}, unauthRes, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, false);
  assert.equal(unauthRes.statusCode, 401);

  const auditorRes = createMockRes();
  billingGuard({ user: { role: "Auditor" } }, auditorRes, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, false);
  assert.equal(auditorRes.statusCode, 403);

  const managerRes = createMockRes();
  billingGuard({ user: { role: "BillingManager" } }, managerRes, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);

  const adminGuard = authorizeRoles("OrgAdmin");
  const blockedManagerRes = createMockRes();
  let adminNextCalled = false;
  adminGuard({ user: { role: "BillingManager" } }, blockedManagerRes, () => {
    adminNextCalled = true;
  });
  assert.equal(adminNextCalled, false);
  assert.equal(blockedManagerRes.statusCode, 403);

  adminGuard({ user: { role: "OrgAdmin" } }, createMockRes(), () => {
    adminNextCalled = true;
  });
  assert.equal(adminNextCalled, true);
});

test("validateAnalyticsPeriod and recentPeriods handle defaults, invalid formats, and year boundaries", () => {
  const ref = new Date("2026-02-15T12:00:00.000Z");
  assert.equal(validateAnalyticsPeriod("", ref), "2026-02");
  assert.equal(validateAnalyticsPeriod(" 2025-11 ", ref), "2025-11");
  assert.throws(
    () => validateAnalyticsPeriod("2026-13", ref),
    (err) => err.statusCode === 400
  );

  assert.deepEqual(recentPeriods("2026-02", 6), [
    "2025-09",
    "2025-10",
    "2025-11",
    "2025-12",
    "2026-01",
    "2026-02",
  ]);
});

test("buildAnalyticsHistory and formatResourceBreakdown normalize aggregation buckets across months", () => {
  const periods = ["2026-10", "2026-11", "2026-12"];
  const invoiceGroups = [
    { _id: { period: "2026-10", status: "paid" }, count: 2, amountPaise: 45_000 },
    { _id: { period: "2026-10", status: "sent" }, count: 1, amountPaise: 15_000 },
    { _id: { period: "2026-12", status: "draft" }, count: 1, amountPaise: 20_000 },
  ];
  const usageGroups = [
    { _id: "2026-10", units: 120, billedPaise: 60_000 },
    { _id: "2026-12", units: 40, billedPaise: 20_000 },
  ];

  const history = buildAnalyticsHistory({ periods, invoiceGroups, usageGroups });
  assert.deepEqual(history, [
    {
      period: "2026-10",
      invoiceCount: 3,
      totalPaise: 60_000,
      paidPaise: 45_000,
      outstandingPaise: 15_000,
      usageUnits: 120,
      usageBilledPaise: 60_000,
    },
    {
      period: "2026-11",
      invoiceCount: 0,
      totalPaise: 0,
      paidPaise: 0,
      outstandingPaise: 0,
      usageUnits: 0,
      usageBilledPaise: 0,
    },
    {
      period: "2026-12",
      invoiceCount: 1,
      totalPaise: 20_000,
      paidPaise: 0,
      outstandingPaise: 20_000,
      usageUnits: 40,
      usageBilledPaise: 20_000,
    },
  ]);

  const breakdown = formatResourceBreakdown([
    { _id: { planName: "API Calls", unitLabel: "1k calls" }, units: 80, billedPaise: 40_000 },
    { _id: {}, units: 5, billedPaise: 2_500 },
  ]);
  assert.deepEqual(breakdown, [
    { planName: "API Calls", unitLabel: "1k calls", units: 80, billedPaise: 40_000 },
    { planName: "Unknown Plan", unitLabel: "unit", units: 5, billedPaise: 2_500 },
  ]);
});

test("buildCustomerFilter scopes by tenantId and validates/normalizes 64-char hex ZK blindIndex", () => {
  assert.deepEqual(buildCustomerFilter({ tenantId: "tenant-1" }), { tenantId: "tenant-1" });
  assert.deepEqual(buildCustomerFilter({ tenantId: "tenant-1", blindIndex: "   " }), { tenantId: "tenant-1" });

  const sampleHex = "A1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F90";
  assert.deepEqual(buildCustomerFilter({ tenantId: "tenant-1", blindIndex: ` ${sampleHex} ` }), {
    tenantId: "tenant-1",
    "encryptedEnvelope.blindIndex": sampleHex.toLowerCase(),
  });

  assert.throws(
    () => buildCustomerFilter({ tenantId: "tenant-1", blindIndex: "not-a-hex-tag" }),
    (err) => err.statusCode === 400
  );
  assert.throws(
    () => buildCustomerFilter({ tenantId: "tenant-1", blindIndex: "abcd1234" }),
    (err) => err.statusCode === 400
  );
});

test("auditService chains governance events for team RBAC and workspace tier changes", async () => {
  const storedEvents = [];
  const AuditEvent = {
    findOne({ tenantId }) {
      return {
        sort() {
          return {
            select() {
              return {
                lean() {
                  const tenantRows = storedEvents
                    .filter((e) => String(e.tenantId) === String(tenantId))
                    .sort((a, b) => b.sequence - a.sequence);
                  return Promise.resolve(tenantRows[0] || null);
                },
              };
            },
          };
        },
      };
    },
    async create(doc) {
      storedEvents.push(doc);
      return doc;
    },
  };

  const baseReq = {
    tenantId: "675000000000000000000009",
    requestId: "req-gov-1",
    payloadSignatureVerified: true,
    user: { userId: "admin-1", email: "orgadmin@demo.test", role: "OrgAdmin" },
  };

  const invited = await recordAuditEvent({
    AuditEvent,
    req: baseReq,
    action: "TEAM_MEMBER_INVITED",
    resource: "team",
    resourceId: "member-2",
    payload: { email: "auditor@demo.test", role: "Auditor" },
  });
  const roleChanged = await recordAuditEvent({
    AuditEvent,
    req: { ...baseReq, payloadSignatureVerified: false },
    action: "TEAM_MEMBER_ROLE_UPDATED",
    resource: "team",
    resourceId: "member-2",
    payload: { email: "auditor@demo.test", role: "BillingManager" },
  });
  const tierChanged = await recordAuditEvent({
    AuditEvent,
    req: baseReq,
    action: "WORKSPACE_TIER_UPDATED",
    resource: "workspace",
    resourceId: baseReq.tenantId,
    payload: { planTier: "GROWTH" },
  });

  assert.equal(invited.sequence, 1);
  assert.equal(invited.resource, "team");
  assert.equal(invited.payloadSignatureVerified, true);
  assert.equal(roleChanged.sequence, 2);
  assert.equal(roleChanged.payloadSignatureVerified, false);
  assert.equal(tierChanged.sequence, 3);
  assert.equal(tierChanged.resource, "workspace");

  const verified = verifyAuditChain(storedEvents);
  assert.equal(verified.valid, true);
  assert.equal(verified.totalChecked, 3);
});

test("validatePlanInput normalizes billing plan inputs and rejects invalid names, units, or paise", () => {
  assert.deepEqual(validatePlanInput({ name: "  API Gateway  ", unitLabel: " 1k calls ", unitPricePaise: 2500 }), {
    name: "API Gateway",
    unitLabel: "1k calls",
    unitPricePaise: 2500,
  });

  assert.deepEqual(validatePlanInput({ name: "Zero-Cost Tier", unitPricePaise: 0 }), {
    name: "Zero-Cost Tier",
    unitLabel: "unit",
    unitPricePaise: 0,
  });

  assert.throws(() => validatePlanInput({ name: "   ", unitPricePaise: 100 }), (err) => err.statusCode === 400);
  assert.throws(() => validatePlanInput({ name: "x".repeat(101), unitPricePaise: 100 }), (err) => err.statusCode === 400);
  assert.throws(() => validatePlanInput({ name: "Storage", unitLabel: "u".repeat(31), unitPricePaise: 100 }), (err) => err.statusCode === 400);
  assert.throws(() => validatePlanInput({ name: "Storage", unitPricePaise: -1 }), (err) => err.statusCode === 400);
  assert.throws(() => validatePlanInput({ name: "Storage", unitPricePaise: 12.5 }), (err) => err.statusCode === 400);
});

test("updatePlanDetails updates tenant-scoped plans, returns previous snapshot, and enforces tenant isolation and uniqueness", async () => {
  const tenantId = new mongoose.Types.ObjectId();
  const planId = new mongoose.Types.ObjectId();
  const storedPlans = [
    { _id: planId, tenantId, name: "Storage GB", unitLabel: "GB", unitPricePaise: 1800, active: true },
    { _id: new mongoose.Types.ObjectId(), tenantId, name: "API Gateway", unitLabel: "1k calls", unitPricePaise: 12000, active: true },
  ];

  const Plan = {
    findOne(filter) {
      return {
        async select() {
          const match = storedPlans.find(
            (p) => String(p._id) === String(filter._id) && String(p.tenantId) === String(filter.tenantId)
          );
          return match ? { ...match } : null;
        },
      };
    },
    findOneAndUpdate(filter, update) {
      return {
        async select() {
          const target = storedPlans.find(
            (p) => String(p._id) === String(filter._id) && String(p.tenantId) === String(filter.tenantId)
          );
          if (!target) return null;
          const duplicate = storedPlans.find(
            (p) => String(p._id) !== String(target._id) && String(p.tenantId) === String(target.tenantId) && p.name === update.$set.name
          );
          if (duplicate) {
            const err = new Error("Duplicate plan name");
            err.code = 11000;
            throw err;
          }
          Object.assign(target, update.$set);
          return { ...target };
        },
      };
    },
  };

  const updated = await updatePlanDetails({
    Plan,
    tenantId: String(tenantId),
    planId: String(planId),
    body: { name: "Cloudify Object Storage", unitLabel: "GB-month", unitPricePaise: 2400 },
  });
  assert.deepEqual(updated.previous, { name: "Storage GB", unitLabel: "GB", unitPricePaise: 1800 });
  assert.equal(updated.plan.name, "Cloudify Object Storage");
  assert.equal(updated.plan.unitLabel, "GB-month");
  assert.equal(updated.plan.unitPricePaise, 2400);

  await assert.rejects(
    () => updatePlanDetails({
      Plan,
      tenantId: String(new mongoose.Types.ObjectId()),
      planId: String(planId),
      body: { name: "Cross Tenant", unitLabel: "GB", unitPricePaise: 500 },
    }),
    (err) => err.statusCode === 404
  );

  await assert.rejects(
    () => updatePlanDetails({
      Plan,
      tenantId: String(tenantId),
      planId: "bad-id",
      body: { name: "Bad ID", unitLabel: "GB", unitPricePaise: 500 },
    }),
    (err) => err.statusCode === 404
  );

  await assert.rejects(
    () => updatePlanDetails({
      Plan,
      tenantId: String(tenantId),
      planId: String(planId),
      body: { name: "API Gateway", unitLabel: "GB-month", unitPricePaise: 2400 },
    }),
    (err) => err.statusCode === 409
  );
});

test("updateSubscriptionQuantity updates active/paused subscriptions and blocks cancelled or cross-tenant records", async () => {
  const tenantId = new mongoose.Types.ObjectId();
  const activeId = new mongoose.Types.ObjectId();
  const cancelledId = new mongoose.Types.ObjectId();
  const rows = [
    { _id: activeId, tenantId, includedQuantity: 10, status: "active" },
    { _id: cancelledId, tenantId, includedQuantity: 5, status: "cancelled" },
  ];

  const Subscription = {
    async findOne(filter) {
      const match = rows.find((r) => String(r._id) === String(filter._id) && String(r.tenantId) === String(filter.tenantId));
      return match ? { ...match } : null;
    },
    async findOneAndUpdate(filter, update) {
      const target = rows.find((r) => String(r._id) === String(filter._id) && String(r.tenantId) === String(filter.tenantId));
      if (!target) return null;
      target.includedQuantity = update.$set.includedQuantity;
      return { ...target };
    },
  };

  const updated = await updateSubscriptionQuantity({
    Subscription,
    tenantId: String(tenantId),
    subscriptionId: String(activeId),
    includedQuantity: 40,
  });
  assert.equal(updated.previousQuantity, 10);
  assert.equal(updated.subscription.includedQuantity, 40);

  await assert.rejects(
    () => updateSubscriptionQuantity({
      Subscription,
      tenantId: String(tenantId),
      subscriptionId: String(activeId),
      includedQuantity: 0,
    }),
    (err) => err.statusCode === 400
  );

  await assert.rejects(
    () => updateSubscriptionQuantity({
      Subscription,
      tenantId: String(tenantId),
      subscriptionId: String(cancelledId),
      includedQuantity: 20,
    }),
    (err) => err.statusCode === 409
  );

  await assert.rejects(
    () => updateSubscriptionQuantity({
      Subscription,
      tenantId: String(new mongoose.Types.ObjectId()),
      subscriptionId: String(activeId),
      includedQuantity: 20,
    }),
    (err) => err.statusCode === 404
  );
});

test("rotateWebhookSecret replaces tenant-scoped HMAC secret, invalidates old signatures, and enforces isolation", async () => {
  const tenantId = new mongoose.Types.ObjectId();
  const webhookId = new mongoose.Types.ObjectId();
  const initial = generateWebhookSigningSecret();
  assert.match(initial.rawSecret, /^whsec_[0-9a-f]{32}$/);
  assert.equal(initial.signingSecretHash, createHash("sha256").update(initial.rawSecret).digest("hex"));

  const stored = {
    _id: webhookId,
    tenantId,
    name: "Cloudify ERP Hook",
    targetUrl: "https://example.com/webhooks/erp",
    events: ["invoice.created", "payment.recorded"],
    signingSecretHash: initial.signingSecretHash,
    signingSecretPreview: initial.signingSecretPreview,
    active: true,
  };

  const now = 1_796_200_000_000;
  const deliveryBeforeRotation = buildSimulatedWebhookDelivery({
    endpoint: stored,
    tenantId: String(tenantId),
    eventType: "invoice.created",
    now,
    deliveryId: "del_sim_before",
  });

  const WebhookEndpoint = {
    findOneAndUpdate(filter, update) {
      return {
        async select() {
          if (String(filter._id) !== String(stored._id) || String(filter.tenantId) !== String(stored.tenantId)) {
            return null;
          }
          stored.signingSecretHash = update.$set.signingSecretHash;
          stored.signingSecretPreview = update.$set.signingSecretPreview;
          return {
            _id: stored._id,
            name: stored.name,
            targetUrl: stored.targetUrl,
            events: stored.events,
            signingSecretPreview: stored.signingSecretPreview,
            active: stored.active,
          };
        },
      };
    },
  };

  const rotated = await rotateWebhookSecret({
    WebhookEndpoint,
    tenantId: String(tenantId),
    webhookId: String(webhookId),
  });

  assert.match(rotated.signingSecret, /^whsec_[0-9a-f]{32}$/);
  assert.notEqual(rotated.signingSecret, initial.rawSecret);
  assert.equal(rotated.endpoint.signingSecretHash, undefined);
  assert.equal(
    stored.signingSecretHash,
    createHash("sha256").update(rotated.signingSecret).digest("hex")
  );
  assert.equal(
    rotated.endpoint.signingSecretPreview,
    `${rotated.signingSecret.slice(0, 10)}…${rotated.signingSecret.slice(-4)}`
  );

  const oldSigCheck = verifyWebhookSignatureHeader({
    payload: deliveryBeforeRotation.payload,
    signatureHeader: deliveryBeforeRotation.signatureHeader,
    signingSecretHash: stored.signingSecretHash,
    now,
  });
  assert.equal(oldSigCheck.ok, false);

  const deliveryAfterRotation = buildSimulatedWebhookDelivery({
    endpoint: stored,
    tenantId: String(tenantId),
    eventType: "payment.recorded",
    now,
    deliveryId: "del_sim_after",
  });
  const newSigCheck = verifyWebhookSignatureHeader({
    payload: deliveryAfterRotation.payload,
    signatureHeader: deliveryAfterRotation.signatureHeader,
    signingSecretHash: stored.signingSecretHash,
    now,
  });
  assert.equal(newSigCheck.ok, true);

  await assert.rejects(
    () => rotateWebhookSecret({
      WebhookEndpoint,
      tenantId: String(new mongoose.Types.ObjectId()),
      webhookId: String(webhookId),
    }),
    (err) => err.statusCode === 404
  );

  await assert.rejects(
    () => rotateWebhookSecret({
      WebhookEndpoint,
      tenantId: String(tenantId),
      webhookId: "invalid-id",
    }),
    (err) => err.statusCode === 404
  );
});

test("buildSubscriptionFilter scopes by tenantId and validates status filter values", () => {
  assert.deepEqual(buildSubscriptionFilter({ tenantId: "t1" }), { tenantId: "t1" });
  assert.deepEqual(buildSubscriptionFilter({ tenantId: "t1", status: "all" }), { tenantId: "t1" });
  assert.deepEqual(buildSubscriptionFilter({ tenantId: "t1", status: " ACTIVE " }), {
    tenantId: "t1",
    status: "active",
  });
  assert.deepEqual(buildSubscriptionFilter({ tenantId: "t1", status: "paused" }), {
    tenantId: "t1",
    status: "paused",
  });
  assert.deepEqual(buildSubscriptionFilter({ tenantId: "t1", status: "cancelled" }), {
    tenantId: "t1",
    status: "cancelled",
  });

  assert.throws(
    () => buildSubscriptionFilter({ tenantId: "t1", status: "archived" }),
    (err) => err.statusCode === 400
  );
});

test("runRecurringSubscriptionCycle rejects invalid periods and respects startPeriod and active status", async () => {
  await assert.rejects(
    () => runRecurringSubscriptionCycle({ models: {}, tenantId: "t1", period: "2026-13" }),
    (err) => err.statusCode === 400
  );

  let capturedQuery = null;
  const models = {
    Subscription: {
      find(query) {
        capturedQuery = query;
        return {
          sort() {
            return Promise.resolve([]);
          },
        };
      },
    },
  };

  const summary = await runRecurringSubscriptionCycle({
    models,
    tenantId: "tenant-abc",
    period: "2026-12",
  });
  assert.deepEqual(capturedQuery, {
    tenantId: "tenant-abc",
    status: "active",
    startPeriod: { $lte: "2026-12" },
  });
  assert.equal(summary.totalEvaluated, 0);
  assert.equal(summary.billedCount, 0);
  assert.equal(summary.skippedCount, 0);
});

test("buildCustomerBillingSummary aggregates invoices, overdue balance, subscriptions, usage, and ZK envelopes", () => {
  const now = new Date("2026-12-15T00:00:00Z");
  const customerId = new mongoose.Types.ObjectId();
  const planId = new mongoose.Types.ObjectId();

  const summary = buildCustomerBillingSummary({
    customer: {
      _id: customerId,
      name: "Encrypted Customer",
      email: "should-be-masked@example.com",
      encryptedEnvelope: {
        version: 1,
        ciphertextBase64: "cipher==",
        ivBase64: "iv==",
        blindIndex: "a".repeat(64),
      },
      createdAt: new Date("2026-09-01T00:00:00Z"),
    },
    subscriptions: [
      {
        _id: new mongoose.Types.ObjectId(),
        planId,
        planNameSnapshot: "API Requests",
        unitLabelSnapshot: "1k calls",
        unitPricePaiseSnapshot: 10000,
        includedQuantity: 5,
        status: "active",
        startPeriod: "2026-10",
        lastBilledPeriod: "2026-12",
      },
      {
        _id: new mongoose.Types.ObjectId(),
        planId,
        planNameSnapshot: "Storage",
        unitLabelSnapshot: "GB",
        unitPricePaiseSnapshot: 2000,
        includedQuantity: 10,
        status: "paused",
        startPeriod: "2026-10",
      },
    ],
    usageRecords: [
      { period: "2026-12", quantity: 12, unitPricePaiseSnapshot: 10000 },
      { period: "2026-12", quantity: 4, unitPricePaiseSnapshot: 2000 },
      { period: "2026-11", quantity: 10, unitPricePaiseSnapshot: 10000 },
    ],
    invoices: [
      {
        _id: new mongoose.Types.ObjectId(),
        period: "2026-10",
        status: "paid",
        totalPaise: 50000,
        lineItems: [{ description: "API Requests" }],
        createdAt: new Date("2026-10-31T00:00:00Z"),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        period: "2026-11",
        status: "sent",
        dueDate: new Date("2026-12-10T23:59:59.999Z"),
        totalPaise: 100000,
        lineItems: [{ description: "API Requests" }],
        createdAt: new Date("2026-11-30T00:00:00Z"),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        period: "2026-12",
        status: "draft",
        dueDate: new Date("2026-12-30T23:59:59.999Z"),
        totalPaise: 128000,
        lineItems: [{ description: "API Requests" }, { description: "Storage" }],
        encryptedEnvelope: { version: 1, ciphertextBase64: "invcipher==", ivBase64: "inviv==", blindIndex: "" },
        amountCommitment: "F".repeat(64),
        createdAt: new Date("2026-12-12T00:00:00Z"),
      },
    ],
    now,
  });

  assert.equal(summary.customer.encrypted, true);
  assert.equal(summary.customer.email, "");
  assert.equal(summary.customer.encryptedEnvelope.blindIndex, "a".repeat(64));

  assert.equal(summary.metrics.invoiceCount, 3);
  assert.equal(summary.metrics.paidCount, 1);
  assert.equal(summary.metrics.paidPaise, 50000);
  assert.equal(summary.metrics.sentCount, 1);
  assert.equal(summary.metrics.sentPaise, 100000);
  assert.equal(summary.metrics.draftCount, 1);
  assert.equal(summary.metrics.draftPaise, 128000);
  assert.equal(summary.metrics.openCount, 2);
  assert.equal(summary.metrics.openBalancePaise, 228000);
  assert.equal(summary.metrics.overdueCount, 1);
  assert.equal(summary.metrics.overduePaise, 100000);
  assert.equal(summary.metrics.totalBilledPaise, 278000);

  assert.equal(summary.metrics.activeSubscriptionsCount, 1);
  assert.equal(summary.metrics.pausedSubscriptionsCount, 1);
  assert.equal(summary.metrics.monthlyRecurringCommitmentPaise, 50000);
  assert.equal(summary.metrics.totalUsageUnits, 26);
  assert.equal(summary.metrics.totalUsagePaise, 228000);
  assert.equal(summary.metrics.usagePeriodsCount, 2);

  assert.equal(summary.usageByPeriod[0].period, "2026-12");
  assert.equal(summary.usageByPeriod[0].units, 16);
  assert.equal(summary.usageByPeriod[0].billedPaise, 128000);
  assert.equal(summary.recentInvoices[0].period, "2026-12");
  assert.equal(summary.recentInvoices[0].amountCommitment, "f".repeat(64));
  assert.equal(summary.recentInvoices[1].isOverdue, true);
});

test("getCustomerBillingSummary enforces tenant isolation and validates customerId", async () => {
  const tenantA = new mongoose.Types.ObjectId();
  const tenantB = new mongoose.Types.ObjectId();
  const customerA = new mongoose.Types.ObjectId();

  const customers = [
    { _id: customerA, tenantId: tenantA, name: "Northstar Coffee", email: "ap@northstar.test" },
  ];
  const capturedFilters = [];

  const models = {
    Customer: {
      findOne(filter) {
        capturedFilters.push({ model: "Customer", filter });
        const row = customers.find(
          (c) => String(c._id) === String(filter._id) && String(c.tenantId) === String(filter.tenantId)
        ) || null;
        return {
          async select() {
            return row;
          },
        };
      },
    },
    Subscription: {
      find(filter) {
        capturedFilters.push({ model: "Subscription", filter });
        return { sort: async () => [] };
      },
    },
    UsageRecord: {
      find(filter) {
        capturedFilters.push({ model: "UsageRecord", filter });
        return { sort: async () => [] };
      },
    },
    Invoice: {
      find(filter) {
        capturedFilters.push({ model: "Invoice", filter });
        return { sort: async () => [] };
      },
    },
  };

  await assert.rejects(
    () => getCustomerBillingSummary({ models, tenantId: String(tenantA), customerId: "not-an-id" }),
    (err) => err.statusCode === 404
  );

  await assert.rejects(
    () => getCustomerBillingSummary({ models, tenantId: String(tenantB), customerId: String(customerA) }),
    (err) => err.statusCode === 404
  );

  const okSummary = await getCustomerBillingSummary({
    models,
    tenantId: String(tenantA),
    customerId: String(customerA),
  });
  assert.equal(okSummary.customer.name, "Northstar Coffee");
  assert.equal(okSummary.customer.email, "ap@northstar.test");
  assert.equal(okSummary.metrics.invoiceCount, 0);
  assert.ok(
    capturedFilters.some((entry) => entry.model === "Invoice" && String(entry.filter.tenantId) === String(tenantA))
  );
});
