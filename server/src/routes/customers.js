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

router.get("/", async (req, res) => {
  const { Customer } = req.models;
  const customers = await Customer.find({ tenantId: req.user.tenantId })
    .sort({ name: 1 })
    .select("name email encryptedEnvelope createdAt");
  return res.json({ customers });
});

router.post("/", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { Customer, AuditEvent } = req.models;
  const envelope = normalizeEncryptedEnvelope(req.body.encryptedEnvelope);
  if (envelope === "invalid") {
    return res.status(400).json({ message: "Encrypted customer envelope is malformed." });
  }

  const name = envelope
    ? String(req.body.name || "Encrypted Customer").trim() || "Encrypted Customer"
    : String(req.body.name || "").trim();
  const email = envelope ? "" : String(req.body.email || "").trim().toLowerCase();

  if (!name) {
    return res.status(400).json({ message: "Enter a customer name." });
  }
  if (email && !/^\S+@\S+\.\S+$/.test(email)) {
    return res.status(400).json({ message: "Enter a valid email or leave the field blank." });
  }

  const customer = await Customer.create({
    tenantId: req.user.tenantId,
    name,
    email,
    encryptedEnvelope: envelope,
  });

  await recordAuditEvent({
    AuditEvent,
    req,
    action: envelope ? "CUSTOMER_CREATED_ZK" : "CUSTOMER_CREATED",
    resource: "customers",
    resourceId: customer._id,
    payload: envelope ? { encrypted: true, blindIndex: envelope.blindIndex } : { name, email },
  });
  publishWorkspaceUpdate(req.tenantId, { resource: "customers", action: "created" });
  return res.status(201).json({ customer });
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
