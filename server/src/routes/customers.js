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

export function normalizeEncryptedEnvelope(envelope) {
  if (!envelope || typeof envelope !== "object") return null;
  const ciphertextBase64 = String(envelope.ciphertextBase64 || "").trim();
  const ivBase64 = String(envelope.ivBase64 || "").trim();
  const blindIndex = String(envelope.blindIndex || "").trim();
  if (!ciphertextBase64 || !ivBase64) return "invalid";
  return {
    version: Number(envelope.version) || 1,
    ciphertextBase64,
    ivBase64,
    blindIndex,
  };
}

export function buildCustomerPayload(body = {}) {
  const envelope = normalizeEncryptedEnvelope(body.encryptedEnvelope);
  if (envelope === "invalid") {
    const error = new Error("Encrypted customer envelope is malformed.");
    error.statusCode = 400;
    throw error;
  }

  const name = envelope
    ? String(body.name || "Encrypted Customer").trim() || "Encrypted Customer"
    : String(body.name || "").trim();
  const email = envelope ? "" : String(body.email || "").trim().toLowerCase();

  if (!name || name.length > 120) {
    const error = new Error("Enter a customer name within 120 characters.");
    error.statusCode = 400;
    throw error;
  }
  if (email && (email.length > 254 || !/^\S+@\S+\.\S+$/.test(email))) {
    const error = new Error("Enter a valid email or leave the field blank.");
    error.statusCode = 400;
    throw error;
  }

  return { name, email, encryptedEnvelope: envelope };
}

/**
 * Build a tenant-scoped customer query filter with optional exact-match HMAC blind-index lookup.
 */
export function buildCustomerFilter({ tenantId, blindIndex } = {}) {
  const filter = { tenantId };
  const cleanBlindIndex = blindIndex === undefined || blindIndex === null ? "" : String(blindIndex).trim();
  if (cleanBlindIndex) {
    if (!/^[0-9a-f]{64}$/i.test(cleanBlindIndex)) {
      const error = new Error("Provide a valid 64-character hex blind index.");
      error.statusCode = 400;
      throw error;
    }
    filter["encryptedEnvelope.blindIndex"] = cleanBlindIndex.toLowerCase();
  }
  return filter;
}

router.get("/", async (req, res) => {
  const { Customer } = req.models;
  let filter;
  try {
    filter = buildCustomerFilter({
      tenantId: req.user.tenantId,
      blindIndex: req.query.blindIndex,
    });
  } catch (error) {
    return res.status(error.statusCode || 400).json({ message: error.message });
  }

  const customers = await Customer.find(filter)
    .sort({ name: 1 })
    .select("name email encryptedEnvelope createdAt");
  return res.json({ customers });
});

router.post("/", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { Customer, AuditEvent } = req.models;
  let fields;
  try {
    fields = buildCustomerPayload(req.body);
  } catch (error) {
    return res.status(error.statusCode || 400).json({ message: error.message });
  }

  const customer = await Customer.create({
    tenantId: req.user.tenantId,
    ...fields,
  });

  await recordAuditEvent({
    AuditEvent,
    req,
    action: fields.encryptedEnvelope ? "CUSTOMER_CREATED_ZK" : "CUSTOMER_CREATED",
    resource: "customers",
    resourceId: customer._id,
    payload: fields.encryptedEnvelope
      ? { encrypted: true, blindIndex: fields.encryptedEnvelope.blindIndex }
      : { name: fields.name, email: fields.email },
  });
  publishWorkspaceUpdate(req.tenantId, { resource: "customers", action: "created" });
  return res.status(201).json({ customer });
});

router.patch("/:customerId", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { Customer, AuditEvent } = req.models;
  const { customerId } = req.params;
  if (!mongoose.isValidObjectId(customerId)) {
    return res.status(404).json({ message: "Customer was not found in this workspace." });
  }

  let fields;
  try {
    fields = buildCustomerPayload(req.body);
  } catch (error) {
    return res.status(error.statusCode || 400).json({ message: error.message });
  }

  const customer = await Customer.findOneAndUpdate(
    { _id: customerId, tenantId: req.user.tenantId },
    { $set: fields },
    { new: true, runValidators: true }
  ).select("name email encryptedEnvelope createdAt");
  if (!customer) {
    return res.status(404).json({ message: "Customer was not found in this workspace." });
  }

  await recordAuditEvent({
    AuditEvent,
    req,
    action: fields.encryptedEnvelope ? "CUSTOMER_UPDATED_ZK" : "CUSTOMER_UPDATED",
    resource: "customers",
    resourceId: customer._id,
    payload: fields.encryptedEnvelope
      ? { encrypted: true, blindIndex: fields.encryptedEnvelope.blindIndex }
      : { name: fields.name, email: fields.email },
  });
  publishWorkspaceUpdate(req.tenantId, { resource: "customers", action: "updated" });
  return res.json({ customer });
});

router.delete("/:customerId", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { Customer, UsageRecord, Invoice, AuditEvent } = req.models;
  const customerId = req.params.customerId;
  if (!mongoose.isValidObjectId(customerId)) {
    return res.status(404).json({ message: "Customer was not found in this workspace." });
  }

  const hasBillingHistory = await UsageRecord.exists({
    tenantId: req.user.tenantId,
    customerId,
  });
  const hasInvoices = await Invoice.exists({
    tenantId: req.user.tenantId,
    customerId,
  });
  if (hasBillingHistory || hasInvoices) {
    return res.status(409).json({ message: "Customers with billing history cannot be removed." });
  }

  const customer = await Customer.findOneAndDelete({
    _id: req.params.customerId,
    tenantId: req.user.tenantId,
  });
  if (!customer) {
    return res.status(404).json({ message: "Customer was not found in this workspace." });
  }

  await recordAuditEvent({
    AuditEvent,
    req,
    action: "CUSTOMER_REMOVED",
    resource: "customers",
    resourceId: customerId,
    payload: { customerId },
  });
  publishWorkspaceUpdate(req.tenantId, { resource: "customers", action: "removed" });
  return res.json({ message: "Customer removed." });
});

export default router;
