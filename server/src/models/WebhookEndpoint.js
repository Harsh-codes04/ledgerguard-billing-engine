import mongoose from "mongoose";

export const webhookEndpointSchema = new mongoose.Schema(
  {
    tenantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Tenant",
      required: true,
      index: true,
    },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    targetUrl: { type: String, required: true, trim: true, maxlength: 500 },
    events: {
      type: [String],
      default: ["invoice.created", "invoice.sent", "payment.recorded", "usage.ingested"],
    },
    signingSecretHash: { type: String, required: true },
    signingSecretPreview: { type: String, required: true },
    active: { type: Boolean, default: true },
    lastDelivery: {
      deliveryId: { type: String, default: "" },
      eventType: { type: String, default: "" },
      signatureHeader: { type: String, default: "" },
      simulated: { type: Boolean, default: true },
      statusCode: { type: Number, default: null },
      deliveredAt: { type: Date, default: null },
    },
  },
  { timestamps: true }
);

export default mongoose.models.WebhookEndpoint || mongoose.model("WebhookEndpoint", webhookEndpointSchema);
