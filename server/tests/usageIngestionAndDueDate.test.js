import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import mongoose from "mongoose";
import {
  formatSourceBreakdown,
  METERING_SOURCE_LABELS,
  summarizeOverdueInvoices,
  summarizeReceivablesAging,
} from "../src/routes/analytics.js";
import {
  buildInvoiceLineItems,
  buildInvoiceStatement,
  defaultDueDate,
  discardDraftInvoice,
  generateBatchDraftInvoices,
  isInvoiceOverdue,
  parseDueDate,
  sendBatchDraftInvoices,
  updateInvoiceDueDate,
  verifyAmountCommitment,
} from "../src/routes/invoices.js";
import { buildUsageEventFilter, ingestUsageBatch, ingestUsageEvent } from "../src/routes/usage.js";

function createInMemoryBillingModels() {
  const tenantA = new mongoose.Types.ObjectId();
  const customerA = new mongoose.Types.ObjectId();
  const planA = new mongoose.Types.ObjectId();

  const customers = [{ _id: customerA, tenantId: tenantA, name: "Northstar Coffee Roasters — Demo" }];
  const plans = [{ _id: planA, tenantId: tenantA, name: "API requests (1,000 calls) — Demo", unitLabel: "1k calls", unitPricePaise: 12000, active: true }];
  const events = [];
  const records = [];
  const invoices = [];

  const models = {
    Customer: {
      async findOne({ _id, tenantId }) {
        return customers.find((c) => String(c._id) === String(_id) && String(c.tenantId) === String(tenantId)) || null;
      },
      find({ _id, tenantId }) {
        const idSet = _id?.$in ? new Set(_id.$in.map(String)) : null;
        const rows = customers.filter(
          (c) => String(c.tenantId) === String(tenantId) && (!idSet || idSet.has(String(c._id)))
        );
        return {
          select() {
            return Promise.resolve(rows);
          },
        };
      },
    },
    Plan: {
      async findOne({ _id, tenantId, active }) {
        return plans.find((p) => String(p._id) === String(_id) && String(p.tenantId) === String(tenantId) && p.active === active) || null;
      },
    },
    Invoice: {
      async exists({ tenantId, customerId, period }) {
        return invoices.some((i) => String(i.tenantId) === String(tenantId) && String(i.customerId) === String(customerId) && i.period === period);
      },
      async findOne({ _id, tenantId }) {
        return invoices.find((i) => String(i._id) === String(_id) && String(i.tenantId) === String(tenantId)) || null;
      },
      find({ tenantId, period, customerId, status }) {
        const idSet = customerId?.$in ? new Set(customerId.$in.map(String)) : null;
        const rows = invoices.filter(
          (i) =>
            String(i.tenantId) === String(tenantId) &&
            (!period || i.period === period) &&
            (!status || i.status === status) &&
            (!idSet || idSet.has(String(i.customerId)))
        );
        return {
          select() {
            return Promise.resolve(rows);
          },
          sort() {
            return Promise.resolve([...rows].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)));
          },
        };
      },
      async create(doc) {
        const duplicate = invoices.some(
          (i) =>
            String(i.tenantId) === String(doc.tenantId) &&
            String(i.customerId) === String(doc.customerId) &&
            i.period === doc.period
        );
        if (duplicate) {
          const error = new Error("Duplicate invoice");
          error.code = 11000;
          throw error;
        }
        const created = { _id: new mongoose.Types.ObjectId(), ...doc, createdAt: new Date() };
        invoices.push(created);
        return created;
      },
      async findOneAndUpdate({ _id, tenantId, status }, update) {
        const idx = invoices.findIndex((i) => {
          if (String(i._id) !== String(_id) || String(i.tenantId) !== String(tenantId)) return false;
          if (!status) return true;
          if (Array.isArray(status?.$in)) return status.$in.includes(i.status);
          return i.status === status;
        });
        if (idx < 0) return null;
        invoices[idx] = { ...invoices[idx], ...update.$set };
        return invoices[idx];
      },
      async findOneAndDelete({ _id, tenantId, status }) {
        const idx = invoices.findIndex(
          (i) => String(i._id) === String(_id) && String(i.tenantId) === String(tenantId) && (!status || i.status === status)
        );
        if (idx < 0) return null;
        const [removed] = invoices.splice(idx, 1);
        return removed;
      },
    },
    UsageEvent: {
      async findOne({ tenantId, eventId }) {
        return events.find((e) => String(e.tenantId) === String(tenantId) && e.eventId === eventId) || null;
      },
      async create(doc) {
        const duplicate = events.find((e) => String(e.tenantId) === String(doc.tenantId) && e.eventId === doc.eventId);
        if (duplicate) {
          const error = new Error("Duplicate eventId");
          error.code = 11000;
          throw error;
        }
        const created = { _id: new mongoose.Types.ObjectId(), ...doc, receivedAt: new Date() };
        events.push(created);
        return created;
      },
      async deleteOne({ _id, tenantId }) {
        const index = events.findIndex((e) => String(e._id) === String(_id) && String(e.tenantId) === String(tenantId));
        if (index >= 0) events.splice(index, 1);
      },
    },
    UsageRecord: {
      find({ tenantId, period }) {
        const rows = records.filter(
          (r) => String(r.tenantId) === String(tenantId) && (!period || r.period === period)
        );
        return {
          sort() {
            return Promise.resolve([...rows].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)));
          },
        };
      },
      async findOne({ tenantId, customerId, planId, period }) {
        return records.find((r) =>
          String(r.tenantId) === String(tenantId) &&
          String(r.customerId) === String(customerId) &&
          String(r.planId) === String(planId) &&
          r.period === period
        ) || null;
      },
      async findOneAndUpdate(filter, update) {
        let existing = await this.findOne(filter);
        if (!existing) {
          existing = { _id: new mongoose.Types.ObjectId(), ...update.$setOnInsert, quantity: 0 };
          records.push(existing);
        }
        existing.quantity += update.$inc.quantity;
        return existing;
      },
    },
  };

  return { tenantId: String(tenantA), customerId: String(customerA), planId: String(planA), models, customers, plans, events, records, invoices };
}

