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

const MS_PER_DAY = 86_400_000;

/**
 * Bucket open (draft and sent) invoices into receivables aging tiers.
 */
export function summarizeReceivablesAging(invoices = [], now = new Date()) {
  const aging = {
    draft: { count: 0, totalPaise: 0 },
    current: { count: 0, totalPaise: 0 },
    overdue1to15: { count: 0, totalPaise: 0 },
    overdue16to30: { count: 0, totalPaise: 0 },
    overdue31Plus: { count: 0, totalPaise: 0 },
  };
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();

  for (const invoice of Array.isArray(invoices) ? invoices : []) {
    const amount = Number(invoice?.totalPaise) || 0;
    if (invoice?.status === "draft") {
      aging.draft.count += 1;
      aging.draft.totalPaise += amount;
      continue;
    }
    if (invoice?.status !== "sent") continue;

    const dueMs = invoice.dueDate ? new Date(invoice.dueDate).getTime() : Number.NaN;
    if (Number.isNaN(dueMs) || dueMs >= nowMs) {
      aging.current.count += 1;
      aging.current.totalPaise += amount;
      continue;
    }

    const daysOverdue = Math.max(1, Math.ceil((nowMs - dueMs) / MS_PER_DAY));
    if (daysOverdue <= 15) {
      aging.overdue1to15.count += 1;
      aging.overdue1to15.totalPaise += amount;
    } else if (daysOverdue <= 30) {
      aging.overdue16to30.count += 1;
      aging.overdue16to30.totalPaise += amount;
    } else {
      aging.overdue31Plus.count += 1;
      aging.overdue31Plus.totalPaise += amount;
    }
  }

  return aging;
}

const VALID_PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Validate an optional YYYY-MM analytics period, defaulting to the current UTC month.
 */
