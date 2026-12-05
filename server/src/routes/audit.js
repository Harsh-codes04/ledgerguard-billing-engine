import { Router } from "express";
import { authMiddleware } from "../middleware/authMiddleware.js";
import { tenantDbMiddleware } from "../middleware/tenantDbMiddleware.js";
import { verifyAuditChain } from "../services/auditService.js";

const router = Router();
router.use(authMiddleware);
router.use(tenantDbMiddleware);

const ALLOWED_RESOURCES = new Set([
  "customers",
  "plans",
  "subscriptions",
  "usage",
  "invoices",
  "payments",
  "webhooks",
]);

export function buildAuditFilter({ tenantId, resource }) {
  const filter = { tenantId };
  if (resource && resource !== "all") {
    const cleanResource = String(resource).trim().toLowerCase();
    if (!ALLOWED_RESOURCES.has(cleanResource)) {
      const error = new Error("Unsupported audit resource filter.");
      error.statusCode = 400;
      throw error;
    }
    filter.resource = cleanResource;
  }
  return filter;
}

router.get("/", async (req, res) => {
  const { AuditEvent } = req.models;
  let filter;
  try {
    filter = buildAuditFilter({
      tenantId: req.tenantId,
      resource: req.query.resource,
    });
  } catch (error) {
    return res.status(error.statusCode || 400).json({ message: error.message });
  }

  const events = await AuditEvent.find(filter)
    .sort({ sequence: -1 })
    .limit(100);
  return res.json({ events, limit: 100 });
});

router.get("/verify", async (req, res) => {
  const { AuditEvent } = req.models;
  const events = await AuditEvent.find({ tenantId: req.tenantId })
    .sort({ sequence: 1 })
    .lean();
  const verification = verifyAuditChain(events);
  return res.json(verification);
});

export default router;
