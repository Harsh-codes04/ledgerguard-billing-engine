import { Router } from "express";
import { authMiddleware } from "../middleware/authMiddleware.js";
import { tenantDbMiddleware } from "../middleware/tenantDbMiddleware.js";
import { isInvoiceOverdue } from "./invoices.js";

const router = Router();
router.use(authMiddleware);
router.use(tenantDbMiddleware);

export const PLAN_TIER_LIMITS = {
  STARTER: { label: "Starter Tier", monthlyUnitsLimit: 50_000, monthlyBudgetPaise: 5_000_000 },
  GROWTH: { label: "Growth Tier", monthlyUnitsLimit: 500_000, monthlyBudgetPaise: 25_000_000 },
  ENTERPRISE: { label: "Enterprise Tier", monthlyUnitsLimit: 5_000_000, monthlyBudgetPaise: 100_000_000 },
};

export function computeTierUtilization(planTier = "STARTER", unitsUsed = 0, budgetUsedPaise = 0) {
  const normalizedTier = PLAN_TIER_LIMITS[planTier] ? planTier : "STARTER";
  const limits = PLAN_TIER_LIMITS[normalizedTier];
  return {
    planTier: normalizedTier,
    ...limits,
    unitsUsed,
    unitsUtilizationPct: Math.min(100, Math.round((unitsUsed / limits.monthlyUnitsLimit) * 100)),
    budgetUsedPaise,
    budgetUtilizationPct: Math.min(100, Math.round((budgetUsedPaise / limits.monthlyBudgetPaise) * 100)),
  };
}

/**
 * Aggregate count and total paise for sent invoices whose due date has passed.
 */
export function summarizeOverdueInvoices(invoices = [], now = new Date()) {
  let count = 0;
  let totalPaise = 0;
  for (const invoice of invoices) {
    if (isInvoiceOverdue(invoice, now)) {
      count += 1;
      totalPaise += Number(invoice.totalPaise) || 0;
    }
  }
  return { count, totalPaise };
}

function recentPeriods(endPeriod, count = 6) {
  const [year, month] = endPeriod.split("-").map(Number);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1 - (count - index - 1), 1));
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
  });
}

router.get("/summary", async (req, res) => {
  const { Customer, Plan, UsageRecord, Invoice, LedgerEntry } = req.models;
  const tenantId = req.authUser.tenantId;
  const requestedPeriod = String(req.query.period || "");
  const currentDate = new Date();
  const period = requestedPeriod || `${currentDate.getUTCFullYear()}-${String(currentDate.getUTCMonth() + 1).padStart(2, "0")}`;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    return res.status(400).json({ message: "Choose a billing month in YYYY-MM format." });
  }
  const periods = recentPeriods(period);
  const queryStarted = performance.now();

  const [invoiceGroups, usageGroups, resourceGroups, overdueAgg, customerCount, activePlanCount, paymentCount] = await Promise.all([
    Invoice.aggregate([
      { $match: { tenantId, period: { $in: periods } } },
      {
        $group: {
          _id: { period: "$period", status: "$status" },
          count: { $sum: 1 },
          amountPaise: { $sum: "$totalPaise" },
        },
      },
    ]),
    UsageRecord.aggregate([
      { $match: { tenantId, period: { $in: periods } } },
      {
        $group: {
          _id: "$period",
          units: { $sum: "$quantity" },
          billedPaise: { $sum: { $multiply: ["$quantity", "$unitPricePaiseSnapshot"] } },
        },
      },
    ]),
    UsageRecord.aggregate([
      { $match: { tenantId, period } },
      {
        $group: {
          _id: { planName: "$planNameSnapshot", unitLabel: "$unitLabelSnapshot" },
          units: { $sum: "$quantity" },
          billedPaise: { $sum: { $multiply: ["$quantity", "$unitPricePaiseSnapshot"] } },
        },
      },
      { $sort: { billedPaise: -1 } },
    ]),
    Invoice.aggregate([
      { $match: { tenantId, status: "sent", dueDate: { $lt: currentDate } } },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          totalPaise: { $sum: "$totalPaise" },
        },
      },
    ]),
    Customer.countDocuments({ tenantId }),
    Plan.countDocuments({ tenantId, active: true }),
    LedgerEntry.countDocuments({ tenantId, eventType: "PAYMENT_RECEIVED" }),
  ]);

  const queryTimeMs = Number((performance.now() - queryStarted).toFixed(2));
  const invoicesByPeriod = new Map();
  for (const group of invoiceGroups) {
    const groupPeriod = group._id.period;
    if (!invoicesByPeriod.has(groupPeriod)) invoicesByPeriod.set(groupPeriod, { invoiceCount: 0, totalPaise: 0, paidPaise: 0 });
    const row = invoicesByPeriod.get(groupPeriod);
    row.invoiceCount += group.count;
    row.totalPaise += group.amountPaise;
    if (group._id.status === "paid") row.paidPaise += group.amountPaise;
  }
  const usageByPeriod = new Map(usageGroups.map((group) => [group._id, group]));

  const history = periods.map((itemPeriod) => {
    const invoiceTotals = invoicesByPeriod.get(itemPeriod) || { invoiceCount: 0, totalPaise: 0, paidPaise: 0 };
    const usage = usageByPeriod.get(itemPeriod) || { units: 0, billedPaise: 0 };
    return {
      period: itemPeriod,
      invoiceCount: invoiceTotals.invoiceCount,
      totalPaise: invoiceTotals.totalPaise,
      paidPaise: invoiceTotals.paidPaise,
      outstandingPaise: invoiceTotals.totalPaise - invoiceTotals.paidPaise,
      usageUnits: usage.units,
      usageBilledPaise: usage.billedPaise,
    };
  });
  const current = history.at(-1);
  const resourceBreakdown = resourceGroups.map((group) => ({
    planName: group._id.planName,
    unitLabel: group._id.unitLabel,
    units: group.units,
    billedPaise: group.billedPaise,
  }));
  const tierLimits = computeTierUtilization(
    req.tenant?.planTier || "STARTER",
    current.usageUnits,
    current.usageBilledPaise
  );

  const overdue = overdueAgg[0]
    ? { count: overdueAgg[0].count, totalPaise: overdueAgg[0].totalPaise }
    : { count: 0, totalPaise: 0 };

  return res.json({
    period: current.period,
    customerCount,
    activePlanCount,
    paymentCount,
    overdue,
    currentMonthUsage: { units: current.usageUnits, billedPaise: current.usageBilledPaise },
    resourceBreakdown,
    tierLimits,
    tenantIsolation: {
      mode: req.tenantDbMode || "same-cluster-isolated-database",
      dbName: req.tenantDbName || "",
      queryTimeMs,
    },
    history,
  });
});

export default router;
