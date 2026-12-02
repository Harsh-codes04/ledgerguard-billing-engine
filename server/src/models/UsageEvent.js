import mongoose from "mongoose";

export const usageEventSchema = new mongoose.Schema(
  {
    tenantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Tenant",
      required: true,
      index: true,
      immutable: true,
    },
    eventId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
      immutable: true,
    },
    source: {
      type: String,
      enum: ["cloudify-storage", "cloudify-api-gateway", "manual"],
      required: true,
      default: "cloudify-api-gateway",
      immutable: true,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      required: true,
      immutable: true,
    },
    planId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Plan",
      required: true,
      immutable: true,
    },
    customerNameSnapshot: { type: String, required: true, immutable: true },
    planNameSnapshot: { type: String, required: true, immutable: true },
    unitLabelSnapshot: { type: String, required: true, immutable: true },
    unitPricePaiseSnapshot: { type: Number, required: true, min: 0, immutable: true },
    period: {
      type: String,
      required: true,
      match: /^\d{4}-(0[1-9]|1[0-2])$/,
      immutable: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      max: 100000000,
      validate: { validator: Number.isSafeInteger, message: "Quantity must be a whole number." },
      immutable: true,
    },
    simulated: { type: Boolean, default: false, immutable: true },
    receivedAt: { type: Date, default: Date.now, immutable: true },
  },
  { versionKey: false }
);

usageEventSchema.index({ tenantId: 1, eventId: 1 }, { unique: true });
usageEventSchema.index({ tenantId: 1, period: 1, receivedAt: -1 });

export default mongoose.models.UsageEvent || mongoose.model("UsageEvent", usageEventSchema);
