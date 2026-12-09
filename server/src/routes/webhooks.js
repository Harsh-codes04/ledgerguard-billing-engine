import { Router } from "express";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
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

export const ALLOWED_WEBHOOK_EVENTS = new Set([
  "usage.ingested",
  "invoice.created",
  "invoice.sent",
  "payment.recorded",
  "subscription.billed",
]);

const DEFAULT_WEBHOOK_EVENTS = ["invoice.created", "invoice.sent", "payment.recorded", "usage.ingested"];
const ENDPOINT_PUBLIC_FIELDS = "name targetUrl events signingSecretPreview active lastDelivery createdAt";

function createHttpError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function isValidHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function validateWebhookEndpointInput({ name, targetUrl, events } = {}) {
  const cleanName = String(name || "").trim();
  const cleanUrl = String(targetUrl || "").trim();
  if (!cleanName || cleanName.length > 100) {
    throw createHttpError("Enter a webhook endpoint name.", 400);
  }
  if (!isValidHttpUrl(cleanUrl)) {
    throw createHttpError("Enter a valid HTTP or HTTPS endpoint URL.", 400);
  }

  let selectedEvents;
  if (Array.isArray(events) && events.length > 0) {
    selectedEvents = [...new Set(events.map((item) => String(item).trim()).filter((item) => ALLOWED_WEBHOOK_EVENTS.has(item)))];
    if (!selectedEvents.length) {
      throw createHttpError("Select at least one supported webhook event.", 400);
    }
  } else {
    selectedEvents = [...DEFAULT_WEBHOOK_EVENTS];
  }

  return { name: cleanName, targetUrl: cleanUrl, events: selectedEvents };
}

/**
 * Generate a fresh webhook signing secret along with its SHA-256 hash and masked preview.
 */
export function generateWebhookSigningSecret() {
  const rawSecret = `whsec_${randomBytes(16).toString("hex")}`;
  const signingSecretHash = createHash("sha256").update(rawSecret).digest("hex");
  const signingSecretPreview = `${rawSecret.slice(0, 10)}…${rawSecret.slice(-4)}`;
  return { rawSecret, signingSecretHash, signingSecretPreview };
}

/**
 * Rotate a tenant-scoped webhook endpoint's signing secret, invalidating prior secret hashes.
 */
export async function rotateWebhookSecret({ WebhookEndpoint, tenantId, webhookId }) {
  if (!mongoose.isValidObjectId(webhookId)) {
    throw createHttpError("Webhook endpoint was not found in this workspace.", 404);
  }

  const { rawSecret, signingSecretHash, signingSecretPreview } = generateWebhookSigningSecret();
  const endpoint = await WebhookEndpoint.findOneAndUpdate(
    { _id: webhookId, tenantId },
    { $set: { signingSecretHash, signingSecretPreview } },
    { new: true, runValidators: true }
  ).select(ENDPOINT_PUBLIC_FIELDS);

  if (!endpoint) {
    throw createHttpError("Webhook endpoint was not found in this workspace.", 404);
  }

  return { endpoint, signingSecret: rawSecret };
}

export async function toggleWebhookActive({ WebhookEndpoint, tenantId, webhookId, active }) {
  if (!mongoose.isValidObjectId(webhookId)) {
    throw createHttpError("Webhook endpoint was not found in this workspace.", 404);
  }
  if (typeof active !== "boolean") {
    throw createHttpError("Specify active as true or false.", 400);
  }

  const endpoint = await WebhookEndpoint.findOneAndUpdate(
    { _id: webhookId, tenantId },
    { $set: { active } },
    { new: true, runValidators: true }
  ).select(ENDPOINT_PUBLIC_FIELDS);

  if (!endpoint) {
    throw createHttpError("Webhook endpoint was not found in this workspace.", 404);
  }
  return endpoint;
}

export function buildSimulatedWebhookDelivery({
  endpoint,
  tenantId,
  eventType,
  now = Date.now(),
  deliveryId = `del_sim_${randomBytes(6).toString("hex")}`,
}) {
  if (!endpoint) {
    throw createHttpError("Webhook endpoint was not found in this workspace.", 404);
  }
  if (endpoint.active === false) {
    throw createHttpError("Paused webhook endpoints cannot simulate deliveries. Resume the endpoint first.", 409);
  }

  const requestedEvent = eventType === undefined || eventType === null ? "" : String(eventType).trim();
  if (requestedEvent && !ALLOWED_WEBHOOK_EVENTS.has(requestedEvent)) {
    throw createHttpError("Select a supported webhook event type.", 400);
  }
  const resolvedEvent = requestedEvent || endpoint.events?.[0] || "invoice.created";
  const timestamp = Math.floor(now / 1000);
  const payload = {
    id: deliveryId,
    type: resolvedEvent,
    simulated: true,
    workspaceId: String(tenantId),
    createdAt: new Date(now).toISOString(),
    data: { note: "Simulated webhook event payload (no outbound network call made)." },
  };
  const signature = createHmac("sha256", endpoint.signingSecretHash)
    .update(`${timestamp}.${JSON.stringify(payload)}`)
    .digest("hex");
  const signatureHeader = `t=${timestamp},v1=${signature}`;

  return { deliveryId, eventType: resolvedEvent, timestamp, payload, signatureHeader };
}

