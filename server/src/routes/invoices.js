import { Router } from "express";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import mongoose from "mongoose";
import { acquirePaymentLock, RedisUnavailableError } from "../config/redis.js";
import { authMiddleware } from "../middleware/authMiddleware.js";
import { verifyPayloadSignatureMiddleware } from "../middleware/payloadSignatureMiddleware.js";
import { authorizeRoles } from "../middleware/rbacMiddleware.js";
import { tenantDbMiddleware } from "../middleware/tenantDbMiddleware.js";
import { publishWorkspaceUpdate } from "../realtime/socketServer.js";
import { recordAuditEvent } from "../services/auditService.js";
import { normalizeEncryptedEnvelope } from "./customers.js";

const router = Router();
router.use(authMiddleware);
router.use(verifyPayloadSignatureMiddleware);
router.use(tenantDbMiddleware);

const DEFAULT_NET_DAYS = 15;

function validPeriod(period) {
  return typeof period === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
}

export function defaultDueDate(referenceDate = new Date(), netDays = DEFAULT_NET_DAYS) {
  return new Date(Date.UTC(
    referenceDate.getUTCFullYear(),
    referenceDate.getUTCMonth(),
    referenceDate.getUTCDate() + netDays,
    23,
    59,
    59,
    999
  ));
}

