import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import dotenv from "dotenv";
import mongoose from "mongoose";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });
dotenv.config();

const allowWrites = process.argv.includes("--allow-write");
const testUri = process.env.ISOLATION_TEST_MONGO_URI;

if (!allowWrites) {
  console.error("This verification creates temporary workspaces and records in the configured database.");
  console.error("Set ISOLATION_TEST_MONGO_URI to a disposable test database, then rerun with --allow-write.");
  process.exitCode = 2;
} else if (!testUri) {
  console.error("Set ISOLATION_TEST_MONGO_URI to a disposable test database before running this check.");
  process.exitCode = 1;
} else {
  // Never point this write-and-cleanup script at the app's normal MONGO_URI.
  process.env.MONGO_URI = testUri;
  await verifyIsolation();
}

async function verifyIsolation() {
  const { default: Tenant } = await import("../src/models/Tenant.js");
  const {
    closeAllTenantConnections,
    getTenantConnection,
    resolveTenantConnectionTarget,
    sanitizeMongoUri,
    TenantConnectionError,
  } = await import("../src/config/tenantConnectionManager.js");

  const createdTenantIds = [];
  const leases = [];
  const customerIds = [];
  const testDatabaseNames = new Set();
  const centralUri = process.env.MONGO_URI;

  try {
    console.log(`Central control connection: ${sanitizeMongoUri(centralUri)}`);
    await mongoose.connect(centralUri, { serverSelectionTimeoutMS: 5000 });

    const suffix = randomBytes(6).toString("hex");
    const alpha = await Tenant.create({
      name: `Isolation Check Alpha ${suffix}`,
      slug: `isolation-alpha-${suffix}`,
      vaultSalt: randomBytes(16).toString("hex"),
      planTier: "STARTER",
      isActive: true,
    });
    createdTenantIds.push(alpha._id);
    const beta = await Tenant.create({
      name: `Isolation Check Beta ${suffix}`,
      slug: `isolation-beta-${suffix}`,
      vaultSalt: randomBytes(16).toString("hex"),
      planTier: "STARTER",
      isActive: true,
    });
    createdTenantIds.push(beta._id);

    const alphaTarget = resolveTenantConnectionTarget(alpha._id, alpha);
    const betaTarget = resolveTenantConnectionTarget(beta._id, beta);
    if (alphaTarget.mode !== "same-cluster-isolated-database" || betaTarget.mode !== "same-cluster-isolated-database") {
      throw new Error("Isolation verification requires the disposable test cluster's default per-database mode.");
    }
    if (alphaTarget.identity === betaTarget.identity) {
      throw new Error("Both test workspaces resolve to the same database target.");
    }
    testDatabaseNames.add(alphaTarget.dbName);
    testDatabaseNames.add(betaTarget.dbName);

    const alphaLease = await getTenantConnection(alpha._id, alpha);
    leases.push(alphaLease);
    const betaLease = await getTenantConnection(beta._id, beta);
    leases.push(betaLease);

    assert.equal(alphaLease.connection.readyState, 1);
    assert.equal(betaLease.connection.readyState, 1);
    assert.notEqual(alphaLease.connection, betaLease.connection);

    const alphaCustomer = await alphaLease.models.Customer.create({
      tenantId: alpha._id,
      name: `Alpha test customer ${suffix}`,
      email: `alpha-${suffix}@example.invalid`,
    });
    customerIds.push({ lease: alphaLease, id: alphaCustomer._id });
    const betaCustomer = await betaLease.models.Customer.create({
      tenantId: beta._id,
      name: `Beta test customer ${suffix}`,
      email: `beta-${suffix}@example.invalid`,
    });
    customerIds.push({ lease: betaLease, id: betaCustomer._id });

    const alphaRecords = await alphaLease.models.Customer.find({ tenantId: alpha._id });
    const betaRecords = await betaLease.models.Customer.find({ tenantId: beta._id });
    assert(alphaRecords.some((record) => record._id.equals(alphaCustomer._id)));
    assert(!alphaRecords.some((record) => record._id.equals(betaCustomer._id)));
    assert(betaRecords.some((record) => record._id.equals(betaCustomer._id)));
    assert(!betaRecords.some((record) => record._id.equals(alphaCustomer._id)));

    const alphaRawDb = alphaLease.connection.getClient().db(alphaLease.dbName);
    const betaRawDb = betaLease.connection.getClient().db(betaLease.dbName);
    assert.equal(await alphaRawDb.collection("customers").findOne({ _id: betaCustomer._id }), null);
    assert.equal(await betaRawDb.collection("customers").findOne({ _id: alphaCustomer._id }), null);

    const reusedLease = await getTenantConnection(alpha._id, alpha);
    leases.push(reusedLease);
    assert.equal(reusedLease.connection, alphaLease.connection);

    const routingStartedAt = performance.now();
    const parallelLeases = await Promise.all(Array.from({ length: 16 }, (_, index) => {
      const tenant = index % 2 === 0 ? alpha : beta;
      return getTenantConnection(tenant._id, tenant);
    }));
    leases.push(...parallelLeases);
    const routingElapsedMs = performance.now() - routingStartedAt;
    parallelLeases.forEach((lease, index) => {
      const expectedConnection = index % 2 === 0 ? alphaLease.connection : betaLease.connection;
      assert.equal(lease.connection, expectedConnection);
    });

    await assert.rejects(
      () => getTenantConnection("invalid-tenant-id"),
      TenantConnectionError
    );

    console.log("PASS: tenant database targets are distinct.");
    console.log("PASS: records are visible only in their own workspace database.");
    console.log("PASS: the manager reuses a tenant connection and rejects invalid tenant context.");
    console.log(`PASS: 16 parallel tenant-routing requests reused the right pools (${routingElapsedMs.toFixed(1)} ms).`);
  } finally {
    for (const { lease, id } of customerIds) {
      await lease.models.Customer.deleteOne({ _id: id }).catch(() => {});
    }
    for (const lease of leases) lease.release();
    await closeAllTenantConnections();
    if (mongoose.connection.readyState === 1) {
      for (const dbName of testDatabaseNames) {
        await mongoose.connection.getClient().db(dbName).dropDatabase().catch(() => {});
      }
    }
    if (createdTenantIds.length) {
      await Tenant.deleteMany({ _id: { $in: createdTenantIds } }).catch(() => {});
    }
    await mongoose.disconnect().catch(() => {});
  }
}
