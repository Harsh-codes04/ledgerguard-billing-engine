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

const VALID_SOURCES = new Set(["cloudify-storage", "cloudify-api-gateway", "manual"]);
const MAX_USAGE_QUANTITY = 100_000_000;
const MAX_BATCH_EVENTS = 50;

function validPeriod(period) {
  return typeof period === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
}

function validEventId(eventId) {
  return typeof eventId === "string" && /^[A-Za-z0-9._:-]{8,128}$/.test(eventId);
}

export async function ingestUsageEvent({ models, tenantId, body }) {
  const { Customer, Plan, UsageEvent, UsageRecord, Invoice } = models;
  const eventId = String(body.eventId || "").trim();
  const source = String(body.source || "cloudify-api-gateway").trim();
  const { customerId, planId, period } = body;
  const quantity = Number(body.quantity);
  const simulated = Boolean(body.simulated);

  if (!validEventId(eventId)) {
    const error = new Error("Provide an 8–128 character eventId using letters, digits, ., _, :, or -.");
    error.statusCode = 400;
    throw error;
  }
  if (!VALID_SOURCES.has(source)) {
    const error = new Error("Choose a supported metering source.");
    error.statusCode = 400;
    throw error;
  }
  if (!mongoose.isValidObjectId(customerId) || !mongoose.isValidObjectId(planId)) {
    const error = new Error("Choose a valid customer and plan.");
    error.statusCode = 400;
    throw error;
  }
  if (!validPeriod(period)) {
    const error = new Error("Choose a billing month in YYYY-MM format.");
    error.statusCode = 400;
    throw error;
  }
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_USAGE_QUANTITY) {
    const error = new Error("Quantity must be a whole number greater than zero.");
    error.statusCode = 400;
    throw error;
  }

  const [customer, plan] = await Promise.all([
    Customer.findOne({ _id: customerId, tenantId }),
    Plan.findOne({ _id: planId, tenantId, active: true }),
  ]);
  if (!customer) {
    const error = new Error("Customer was not found in this workspace.");
    error.statusCode = 404;
    throw error;
  }
  if (!plan) {
    const error = new Error("Plan was not found in this workspace.");
    error.statusCode = 404;
    throw error;
  }

  const existingEvent = await UsageEvent.findOne({ tenantId, eventId });
  if (existingEvent) {
    const matchesPayload =
      String(existingEvent.customerId) === String(customerId) &&
      String(existingEvent.planId) === String(planId) &&
      existingEvent.period === period &&
      existingEvent.quantity === quantity;
    if (!matchesPayload) {
      const error = new Error("This eventId was already used for a different usage payload.");
      error.statusCode = 409;
      throw error;
    }
    const usageRecord = await UsageRecord.findOne({ tenantId, customerId, planId, period });
    return { replayed: true, usageEvent: existingEvent, usageRecord };
  }

  const invoiceExists = await Invoice.exists({ tenantId, customerId, period });
  if (invoiceExists) {
    const error = new Error("This billing period is locked because an invoice has already been generated.");
    error.statusCode = 409;
    throw error;
  }

  const existingRecord = await UsageRecord.findOne({ tenantId, customerId, planId, period });
  if (existingRecord && existingRecord.quantity + quantity > MAX_USAGE_QUANTITY) {
    const error = new Error("Accumulated usage quantity exceeds the maximum allowed per billing period.");
    error.statusCode = 400;
    throw error;
  }

  let usageEvent;
  try {
    usageEvent = await UsageEvent.create({
      tenantId,
      eventId,
      source,
      customerId,
      planId,
      customerNameSnapshot: customer.name,
      planNameSnapshot: plan.name,
      unitLabelSnapshot: plan.unitLabel,
      unitPricePaiseSnapshot: plan.unitPricePaise,
      period,
      quantity,
      simulated,
    });
  } catch (error) {
    if (error?.code === 11000) {
      const concurrentEvent = await UsageEvent.findOne({ tenantId, eventId });
      if (concurrentEvent) {
        const matchesPayload =
          String(concurrentEvent.customerId) === String(customerId) &&
          String(concurrentEvent.planId) === String(planId) &&
          concurrentEvent.period === period &&
          concurrentEvent.quantity === quantity;
        if (!matchesPayload) {
          const conflict = new Error("This eventId was already used for a different usage payload.");
          conflict.statusCode = 409;
          throw conflict;
        }
        const usageRecord = await UsageRecord.findOne({ tenantId, customerId, planId, period });
        return { replayed: true, usageEvent: concurrentEvent, usageRecord };
      }
    }
    throw error;
  }

  try {
    const usageRecord = await UsageRecord.findOneAndUpdate(
      { tenantId, customerId, planId, period },
      {
        $inc: { quantity },
        $setOnInsert: {
          tenantId,
          customerId,
          planId,
          customerNameSnapshot: customer.name,
          planNameSnapshot: plan.name,
          unitLabelSnapshot: plan.unitLabel,
          unitPricePaiseSnapshot: plan.unitPricePaise,
          period,
        },
      },
      { new: true, upsert: true, runValidators: true }
    );
    return { replayed: false, usageEvent, usageRecord };
  } catch (error) {
    await UsageEvent.deleteOne({ _id: usageEvent._id, tenantId }).catch(() => {});
    throw error;
  }
}

