import { Router } from "express";
import { authMiddleware } from "../middleware/authMiddleware.js";
import { tenantDbMiddleware } from "../middleware/tenantDbMiddleware.js";

const router = Router();
router.use(authMiddleware);
router.use(tenantDbMiddleware);

const VALID_PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function joinLedgerEntriesWithInvoices({ entries = [], invoices = [], period = "" }) {
  const invoiceById = new Map(invoices.map((invoice) => [String(invoice._id), invoice]));
  const joined = entries.map((entry) => ({
    _id: entry._id,
    eventType: entry.eventType,
    amountPaise: entry.amountPaise,
    recordedAt: entry.recordedAt,
    invoiceId: entry.invoiceId,
    invoice: invoiceById.get(String(entry.invoiceId)) || null,
  }));
  if (!period) return joined;
  return joined.filter((item) => item.invoice?.period === period);
}

router.get("/", async (req, res) => {
  const { LedgerEntry, Invoice } = req.models;
  const tenantId = req.tenantId;
  const period = String(req.query.period || "").trim();
  if (period && !VALID_PERIOD_RE.test(period)) {
    return res.status(400).json({ message: "Choose a billing month in YYYY-MM format." });
  }

  const entries = await LedgerEntry.find({ tenantId })
    .sort({ recordedAt: -1, _id: -1 })
    .limit(100)
    .select("invoiceId eventType amountPaise recordedAt");
  const invoiceIds = [...new Set(entries.map((entry) => String(entry.invoiceId)))];
  const invoices = invoiceIds.length
    ? await Invoice.find({ _id: { $in: invoiceIds }, tenantId }).select("customerNameSnapshot period encryptedEnvelope")
    : [];

  return res.json({
    entries: joinLedgerEntriesWithInvoices({ entries, invoices, period }),
    limit: 100,
  });
});

export default router;
