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

function sanitizeEnvelopeForSummary(envelope) {
  const normalized = normalizeEncryptedEnvelope(envelope);
  return normalized && normalized !== "invalid" ? normalized : null;
}

function isInvoiceOverdueForSummary(invoice, now = new Date()) {
  if (!invoice || invoice.status !== "sent" || !invoice.dueDate) return false;
  const dueTime = new Date(invoice.dueDate).getTime();
  const nowTime = now instanceof Date ? now.getTime() : new Date(now).getTime();
  return !Number.isNaN(dueTime) && !Number.isNaN(nowTime) && dueTime < nowTime;
}

/**
 * Aggregate a tenant-scoped customer's subscriptions, usage records, and invoices into a billing summary.
 */
export function buildCustomerBillingSummary({
  customer,
  subscriptions = [],
  usageRecords = [],
  invoices = [],
  now = new Date(),
}) {
  const customerEnvelope = sanitizeEnvelopeForSummary(customer?.encryptedEnvelope);

  let paidCount = 0;
  let paidPaise = 0;
  let draftCount = 0;
  let draftPaise = 0;
  let sentCount = 0;
  let sentPaise = 0;
  let overdueCount = 0;
  let overduePaise = 0;

  const sortedInvoices = [...(Array.isArray(invoices) ? invoices : [])].sort(
    (left, right) =>
      String(right.period || "").localeCompare(String(left.period || "")) ||
      new Date(right.createdAt || 0).getTime() - new Date(left.createdAt || 0).getTime()
  );

  const recentInvoices = sortedInvoices.slice(0, 12).map((invoice) => {
    const invEnvelope = sanitizeEnvelopeForSummary(invoice.encryptedEnvelope);
    const overdue = isInvoiceOverdueForSummary(invoice, now);
    return {
      _id: String(invoice._id),
      period: invoice.period,
      status: invoice.status,
      isOverdue: overdue,
      totalPaise: Number(invoice.totalPaise) || 0,
      dueDate: invoice.dueDate || null,
      sentAt: invoice.sentAt || null,
      createdAt: invoice.createdAt || null,
      lineItemsCount: Array.isArray(invoice.lineItems) ? invoice.lineItems.length : 0,
      encryptedEnvelope: invEnvelope,
      amountCommitment: invoice.amountCommitment ? String(invoice.amountCommitment).toLowerCase() : "",
    };
  });

  for (const invoice of sortedInvoices) {
    const amount = Number(invoice?.totalPaise) || 0;
    if (invoice?.status === "paid") {
      paidCount += 1;
      paidPaise += amount;
    } else if (invoice?.status === "draft") {
      draftCount += 1;
      draftPaise += amount;
    } else if (invoice?.status === "sent") {
      sentCount += 1;
      sentPaise += amount;
      if (isInvoiceOverdueForSummary(invoice, now)) {
        overdueCount += 1;
        overduePaise += amount;
      }
    }
  }

  let activeSubscriptionsCount = 0;
  let pausedSubscriptionsCount = 0;
  let cancelledSubscriptionsCount = 0;
  let monthlyRecurringCommitmentPaise = 0;

  const mappedSubscriptions = (Array.isArray(subscriptions) ? subscriptions : []).map((sub) => {
    const qty = Number(sub.includedQuantity) || 0;
    const price = Number(sub.unitPricePaiseSnapshot) || 0;
    if (sub.status === "active") {
      activeSubscriptionsCount += 1;
      monthlyRecurringCommitmentPaise += qty * price;
    } else if (sub.status === "paused") {
      pausedSubscriptionsCount += 1;
    } else if (sub.status === "cancelled") {
      cancelledSubscriptionsCount += 1;
    }

    return {
      _id: String(sub._id),
      planId: String(sub.planId),
      planNameSnapshot: sub.planNameSnapshot,
      unitLabelSnapshot: sub.unitLabelSnapshot,
      unitPricePaiseSnapshot: price,
      includedQuantity: qty,
      status: sub.status,
      startPeriod: sub.startPeriod,
      lastBilledPeriod: sub.lastBilledPeriod || null,
    };
  });

  let totalUsageUnits = 0;
  let totalUsagePaise = 0;
  const usageByPeriodMap = new Map();

  for (const record of Array.isArray(usageRecords) ? usageRecords : []) {
    const units = Number(record?.quantity) || 0;
    const billed = units * (Number(record?.unitPricePaiseSnapshot) || 0);
    totalUsageUnits += units;
    totalUsagePaise += billed;

    const periodKey = String(record?.period || "").trim();
    if (!periodKey) continue;
    if (!usageByPeriodMap.has(periodKey)) {
      usageByPeriodMap.set(periodKey, { period: periodKey, units: 0, billedPaise: 0, recordCount: 0 });
    }
    const bucket = usageByPeriodMap.get(periodKey);
    bucket.units += units;
    bucket.billedPaise += billed;
    bucket.recordCount += 1;
  }

  const usageByPeriod = [...usageByPeriodMap.values()]
    .sort((left, right) => right.period.localeCompare(left.period))
    .slice(0, 12);

  const openCount = draftCount + sentCount;
  const openBalancePaise = draftPaise + sentPaise;

  return {
    customer: {
      _id: String(customer._id),
      name: customer.name,
      email: customerEnvelope ? "" : (customer.email || ""),
      encrypted: Boolean(customerEnvelope),
      encryptedEnvelope: customerEnvelope,
      createdAt: customer.createdAt || null,
    },
    metrics: {
      invoiceCount: sortedInvoices.length,
      paidCount,
      paidPaise,
      draftCount,
      draftPaise,
      sentCount,
      sentPaise,
      openCount,
      openBalancePaise,
      overdueCount,
      overduePaise,
      totalBilledPaise: paidPaise + openBalancePaise,
      activeSubscriptionsCount,
      pausedSubscriptionsCount,
      cancelledSubscriptionsCount,
      monthlyRecurringCommitmentPaise,
      totalUsageUnits,
      totalUsagePaise,
      usagePeriodsCount: usageByPeriodMap.size,
    },
    subscriptions: mappedSubscriptions,
    usageByPeriod,
    recentInvoices,
  };
}

/**
 * Load a tenant-scoped customer's billing posture across subscriptions, usage records, and invoices.
 */
export async function getCustomerBillingSummary({ models, tenantId, customerId, now = new Date() }) {
  const { Customer, Subscription, UsageRecord, Invoice } = models;
  if (!mongoose.isValidObjectId(customerId)) {
    const error = new Error("Customer was not found in this workspace.");
    error.statusCode = 404;
    throw error;
  }

  const customer = await Customer.findOne({ _id: customerId, tenantId })
    .select("name email encryptedEnvelope createdAt");
  if (!customer) {
    const error = new Error("Customer was not found in this workspace.");
    error.statusCode = 404;
    throw error;
  }

  const [subscriptions, usageRecords, invoices] = await Promise.all([
    Subscription.find({ tenantId, customerId }).sort({ createdAt: -1 }),
    UsageRecord.find({ tenantId, customerId }).sort({ period: -1, createdAt: -1 }),
    Invoice.find({ tenantId, customerId }).sort({ period: -1, createdAt: -1 }),
  ]);

  return buildCustomerBillingSummary({
    customer,
    subscriptions,
    usageRecords,
    invoices,
    now,
  });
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

router.get("/:customerId/summary", async (req, res) => {
  try {
    const summary = await getCustomerBillingSummary({
      models: req.models,
      tenantId: req.user.tenantId,
      customerId: req.params.customerId,
    });
    return res.json({ summary });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    throw error;
  }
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
