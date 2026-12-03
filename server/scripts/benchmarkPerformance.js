import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import dotenv from "dotenv";
import mongoose from "mongoose";
import {
  buildCanonicalRequestString,
  verifyRsaPayloadSignature,
} from "../src/middleware/payloadSignatureMiddleware.js";
import { computeAuditEntryHash, verifyAuditChain } from "../src/services/auditService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });
dotenv.config();

const runLive = process.argv.includes("--live");

function summarizeLatency(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const p95Index = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return {
    count: sorted.length,
    minMs: Number(sorted[0].toFixed(3)),
    avgMs: Number((sum / sorted.length).toFixed(3)),
    p95Ms: Number(sorted[p95Index].toFixed(3)),
  };
}

function benchmarkCrypto() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  const body = JSON.stringify({ customerId: "675000000000000000000001", period: "2026-12", quantity: 100 });
  const now = Date.now();
  const rsaSamples = [];

  for (let i = 0; i < 100; i += 1) {
    const timestamp = String(now);
    const nonce = `bench_${i}_${randomUUID()}`;
    const canonical = buildCanonicalRequestString({
      method: "POST",
      path: "/api/usage/ingest",
      timestamp,
      nonce,
      rawBody: body,
    });
    const sig = sign("sha256", Buffer.from(canonical, "utf8"), privateKey).toString("base64");
    const started = performance.now();
    const res = verifyRsaPayloadSignature({
      method: "POST",
      path: "/api/usage/ingest",
      timestamp,
      nonce,
      rawBody: body,
      signatureBase64: sig,
      publicKeyPem: publicKey,
      now,
    });
    const elapsed = performance.now() - started;
    if (!res.ok) throw new Error(`RSA verification benchmark failed: ${res.reason}`);
    rsaSamples.push(elapsed);
  }

  const chainEvents = [];
  let prevHash = "GENESIS";
  const tenantId = "675000000000000000000001";
  const recordedAt = new Date("2026-12-01T00:00:00.000Z").toISOString();
  for (let seq = 1; seq <= 1000; seq += 1) {
    const entryHash = computeAuditEntryHash({
      tenantId,
      sequence: seq,
      prevHash,
      actorId: "bench-actor",
      action: "USAGE_INGESTED",
      resource: "usage",
      resourceId: String(seq),
      payloadHash: "a".repeat(64),
      recordedAtIso: recordedAt,
    });
    chainEvents.push({
      tenantId,
      sequence: seq,
      prevHash,
      entryHash,
      actorId: "bench-actor",
      action: "USAGE_INGESTED",
      resource: "usage",
      resourceId: String(seq),
      payloadHash: "a".repeat(64),
      recordedAt,
    });
    prevHash = entryHash;
  }

  const chainStarted = performance.now();
  const chainResult = verifyAuditChain(chainEvents);
  const chainMs = Number((performance.now() - chainStarted).toFixed(3));
  if (!chainResult.valid) throw new Error(`Audit chain benchmark failed: ${chainResult.reason}`);

  return {
    rsa2048Verify100: summarizeLatency(rsaSamples),
    auditChainVerify1000Ms: chainMs,
  };
}

async function benchmarkLiveQueries() {
  const uri = process.env.ISOLATION_TEST_MONGO_URI || process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) {
    return { skipped: true, reason: "Set MONGO_URI or ISOLATION_TEST_MONGO_URI to benchmark live MongoDB queries." };
  }

  const { default: Tenant } = await import("../src/models/Tenant.js");
  const { closeAllTenantConnections, getTenantConnection } = await import("../src/config/tenantConnectionManager.js");

  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
    const tenants = await Tenant.find({ isActive: true }).limit(2).lean();
    if (!tenants.length) {
      return { skipped: true, reason: "No active tenants found in central database." };
    }

    const leases = [];
    try {
      for (const tenant of tenants) {
        leases.push(await getTenantConnection(tenant._id, tenant));
      }

      const poolSamples = [];
      const querySamples = [];
      for (let i = 0; i < 20; i += 1) {
        const tenant = tenants[i % tenants.length];
        const t0 = performance.now();
        const lease = await getTenantConnection(tenant._id, tenant);
        poolSamples.push(performance.now() - t0);
        try {
          const q0 = performance.now();
          await lease.models.Invoice.find({ tenantId: tenant._id }).limit(20).lean();
          querySamples.push(performance.now() - q0);
        } finally {
          lease.release();
        }
      }

      return {
        skipped: false,
        tenantsTested: tenants.length,
        warmPoolSwitch20: summarizeLatency(poolSamples),
        indexedInvoiceRead20: summarizeLatency(querySamples),
      };
    } finally {
      for (const lease of leases) lease.release();
      await closeAllTenantConnections();
    }
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
}

const cryptoReport = benchmarkCrypto();
console.log("LedgerGuard Performance Benchmark (Offline Crypto & Audit Chain):");
console.log(JSON.stringify(cryptoReport, null, 2));

if (runLive) {
  const liveReport = await benchmarkLiveQueries();
  console.log("\nLedgerGuard Live Tenant Routing & Query Benchmark (Read-Only):");
  console.log(JSON.stringify(liveReport, null, 2));
} else {
  console.log("\nTip: pass --live to run read-only tenant DB switching and query latency checks against configured MongoDB.");
}