/**
 * Build a tenant-scoped query filter for metered usage events with optional period and source filters.
 */
export function buildUsageEventFilter({ tenantId, period, source }) {
  const filter = { tenantId };
  if (period) {
    if (!validPeriod(period)) {
      const error = new Error("Choose a billing month in YYYY-MM format.");
      error.statusCode = 400;
      throw error;
    }
    filter.period = period;
  }
  if (source && source !== "all") {
    const cleanSource = String(source).trim();
    if (!VALID_SOURCES.has(cleanSource)) {
      const error = new Error("Choose a supported metering source.");
      error.statusCode = 400;
      throw error;
    }
    filter.source = cleanSource;
  }
  return filter;
}

/**
 * Ingest a batch of idempotent usage events (up to 50) and report per-event outcomes.
 */
export async function ingestUsageBatch({ models, tenantId, events }) {
  if (!Array.isArray(events) || events.length === 0 || events.length > MAX_BATCH_EVENTS) {
    const error = new Error(`Provide between 1 and ${MAX_BATCH_EVENTS} usage events per batch.`);
    error.statusCode = 400;
    throw error;
  }

  let ingestedCount = 0;
  let replayedCount = 0;
  let rejectedCount = 0;
  const results = [];
  const latestRecords = new Map();
  const ingestedEvents = [];

  for (const item of events) {
    const body = item && typeof item === "object" ? item : {};
    const eventId = String(body.eventId || "").trim();
    try {
      const outcome = await ingestUsageEvent({ models, tenantId, body });
      if (outcome.usageRecord?._id) {
        latestRecords.set(String(outcome.usageRecord._id), outcome.usageRecord);
      }
      if (outcome.replayed) {
        replayedCount += 1;
        results.push({ eventId, status: "replayed", quantity: outcome.usageEvent?.quantity ?? body.quantity });
      } else {
        ingestedCount += 1;
        if (outcome.usageEvent) ingestedEvents.push(outcome.usageEvent);
        results.push({ eventId, status: "ingested", quantity: outcome.usageEvent?.quantity ?? body.quantity });
      }
    } catch (error) {
      if (error?.statusCode) {
        rejectedCount += 1;
        results.push({ eventId, status: "rejected", statusCode: error.statusCode, message: error.message });
      } else {
        throw error;
      }
    }
  }

  return {
    totalReceived: events.length,
    ingestedCount,
    replayedCount,
    rejectedCount,
    results,
    usageRecords: [...latestRecords.values()],
    usageEvents: ingestedEvents,
  };
}

router.get("/", async (req, res) => {
  const { UsageRecord } = req.models;
  const filter = { tenantId: req.user.tenantId };
  if (req.query.period) {
    if (!validPeriod(req.query.period)) {
      return res.status(400).json({ message: "Choose a billing month in YYYY-MM format." });
    }
    filter.period = req.query.period;
  }

  const usageRecords = await UsageRecord.find(filter).sort({ period: -1, createdAt: -1 });
  return res.json({ usageRecords });
});

router.get("/events", async (req, res) => {
  const { UsageEvent } = req.models;
  let filter;
  try {
    filter = buildUsageEventFilter({
      tenantId: req.user.tenantId,
      period: req.query.period,
      source: req.query.source,
    });
  } catch (error) {
    return res.status(error.statusCode || 400).json({ message: error.message });
  }

  const usageEvents = await UsageEvent.find(filter)
    .sort({ receivedAt: -1, _id: -1 })
    .limit(50);
  return res.json({ usageEvents });
});

