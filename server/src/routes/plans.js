import { Router } from "express";
import mongoose from "mongoose";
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

export async function togglePlanActive({ Plan, tenantId, planId, active }) {
  if (!mongoose.isValidObjectId(planId)) {
    const error = new Error("Billing plan was not found in this workspace.");
    error.statusCode = 404;
    throw error;
  }
  if (typeof active !== "boolean") {
    const error = new Error("Specify active as true or false.");
    error.statusCode = 400;
    throw error;
  }

  const plan = await Plan.findOneAndUpdate(
    { _id: planId, tenantId },
    { $set: { active } },
    { new: true, runValidators: true }
  ).select("name unitLabel unitPricePaise active createdAt");

  if (!plan) {
    const error = new Error("Billing plan was not found in this workspace.");
    error.statusCode = 404;
    throw error;
  }
  return plan;
}

router.get("/", async (req, res) => {
  const { Plan } = req.models;
  const includeArchived = req.query.includeArchived === "true";
  const filter = includeArchived
    ? { tenantId: req.user.tenantId }
    : { tenantId: req.user.tenantId, active: true };
  const plans = await Plan.find(filter)
    .sort({ name: 1 })
    .select("name unitLabel unitPricePaise active createdAt");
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

router.patch("/:planId/status", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { Plan, AuditEvent } = req.models;
  const { planId } = req.params;
  const active = req.body.active;

  try {
    const plan = await togglePlanActive({
      Plan,
      tenantId: req.user.tenantId,
      planId,
      active,
    });
    await recordAuditEvent({
      AuditEvent,
      req,
      action: active ? "PLAN_REACTIVATED" : "PLAN_ARCHIVED",
      resource: "plans",
      resourceId: plan._id,
      payload: { name: plan.name, active },
    });
    publishWorkspaceUpdate(req.tenantId, { resource: "plans", action: "updated" });
    return res.json({ plan });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    throw error;
  }
});

export default router;
