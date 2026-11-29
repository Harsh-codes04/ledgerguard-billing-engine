import { Router } from "express";
import { authMiddleware } from "../middleware/authMiddleware.js";
import { tenantDbMiddleware } from "../middleware/tenantDbMiddleware.js";

const router = Router();
router.use(authMiddleware);
router.use(tenantDbMiddleware);

router.get("/", async (req, res) => {
  const { LedgerEntry, Invoice } = req.models;
  const tenantId = req.tenantId;
  const entries = await LedgerEntry.find({ tenantId })
    .sort({ recordedAt: -1, _id: -1 })
    .limit(100)
    .select("invoiceId eventType amountPaise recordedAt");
  const invoiceIds = [...new Set(entries.map((entry) => String(entry.invoiceId)))];
  const invoices = invoiceIds.length
    ? await Invoice.find({ _id: { $in: invoiceIds }, tenantId }).select("customerNameSnapshot period")
    : [];
  const invoiceById = new Map(invoices.map((invoice) => [String(invoice._id), invoice]));

  return res.json({
    entries: entries.map((entry) => ({
      _id: entry._id,
      eventType: entry.eventType,
      amountPaise: entry.amountPaise,
      recordedAt: entry.recordedAt,
      invoiceId: entry.invoiceId,
      invoice: invoiceById.get(String(entry.invoiceId)) || null,
    })),
    limit: 100,
  });
});

export default router;
