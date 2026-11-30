import mongoose from "mongoose";

export const ledgerEntrySchema = new mongoose.Schema(
  {
    tenantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Tenant",
      required: true,
      index: true,
      immutable: true,
    },
    invoiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Invoice",
      required: true,
      immutable: true,
    },
    eventType: {
      type: String,
      enum: ["PAYMENT_RECEIVED"],
      required: true,
      immutable: true,
    },
    idempotencyKeyHash: { type: String, required: true, immutable: true },
    amountPaise: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isSafeInteger, message: "Amount must be a whole number of paise." },
      immutable: true,
    },
    recordedAt: { type: Date, required: true, default: Date.now, immutable: true },
    demoBatchId: { type: String, default: null, immutable: true, index: true },
  },
  { versionKey: false }
);

ledgerEntrySchema.index({ tenantId: 1, idempotencyKeyHash: 1 }, { unique: true });
ledgerEntrySchema.index({ tenantId: 1, invoiceId: 1, eventType: 1 }, { unique: true });

export default mongoose.models.LedgerEntry || mongoose.model("LedgerEntry", ledgerEntrySchema);
