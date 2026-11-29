import { Router } from "express";
import { authMiddleware } from "../middleware/authMiddleware.js";
import { tenantDbMiddleware } from "../middleware/tenantDbMiddleware.js";

const router = Router();
router.use(authMiddleware);
router.use(tenantDbMiddleware);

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

  const [invoiceGroups, usageGroups, customerCount, activePlanCount, paymentCount] = await Promise.all([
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
    Customer.countDocuments({ tenantId }),
    Plan.countDocuments({ tenantId, active: true }),
    LedgerEntry.countDocuments({ tenantId, eventType: "PAYMENT_RECEIVED" }),
  ]);

  const invoicesByPeriod = new Map();
  for (const group of invoiceGroups) {
    const period = group._id.period;
    if (!invoicesByPeriod.has(period)) invoicesByPeriod.set(period, { invoiceCount: 0, totalPaise: 0, paidPaise: 0 });
    const row = invoicesByPeriod.get(period);
    row.invoiceCount += group.count;
    row.totalPaise += group.amountPaise;
    if (group._id.status === "paid") row.paidPaise += group.amountPaise;
  }
  const usageByPeriod = new Map(usageGroups.map((group) => [group._id, group]));

  const history = periods.map((period) => {
    const invoiceTotals = invoicesByPeriod.get(period) || { invoiceCount: 0, totalPaise: 0, paidPaise: 0 };
    const usage = usageByPeriod.get(period) || { units: 0, billedPaise: 0 };
    return {
      period,
      invoiceCount: invoiceTotals.invoiceCount,
      totalPaise: invoiceTotals.totalPaise,
      paidPaise: invoiceTotals.paidPaise,
      outstandingPaise: invoiceTotals.totalPaise - invoiceTotals.paidPaise,
      usageUnits: usage.units,
      usageBilledPaise: usage.billedPaise,
    };
  });
  const current = history.at(-1);

  return res.json({
    period: current.period,
    customerCount,
    activePlanCount,
    paymentCount,
    currentMonthUsage: { units: current.usageUnits, billedPaise: current.usageBilledPaise },
    history,
  });
});

export default router;