router.post("/ingest", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { AuditEvent } = req.models;
  const tenantId = req.user.tenantId;
  try {
    const result = await ingestUsageEvent({ models: req.models, tenantId, body: req.body });
    if (!result.replayed) {
      await recordAuditEvent({
        AuditEvent,
        req,
        action: "USAGE_INGESTED",
        resource: "usage",
        resourceId: result.usageEvent?._id,
        payload: {
          eventId: result.usageEvent?.eventId,
          source: result.usageEvent?.source,
          period: result.usageEvent?.period,
          quantity: result.usageEvent?.quantity,
        },
      });
      publishWorkspaceUpdate(tenantId, { resource: "usage", action: "ingested" });
    }
    return res.status(result.replayed ? 200 : 201).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    throw error;
  }
});

router.post("/ingest-batch", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { AuditEvent } = req.models;
  const tenantId = req.user.tenantId;
  try {
    const result = await ingestUsageBatch({
      models: req.models,
      tenantId,
      events: req.body?.events,
    });
    if (result.ingestedCount > 0) {
      await recordAuditEvent({
        AuditEvent,
        req,
        action: "USAGE_BATCH_INGESTED",
        resource: "usage",
        payload: {
          totalReceived: result.totalReceived,
          ingestedCount: result.ingestedCount,
          replayedCount: result.replayedCount,
          rejectedCount: result.rejectedCount,
        },
      });
      publishWorkspaceUpdate(tenantId, { resource: "usage", action: "batch-ingested" });
    }
    return res.status(result.ingestedCount > 0 ? 201 : 200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    throw error;
  }
});

router.post("/", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { Customer, Plan, UsageRecord, Invoice, AuditEvent } = req.models;
  const { customerId, planId, period } = req.body;
  const quantity = Number(req.body.quantity);

  if (!mongoose.isValidObjectId(customerId) || !mongoose.isValidObjectId(planId)) {
    return res.status(400).json({ message: "Choose a valid customer and plan." });
  }
  if (!validPeriod(period)) {
    return res.status(400).json({ message: "Choose a billing month in YYYY-MM format." });
  }
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_USAGE_QUANTITY) {
    return res.status(400).json({ message: "Quantity must be a whole number greater than zero." });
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

  const invoiceExists = await Invoice.exists({ tenantId, customerId, period });
  if (invoiceExists) {
    return res.status(409).json({ message: "This billing period is locked because an invoice has already been generated." });
  }

  const usageRecord = await UsageRecord.create({
    tenantId,
    customerId,
    planId,
    customerNameSnapshot: customer.name,
    planNameSnapshot: plan.name,
    unitLabelSnapshot: plan.unitLabel,
    unitPricePaiseSnapshot: plan.unitPricePaise,
    period,
    quantity,
  });
  await recordAuditEvent({
    AuditEvent,
    req,
    action: "USAGE_RECORDED",
    resource: "usage",
    resourceId: usageRecord._id,
    payload: { customerId, planId, period, quantity },
  });
  publishWorkspaceUpdate(tenantId, { resource: "usage", action: "recorded" });
  return res.status(201).json({ usageRecord });
});

router.delete("/:usageId", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { UsageRecord, Invoice, AuditEvent } = req.models;
  if (!mongoose.isValidObjectId(req.params.usageId)) {
    return res.status(404).json({ message: "Usage record was not found in this workspace." });
  }

  const record = await UsageRecord.findOne({ _id: req.params.usageId, tenantId: req.user.tenantId });
  if (!record) {
    return res.status(404).json({ message: "Usage record was not found in this workspace." });
  }

  const invoiceExists = await Invoice.exists({
    tenantId: req.user.tenantId,
    customerId: record.customerId,
    period: record.period,
  });
  if (invoiceExists) {
    return res.status(409).json({ message: "Usage cannot be changed after an invoice is generated." });
  }

  await record.deleteOne();
  await recordAuditEvent({
    AuditEvent,
    req,
    action: "USAGE_REMOVED",
    resource: "usage",
    resourceId: req.params.usageId,
    payload: { usageId: req.params.usageId, period: record.period },
  });
  publishWorkspaceUpdate(req.tenantId, { resource: "usage", action: "removed" });
  return res.json({ message: "Usage record removed." });
});

export default router;
