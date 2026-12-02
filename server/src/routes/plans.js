import { Router } from "express";
import { authMiddleware } from "../middleware/authMiddleware.js";
import { verifyPayloadSignatureMiddleware } from "../middleware/payloadSignatureMiddleware.js";
import { authorizeRoles } from "../middleware/rbacMiddleware.js";
import { tenantDbMiddleware } from "../middleware/tenantDbMiddleware.js";
import { publishWorkspaceUpdate } from "../realtime/socketServer.js";
import { recordAuditEvent } from "../services/auditService.js";

const router = Router();
router.use(authMiddleware);
router.use(verifyPayloadSignatureMiddleware);
router.use(tenantDbMiddleware);

router.get("/", async (req, res) => {
  const { Plan } = req.models;
  const plans = await Plan.find({ tenantId: req.user.tenantId, active: true })
    .sort({ name: 1 })
    .select("name unitLabel unitPricePaise createdAt");
  return res.json({ plans });
});

router.post("/", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { Plan, AuditEvent } = req.models;
  const name = String(req.body.name || "").trim();
  const unitLabel = String(req.body.unitLabel || "unit").trim();
  const unitPricePaise = Number(req.body.unitPricePaise);

  if (!name || !unitLabel) {
    return res.status(400).json({ message: "Enter a plan name and billing unit." });
  }
  if (name.length > 100 || unitLabel.length > 30) {
    return res.status(400).json({ message: "The plan name or billing unit is too long." });
  }
  if (!Number.isSafeInteger(unitPricePaise) || unitPricePaise < 0) {
    return res.status(400).json({ message: "Enter a valid price in paise (whole paise only)." });
  }

  const plan = await Plan.create({
    tenantId: req.user.tenantId,
    name,
    unitLabel,
    unitPricePaise,
  });
  await recordAuditEvent({
    AuditEvent,
    req,
    action: "PLAN_CREATED",
    resource: "plans",
    resourceId: plan._id,
    payload: { name, unitLabel, unitPricePaise },
  });
  publishWorkspaceUpdate(req.tenantId, { resource: "plans", action: "created" });
  return res.status(201).json({ plan });
});

export default router;
