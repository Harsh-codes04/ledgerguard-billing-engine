import mongoose from "mongoose";

export const subscriptionSchema = new mongoose.Schema(
  {
    tenantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Tenant",
      required: true,
      index: true,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      required: true,
    },
    planId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Plan",
      required: true,
    },
    customerNameSnapshot: { type: String, required: true },
    planNameSnapshot: { type: String, required: true },
    unitLabelSnapshot: { type: String, required: true },
    unitPricePaiseSnapshot: { type: Number, required: true, min: 0 },
    includedQuantity: {
      type: Number,
      required: true,
      min: 1,
      max: 100_000_000,
      default: 1,
      validate: { validator: Number.isSafeInteger, message: "Quantity must be a whole number." },
    },
    billingCycle: {
      type: String,
      enum: ["monthly"],
      default: "monthly",
    },
    status: {
      type: String,
      enum: ["active", "paused", "cancelled"],
      default: "active",
    },
    startPeriod: {
      type: String,
      required: true,
      match: /^\d{4}-(0[1-9]|1[0-2])$/,
    },
    lastBilledPeriod: {
      type: String,
      default: null,
      match: [/^\d{4}-(0[1-9]|1[0-2])$/, "Period must be YYYY-MM."],
    },
  },
  { timestamps: true }
);

subscriptionSchema.index(
  { tenantId: 1, customerId: 1, planId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ["active", "paused"] } },
  }
);

export default mongoose.models.Subscription || mongoose.model("Subscription", subscriptionSchema);