export function parseDueDate(dueDateInput) {
  if (dueDateInput === undefined || dueDateInput === null || dueDateInput === "") {
    return null;
  }
  const text = String(dueDateInput).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const parsed = new Date(`${text}T23:59:59.999Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
      return "invalid";
    }
    return parsed;
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? "invalid" : parsed;
}

export function isInvoiceOverdue(invoice, now = new Date()) {
  if (!invoice || invoice.status !== "sent" || !invoice.dueDate) {
    return false;
  }
  const dueTime = new Date(invoice.dueDate).getTime();
  return !Number.isNaN(dueTime) && dueTime < now.getTime();
}

function sanitizeEnvelopeForClient(envelope) {
  if (!envelope?.ciphertextBase64 || !envelope?.ivBase64) {
    return null;
  }
  return {
    version: Number(envelope.version) || 1,
    ciphertextBase64: envelope.ciphertextBase64,
    ivBase64: envelope.ivBase64,
    blindIndex: envelope.blindIndex || "",
  };
}

/**
 * Verify a SHA-256 amount commitment matching the client zkVault computeCommitment format.
 */
export function verifyAmountCommitment(amountInPaise, nonceHex, expectedCommitment) {
  if (!Number.isSafeInteger(amountInPaise) || amountInPaise < 0) return false;
  const cleanNonce = typeof nonceHex === "string" ? nonceHex.trim() : "";
  const cleanExpected = typeof expectedCommitment === "string" ? expectedCommitment.trim() : "";
  if (cleanNonce.length < 32 || cleanNonce.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(cleanNonce)) {
    return false;
  }
  if (!/^[0-9a-f]{64}$/i.test(cleanExpected)) {
    return false;
  }

  const digest = createHash("sha256")
    .update(`${amountInPaise}:${cleanNonce.toLowerCase()}`)
    .digest();
  const expectedBuffer = Buffer.from(cleanExpected.toLowerCase(), "hex");
  return digest.length === expectedBuffer.length && timingSafeEqual(digest, expectedBuffer);
}

export function buildInvoiceStatement({ invoice, customer = null, tenant = null, ledgerEntry = null, now = new Date() }) {
  const isOverdue = isInvoiceOverdue(invoice, now);
  const invoiceEnvelope = sanitizeEnvelopeForClient(invoice.encryptedEnvelope);
  const customerEnvelope = sanitizeEnvelopeForClient(customer?.encryptedEnvelope);
  return {
    invoiceId: String(invoice._id),
    statementNumber: `LG-${invoice.period.replace("-", "")}-${String(invoice._id).slice(-6).toUpperCase()}`,
    workspaceName: tenant?.name || "Workspace",
    workspaceTier: tenant?.planTier || "STARTER",
    period: invoice.period,
    status: invoice.status,
    isOverdue,
    createdAt: invoice.createdAt || null,
    sentAt: invoice.sentAt || null,
    dueDate: invoice.dueDate || null,
    customer: {
      id: String(invoice.customerId),
      name: invoice.customerNameSnapshot,
      email: customer?.encryptedEnvelope?.ciphertextBase64 ? "" : (customer?.email || ""),
      encrypted: Boolean(invoiceEnvelope || customer?.encryptedEnvelope?.ciphertextBase64),
      encryptedEnvelope: customerEnvelope,
    },
    lineItems: invoice.lineItems || [],
    totalPaise: invoice.totalPaise,
    amountCommitment: invoice.amountCommitment ? String(invoice.amountCommitment).toLowerCase() : "",
    encryptedEnvelope: invoiceEnvelope,
    paymentReceipt: ledgerEntry
      ? {
          ledgerEntryId: String(ledgerEntry._id),
          eventType: ledgerEntry.eventType,
          amountPaise: ledgerEntry.amountPaise,
          recordedAt: ledgerEntry.recordedAt,
        }
      : null,
  };
}

router.get("/", async (req, res) => {
  const { Invoice } = req.models;
  const invoices = await Invoice.find({ tenantId: req.user.tenantId })
    .sort({ createdAt: -1 })
    .select("customerId customerNameSnapshot period lineItems totalPaise status sentAt dueDate encryptedEnvelope amountCommitment createdAt");
  return res.json({ invoices });
});

router.get("/:invoiceId/statement", async (req, res) => {
  const { Invoice, Customer, LedgerEntry } = req.models;
  const { invoiceId } = req.params;
  if (!mongoose.isValidObjectId(invoiceId)) {
    return res.status(404).json({ message: "Invoice was not found in this workspace." });
  }

  const tenantId = req.user.tenantId;
  const invoice = await Invoice.findOne({ _id: invoiceId, tenantId });
  if (!invoice) {
    return res.status(404).json({ message: "Invoice was not found in this workspace." });
  }

  const [customer, ledgerEntry] = await Promise.all([
    Customer.findOne({ _id: invoice.customerId, tenantId }).select("name email encryptedEnvelope"),
    LedgerEntry.findOne({ tenantId, invoiceId: invoice._id, eventType: "PAYMENT_RECEIVED" })
      .select("_id eventType amountPaise recordedAt"),
  ]);

  return res.json({
    statement: buildInvoiceStatement({
      invoice,
      customer,
      tenant: req.tenant,
      ledgerEntry,
    }),
  });
});

/**
 * Compute itemized invoice lines and safe-integer total from period usage records.
 */
export function buildInvoiceLineItems(usageRecords = []) {
  const lineItems = usageRecords.map((record) => {
    const lineTotalPaise = record.quantity * record.unitPricePaiseSnapshot;
    return {
      planId: record.planId,
      description: record.planNameSnapshot,
      quantity: record.quantity,
      unitLabel: record.unitLabelSnapshot,
      unitPricePaise: record.unitPricePaiseSnapshot,
      lineTotalPaise,
    };
  });
  const totalPaise = lineItems.reduce((sum, line) => sum + line.lineTotalPaise, 0);
  if (lineItems.some((line) => !Number.isSafeInteger(line.lineTotalPaise)) || !Number.isSafeInteger(totalPaise)) {
    const error = new Error("The invoice total is too large to calculate safely.");
    error.statusCode = 400;
    throw error;
  }
  return { lineItems, totalPaise };
}

function parseZkInvoiceMetadata({ encryptedEnvelope, amountCommitment } = {}) {
  const envelope = normalizeEncryptedEnvelope(encryptedEnvelope);
  if (envelope === "invalid") {
    const error = new Error("Encrypted invoice envelope is malformed.");
    error.statusCode = 400;
    throw error;
  }
  const cleanCommitment = String(amountCommitment || "").trim().toLowerCase();
  if (cleanCommitment && !/^[0-9a-f]{64}$/i.test(cleanCommitment)) {
    const error = new Error("Amount commitment must be a 64-character SHA-256 hex digest.");
    error.statusCode = 400;
    throw error;
  }
  return { envelope, amountCommitment: cleanCommitment };
}

/**
 * Compile all uninvoiced customer usage records for a tenant and billing period into draft invoices.
 */
export async function generateBatchDraftInvoices({
  models,
  tenantId,
  period,
  dueDateInput,
  zkMetadata = [],
}) {
  const { Customer, UsageRecord, Invoice } = models;
  if (!validPeriod(period)) {
    const error = new Error("Choose a billing month in YYYY-MM format.");
    error.statusCode = 400;
    throw error;
  }

  const parsedDueDate = parseDueDate(dueDateInput);
  if (parsedDueDate === "invalid") {
    const error = new Error("Enter a valid due date.");
    error.statusCode = 400;
    throw error;
  }

  if (zkMetadata !== undefined && zkMetadata !== null && !Array.isArray(zkMetadata)) {
    const error = new Error("zkMetadata must be an array of customer encryption entries.");
    error.statusCode = 400;
    throw error;
  }

  const zkByCustomerId = new Map();
  for (const item of zkMetadata || []) {
    if (!item || typeof item !== "object" || !mongoose.isValidObjectId(item.customerId)) {
      const error = new Error("Choose a valid customer for each zero-knowledge metadata entry.");
      error.statusCode = 400;
      throw error;
    }
    zkByCustomerId.set(String(item.customerId), parseZkInvoiceMetadata(item));
  }

  const usageRecords = await UsageRecord.find({ tenantId, period }).sort({ createdAt: 1 });
  if (!usageRecords.length) {
    return {
      period,
      createdCount: 0,
      skippedCount: 0,
      totalPaise: 0,
      invoices: [],
      skipped: [],
    };
  }

  const recordsByCustomer = new Map();
  for (const record of usageRecords) {
    const key = String(record.customerId);
    if (!recordsByCustomer.has(key)) recordsByCustomer.set(key, []);
    recordsByCustomer.get(key).push(record);
  }

  const customerIds = [...recordsByCustomer.keys()];
  const [existingInvoices, customers] = await Promise.all([
    Invoice.find({ tenantId, period, customerId: { $in: customerIds } }).select("customerId"),
    Customer.find({ _id: { $in: customerIds }, tenantId }).select("_id name"),
  ]);

  const existingCustomerIds = new Set(existingInvoices.map((inv) => String(inv.customerId)));
  const customerById = new Map(customers.map((customer) => [String(customer._id), customer]));
  const effectiveDueDate = parsedDueDate || defaultDueDate();
  const createdInvoices = [];
  const skipped = [];

  for (const [custId, custRecords] of recordsByCustomer.entries()) {
    if (existingCustomerIds.has(custId)) {
      skipped.push({ customerId: custId, reason: "already-invoiced" });
      continue;
    }

    const customer = customerById.get(custId);
    if (!customer) {
      skipped.push({ customerId: custId, reason: "customer-not-found" });
      continue;
    }

    let lineItems;
    let totalPaise;
    try {
      ({ lineItems, totalPaise } = buildInvoiceLineItems(custRecords));
    } catch {
      skipped.push({ customerId: custId, reason: "amount-overflow" });
      continue;
    }

    const zk = zkByCustomerId.get(custId);
    const envelope = zk?.envelope || null;
    const amountCommitment = zk?.amountCommitment || "";

    try {
      const invoice = await Invoice.create({
        tenantId,
        customerId: customer._id,
        customerNameSnapshot: envelope ? "Encrypted Customer" : customer.name,
        period,
        lineItems,
        totalPaise,
        status: "draft",
        dueDate: effectiveDueDate,
        encryptedEnvelope: envelope,
        amountCommitment,
      });
      createdInvoices.push(invoice);
    } catch (error) {
      if (error?.code === 11000) {
        skipped.push({ customerId: custId, reason: "already-invoiced" });
        continue;
      }
      throw error;
    }
  }

  const batchTotalPaise = createdInvoices.reduce((sum, inv) => sum + (Number(inv.totalPaise) || 0), 0);
  return {
    period,
    createdCount: createdInvoices.length,
    skippedCount: skipped.length,
    totalPaise: batchTotalPaise,
    invoices: createdInvoices,
    skipped,
  };
}

/**
 * Issue all draft invoices for a tenant (optionally scoped to a billing period) as sent.
 */
export async function sendBatchDraftInvoices({
  models,
  tenantId,
  period,
  dueDateInput,
  now = new Date(),
}) {
  const { Invoice } = models;
  const cleanPeriod = period === undefined || period === null ? "" : String(period).trim();
  if (cleanPeriod && !validPeriod(cleanPeriod)) {
    const error = new Error("Choose a billing month in YYYY-MM format.");
    error.statusCode = 400;
    throw error;
  }

  const parsedDueDate = parseDueDate(dueDateInput);
  if (parsedDueDate === "invalid") {
    const error = new Error("Enter a valid due date.");
    error.statusCode = 400;
    throw error;
  }

  const filter = { tenantId, status: "draft" };
  if (cleanPeriod) filter.period = cleanPeriod;

  const drafts = await Invoice.find(filter).sort({ createdAt: 1 });
  if (!drafts.length) {
    return {
      period: cleanPeriod || "all",
      sentCount: 0,
      skippedCount: 0,
      totalPaise: 0,
      invoices: [],
    };
  }

  const sentInvoices = [];
  let skippedCount = 0;

  for (const draft of drafts) {
    const effectiveDueDate = parsedDueDate || draft.dueDate || defaultDueDate(now);
    const updated = await Invoice.findOneAndUpdate(
      { _id: draft._id, tenantId, status: "draft" },
      {
        $set: {
          status: "sent",
          sentAt: now,
          dueDate: effectiveDueDate,
        },
      },
      { new: true, runValidators: true }
    );
    if (updated) {
      sentInvoices.push(updated);
    } else {
      skippedCount += 1;
    }
  }

  const totalPaise = sentInvoices.reduce((sum, inv) => sum + (Number(inv.totalPaise) || 0), 0);
  return {
    period: cleanPeriod || "all",
    sentCount: sentInvoices.length,
    skippedCount,
    totalPaise,
    invoices: sentInvoices,
  };
}

router.post("/", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { Customer, UsageRecord, Invoice, AuditEvent } = req.models;
  const { customerId, period } = req.body;
  const parsedDueDate = parseDueDate(req.body.dueDate);
  if (!mongoose.isValidObjectId(customerId)) {
    return res.status(400).json({ message: "Choose a valid customer." });
  }
  if (!validPeriod(period)) {
    return res.status(400).json({ message: "Choose a billing month in YYYY-MM format." });
  }
  if (parsedDueDate === "invalid") {
    return res.status(400).json({ message: "Enter a valid due date." });
  }

  let envelope;
  let amountCommitment;
  try {
    ({ envelope, amountCommitment } = parseZkInvoiceMetadata(req.body));
  } catch (error) {
    return res.status(error.statusCode || 400).json({ message: error.message });
  }

  const tenantId = req.user.tenantId;
  const customer = await Customer.findOne({ _id: customerId, tenantId });
  if (!customer) {
    return res.status(404).json({ message: "Customer was not found in this workspace." });
  }

  const usageRecords = await UsageRecord.find({ tenantId, customerId, period }).sort({ createdAt: 1 });
  if (usageRecords.length === 0) {
    return res.status(400).json({ message: "Add at least one usage item for this customer and month first." });
  }

  let lineItems;
  let totalPaise;
  try {
    ({ lineItems, totalPaise } = buildInvoiceLineItems(usageRecords));
  } catch (error) {
    return res.status(error.statusCode || 400).json({ message: error.message });
  }

  const invoice = await Invoice.create({
    tenantId,
    customerId,
    customerNameSnapshot: envelope ? "Encrypted Customer" : customer.name,
    period,
    lineItems,
    totalPaise,
    status: "draft",
    dueDate: parsedDueDate || defaultDueDate(),
    encryptedEnvelope: envelope,
    amountCommitment,
  });
  await recordAuditEvent({
    AuditEvent,
    req,
    action: envelope ? "INVOICE_CREATED_ZK" : "INVOICE_CREATED",
    resource: "invoices",
    resourceId: invoice._id,
    payload: { customerId, period, totalPaise, encrypted: Boolean(envelope), amountCommitment },
  });
  publishWorkspaceUpdate(tenantId, { resource: "invoices", action: "created" });
  return res.status(201).json({ invoice });
});

router.post("/generate-batch", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { AuditEvent } = req.models;
  const tenantId = req.user.tenantId;

  try {
    const result = await generateBatchDraftInvoices({
      models: req.models,
      tenantId,
      period: req.body?.period,
      dueDateInput: req.body?.dueDate,
      zkMetadata: req.body?.zkMetadata,
    });

    if (result.createdCount > 0) {
      await recordAuditEvent({
        AuditEvent,
        req,
        action: "INVOICES_BATCH_GENERATED",
        resource: "invoices",
        payload: {
          period: result.period,
          createdCount: result.createdCount,
          skippedCount: result.skippedCount,
          totalPaise: result.totalPaise,
          zkEncryptedCount: result.invoices.filter((inv) => Boolean(inv.encryptedEnvelope)).length,
        },
      });
      publishWorkspaceUpdate(tenantId, { resource: "invoices", action: "batch-created" });
    }

    return res.status(result.createdCount > 0 ? 201 : 200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    throw error;
  }
});

router.post("/send-batch", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { AuditEvent } = req.models;
  const tenantId = req.user.tenantId;

  try {
    const result = await sendBatchDraftInvoices({
      models: req.models,
      tenantId,
      period: req.body?.period,
      dueDateInput: req.body?.dueDate,
    });

    if (result.sentCount > 0) {
      await recordAuditEvent({
        AuditEvent,
        req,
        action: "INVOICES_BATCH_SENT",
        resource: "invoices",
        payload: {
          period: result.period,
          sentCount: result.sentCount,
          skippedCount: result.skippedCount,
          totalPaise: result.totalPaise,
          invoiceIds: result.invoices.map((inv) => inv._id),
        },
      });
      publishWorkspaceUpdate(tenantId, { resource: "invoices", action: "batch-sent" });
    }

    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    throw error;
  }
});

/**
 * Discard a tenant-scoped draft invoice so its customer/period unlocks for usage updates.
 * Sent and paid invoices remain immutable and are rejected with 409.
 */
export async function discardDraftInvoice({ models, tenantId, invoiceId }) {
  const { Invoice } = models;
  if (!mongoose.isValidObjectId(invoiceId)) {
    const error = new Error("Invoice was not found in this workspace.");
    error.statusCode = 404;
    throw error;
  }

  const existing = await Invoice.findOne({ _id: invoiceId, tenantId });
  if (!existing) {
    const error = new Error("Invoice was not found in this workspace.");
    error.statusCode = 404;
    throw error;
  }
  if (existing.status !== "draft") {
    const error = new Error("Only draft invoices can be discarded. Sent and paid invoices are immutable.");
    error.statusCode = 409;
    throw error;
  }

  const deleted = await Invoice.findOneAndDelete({ _id: invoiceId, tenantId, status: "draft" });
  if (!deleted) {
    const error = new Error("Invoice status changed while discarding. Refresh and try again.");
    error.statusCode = 409;
    throw error;
  }
  return deleted;
}

/**
 * Update the due date on a tenant-scoped draft or sent invoice.
 * Paid invoices remain immutable and are rejected with 409.
 */
export async function updateInvoiceDueDate({ models, tenantId, invoiceId, dueDateInput }) {
  const { Invoice } = models;
  if (!mongoose.isValidObjectId(invoiceId)) {
    const error = new Error("Invoice was not found in this workspace.");
    error.statusCode = 404;
    throw error;
  }

  const parsedDueDate = parseDueDate(dueDateInput);
  if (!parsedDueDate || parsedDueDate === "invalid") {
    const error = new Error("Enter a valid due date in YYYY-MM-DD format.");
    error.statusCode = 400;
    throw error;
  }

  const existing = await Invoice.findOne({ _id: invoiceId, tenantId });
  if (!existing) {
    const error = new Error("Invoice was not found in this workspace.");
    error.statusCode = 404;
    throw error;
  }
  if (existing.status === "paid") {
    const error = new Error("Paid invoices are settled and their due date cannot be changed.");
    error.statusCode = 409;
    throw error;
  }

  const previousDueDate = existing.dueDate || null;
  const invoice = await Invoice.findOneAndUpdate(
    { _id: invoiceId, tenantId, status: { $in: ["draft", "sent"] } },
    { $set: { dueDate: parsedDueDate } },
    { new: true, runValidators: true }
  );
  if (!invoice) {
    const error = new Error("Invoice status changed while updating due date. Refresh and try again.");
    error.statusCode = 409;
    throw error;
  }

  return { invoice, previousDueDate };
}

router.patch("/:invoiceId/due-date", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { AuditEvent } = req.models;
  const { invoiceId } = req.params;
  const tenantId = req.tenantId;

  try {
    const { invoice, previousDueDate } = await updateInvoiceDueDate({
      models: req.models,
      tenantId,
      invoiceId,
      dueDateInput: req.body?.dueDate,
    });
    await recordAuditEvent({
      AuditEvent,
      req,
      action: "INVOICE_DUE_DATE_UPDATED",
      resource: "invoices",
      resourceId: invoice._id,
      payload: {
        invoiceId: invoice._id,
        status: invoice.status,
        previousDueDate,
        dueDate: invoice.dueDate,
      },
    });
    publishWorkspaceUpdate(tenantId, { resource: "invoices", action: "due-date-updated" });
    return res.json({ invoice });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    throw error;
  }
});

router.delete("/:invoiceId", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { AuditEvent } = req.models;
  const { invoiceId } = req.params;
  const tenantId = req.tenantId;

  try {
    const deleted = await discardDraftInvoice({
      models: req.models,
      tenantId,
      invoiceId,
    });
    await recordAuditEvent({
      AuditEvent,
      req,
      action: "INVOICE_DRAFT_DISCARDED",
      resource: "invoices",
      resourceId: deleted._id,
      payload: {
        invoiceId: deleted._id,
        customerId: deleted.customerId,
        period: deleted.period,
        totalPaise: deleted.totalPaise,
      },
    });
    publishWorkspaceUpdate(tenantId, { resource: "invoices", action: "deleted" });
    return res.json({ message: "Draft invoice discarded and billing period unlocked.", invoiceId: deleted._id });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    throw error;
  }
});

router.patch("/:invoiceId/status", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { Invoice, LedgerEntry, AuditEvent } = req.models;
  const { invoiceId } = req.params;
  const nextStatus = String(req.body.status || "");
  if (!mongoose.isValidObjectId(invoiceId)) {
    return res.status(404).json({ message: "Invoice was not found in this workspace." });
  }

  const tenantId = req.tenantId;
  if (nextStatus === "sent") {
    const parsedDueDate = parseDueDate(req.body.dueDate);
    if (parsedDueDate === "invalid") {
      return res.status(400).json({ message: "Enter a valid due date." });
    }
    const existing = await Invoice.findOne({ _id: invoiceId, tenantId });
    if (!existing) return res.status(404).json({ message: "Invoice was not found in this workspace." });
    if (existing.status !== "draft") {
      return res.status(409).json({ message: "Only draft invoices can be sent." });
    }
    const now = new Date();
    const invoice = await Invoice.findOneAndUpdate(
      { _id: invoiceId, tenantId, status: "draft" },
      {
        $set: {
          status: "sent",
          sentAt: now,
          dueDate: parsedDueDate || existing.dueDate || defaultDueDate(now),
        },
      },
      { new: true, runValidators: true }
    );
    if (invoice) {
      await recordAuditEvent({
        AuditEvent,
        req,
        action: "INVOICE_SENT",
        resource: "invoices",
        resourceId: invoice._id,
        payload: { invoiceId: invoice._id, status: "sent", dueDate: invoice.dueDate },
      });
      publishWorkspaceUpdate(tenantId, { resource: "invoices", action: "sent" });
      return res.json({ invoice });
    }
    return res.status(409).json({ message: "Only draft invoices can be sent." });
  }

  if (nextStatus !== "paid") {
    return res.status(400).json({ message: "Choose a supported invoice status." });
  }

  const requestKey = req.get("Idempotency-Key") || "";
  if (!/^[A-Za-z0-9._:-]{16,128}$/.test(requestKey)) {
    return res.status(400).json({ message: "A 16–128 character Idempotency-Key is required for payment requests." });
  }

  const idempotencyKeyHash = createHash("sha256").update(requestKey).digest("hex");
  let releaseLock;
  try {
    releaseLock = await acquirePaymentLock(tenantId, invoiceId, randomUUID());
  } catch (error) {
    if (error instanceof RedisUnavailableError) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    throw error;
  }
  if (!releaseLock) {
    return res.status(409).json({ message: "This payment is already being processed. Retry shortly with the same request key." });
  }

  try {
    const session = await req.tenantConnection.startSession();
    let outcome;
    try {
      await session.withTransaction(async () => {
        const existingRequest = await LedgerEntry.findOne({ tenantId, idempotencyKeyHash }).session(session);
        if (existingRequest) {
          if (String(existingRequest.invoiceId) !== invoiceId) {
            const error = new Error("This request key was already used for another invoice.");
            error.statusCode = 409;
            throw error;
          }
          const invoice = await Invoice.findOne({ _id: invoiceId, tenantId }).session(session);
          outcome = { type: "replay", invoice, ledgerEntry: existingRequest };
          return;
        }

        const currentInvoice = await Invoice.findOne({ _id: invoiceId, tenantId }).session(session);
        if (!currentInvoice) {
          const error = new Error("Invoice was not found in this workspace.");
          error.statusCode = 404;
          throw error;
        }

        const existingPayment = await LedgerEntry.findOne({
          tenantId,
          invoiceId,
          eventType: "PAYMENT_RECEIVED",
        }).session(session);
        if (existingPayment || currentInvoice.status === "paid") {
          outcome = { type: "already-paid", invoice: currentInvoice };
          return;
        }
        if (currentInvoice.status !== "sent") {
          const error = new Error("Only sent invoices can be marked as paid.");
          error.statusCode = 409;
          throw error;
        }

        const invoice = await Invoice.findOneAndUpdate(
          { _id: invoiceId, tenantId, status: "sent" },
          { $set: { status: "paid" } },
          { new: true, session, runValidators: true }
        );
        if (!invoice) {
          const error = new Error("Invoice status changed during payment. Retry with the same request key.");
          error.statusCode = 409;
          throw error;
        }

        const [ledgerEntry] = await LedgerEntry.create([{
          tenantId,
          invoiceId,
          eventType: "PAYMENT_RECEIVED",
          idempotencyKeyHash,
          amountPaise: invoice.totalPaise,
        }], { session });
        outcome = { type: "paid", invoice, ledgerEntry };
      }, {
        readPreference: "primary",
        readConcern: { level: "snapshot" },
        writeConcern: { w: "majority" },
      });
    } finally {
      await session.endSession();
    }

    if (outcome?.type === "already-paid") {
      return res.status(409).json({
        message: "This invoice already has a recorded payment.",
        invoice: outcome.invoice,
      });
    }
    await recordAuditEvent({
      AuditEvent,
      req,
      action: outcome.type === "replay" ? "PAYMENT_REPLAYED" : "PAYMENT_RECORDED",
      resource: "payments",
      resourceId: outcome.ledgerEntry._id,
      payload: {
        invoiceId,
        ledgerEntryId: outcome.ledgerEntry._id,
        amountPaise: outcome.ledgerEntry.amountPaise,
        replayed: outcome.type === "replay",
      },
    });
    publishWorkspaceUpdate(tenantId, { resource: "payments", action: "recorded" });
    return res.json({
      invoice: outcome.invoice,
      payment: {
        replayed: outcome.type === "replay",
        ledgerEntryId: outcome.ledgerEntry._id,
        amountPaise: outcome.ledgerEntry.amountPaise,
      },
    });
  } catch (error) {
    if (error.code === 11000) {
      const [existingRequest, existingPayment] = await Promise.all([
        LedgerEntry.findOne({ tenantId, idempotencyKeyHash }),
        LedgerEntry.findOne({ tenantId, invoiceId, eventType: "PAYMENT_RECEIVED" }),
      ]);
      if (existingRequest && String(existingRequest.invoiceId) === invoiceId) {
        const invoice = await Invoice.findOne({ _id: invoiceId, tenantId });
        return res.json({
          invoice,
          payment: {
            replayed: true,
            ledgerEntryId: existingRequest._id,
            amountPaise: existingRequest.amountPaise,
          },
        });
      }
      if (existingPayment) {
        const invoice = await Invoice.findOne({ _id: invoiceId, tenantId });
        return res.status(409).json({ message: "This invoice already has a recorded payment.", invoice });
      }
      if (existingRequest) return res.status(409).json({ message: "This request key was already used for another invoice." });
    }
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    if (error.code === 20 || /transaction numbers are only allowed|replica set/i.test(error.message || "")) {
      return res.status(503).json({ message: "Payment recording needs MongoDB transactions. Use an Atlas replica set or a local replica-set database." });
    }
    throw error;
  } finally {
    await releaseLock();
  }
});

export async function executePaymentRollbackDemo({
  models,
  tenantConnection,
  tenantId,
  invoiceId,
}) {
  const { Invoice, LedgerEntry } = models;
  const existing = await Invoice.findOne({ _id: invoiceId, tenantId });
  if (!existing) {
    const error = new Error("Invoice was not found in this workspace.");
    error.statusCode = 404;
    throw error;
  }
  if (existing.status !== "sent") {
    const error = new Error("Only sent invoices can run the transaction rollback simulation.");
    error.statusCode = 409;
    throw error;
  }

  const session = await tenantConnection.startSession();
  const simulatedKeyHash = createHash("sha256")
    .update(`rollback-sim:${tenantId}:${invoiceId}:${randomUUID()}`)
    .digest("hex");

  let simulatedAbortReason = "Simulated mid-flight timeout before transaction commit.";
  try {
    await session.withTransaction(async () => {
      await Invoice.findOneAndUpdate(
        { _id: invoiceId, tenantId, status: "sent" },
        { $set: { status: "paid" } },
        { new: true, session, runValidators: true }
      );
      await LedgerEntry.create([{
        tenantId,
        invoiceId,
        eventType: "PAYMENT_RECEIVED",
        idempotencyKeyHash: simulatedKeyHash,
        amountPaise: existing.totalPaise,
      }], { session });

      const abortError = new Error(simulatedAbortReason);
      abortError.isSimulatedRollback = true;
      throw abortError;
    }, {
      readPreference: "primary",
      readConcern: { level: "snapshot" },
      writeConcern: { w: "majority" },
    });
  } catch (error) {
    if (!error?.isSimulatedRollback) {
      throw error;
    }
  } finally {
    await session.endSession();
  }

  const [verifiedInvoice, ledgerExists] = await Promise.all([
    Invoice.findOne({ _id: invoiceId, tenantId }),
    LedgerEntry.exists({ tenantId, invoiceId, eventType: "PAYMENT_RECEIVED" }),
  ]);

  return {
    rolledBack: verifiedInvoice?.status === "sent" && !ledgerExists,
    invoiceStatus: verifiedInvoice?.status || existing.status,
    ledgerEntryWritten: Boolean(ledgerExists),
    invoice: verifiedInvoice,
    reason: simulatedAbortReason,
  };
}

router.post("/:invoiceId/simulate-rollback", authorizeRoles("OrgAdmin", "BillingManager"), async (req, res) => {
  const { AuditEvent } = req.models;
  const { invoiceId } = req.params;
  if (!mongoose.isValidObjectId(invoiceId)) {
    return res.status(404).json({ message: "Invoice was not found in this workspace." });
  }

  const tenantId = req.tenantId;
  let releaseLock = async () => {};
  let redisLockUsed = false;
  if (process.env.REDIS_URL) {
    try {
      const lock = await acquirePaymentLock(tenantId, invoiceId, randomUUID());
      if (!lock) {
        return res.status(409).json({ message: "This payment is already locked by an active request." });
      }
      releaseLock = lock;
      redisLockUsed = true;
    } catch {
      redisLockUsed = false;
    }
  }

  try {
    const result = await executePaymentRollbackDemo({
      models: req.models,
      tenantConnection: req.tenantConnection,
      tenantId,
      invoiceId,
    });
    await recordAuditEvent({
      AuditEvent,
      req,
      action: "PAYMENT_ROLLBACK_SIMULATED",
      resource: "payments",
      resourceId: invoiceId,
      payload: {
        invoiceId,
        rolledBack: result.rolledBack,
        invoiceStatus: result.invoiceStatus,
        redisLockUsed,
      },
    });
    return res.status(200).json({
      ...result,
      simulatedFailureStatus: 409,
      redisLockUsed,
      message: result.rolledBack
        ? `Mid-flight failure rolled back cleanly: invoice remains "${result.invoiceStatus}" with 0 ledger entries written.`
        : "Rollback verification did not match expected state.",
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    if (error.code === 20 || /transaction numbers are only allowed|replica set/i.test(error.message || "")) {
      return res.status(503).json({
        rolledBack: false,
        message: "Transaction rollback demo requires MongoDB Atlas or a replica-set MongoDB instance.",
      });
    }
    throw error;
  } finally {
    await releaseLock();
  }
});

export default router;
