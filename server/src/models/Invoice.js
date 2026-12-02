import mongoose from "mongoose";
import { encryptedEnvelopeSchema } from "./Customer.js";

export const invoiceLineSchema = new mongoose.Schema(
  {
    planId: { type: mongoose.Schema.Types.ObjectId, ref: "Plan", required: true },
    description: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    unitLabel: { type: String, required: true },
    unitPricePaise: { type: Number, required: true, min: 0 },
    lineTotalPaise: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

export const invoiceSchema = new mongoose.Schema(
  {
    tenantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Tenant",
      required: true,
      index: true,
    },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", required: true },
    customerNameSnapshot: { type: String, required: true },
    period: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    lineItems: { type: [invoiceLineSchema], required: true },
    totalPaise: { type: Number, required: true, min: 0 },
    status: { type: String, enum: ["draft", "sent", "paid"], default: "draft" },
    sentAt: { type: Date, default: null },
    dueDate: { type: Date, default: null },
    encryptedEnvelope: { type: encryptedEnvelopeSchema, default: null },
    amountCommitment: { type: String, default: "", maxlength: 128 },
    demoBatchId: { type: String, default: null, index: true },
  },
  { timestamps: true }
);

invoiceSchema.index({ tenantId: 1, customerId: 1, period: 1 }, { unique: true });

export default mongoose.models.Invoice || mongoose.model("Invoice", invoiceSchema);