test("ingestUsageEvent accumulates distinct events and idempotently replays duplicate eventId", async () => {
  const ctx = createInMemoryBillingModels();

  const first = await ingestUsageEvent({
    models: ctx.models,
    tenantId: ctx.tenantId,
    body: {
      eventId: "cld_sim_00000001",
      source: "cloudify-api-gateway",
      customerId: ctx.customerId,
      planId: ctx.planId,
      period: "2026-12",
      quantity: 12,
      simulated: true,
    },
  });
  assert.equal(first.replayed, false);
  assert.equal(first.usageRecord.quantity, 12);

  const replay = await ingestUsageEvent({
    models: ctx.models,
    tenantId: ctx.tenantId,
    body: {
      eventId: "cld_sim_00000001",
      source: "cloudify-api-gateway",
      customerId: ctx.customerId,
      planId: ctx.planId,
      period: "2026-12",
      quantity: 12,
      simulated: true,
    },
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.usageRecord.quantity, 12);
  assert.equal(ctx.events.length, 1);

  const second = await ingestUsageEvent({
    models: ctx.models,
    tenantId: ctx.tenantId,
    body: {
      eventId: "cld_sim_00000002",
      source: "cloudify-storage",
      customerId: ctx.customerId,
      planId: ctx.planId,
      period: "2026-12",
      quantity: 8,
      simulated: true,
    },
  });
  assert.equal(second.replayed, false);
  assert.equal(second.usageRecord.quantity, 20);
  assert.equal(ctx.events.length, 2);
});

test("ingestUsageEvent rejects reused eventId with conflicting payload and locked invoice periods", async () => {
  const ctx = createInMemoryBillingModels();

  await ingestUsageEvent({
    models: ctx.models,
    tenantId: ctx.tenantId,
    body: {
      eventId: "cld_sim_conflict1",
      source: "cloudify-api-gateway",
      customerId: ctx.customerId,
      planId: ctx.planId,
      period: "2026-12",
      quantity: 5,
      simulated: true,
    },
  });

  await assert.rejects(
    () => ingestUsageEvent({
      models: ctx.models,
      tenantId: ctx.tenantId,
      body: {
        eventId: "cld_sim_conflict1",
        source: "cloudify-api-gateway",
        customerId: ctx.customerId,
        planId: ctx.planId,
        period: "2026-12",
        quantity: 9,
        simulated: true,
      },
    }),
    (error) => error.statusCode === 409
  );

  ctx.invoices.push({
    tenantId: ctx.tenantId,
    customerId: ctx.customerId,
    period: "2026-12",
  });

  await assert.rejects(
    () => ingestUsageEvent({
      models: ctx.models,
      tenantId: ctx.tenantId,
      body: {
        eventId: "cld_sim_after_lock",
        source: "cloudify-storage",
        customerId: ctx.customerId,
        planId: ctx.planId,
        period: "2026-12",
        quantity: 3,
        simulated: true,
      },
    }),
    (error) => error.statusCode === 409
  );
});

test("ingestUsageEvent enforces tenant isolation on customer/plan lookup", async () => {
  const ctx = createInMemoryBillingModels();
  const otherTenantId = String(new mongoose.Types.ObjectId());

  await assert.rejects(
    () => ingestUsageEvent({
      models: ctx.models,
      tenantId: otherTenantId,
      body: {
        eventId: "cld_sim_cross_tenant",
        source: "cloudify-api-gateway",
        customerId: ctx.customerId,
        planId: ctx.planId,
        period: "2026-12",
        quantity: 4,
        simulated: true,
      },
    }),
    (error) => error.statusCode === 404
  );
});

test("invoice due date helpers parse YYYY-MM-DD, reject invalid dates, and default to Net-15", () => {
  const reference = new Date("2026-12-01T10:00:00.000Z");
  const net15 = defaultDueDate(reference);
  assert.equal(net15.toISOString(), "2026-12-16T23:59:59.999Z");

  assert.equal(parseDueDate(""), null);
  assert.equal(parseDueDate(undefined), null);
  assert.equal(parseDueDate("2026-02-30"), "invalid");
  assert.equal(parseDueDate("not-a-date"), "invalid");

  const valid = parseDueDate("2026-12-25");
  assert.equal(valid.toISOString(), "2026-12-25T23:59:59.999Z");
});

test("buildInvoiceStatement formats statement number, overdue state, ZK masking, and payment receipt", () => {
  const invoiceId = new mongoose.Types.ObjectId("675000000000000000abcdef");
  const customerId = new mongoose.Types.ObjectId();
  const ledgerId = new mongoose.Types.ObjectId();

  const overdueStmt = buildInvoiceStatement({
    invoice: {
      _id: invoiceId,
      customerId,
      customerNameSnapshot: "Encrypted Customer",
      period: "2026-11",
      status: "sent",
      dueDate: new Date("2026-11-20T23:59:59.999Z"),
      lineItems: [{ description: "API Calls", quantity: 10, unitLabel: "1k", unitPricePaise: 5000, lineTotalPaise: 50000 }],
      totalPaise: 50000,
      encryptedEnvelope: { version: 1, ciphertextBase64: "abc", ivBase64: "xyz" },
      amountCommitment: "a".repeat(64),
    },
    customer: { _id: customerId, name: "Encrypted Customer", email: "ignored@example.com", encryptedEnvelope: { ciphertextBase64: "abc" } },
    tenant: { name: "Gift Shop", planTier: "GROWTH" },
    now: new Date("2026-12-05T00:00:00.000Z"),
  });

  assert.equal(overdueStmt.statementNumber, "LG-202611-ABCDEF");
  assert.equal(overdueStmt.isOverdue, true);
  assert.equal(overdueStmt.customer.encrypted, true);
  assert.equal(overdueStmt.customer.email, "");
  assert.equal(overdueStmt.paymentReceipt, null);

  const paidStmt = buildInvoiceStatement({
    invoice: {
      _id: invoiceId,
      customerId,
      customerNameSnapshot: "Northstar Coffee",
      period: "2026-11",
      status: "paid",
      dueDate: new Date("2026-11-20T23:59:59.999Z"),
      lineItems: [],
      totalPaise: 50000,
    },
    customer: { _id: customerId, name: "Northstar Coffee", email: "billing@northstar.example" },
    tenant: { name: "Gift Shop", planTier: "STARTER" },
    ledgerEntry: { _id: ledgerId, eventType: "PAYMENT_RECEIVED", amountPaise: 50000, recordedAt: new Date("2026-11-18T10:00:00.000Z") },
    now: new Date("2026-12-05T00:00:00.000Z"),
  });

  assert.equal(paidStmt.isOverdue, false);
  assert.equal(paidStmt.customer.email, "billing@northstar.example");
  assert.equal(paidStmt.paymentReceipt.ledgerEntryId, String(ledgerId));
});

test("buildInvoiceStatement returns sanitized encrypted envelopes and verifyAmountCommitment detects tampering", () => {
  const invoiceId = new mongoose.Types.ObjectId("675000000000000000fedcba");
  const customerId = new mongoose.Types.ObjectId();
  const nonceHex = "0123456789ABCDEF0123456789abcdef";
  const commitment = createHash("sha256")
    .update(`75000:${nonceHex.toLowerCase()}`)
    .digest("hex");

  const stmt = buildInvoiceStatement({
    invoice: {
      _id: invoiceId,
      customerId,
      customerNameSnapshot: "Encrypted Customer",
      period: "2026-12",
      status: "draft",
      lineItems: [],
      totalPaise: 75000,
      amountCommitment: commitment.toUpperCase(),
      encryptedEnvelope: {
        version: 1,
        ciphertextBase64: "invCipher==",
        ivBase64: "invIv==",
        blindIndex: "invBlind",
      },
    },
    customer: {
      _id: customerId,
      name: "Encrypted Customer",
      email: "hidden@example.com",
      encryptedEnvelope: {
        version: 1,
        ciphertextBase64: "custCipher==",
        ivBase64: "custIv==",
        blindIndex: "custBlind",
      },
    },
    tenant: { name: "Vault Workspace", planTier: "ENTERPRISE" },
  });

  assert.equal(stmt.amountCommitment, commitment);
  assert.deepEqual(stmt.encryptedEnvelope, {
    version: 1,
    ciphertextBase64: "invCipher==",
    ivBase64: "invIv==",
    blindIndex: "invBlind",
  });
  assert.deepEqual(stmt.customer.encryptedEnvelope, {
    version: 1,
    ciphertextBase64: "custCipher==",
    ivBase64: "custIv==",
    blindIndex: "custBlind",
  });
  assert.equal(stmt.customer.email, "");

  assert.equal(verifyAmountCommitment(75000, nonceHex, commitment.toUpperCase()), true);
  assert.equal(verifyAmountCommitment(75001, nonceHex, commitment), false);
  assert.equal(verifyAmountCommitment(75000, "f".repeat(32), commitment), false);
  assert.equal(verifyAmountCommitment(75000, "short", commitment), false);
  assert.equal(verifyAmountCommitment(-100, nonceHex, commitment), false);
  assert.equal(verifyAmountCommitment(75000, nonceHex, "bad-hash"), false);
});

test("isInvoiceOverdue and summarizeOverdueInvoices classify sent past-due invoices only", () => {
  const now = new Date("2026-12-07T12:00:00.000Z");
  const invoices = [
    { status: "sent", dueDate: "2026-12-01T23:59:59.999Z", totalPaise: 25_000 },
    { status: "sent", dueDate: "2026-12-15T23:59:59.999Z", totalPaise: 40_000 },
    { status: "draft", dueDate: "2026-11-15T23:59:59.999Z", totalPaise: 15_000 },
    { status: "paid", dueDate: "2026-11-15T23:59:59.999Z", totalPaise: 50_000 },
  ];

  assert.equal(isInvoiceOverdue(invoices[0], now), true);
  assert.equal(isInvoiceOverdue(invoices[1], now), false);
  assert.equal(isInvoiceOverdue(invoices[2], now), false);
  assert.equal(isInvoiceOverdue(invoices[3], now), false);
  assert.equal(isInvoiceOverdue({ status: "sent", dueDate: "invalid" }, now), false);

  assert.deepEqual(summarizeOverdueInvoices(invoices, now), {
    count: 1,
    totalPaise: 25_000,
  });
});

test("buildUsageEventFilter scopes by tenantId and validates period and metering source", () => {
  assert.deepEqual(buildUsageEventFilter({ tenantId: "t1", period: "2026-12", source: "all" }), {
    tenantId: "t1",
    period: "2026-12",
  });
  assert.deepEqual(buildUsageEventFilter({ tenantId: "t1", source: "cloudify-storage" }), {
    tenantId: "t1",
    source: "cloudify-storage",
  });
  assert.throws(
    () => buildUsageEventFilter({ tenantId: "t1", period: "2026-99" }),
    (err) => err.statusCode === 400
  );
  assert.throws(
    () => buildUsageEventFilter({ tenantId: "t1", source: "unknown-source" }),
    (err) => err.statusCode === 400
  );
});

test("ingestUsageBatch processes multi-event bursts, idempotent replays, and per-item rejections", async () => {
  const ctx = createInMemoryBillingModels();

  await assert.rejects(
    () => ingestUsageBatch({ models: ctx.models, tenantId: ctx.tenantId, events: [] }),
    (err) => err.statusCode === 400
  );

  const firstBatch = await ingestUsageBatch({
    models: ctx.models,
    tenantId: ctx.tenantId,
    events: [
      {
        eventId: "cld_sim_batch_01",
        source: "cloudify-api-gateway",
        customerId: ctx.customerId,
        planId: ctx.planId,
        period: "2026-12",
        quantity: 4,
        simulated: true,
      },
      {
        eventId: "cld_sim_batch_02",
        source: "cloudify-storage",
        customerId: ctx.customerId,
        planId: ctx.planId,
        period: "2026-12",
        quantity: 6,
        simulated: true,
      },
      {
        eventId: "cld_sim_batch_01",
        source: "cloudify-api-gateway",
        customerId: ctx.customerId,
        planId: ctx.planId,
        period: "2026-12",
        quantity: 4,
        simulated: true,
      },
      {
        eventId: "cld_sim_batch_01",
        source: "cloudify-api-gateway",
        customerId: ctx.customerId,
        planId: ctx.planId,
        period: "2026-12",
        quantity: 99,
        simulated: true,
      },
    ],
  });

  assert.equal(firstBatch.totalReceived, 4);
  assert.equal(firstBatch.ingestedCount, 2);
  assert.equal(firstBatch.replayedCount, 1);
  assert.equal(firstBatch.rejectedCount, 1);
  assert.equal(ctx.records[0].quantity, 10);
});

test("discardDraftInvoice removes draft invoices, unlocks period for usage, and protects sent/paid/cross-tenant invoices", async () => {
  const ctx = createInMemoryBillingModels();
  const draftId = new mongoose.Types.ObjectId();
  const sentId = new mongoose.Types.ObjectId();
  const paidId = new mongoose.Types.ObjectId();
  const otherTenantId = String(new mongoose.Types.ObjectId());

  ctx.invoices.push(
    { _id: draftId, tenantId: ctx.tenantId, customerId: ctx.customerId, period: "2026-12", status: "draft", totalPaise: 12000 },
    { _id: sentId, tenantId: ctx.tenantId, customerId: ctx.customerId, period: "2026-11", status: "sent", totalPaise: 24000 },
    { _id: paidId, tenantId: ctx.tenantId, customerId: ctx.customerId, period: "2026-10", status: "paid", totalPaise: 36000 }
  );

  await assert.rejects(
    () => discardDraftInvoice({ models: ctx.models, tenantId: ctx.tenantId, invoiceId: "not-an-id" }),
    (err) => err.statusCode === 404
  );

  await assert.rejects(
    () => discardDraftInvoice({ models: ctx.models, tenantId: otherTenantId, invoiceId: String(draftId) }),
    (err) => err.statusCode === 404
  );

  await assert.rejects(
    () => discardDraftInvoice({ models: ctx.models, tenantId: ctx.tenantId, invoiceId: String(sentId) }),
    (err) => err.statusCode === 409
  );

  await assert.rejects(
    () => discardDraftInvoice({ models: ctx.models, tenantId: ctx.tenantId, invoiceId: String(paidId) }),
    (err) => err.statusCode === 409
  );

  await assert.rejects(
    () => ingestUsageEvent({
      models: ctx.models,
      tenantId: ctx.tenantId,
      body: {
        eventId: "cld_sim_while_draft",
        source: "cloudify-api-gateway",
        customerId: ctx.customerId,
        planId: ctx.planId,
        period: "2026-12",
        quantity: 5,
        simulated: true,
      },
    }),
    (err) => err.statusCode === 409
  );

  const discarded = await discardDraftInvoice({
    models: ctx.models,
    tenantId: ctx.tenantId,
    invoiceId: String(draftId),
  });
  assert.equal(String(discarded._id), String(draftId));
  assert.equal(ctx.invoices.length, 2);

  const unlockedUsage = await ingestUsageEvent({
    models: ctx.models,
    tenantId: ctx.tenantId,
    body: {
      eventId: "cld_sim_after_discard",
      source: "cloudify-api-gateway",
      customerId: ctx.customerId,
      planId: ctx.planId,
      period: "2026-12",
      quantity: 5,
      simulated: true,
    },
  });
  assert.equal(unlockedUsage.replayed, false);
  assert.equal(unlockedUsage.usageRecord.quantity, 5);
});

test("formatSourceBreakdown normalizes Cloudify metering sources, share percentages, and sorting", () => {
  assert.equal(METERING_SOURCE_LABELS["cloudify-api-gateway"], "Cloudify API Gateway");
  assert.equal(METERING_SOURCE_LABELS["cloudify-storage"], "Cloudify Storage");
  assert.equal(METERING_SOURCE_LABELS.manual, "Manual Metering");

  assert.deepEqual(formatSourceBreakdown([]), []);

  const breakdown = formatSourceBreakdown([
    { _id: "manual", eventCount: 1, units: 10, billedPaise: 10_000 },
    { _id: "cloudify-api-gateway", eventCount: 4, units: 120, billedPaise: 60_000 },
    { _id: "cloudify-storage", eventCount: 2, units: 45, billedPaise: 30_000 },
  ]);

  assert.deepEqual(breakdown, [
    {
      source: "cloudify-api-gateway",
      label: "Cloudify API Gateway",
      eventCount: 4,
      units: 120,
      billedPaise: 60_000,
      sharePct: 60,
    },
    {
      source: "cloudify-storage",
      label: "Cloudify Storage",
      eventCount: 2,
      units: 45,
      billedPaise: 30_000,
      sharePct: 30,
    },
    {
      source: "manual",
      label: "Manual Metering",
      eventCount: 1,
      units: 10,
      billedPaise: 10_000,
      sharePct: 10,
    },
  ]);

  const zeroPriced = formatSourceBreakdown([
    { _id: "cloudify-storage", eventCount: 1, units: 25, billedPaise: 0 },
    { _id: "custom-webhook", eventCount: 3, units: 75, billedPaise: 0 },
  ]);
  assert.deepEqual(zeroPriced, [
    {
      source: "custom-webhook",
      label: "custom-webhook",
      eventCount: 3,
      units: 75,
      billedPaise: 0,
      sharePct: 75,
    },
    {
      source: "cloudify-storage",
      label: "Cloudify Storage",
      eventCount: 1,
      units: 25,
      billedPaise: 0,
      sharePct: 25,
    },
  ]);
});

test("updateInvoiceDueDate updates draft/sent invoices and blocks paid, invalid, or cross-tenant records", async () => {
  const ctx = createInMemoryBillingModels();
  const draftId = new mongoose.Types.ObjectId();
  const sentId = new mongoose.Types.ObjectId();
  const paidId = new mongoose.Types.ObjectId();
  const otherTenantId = String(new mongoose.Types.ObjectId());
  const originalDue = new Date("2026-12-10T23:59:59.999Z");

  ctx.invoices.push(
    { _id: draftId, tenantId: ctx.tenantId, customerId: ctx.customerId, period: "2026-12", status: "draft", dueDate: originalDue, totalPaise: 15_000 },
    { _id: sentId, tenantId: ctx.tenantId, customerId: ctx.customerId, period: "2026-11", status: "sent", dueDate: originalDue, totalPaise: 25_000 },
    { _id: paidId, tenantId: ctx.tenantId, customerId: ctx.customerId, period: "2026-10", status: "paid", dueDate: originalDue, totalPaise: 35_000 }
  );

  await assert.rejects(
    () => updateInvoiceDueDate({ models: ctx.models, tenantId: ctx.tenantId, invoiceId: "bad-id", dueDateInput: "2026-12-31" }),
    (err) => err.statusCode === 404
  );

  await assert.rejects(
    () => updateInvoiceDueDate({ models: ctx.models, tenantId: otherTenantId, invoiceId: String(draftId), dueDateInput: "2026-12-31" }),
    (err) => err.statusCode === 404
  );

  await assert.rejects(
    () => updateInvoiceDueDate({ models: ctx.models, tenantId: ctx.tenantId, invoiceId: String(draftId), dueDateInput: "2026-02-30" }),
    (err) => err.statusCode === 400
  );

  await assert.rejects(
    () => updateInvoiceDueDate({ models: ctx.models, tenantId: ctx.tenantId, invoiceId: String(draftId), dueDateInput: "" }),
    (err) => err.statusCode === 400
  );

  await assert.rejects(
    () => updateInvoiceDueDate({ models: ctx.models, tenantId: ctx.tenantId, invoiceId: String(paidId), dueDateInput: "2026-12-31" }),
    (err) => err.statusCode === 409
  );

  const updatedDraft = await updateInvoiceDueDate({
    models: ctx.models,
    tenantId: ctx.tenantId,
    invoiceId: String(draftId),
    dueDateInput: "2026-12-28",
  });
  assert.equal(updatedDraft.previousDueDate.toISOString(), "2026-12-10T23:59:59.999Z");
  assert.equal(updatedDraft.invoice.dueDate.toISOString(), "2026-12-28T23:59:59.999Z");

  const updatedSent = await updateInvoiceDueDate({
    models: ctx.models,
    tenantId: ctx.tenantId,
    invoiceId: String(sentId),
    dueDateInput: "2027-01-15",
  });
  assert.equal(updatedSent.invoice.dueDate.toISOString(), "2027-01-15T23:59:59.999Z");
});

test("summarizeReceivablesAging buckets draft, current sent, and overdue receivables accurately", () => {
  const now = new Date("2026-12-31T12:00:00.000Z");
  const invoices = [
    { status: "draft", dueDate: "2026-11-01T23:59:59.999Z", totalPaise: 10_000 },
    { status: "sent", dueDate: "2027-01-05T23:59:59.999Z", totalPaise: 20_000 },
    { status: "sent", dueDate: null, totalPaise: 5_000 },
    { status: "sent", dueDate: "2026-12-30T23:59:59.999Z", totalPaise: 12_000 }, // 1 day overdue
    { status: "sent", dueDate: "2026-12-16T23:59:59.999Z", totalPaise: 18_000 }, // 15 days overdue
    { status: "sent", dueDate: "2026-12-15T23:59:59.999Z", totalPaise: 22_000 }, // 16 days overdue
    { status: "sent", dueDate: "2026-12-01T23:59:59.999Z", totalPaise: 28_000 }, // 30 days overdue
    { status: "sent", dueDate: "2026-11-30T23:59:59.999Z", totalPaise: 40_000 }, // 31 days overdue
    { status: "paid", dueDate: "2026-10-01T23:59:59.999Z", totalPaise: 99_000 }, // ignored
  ];

  assert.deepEqual(summarizeReceivablesAging(invoices, now), {
    draft: { count: 1, totalPaise: 10_000 },
    current: { count: 2, totalPaise: 25_000 },
    overdue1to15: { count: 2, totalPaise: 30_000 },
    overdue16to30: { count: 2, totalPaise: 50_000 },
    overdue31Plus: { count: 1, totalPaise: 40_000 },
  });
});

test("buildInvoiceLineItems computes line totals and rejects unsafe integer overflows", () => {
  const planA = new mongoose.Types.ObjectId();
  const planB = new mongoose.Types.ObjectId();
  const result = buildInvoiceLineItems([
    {
      planId: planA,
      planNameSnapshot: "API Requests",
      quantity: 10,
      unitLabelSnapshot: "1k calls",
      unitPricePaiseSnapshot: 12_000,
    },
    {
      planId: planB,
      planNameSnapshot: "Object Storage",
      quantity: 5,
      unitLabelSnapshot: "GB",
      unitPricePaiseSnapshot: 2_500,
    },
  ]);

  assert.equal(result.totalPaise, 132_500);
  assert.equal(result.lineItems.length, 2);
  assert.equal(result.lineItems[0].lineTotalPaise, 120_000);
  assert.equal(result.lineItems[1].lineTotalPaise, 12_500);

  assert.throws(
    () =>
      buildInvoiceLineItems([
        {
          planId: planA,
          planNameSnapshot: "Overflow Plan",
          quantity: Number.MAX_SAFE_INTEGER,
          unitLabelSnapshot: "unit",
          unitPricePaiseSnapshot: 2,
        },
      ]),
    (err) => err.statusCode === 400
  );
});

test("generateBatchDraftInvoices compiles uninvoiced customers, applies ZK metadata, skips invoiced periods, and enforces tenant isolation", async () => {
  const ctx = createInMemoryBillingModels();
  const customerB = new mongoose.Types.ObjectId();
  const planB = new mongoose.Types.ObjectId();
  const otherTenant = new mongoose.Types.ObjectId();
  const otherCustomer = new mongoose.Types.ObjectId();

  ctx.customers.push(
    { _id: customerB, tenantId: ctx.tenantId, name: "Encrypted Customer" },
    { _id: otherCustomer, tenantId: otherTenant, name: "Other Tenant Customer" }
  );

  ctx.records.push(
    {
      _id: new mongoose.Types.ObjectId(),
      tenantId: ctx.tenantId,
      customerId: ctx.customerId,
      planId: ctx.planId,
      customerNameSnapshot: "Northstar Coffee Roasters — Demo",
      planNameSnapshot: "API requests (1,000 calls) — Demo",
      unitLabelSnapshot: "1k calls",
      unitPricePaiseSnapshot: 12_000,
      period: "2026-12",
      quantity: 3,
      createdAt: 1,
    },
    {
      _id: new mongoose.Types.ObjectId(),
      tenantId: ctx.tenantId,
      customerId: customerB,
      planId: ctx.planId,
      customerNameSnapshot: "Encrypted Customer",
      planNameSnapshot: "API requests (1,000 calls) — Demo",
      unitLabelSnapshot: "1k calls",
      unitPricePaiseSnapshot: 12_000,
      period: "2026-12",
      quantity: 2,
      createdAt: 2,
    },
    {
      _id: new mongoose.Types.ObjectId(),
      tenantId: ctx.tenantId,
      customerId: customerB,
      planId: planB,
      customerNameSnapshot: "Encrypted Customer",
      planNameSnapshot: "Object Storage",
      unitLabelSnapshot: "GB",
      unitPricePaiseSnapshot: 5_000,
      period: "2026-12",
      quantity: 4,
      createdAt: 3,
    },
    {
      _id: new mongoose.Types.ObjectId(),
      tenantId: otherTenant,
      customerId: otherCustomer,
      planId: ctx.planId,
      customerNameSnapshot: "Other Tenant Customer",
      planNameSnapshot: "API requests",
      unitLabelSnapshot: "1k calls",
      unitPricePaiseSnapshot: 12_000,
      period: "2026-12",
      quantity: 10,
      createdAt: 4,
    }
  );

  const commitment = createHash("sha256")
    .update(`44000:${"ab".repeat(16)}`)
    .digest("hex");

  const firstRun = await generateBatchDraftInvoices({
    models: ctx.models,
    tenantId: ctx.tenantId,
    period: "2026-12",
    dueDateInput: "2027-01-10",
    zkMetadata: [
      {
        customerId: String(customerB),
        amountCommitment: commitment,
        encryptedEnvelope: {
          version: 1,
          ciphertextBase64: "batchCipher==",
          ivBase64: "batchIv==",
          blindIndex: "cd".repeat(32),
        },
      },
    ],
  });

  assert.equal(firstRun.createdCount, 2);
  assert.equal(firstRun.skippedCount, 0);
  assert.equal(firstRun.totalPaise, 80_000);
  assert.equal(ctx.invoices.length, 2);

  const invA = firstRun.invoices.find((inv) => String(inv.customerId) === String(ctx.customerId));
  const invB = firstRun.invoices.find((inv) => String(inv.customerId) === String(customerB));
  assert.equal(invA.totalPaise, 36_000);
  assert.equal(invA.customerNameSnapshot, "Northstar Coffee Roasters — Demo");
  assert.equal(invA.dueDate.toISOString(), "2027-01-10T23:59:59.999Z");
  assert.equal(invA.encryptedEnvelope, null);

  assert.equal(invB.totalPaise, 44_000);
  assert.equal(invB.lineItems.length, 2);
  assert.equal(invB.customerNameSnapshot, "Encrypted Customer");
  assert.equal(invB.amountCommitment, commitment);
  assert.equal(invB.encryptedEnvelope.ciphertextBase64, "batchCipher==");

  const secondRun = await generateBatchDraftInvoices({
    models: ctx.models,
    tenantId: ctx.tenantId,
    period: "2026-12",
  });
  assert.equal(secondRun.createdCount, 0);
  assert.equal(secondRun.skippedCount, 2);
  assert.deepEqual(
    secondRun.skipped.map((item) => item.reason),
    ["already-invoiced", "already-invoiced"]
  );
  assert.equal(ctx.invoices.length, 2);

  const emptyPeriodRun = await generateBatchDraftInvoices({
    models: ctx.models,
    tenantId: ctx.tenantId,
    period: "2026-10",
  });
  assert.equal(emptyPeriodRun.createdCount, 0);
  assert.equal(emptyPeriodRun.skippedCount, 0);
});

test("generateBatchDraftInvoices validates period, dueDate, and malformed ZK metadata", async () => {
  const ctx = createInMemoryBillingModels();

  await assert.rejects(
    () => generateBatchDraftInvoices({ models: ctx.models, tenantId: ctx.tenantId, period: "2026-13" }),
    (err) => err.statusCode === 400
  );

  await assert.rejects(
    () =>
      generateBatchDraftInvoices({
        models: ctx.models,
        tenantId: ctx.tenantId,
        period: "2026-12",
        dueDateInput: "2026-02-30",
      }),
    (err) => err.statusCode === 400
  );

  await assert.rejects(
    () =>
      generateBatchDraftInvoices({
        models: ctx.models,
        tenantId: ctx.tenantId,
        period: "2026-12",
        zkMetadata: [{ customerId: "bad-id" }],
      }),
    (err) => err.statusCode === 400
  );

  await assert.rejects(
    () =>
      generateBatchDraftInvoices({
        models: ctx.models,
        tenantId: ctx.tenantId,
        period: "2026-12",
        zkMetadata: [
          {
            customerId: ctx.customerId,
            encryptedEnvelope: { ciphertextBase64: "" },
          },
        ],
      }),
    (err) => err.statusCode === 400
  );
});

test("sendBatchDraftInvoices issues tenant draft invoices with period scoping, dueDate preservation, and isolation", async () => {
  const ctx = createInMemoryBillingModels();
  const customerB = new mongoose.Types.ObjectId();
  const otherTenant = new mongoose.Types.ObjectId();
  const existingDue = new Date("2027-01-20T23:59:59.999Z");
  const now = new Date("2026-12-10T10:00:00.000Z");

  ctx.invoices.push(
    {
      _id: new mongoose.Types.ObjectId(),
      tenantId: ctx.tenantId,
      customerId: ctx.customerId,
      customerNameSnapshot: "Northstar Coffee Roasters — Demo",
      period: "2026-12",
      totalPaise: 25_000,
      status: "draft",
      dueDate: existingDue,
      sentAt: null,
      createdAt: new Date("2026-12-01T00:00:00Z"),
    },
    {
      _id: new mongoose.Types.ObjectId(),
      tenantId: ctx.tenantId,
      customerId: customerB,
      customerNameSnapshot: "Encrypted Customer",
      period: "2026-12",
      totalPaise: 15_000,
      status: "draft",
      dueDate: null,
      sentAt: null,
      createdAt: new Date("2026-12-02T00:00:00Z"),
    },
    {
      _id: new mongoose.Types.ObjectId(),
      tenantId: ctx.tenantId,
      customerId: customerB,
      customerNameSnapshot: "Encrypted Customer",
      period: "2026-11",
      totalPaise: 10_000,
      status: "draft",
      dueDate: null,
      sentAt: null,
      createdAt: new Date("2026-11-28T00:00:00Z"),
    },
    {
      _id: new mongoose.Types.ObjectId(),
      tenantId: ctx.tenantId,
      customerId: ctx.customerId,
      customerNameSnapshot: "Northstar Coffee Roasters — Demo",
      period: "2026-10",
      totalPaise: 9_000,
      status: "paid",
      dueDate: null,
      sentAt: new Date("2026-11-01T00:00:00Z"),
      createdAt: new Date("2026-10-30T00:00:00Z"),
    },
    {
      _id: new mongoose.Types.ObjectId(),
      tenantId: otherTenant,
      customerId: new mongoose.Types.ObjectId(),
      customerNameSnapshot: "Other Tenant Customer",
      period: "2026-12",
      totalPaise: 99_000,
      status: "draft",
      dueDate: null,
      sentAt: null,
      createdAt: new Date("2026-12-03T00:00:00Z"),
    }
  );

  const periodResult = await sendBatchDraftInvoices({
    models: ctx.models,
    tenantId: ctx.tenantId,
    period: "2026-12",
    now,
  });

  assert.equal(periodResult.period, "2026-12");
  assert.equal(periodResult.sentCount, 2);
  assert.equal(periodResult.skippedCount, 0);
  assert.equal(periodResult.totalPaise, 40_000);
  assert.equal(ctx.invoices[0].status, "sent");
  assert.equal(ctx.invoices[0].sentAt.toISOString(), now.toISOString());
  assert.equal(ctx.invoices[0].dueDate.toISOString(), existingDue.toISOString());
  assert.equal(ctx.invoices[1].status, "sent");
  assert.equal(ctx.invoices[1].dueDate.toISOString(), defaultDueDate(now).toISOString());
  assert.equal(ctx.invoices[2].status, "draft");
  assert.equal(ctx.invoices[3].status, "paid");
  assert.equal(ctx.invoices[4].status, "draft");

  const allRemainingResult = await sendBatchDraftInvoices({
    models: ctx.models,
    tenantId: ctx.tenantId,
    dueDateInput: "2027-02-01",
    now,
  });
  assert.equal(allRemainingResult.period, "all");
  assert.equal(allRemainingResult.sentCount, 1);
  assert.equal(allRemainingResult.totalPaise, 10_000);
  assert.equal(ctx.invoices[2].status, "sent");
  assert.equal(ctx.invoices[2].dueDate.toISOString(), "2027-02-01T23:59:59.999Z");
  assert.equal(ctx.invoices[4].status, "draft");

  const emptyResult = await sendBatchDraftInvoices({
    models: ctx.models,
    tenantId: ctx.tenantId,
    now,
  });
  assert.equal(emptyResult.sentCount, 0);
  assert.equal(emptyResult.totalPaise, 0);
});

test("sendBatchDraftInvoices rejects invalid period or due date inputs", async () => {
  const ctx = createInMemoryBillingModels();

  await assert.rejects(
    () => sendBatchDraftInvoices({ models: ctx.models, tenantId: ctx.tenantId, period: "2026-99" }),
    (err) => err.statusCode === 400
  );

  await assert.rejects(
    () => sendBatchDraftInvoices({ models: ctx.models, tenantId: ctx.tenantId, dueDateInput: "2026-02-31" }),
    (err) => err.statusCode === 400
  );
});