export function validateAnalyticsPeriod(requestedPeriod, now = new Date()) {
  const clean = String(requestedPeriod ?? "").trim();
  const period = clean || `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  if (!VALID_PERIOD_RE.test(period)) {
    const error = new Error("Choose a billing month in YYYY-MM format.");
    error.statusCode = 400;
    throw error;
  }
  return period;
}

/**
 * Return an ascending list of YYYY-MM periods ending at endPeriod.
 */
export function recentPeriods(endPeriod, count = 6) {
  const validEnd = validateAnalyticsPeriod(endPeriod);
  const safeCount = Math.max(1, Math.min(24, Number(count) || 6));
  const [year, month] = validEnd.split("-").map(Number);
  return Array.from({ length: safeCount }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1 - (safeCount - index - 1), 1));
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
  });
}

/**
 * Merge invoice and metered-usage aggregation buckets across a fixed period window.
 */
export function buildAnalyticsHistory({ periods = [], invoiceGroups = [], usageGroups = [] }) {
  const invoicesByPeriod = new Map();
  for (const group of invoiceGroups) {
    const groupPeriod = group._id?.period;
    if (!groupPeriod) continue;
    if (!invoicesByPeriod.has(groupPeriod)) {
      invoicesByPeriod.set(groupPeriod, { invoiceCount: 0, totalPaise: 0, paidPaise: 0 });
    }
    const row = invoicesByPeriod.get(groupPeriod);
    row.invoiceCount += Number(group.count) || 0;
    row.totalPaise += Number(group.amountPaise) || 0;
    if (group._id.status === "paid") row.paidPaise += Number(group.amountPaise) || 0;
  }
  const usageByPeriod = new Map(usageGroups.map((group) => [group._id, group]));

  return periods.map((itemPeriod) => {
    const invoiceTotals = invoicesByPeriod.get(itemPeriod) || { invoiceCount: 0, totalPaise: 0, paidPaise: 0 };
    const usage = usageByPeriod.get(itemPeriod) || { units: 0, billedPaise: 0 };
    const usageUnits = Number(usage.units) || 0;
    const usageBilledPaise = Number(usage.billedPaise) || 0;
    return {
      period: itemPeriod,
      invoiceCount: invoiceTotals.invoiceCount,
      totalPaise: invoiceTotals.totalPaise,
      paidPaise: invoiceTotals.paidPaise,
      outstandingPaise: invoiceTotals.totalPaise - invoiceTotals.paidPaise,
      usageUnits,
      usageBilledPaise,
    };
  });
}

/**
 * Normalize MongoDB usage aggregation buckets into plan cost breakdown rows.
 */
export function formatResourceBreakdown(resourceGroups = []) {
  return resourceGroups.map((group) => ({
    planName: group._id?.planName || "Unknown Plan",
    unitLabel: group._id?.unitLabel || "unit",
    units: Number(group.units) || 0,
    billedPaise: Number(group.billedPaise) || 0,
  }));
}

export const METERING_SOURCE_LABELS = {
  "cloudify-api-gateway": "Cloudify API Gateway",
  "cloudify-storage": "Cloudify Storage",
  manual: "Manual Metering",
};

/**
 * Normalize MongoDB UsageEvent aggregation buckets into Cloudify metering source breakdown rows.
 */
export function formatSourceBreakdown(sourceGroups = []) {
  const normalized = (Array.isArray(sourceGroups) ? sourceGroups : []).map((group) => {
    const source = String(group?._id || "unknown").trim() || "unknown";
    return {
      source,
      label: METERING_SOURCE_LABELS[source] || source,
      eventCount: Number(group?.eventCount) || 0,
      units: Number(group?.units) || 0,
      billedPaise: Number(group?.billedPaise) || 0,
    };
  });

  const totalBilledPaise = normalized.reduce((sum, item) => sum + item.billedPaise, 0);
  const totalUnits = normalized.reduce((sum, item) => sum + item.units, 0);

  return normalized
    .map((item) => {
      const sharePct =
        totalBilledPaise > 0
          ? Math.round((item.billedPaise / totalBilledPaise) * 100)
          : totalUnits > 0
          ? Math.round((item.units / totalUnits) * 100)
          : 0;
      return { ...item, sharePct };
    })
    .sort((left, right) =>
      right.billedPaise - left.billedPaise ||
      right.units - left.units ||
      left.source.localeCompare(right.source)
    );
}

router.get("/summary", async (req, res) => {
  const { Customer, Plan, UsageEvent, UsageRecord, Invoice, LedgerEntry } = req.models;
  const tenantId = req.authUser.tenantId;
  const currentDate = new Date();
  let period;
  try {
    period = validateAnalyticsPeriod(req.query.period, currentDate);
  } catch (error) {
    return res.status(error.statusCode || 400).json({ message: error.message });
  }
  const periods = recentPeriods(period);
  const queryStarted = performance.now();

  const [
    invoiceGroups,
    usageGroups,
    resourceGroups,
    sourceGroups,
    overdueAgg,
    openInvoices,
    customerCount,
    activePlanCount,
    paymentCount,
  ] = await Promise.all([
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
    UsageEvent.aggregate([
      { $match: { tenantId, period } },
      {
        $group: {
          _id: "$source",
          eventCount: { $sum: 1 },
          units: { $sum: "$quantity" },
          billedPaise: { $sum: { $multiply: ["$quantity", "$unitPricePaiseSnapshot"] } },
        },
      },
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
    Invoice.find({ tenantId, status: { $in: ["draft", "sent"] } })
      .select("status dueDate totalPaise")
      .lean(),
    Customer.countDocuments({ tenantId }),
    Plan.countDocuments({ tenantId, active: true }),
    LedgerEntry.countDocuments({ tenantId, eventType: "PAYMENT_RECEIVED" }),
  ]);

  const queryTimeMs = Number((performance.now() - queryStarted).toFixed(2));
  const history = buildAnalyticsHistory({ periods, invoiceGroups, usageGroups });
  const current = history.at(-1);
  const resourceBreakdown = formatResourceBreakdown(resourceGroups);
  const sourceBreakdown = formatSourceBreakdown(sourceGroups);
  const receivablesAging = summarizeReceivablesAging(openInvoices, currentDate);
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
    receivablesAging,
    currentMonthUsage: { units: current.usageUnits, billedPaise: current.usageBilledPaise },
    resourceBreakdown,
    sourceBreakdown,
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
