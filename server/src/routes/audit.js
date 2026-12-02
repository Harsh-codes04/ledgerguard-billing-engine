import { Router } from "express";
import { authMiddleware } from "../middleware/authMiddleware.js";
import { tenantDbMiddleware } from "../middleware/tenantDbMiddleware.js";
import { verifyAuditChain } from "../services/auditService.js";

const router = Router();
router.use(authMiddleware);
router.use(tenantDbMiddleware);

router.get("/", async (req, res) => {
  const { AuditEvent } = req.models;
  const events = await AuditEvent.find({ tenantId: req.tenantId })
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
