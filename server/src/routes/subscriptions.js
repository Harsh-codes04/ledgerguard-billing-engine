import { Router } from "express";
import mongoose from "mongoose";
import { authMiddleware } from "../middleware/authMiddleware.js";
import { verifyPayloadSignatureMiddleware } from "../middleware/payloadSignatureMiddleware.js";
import { authorizeRoles } from "../middleware/rbacMiddleware.js";
import { tenantDbMiddleware } from "../middleware/tenantDbMiddleware.js";
import { publishWorkspaceUpdate } from "../realtime/socketServer.js";
import { recordAuditEvent } from "../services/auditService.js";
import { ingestUsageEvent } from "./usage.js";

const router = Router();
router.use(authMiddleware);
router.use(verifyPayloadSignatureMiddleware);
router.use(tenantDbMiddleware);

const VALID_PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const VALID_STATUSES = new Set(["active", "paused", "cancelled"]);

/**
 * Build a tenant-scoped MongoDB filter for subscriptions with optional status validation.
 */
export function buildSubscriptionFilter({ tenantId, status } = {}) {
  const filter = { tenantId };
  const cleanStatus = status === undefined || status === null ? "" : String(status).trim().toLowerCase();
  if (cleanStatus && cleanStatus !== "all") {
    if (!VALID_STATUSES.has(cleanStatus)) {
      const error = new Error("Choose active, paused, cancelled, or all for subscription status.");
      error.statusCode = 400;
      throw error;
    }
    filter.status = cleanStatus;
  }
  return filter;
}

function currentPeriod() {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

export async function runRecurringSubscriptionCycle({ models, tenantId, period }) {
  const { Subscription } = models;
  if (!VALID_PERIOD_RE.test(period || "")) {
    const error = new Error("Choose a billing month in YYYY-MM format.");
    error.statusCode = 400;
    throw error;
  }

  const activeSubscriptions = await Subscription.find({
    tenantId,
    status: "active",
    startPeriod: { $lte: period },
  }).sort({ createdAt: 1 });

  let billedCount = 0;
  let skippedCount = 0;
  const results = [];

  for (const sub of activeSubscriptions) {
    if (sub.lastBilledPeriod === period) {
      skippedCount += 1;
      results.push({ subscriptionId: sub._id, status: "already-billed" });
      continue;
    }

    try {
      const ingested = await ingestUsageEvent({
        models,
        tenantId,
        body: {
          eventId: `sub:${sub._id}:${period}`,
          source: "manual",
          customerId: sub.customerId,
          planId: sub.planId,
          period,
          quantity: sub.includedQuantity,
          simulated: false,
        },
      });
      sub.lastBilledPeriod = period;
      await sub.save();
      if (ingested.replayed) {
        skippedCount += 1;
        results.push({ subscriptionId: sub._id, status: "replayed" });
      } else {
        billedCount += 1;
        results.push({ subscriptionId: sub._id, status: "billed", usageRecordId: ingested.usageRecord?._id });
      }
    } catch (error) {
      if (error.statusCode === 409) {
        skippedCount += 1;
        results.push({ subscriptionId: sub._id, status: "locked", reason: error.message });
      } else {
        throw error;
      }
    }
  }

  return { period, totalEvaluated: activeSubscriptions.length, billedCount, skippedCount, results };
}

/**
 * Update the included monthly quantity on an active or paused tenant-scoped subscription.
 */
export async function updateSubscriptionQuantity({ Subscription, tenantId, subscriptionId, includedQuantity }) {
  if (!mongoose.isValidObjectId(subscriptionId)) {
    const error = new Error("Subscription was not found in this workspace.");
    error.statusCode = 404;
    throw error;
  }

  const qty = Number(includedQuantity);
  if (!Number.isSafeInteger(qty) || qty < 1 || qty > 100_000_000) {
    const error = new Error("Included quantity must be a whole number greater than zero.");
    error.statusCode = 400;
    throw error;
  }

  const existing = await Subscription.findOne({ _id: subscriptionId, tenantId });
  if (!existing) {
    const error = new Error("Subscription was not found in this workspace.");
    error.statusCode = 404;
    throw error;
  }
  if (existing.status === "cancelled") {
    const error = new Error("Cancelled subscriptions cannot be modified.");
    error.statusCode = 409;
    throw error;
  }

  const previousQuantity = existing.includedQuantity;
  const subscription = await Subscription.findOneAndUpdate(
    { _id: subscriptionId, tenantId },
    { $set: { includedQuantity: qty } },
    { new: true, runValidators: true }
  );
  return { subscription, previousQuantity };
}

router.get("/", async (req, res) => {
  const { Subscription } = req.models;
  let filter;
  try {
    filter = buildSubscriptionFilter({
      tenantId: req.user.tenantId,
      status: req.query.status,
    });
  } catch (error) {
    return res.status(error.statusCode || 400).json({ message: error.message });
  }
  const subscriptions = await Subscription.find(filter)
    .sort({ createdAt: -1 });
  return res.json({ subscriptions });
});

router.post("/", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { Customer, Plan, Subscription, AuditEvent } = req.models;
  const { customerId, planId } = req.body;
  const includedQuantity = Number(req.body.includedQuantity ?? 1);
  const startPeriod = String(req.body.startPeriod || currentPeriod()).trim();

  if (!mongoose.isValidObjectId(customerId) || !mongoose.isValidObjectId(planId)) {
    return res.status(400).json({ message: "Choose a valid customer and plan." });
  }
  if (!VALID_PERIOD_RE.test(startPeriod)) {
    return res.status(400).json({ message: "Choose a valid start month in YYYY-MM format." });
  }
  if (!Number.isSafeInteger(includedQuantity) || includedQuantity < 1 || includedQuantity > 100_000_000) {
    return res.status(400).json({ message: "Included quantity must be a whole number greater than zero." });
  }

  const tenantId = req.user.tenantId;
  const [customer, plan] = await Promise.all([
    Customer.findOne({ _id: customerId, tenantId }),
    Plan.findOne({ _id: planId, tenantId, active: true }),
  ]);
  if (!customer) {
    return res.status(404).json({ message: "Customer was not found in this workspace." });
  }
  if (!plan) {
    return res.status(404).json({ message: "Plan was not found in this workspace." });
  }

  const subscription = await Subscription.create({
    tenantId,
    customerId,
    planId,
    customerNameSnapshot: customer.name,
    planNameSnapshot: plan.name,
    unitLabelSnapshot: plan.unitLabel,
    unitPricePaiseSnapshot: plan.unitPricePaise,
    includedQuantity,
    billingCycle: "monthly",
    status: "active",
    startPeriod,
  });

  await recordAuditEvent({
    AuditEvent,
    req,
    action: "SUBSCRIPTION_CREATED",
    resource: "subscriptions",
    resourceId: subscription._id,
    payload: { customerId, planId, includedQuantity, startPeriod },
  });
  publishWorkspaceUpdate(tenantId, { resource: "subscriptions", action: "created" });
  return res.status(201).json({ subscription });
});