export function verifyWebhookSignatureHeader({
  payload,
  signatureHeader,
  signingSecretHash,
  now = Date.now(),
  toleranceSeconds = 300,
}) {
  if (typeof signatureHeader !== "string" || !signatureHeader.trim()) {
    return { ok: false, reason: "Missing X-LedgerGuard-Signature header." };
  }
  if (typeof signingSecretHash !== "string" || !signingSecretHash) {
    return { ok: false, reason: "Missing endpoint signing secret hash." };
  }

  const parts = Object.fromEntries(
    signatureHeader
      .split(",")
      .map((part) => part.trim().split("="))
      .filter((pair) => pair.length === 2 && pair[0] && pair[1])
  );
  const timestamp = Number(parts.t);
  const providedSig = parts.v1 || "";

  if (!Number.isInteger(timestamp) || timestamp <= 0 || !/^[0-9a-f]{64}$/i.test(providedSig)) {
    return { ok: false, reason: "Malformed webhook signature header." };
  }

  const nowSeconds = Math.floor(now / 1000);
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
    return { ok: false, reason: "Webhook signature timestamp is outside the replay tolerance window." };
  }

  const serializedPayload = typeof payload === "string" ? payload : JSON.stringify(payload ?? {});
  const expectedSig = createHmac("sha256", signingSecretHash)
    .update(`${timestamp}.${serializedPayload}`)
    .digest("hex");

  const expectedBuf = Buffer.from(expectedSig, "hex");
  const providedBuf = Buffer.from(providedSig, "hex");
  if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
    return { ok: false, reason: "Webhook HMAC-SHA256 signature verification failed." };
  }

  return { ok: true, timestamp };
}

router.get("/", async (req, res) => {
  const { WebhookEndpoint } = req.models;
  const endpoints = await WebhookEndpoint.find({ tenantId: req.user.tenantId })
    .sort({ createdAt: -1 })
    .select(ENDPOINT_PUBLIC_FIELDS);
  return res.json({ endpoints });
});

router.post("/", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { WebhookEndpoint, AuditEvent } = req.models;
  let validated;
  try {
    validated = validateWebhookEndpointInput(req.body);
  } catch (error) {
    return res.status(error.statusCode || 400).json({ message: error.message });
  }

  const { rawSecret, signingSecretHash, signingSecretPreview } = generateWebhookSigningSecret();

  const endpoint = await WebhookEndpoint.create({
    tenantId: req.user.tenantId,
    name: validated.name,
    targetUrl: validated.targetUrl,
    events: validated.events,
    signingSecretHash,
    signingSecretPreview,
    active: true,
  });

  await recordAuditEvent({
    AuditEvent,
    req,
    action: "WEBHOOK_ENDPOINT_CREATED",
    resource: "webhooks",
    resourceId: endpoint._id,
    payload: { name: validated.name, targetUrl: validated.targetUrl, events: validated.events },
  });
  publishWorkspaceUpdate(req.tenantId, { resource: "webhooks", action: "created" });

  return res.status(201).json({
    endpoint: {
      _id: endpoint._id,
      name: endpoint.name,
      targetUrl: endpoint.targetUrl,
      events: endpoint.events,
      signingSecretPreview: endpoint.signingSecretPreview,
      active: endpoint.active,
      lastDelivery: endpoint.lastDelivery,
      createdAt: endpoint.createdAt,
    },
    signingSecret: rawSecret,
  });
});

router.patch("/:webhookId/status", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { WebhookEndpoint, AuditEvent } = req.models;
  const { webhookId } = req.params;
  const active = req.body.active;

  try {
    const endpoint = await toggleWebhookActive({
      WebhookEndpoint,
      tenantId: req.user.tenantId,
      webhookId,
      active,
    });
    await recordAuditEvent({
      AuditEvent,
      req,
      action: active ? "WEBHOOK_ENDPOINT_RESUMED" : "WEBHOOK_ENDPOINT_PAUSED",
      resource: "webhooks",
      resourceId: endpoint._id,
      payload: { name: endpoint.name, active },
    });
    publishWorkspaceUpdate(req.tenantId, { resource: "webhooks", action: "updated" });
    return res.json({ endpoint });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    throw error;
  }
});

