import "dotenv/config";
import { createHash } from "node:crypto";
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

function recentPeriods(count) {
  const now = new Date();
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (count - index - 1), 1));
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
  });
}

function periodDate(period) {
  const [year, month] = period.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, 24, 12));
}

const customersToCreate = [
  { name: "Northstar Coffee Roasters — Demo", email: "billing@northstar.example" },
  { name: "Copperline Design Studio — Demo", email: "accounts@copperline.example" },
  { name: "Evergreen Supply Co. — Demo", email: "finance@evergreen.example" },
];

const plansToCreate = [
  { name: "API requests (1,000 calls) — Demo", unitLabel: "1k calls", unitPricePaise: 12000 },
  { name: "Data storage — Demo", unitLabel: "GB-month", unitPricePaise: 1800 },
  { name: "Priority support — Demo", unitLabel: "hour", unitPricePaise: 95000 },
];

const baseQuantities = [
  [14, 24, 1],
  [10, 12, 1],
  [22, 64, 2],
];
const monthlyIncreases = [
  [4, 4, 1],
  [3, 5, 1],
  [6, 9, 1],
];

let lease;
try {
  const workspaceName = option("--workspace").trim();
  const replaceExisting = args.includes("--replace-existing");
  const confirmedWorkspace = option("--confirm-workspace");
  if (!workspaceName) {
    throw new Error('Choose one workspace with --workspace "Gift Shop".');
  }
  if (replaceExisting && confirmedWorkspace !== workspaceName) {
    throw new Error('To replace workspace billing records, add --confirm-workspace with the exact same workspace name.');
  }

  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) throw new Error("Set MONGO_URI in server/.env before running this command.");
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });

  const tenants = await Tenant.find({ name: exactNamePattern(workspaceName) }).select("name slug");
  if (tenants.length !== 1) {
    throw new Error(tenants.length
      ? `More than one workspace is named "${workspaceName}". Stop here and use a unique workspace name.`
      : `No workspace named "${workspaceName}" was found in central database "${mongoose.connection.name}". Use the same central MONGO_URI as Render, including its database path. No records were changed.`);
  }

  const tenant = tenants[0];
  lease = await getTenantConnection(tenant._id, tenant);
  const { Customer, Plan, UsageRecord, Invoice, LedgerEntry } = lease.models;
  const hello = await lease.connection.db.admin().command({ hello: 1 });
  if (!hello.setName && hello.msg !== "isdbgrid") {
    throw new Error("This MongoDB server is running as a standalone instance. No billing records were changed. Use your Atlas replica-set MONGO_URI to seed the demo because LedgerGuard uses MongoDB transactions.");
  }
  const tenantId = tenant._id;
  const models = [LedgerEntry, Invoice, UsageRecord, Plan, Customer];
  const counts = await Promise.all(models.map((model) => model.countDocuments({ tenantId })));
  const existingCount = counts.reduce((sum, count) => sum + count, 0);

  console.log(`Workspace: ${tenant.name}`);
  console.log(`Tenant database: ${lease.dbName} (${lease.mode})`);
  console.log(`Existing billing records: ${existingCount}`);
  if (existingCount && !replaceExisting) {
    throw new Error('No records were changed. To replace existing billing data, run with --replace-existing --confirm-workspace "<exact workspace name>".');
  }

  const session = await lease.connection.startSession();
  let createdCounts;
  try {
    await session.withTransaction(async () => {
      if (replaceExisting) {
        for (const model of models) {
          await model.deleteMany({ tenantId }).session(session);
        }
      }

      const customers = await Customer.create(customersToCreate.map((customer) => ({
        ...customer,
        tenantId,
        demoBatchId: DEMO_BATCH_ID,
      })), { session, ordered: true });
      const plans = await Plan.create(plansToCreate.map((plan) => ({
        ...plan,
        tenantId,
        demoBatchId: DEMO_BATCH_ID,
      })), { session, ordered: true });

      const periods = recentPeriods(3);
      const usages = [];
      const invoices = [];
      for (let monthIndex = 0; monthIndex < periods.length; monthIndex += 1) {
        const period = periods[monthIndex];
        for (let customerIndex = 0; customerIndex < customers.length; customerIndex += 1) {
          const customer = customers[customerIndex];
          const lineItems = [];

          for (let planIndex = 0; planIndex < plans.length; planIndex += 1) {
            const plan = plans[planIndex];
            const quantity = baseQuantities[customerIndex][planIndex]
              + monthlyIncreases[customerIndex][planIndex] * monthIndex;
            const usage = {
              tenantId,
              customerId: customer._id,
              planId: plan._id,
              customerNameSnapshot: customer.name,
              planNameSnapshot: plan.name,
              unitLabelSnapshot: plan.unitLabel,
              unitPricePaiseSnapshot: plan.unitPricePaise,
              period,
              quantity,
              demoBatchId: DEMO_BATCH_ID,
            };
            usages.push(usage);
            lineItems.push({
              planId: plan._id,
              description: plan.name,
              quantity,
              unitLabel: plan.unitLabel,
              unitPricePaise: plan.unitPricePaise,
              lineTotalPaise: quantity * plan.unitPricePaise,
            });
          }

          const status = monthIndex < periods.length - 1
            ? "paid"
            : ["paid", "sent", "draft"][customerIndex];
          invoices.push({
            tenantId,
            customerId: customer._id,
            customerNameSnapshot: customer.name,
            period,
            lineItems,
            totalPaise: lineItems.reduce((sum, item) => sum + item.lineTotalPaise, 0),
            status,
            demoBatchId: DEMO_BATCH_ID,
            createdAt: periodDate(period),
            updatedAt: periodDate(period),
          });
        }
      }

      await UsageRecord.create(usages, { session, ordered: true });
      const createdInvoices = await Invoice.create(invoices, { session, ordered: true });
      const paidEntries = createdInvoices
        .filter((invoice) => invoice.status === "paid")
        .map((invoice) => ({
          tenantId,
          invoiceId: invoice._id,
          eventType: "PAYMENT_RECEIVED",
          idempotencyKeyHash: createHash("sha256")
            .update(`${DEMO_BATCH_ID}:${tenantId}:${invoice._id}`)
            .digest("hex"),
          amountPaise: invoice.totalPaise,
          recordedAt: periodDate(invoice.period),
          demoBatchId: DEMO_BATCH_ID,
        }));
      if (paidEntries.length) await LedgerEntry.create(paidEntries, { session, ordered: true });

      createdCounts = {
        customers: customers.length,
        plans: plans.length,
        usageRecords: usages.length,
        invoices: createdInvoices.length,
        payments: paidEntries.length,
      };
    });
  } finally {
    await session.endSession();
  }

  console.log(`Added sample data (${DEMO_BATCH_ID}):`);
  for (const [kind, count] of Object.entries(createdCounts)) console.log(`  ${kind}: ${count}`);
  console.log("The records are marked as demo data and can be removed with npm run demo:clean --workspace server -- --workspace \"Gift Shop\" --confirm-demo-batch manager-demo-v1");
} catch (error) {
  console.error(`Demo data was not added: ${error.message}`);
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