router.patch("/:subscriptionId/status", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { Subscription, AuditEvent } = req.models;
  const { subscriptionId } = req.params;
  const status = String(req.body.status || "").trim();

  if (!mongoose.isValidObjectId(subscriptionId)) {
    return res.status(404).json({ message: "Subscription was not found in this workspace." });
  }
  if (!VALID_STATUSES.has(status)) {
    return res.status(400).json({ message: "Choose active, paused, or cancelled." });
  }

  const subscription = await Subscription.findOneAndUpdate(
    { _id: subscriptionId, tenantId: req.user.tenantId },
    { $set: { status } },
    { new: true, runValidators: true }
  );
  if (!subscription) {
    return res.status(404).json({ message: "Subscription was not found in this workspace." });
  }

  await recordAuditEvent({
    AuditEvent,
    req,
    action: "SUBSCRIPTION_STATUS_UPDATED",
    resource: "subscriptions",
    resourceId: subscription._id,
    payload: { status },
  });
  publishWorkspaceUpdate(req.tenantId, { resource: "subscriptions", action: "updated" });
  return res.json({ subscription });
});

router.patch("/:subscriptionId", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { Subscription, AuditEvent } = req.models;
  try {
    const { subscription, previousQuantity } = await updateSubscriptionQuantity({
      Subscription,
      tenantId: req.user.tenantId,
      subscriptionId: req.params.subscriptionId,
      includedQuantity: req.body.includedQuantity,
    });
    await recordAuditEvent({
      AuditEvent,
      req,
      action: "SUBSCRIPTION_UPDATED",
      resource: "subscriptions",
      resourceId: subscription._id,
      payload: { previousQuantity, includedQuantity: subscription.includedQuantity },
    });
    publishWorkspaceUpdate(req.tenantId, { resource: "subscriptions", action: "updated" });
    return res.json({ subscription });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    throw error;
  }
});

router.post("/run-cycle", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { AuditEvent } = req.models;
  const period = String(req.body.period || currentPeriod()).trim();
  const tenantId = req.user.tenantId;
  try {
    const summary = await runRecurringSubscriptionCycle({
      models: req.models,
      tenantId,
      period,
    });
    if (summary.billedCount > 0) {
      await recordAuditEvent({
        AuditEvent,
        req,
        action: "SUBSCRIPTION_CYCLE_RUN",
        resource: "subscriptions",
        payload: { period, billedCount: summary.billedCount, skippedCount: summary.skippedCount },
      });
      publishWorkspaceUpdate(tenantId, { resource: "usage", action: "recurring-cycle" });
    }
    return res.json(summary);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    throw error;
  }
});

export default router;