router.post("/:webhookId/rotate-secret", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { WebhookEndpoint, AuditEvent } = req.models;
  const { webhookId } = req.params;

  try {
    const { endpoint, signingSecret } = await rotateWebhookSecret({
      WebhookEndpoint,
      tenantId: req.user.tenantId,
      webhookId,
    });
    await recordAuditEvent({
      AuditEvent,
      req,
      action: "WEBHOOK_SECRET_ROTATED",
      resource: "webhooks",
      resourceId: endpoint._id,
      payload: { name: endpoint.name, signingSecretPreview: endpoint.signingSecretPreview },
    });
    publishWorkspaceUpdate(req.tenantId, { resource: "webhooks", action: "rotated" });
    return res.json({ endpoint, signingSecret });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    throw error;
  }
});

router.post("/:webhookId/test", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { WebhookEndpoint, AuditEvent } = req.models;
  const { webhookId } = req.params;
  if (!mongoose.isValidObjectId(webhookId)) {
    return res.status(404).json({ message: "Webhook endpoint was not found in this workspace." });
  }

  const endpoint = await WebhookEndpoint.findOne({ _id: webhookId, tenantId: req.user.tenantId });
  if (!endpoint) {
    return res.status(404).json({ message: "Webhook endpoint was not found in this workspace." });
  }

  let simulatedDelivery;
  try {
    simulatedDelivery = buildSimulatedWebhookDelivery({
      endpoint,
      tenantId: req.tenantId,
      eventType: req.body.eventType,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    throw error;
  }

  const { deliveryId, eventType, payload, signatureHeader } = simulatedDelivery;
  endpoint.lastDelivery = {
    deliveryId,
    eventType,
    signatureHeader,
    simulated: true,
    statusCode: 200,
    deliveredAt: new Date(),
  };
  await endpoint.save();

  await recordAuditEvent({
    AuditEvent,
    req,
    action: "WEBHOOK_TEST_SIMULATED",
    resource: "webhooks",
    resourceId: endpoint._id,
    payload: { deliveryId, eventType, simulated: true },
  });
  publishWorkspaceUpdate(req.tenantId, { resource: "webhooks", action: "tested" });

  return res.json({
    simulated: true,
    note: "Simulated HMAC-signed webhook delivery generated locally; no external endpoint was contacted.",
    endpoint: {
      _id: endpoint._id,
      name: endpoint.name,
      targetUrl: endpoint.targetUrl,
      events: endpoint.events,
      signingSecretPreview: endpoint.signingSecretPreview,
      active: endpoint.active,
      lastDelivery: endpoint.lastDelivery,
      createdAt: endpoint.createdAt,
    },
    delivery: {
      deliveryId,
      eventType,
      targetUrl: endpoint.targetUrl,
      signatureHeader,
      payload,
    },
  });
});

router.post("/:webhookId/verify", async (req, res) => {
  const { WebhookEndpoint } = req.models;
  const { webhookId } = req.params;
  if (!mongoose.isValidObjectId(webhookId)) {
    return res.status(404).json({ message: "Webhook endpoint was not found in this workspace." });
  }

  const endpoint = await WebhookEndpoint.findOne({ _id: webhookId, tenantId: req.user.tenantId })
    .select("signingSecretHash");
  if (!endpoint) {
    return res.status(404).json({ message: "Webhook endpoint was not found in this workspace." });
  }

  const result = verifyWebhookSignatureHeader({
    payload: req.body.payload,
    signatureHeader: req.body.signatureHeader,
    signingSecretHash: endpoint.signingSecretHash,
  });
  return res.status(result.ok ? 200 : 400).json({
    valid: result.ok,
    timestamp: result.timestamp || null,
    reason: result.reason || null,
  });
});

router.delete("/:webhookId", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { WebhookEndpoint, AuditEvent } = req.models;
  const { webhookId } = req.params;
  if (!mongoose.isValidObjectId(webhookId)) {
    return res.status(404).json({ message: "Webhook endpoint was not found in this workspace." });
  }
  const deleted = await WebhookEndpoint.findOneAndDelete({ _id: webhookId, tenantId: req.user.tenantId });
  if (!deleted) {
    return res.status(404).json({ message: "Webhook endpoint was not found in this workspace." });
  }

  await recordAuditEvent({
    AuditEvent,
    req,
    action: "WEBHOOK_ENDPOINT_REMOVED",
    resource: "webhooks",
    resourceId: webhookId,
    payload: { name: deleted.name },
  });
  publishWorkspaceUpdate(req.tenantId, { resource: "webhooks", action: "removed" });
  return res.json({ message: "Webhook endpoint removed." });
});

export default router;
