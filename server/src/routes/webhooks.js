import { Router } from "express";
import { createHash, createHmac, randomBytes } from "node:crypto";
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

const ALLOWED_EVENTS = new Set([
  "usage.ingested",
  "invoice.created",
  "invoice.sent",
  "payment.recorded",
  "subscription.billed",
]);

function isValidHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

router.get("/", async (req, res) => {
  const { WebhookEndpoint } = req.models;
  const endpoints = await WebhookEndpoint.find({ tenantId: req.user.tenantId })
    .sort({ createdAt: -1 })
    .select("name targetUrl events signingSecretPreview active lastDelivery createdAt");
  return res.json({ endpoints });
});

router.post("/", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { WebhookEndpoint, AuditEvent } = req.models;
  const name = String(req.body.name || "").trim();
  const targetUrl = String(req.body.targetUrl || "").trim();
  const requestedEvents = Array.isArray(req.body.events) && req.body.events.length
    ? req.body.events.map((item) => String(item).trim()).filter((item) => ALLOWED_EVENTS.has(item))
    : ["invoice.created", "invoice.sent", "payment.recorded", "usage.ingested"];

  if (!name || name.length > 100) {
    return res.status(400).json({ message: "Enter a webhook endpoint name." });
  }
  if (!isValidHttpUrl(targetUrl)) {
    return res.status(400).json({ message: "Enter a valid HTTP or HTTPS endpoint URL." });
  }
  if (!requestedEvents.length) {
    return res.status(400).json({ message: "Select at least one supported webhook event." });
  }

  const rawSecret = `whsec_${randomBytes(16).toString("hex")}`;
  const signingSecretHash = createHash("sha256").update(rawSecret).digest("hex");
  const signingSecretPreview = `${rawSecret.slice(0, 10)}…${rawSecret.slice(-4)}`;

  const endpoint = await WebhookEndpoint.create({
    tenantId: req.user.tenantId,
    name,
    targetUrl,
    events: requestedEvents,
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
    payload: { name, targetUrl, events: requestedEvents },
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

  const eventType = ALLOWED_EVENTS.has(String(req.body.eventType || ""))
    ? String(req.body.eventType)
    : endpoint.events[0] || "invoice.created";
  const deliveryId = `del_sim_${randomBytes(6).toString("hex")}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const payload = {
    id: deliveryId,
    type: eventType,
    simulated: true,
    workspaceId: String(req.tenantId),
    createdAt: new Date().toISOString(),
    data: { note: "Simulated webhook event payload (no outbound network call made)." },
  };
  const signature = createHmac("sha256", endpoint.signingSecretHash)
    .update(`${timestamp}.${JSON.stringify(payload)}`)
    .digest("hex");
  const signatureHeader = `t=${timestamp},v1=${signature}`;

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
    endpoint,
    delivery: {
      deliveryId,
      eventType,
      targetUrl: endpoint.targetUrl,
      signatureHeader,
      payload,
    },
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
