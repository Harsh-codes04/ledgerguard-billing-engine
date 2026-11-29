import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import mongoose from "mongoose";
import Tenant from "../src/models/Tenant.js";
import {
  resolveTenantConnectionTarget,
  sanitizeMongoUri,
} from "../src/config/tenantConnectionManager.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });
dotenv.config();

const execute = process.argv.includes("--execute");
const collections = ["customers", "plans", "usagerecords", "invoices"];

async function inspectCollection(sourceDb, targetDb, collectionName, tenantId) {
  const sourceCollection = sourceDb.collection(collectionName);
  const targetCollection = targetDb.collection(collectionName);
  const records = await sourceCollection.find({ tenantId }).toArray();
  const existingIds = records.length
    ? new Set((await targetCollection.find(
      { _id: { $in: records.map((record) => record._id) } },
      { projection: { _id: 1 } }
    ).toArray()).map((record) => record._id.toString()))
    : new Set();
  const missing = records.filter((record) => !existingIds.has(record._id.toString()));

  if (execute && missing.length) {
    await targetCollection.bulkWrite(
      missing.map((record) => ({
        updateOne: {
          filter: { _id: record._id },
          update: { $setOnInsert: record },
          upsert: true,
        },
      })),
      { ordered: true }
    );
  }

  return { sourceCount: records.length, existingCount: existingIds.size, copiedCount: execute ? missing.length : 0, pendingCount: missing.length };
}

async function runMigration() {
  const centralUri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!centralUri) {
    throw new Error("MONGO_URI is not set in server/.env or the service environment.");
  }

  console.log("LedgerGuard legacy data migration");
  console.log(`Mode: ${execute ? "EXECUTE (non-destructive copy)" : "DRY RUN (read-only)"}`);
  console.log(`Central control connection: ${sanitizeMongoUri(centralUri)}\n`);

  await mongoose.connect(centralUri, { serverSelectionTimeoutMS: 5000 });
  const centralDb = mongoose.connection.getClient().db();
  const tenants = await Tenant.find({}).sort({ createdAt: 1 }).lean();
  console.log(`Found ${tenants.length} workspace(s).\n`);

  const totals = Object.fromEntries(collections.map((name) => [name, { source: 0, existing: 0, copied: 0, pending: 0 }]));

  for (const tenant of tenants) {
    const tenantId = tenant._id;
    const target = resolveTenantConnectionTarget(tenantId, tenant);
    let tenantConnection;

    console.log(`${tenant.name} (${tenantId})`);
    console.log(`  Mode: ${target.mode}`);
    console.log(`  Target database: ${target.dbName}`);
    console.log(`  Target URI: ${sanitizeMongoUri(target.uri)}`);

    try {
      tenantConnection = mongoose.createConnection(target.uri, { serverSelectionTimeoutMS: 5000 });
      await tenantConnection.asPromise();
      const targetDb = tenantConnection.getClient().db(tenantConnection.name);

      for (const collectionName of collections) {
        const result = await inspectCollection(centralDb, targetDb, collectionName, tenantId);
        totals[collectionName].source += result.sourceCount;
        totals[collectionName].existing += result.existingCount;
        totals[collectionName].copied += result.copiedCount;
        totals[collectionName].pending += result.pendingCount;
        console.log(
          `  ${collectionName}: ${result.sourceCount} central, ${result.existingCount} already present, ${execute ? result.copiedCount : result.pendingCount} ${execute ? "copied" : "to copy"}`
        );
      }

      if (execute) {
        await targetDb.collection("ledgerguard_migrations").updateOne(
          { _id: `central-tenant-data-v1:${tenantId}` },
          {
            $setOnInsert: {
              tenantId,
              copiedAt: new Date(),
              sourceDatabase: centralDb.databaseName,
            },
          },
          { upsert: true }
        );
        console.log("  Status: copy complete; central records remain intact.\n");
      } else {
        console.log("  Status: no changes made.\n");
      }
    } finally {
      if (tenantConnection && tenantConnection.readyState !== 0) {
        await tenantConnection.close().catch(() => {});
      }
    }
  }

  console.log("Migration summary");
  for (const [collectionName, result] of Object.entries(totals)) {
    console.log(
      `  ${collectionName}: ${result.source} source, ${result.existing} already present, ${execute ? result.copied : result.pending} ${execute ? "copied" : "pending"}`
    );
  }
  console.log(execute
    ? "Copy finished. Original central records were not deleted."
    : "Dry run finished without writing data. Add --execute only when the report looks correct.");
}

runMigration()
  .catch((error) => {
    console.error("Migration failed:", error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect().catch(() => {});
  });
