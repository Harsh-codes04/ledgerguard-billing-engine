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

const PLAN_PUBLIC_FIELDS = "name unitLabel unitPricePaise active createdAt";

function createHttpError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

/**
 * Validate and normalize plan rate-card inputs for creation and updates.
 */
export function validatePlanInput(body = {}) {
  const name = String(body.name || "").trim();
  const unitLabel = String(body.unitLabel || "unit").trim();
  const unitPricePaise = Number(body.unitPricePaise);

  if (!name || !unitLabel) {
    throw createHttpError("Enter a plan name and billing unit.", 400);
  }
  if (name.length > 100 || unitLabel.length > 30) {
    throw createHttpError("The plan name or billing unit is too long.", 400);
  }
  if (!Number.isSafeInteger(unitPricePaise) || unitPricePaise < 0) {
    throw createHttpError("Enter a valid price in paise (whole paise only).", 400);
  }

  return { name, unitLabel, unitPricePaise };
}

/**
 * Update a tenant-scoped billing plan's name, billing unit, or unit price.
 */
export async function updatePlanDetails({ Plan, tenantId, planId, body }) {
  if (!mongoose.isValidObjectId(planId)) {
    throw createHttpError("Billing plan was not found in this workspace.", 404);
  }

  const validated = validatePlanInput(body);
  const existing = await Plan.findOne({ _id: planId, tenantId }).select(PLAN_PUBLIC_FIELDS);
  if (!existing) {
    throw createHttpError("Billing plan was not found in this workspace.", 404);
  }

  const previous = {
    name: existing.name,
    unitLabel: existing.unitLabel,
    unitPricePaise: existing.unitPricePaise,
  };

  let plan;
  try {
    plan = await Plan.findOneAndUpdate(
      { _id: planId, tenantId },
      { $set: validated },
      { new: true, runValidators: true }
    ).select(PLAN_PUBLIC_FIELDS);
  } catch (error) {
    if (error?.code === 11000) {
      throw createHttpError("A billing plan with this name already exists in this workspace.", 409);
    }
    throw error;
  }

  if (!plan) {
    throw createHttpError("Billing plan was not found in this workspace.", 404);
  }

  return { plan, previous };
}

export async function togglePlanActive({ Plan, tenantId, planId, active }) {
  if (!mongoose.isValidObjectId(planId)) {
    throw createHttpError("Billing plan was not found in this workspace.", 404);
  }
  if (typeof active !== "boolean") {
    throw createHttpError("Specify active as true or false.", 400);
  }

  const plan = await Plan.findOneAndUpdate(
    { _id: planId, tenantId },
    { $set: { active } },
    { new: true, runValidators: true }
  ).select(PLAN_PUBLIC_FIELDS);

  if (!plan) {
    throw createHttpError("Billing plan was not found in this workspace.", 404);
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
    .select(PLAN_PUBLIC_FIELDS);
  return res.json({ plans });
});

router.post("/", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { Plan, AuditEvent } = req.models;
  let validated;
  try {
    validated = validatePlanInput(req.body);
  } catch (error) {
    return res.status(error.statusCode || 400).json({ message: error.message });
  }

  const plan = await Plan.create({
    tenantId: req.user.tenantId,
    ...validated,
  });
  await recordAuditEvent({
    AuditEvent,
    req,
    action: "PLAN_CREATED",
    resource: "plans",
    resourceId: plan._id,
    payload: validated,
  });
  publishWorkspaceUpdate(req.tenantId, { resource: "plans", action: "created" });
  return res.status(201).json({ plan });
});

router.patch("/:planId", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { Plan, AuditEvent } = req.models;
  const { planId } = req.params;

  try {
    const { plan, previous } = await updatePlanDetails({
      Plan,
      tenantId: req.user.tenantId,
      planId,
      body: req.body,
    });
    await recordAuditEvent({
      AuditEvent,
      req,
      action: "PLAN_UPDATED",
      resource: "plans",
      resourceId: plan._id,
      payload: {
        previous,
        next: {
          name: plan.name,
          unitLabel: plan.unitLabel,
          unitPricePaise: plan.unitPricePaise,
        },
      },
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
