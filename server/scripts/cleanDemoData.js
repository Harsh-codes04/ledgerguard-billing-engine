import "dotenv/config";
import { setServers } from "node:dns";
import mongoose from "mongoose";
import Tenant from "../src/models/Tenant.js";
import { closeAllTenantConnections, getTenantConnection } from "../src/config/tenantConnectionManager.js";

const DEMO_BATCH_ID = "manager-demo-v1";
const args = process.argv.slice(2);
const dnsServers = (process.env.LEDGERGUARD_DNS_SERVERS || "")
  .split(",")
  .map((server) => server.trim())
  .filter(Boolean);

if (dnsServers.length) setServers(dnsServers);

function option(name) {
  const index = args.indexOf(name);
  return index < 0 ? "" : args[index + 1] || "";
}

function exactNamePattern(value) {
  return new RegExp(`^${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
}

let lease;
try {
  const workspaceName = option("--workspace").trim();
  if (!workspaceName) throw new Error('Choose a workspace with --workspace "Gift Shop".');
  if (option("--confirm-demo-batch") !== DEMO_BATCH_ID) {
    throw new Error(`To remove demo records, add --confirm-demo-batch ${DEMO_BATCH_ID}.`);
  }

  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) throw new Error("Set MONGO_URI in server/.env before running this command.");
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
  const tenants = await Tenant.find({ name: exactNamePattern(workspaceName) }).select("name slug");
  if (tenants.length !== 1) {
    throw new Error(`Expected exactly one workspace named "${workspaceName}" in central database "${mongoose.connection.name}"; found ${tenants.length}. Check that MONGO_URI matches Render, including its database path. No records were changed.`);
  }

  const tenant = tenants[0];
  lease = await getTenantConnection(tenant._id, tenant);
  const hello = await lease.connection.db.admin().command({ hello: 1 });
  if (!hello.setName && hello.msg !== "isdbgrid") {
    throw new Error("This MongoDB server is running as a standalone instance. No demo records were removed. Use an Atlas replica-set database so cleanup can run atomically.");
  }
  const tenantId = tenant._id;
  const models = [
    ["payment ledger entries", lease.models.LedgerEntry],
    ["invoices", lease.models.Invoice],
    ["usage records", lease.models.UsageRecord],
    ["plans", lease.models.Plan],
    ["customers", lease.models.Customer],
  ];
  const session = await lease.connection.startSession();
  const removed = {};
  try {
    await session.withTransaction(async () => {
      for (const [label, model] of models) {
        const result = await model.deleteMany({ tenantId, demoBatchId: DEMO_BATCH_ID }).session(session);
        removed[label] = result.deletedCount;
      }
    });
  } finally {
    await session.endSession();
  }

  console.log(`Removed only ${DEMO_BATCH_ID} records from ${tenant.name}:`);
  for (const [label, count] of Object.entries(removed)) console.log(`  ${label}: ${count}`);
  console.log("Workspace users, settings, and any records without this demo tag were left untouched.");
} catch (error) {
  console.error(`Demo cleanup did not run: ${error.message}`);
  if (error.details) {
    console.error("Database diagnostic:", {
      code: error.details.originalErrorCode || null,
      name: error.details.originalErrorName || null,
      database: error.details.dbName || null,
    });
  } else if (error.code || error.name) {
    console.error("Database diagnostic:", { code: error.code || null, name: error.name || null });
  }
  process.exitCode = 1;
} finally {
  lease?.release();
  await closeAllTenantConnections();
  await mongoose.disconnect().catch(() => {});
}
