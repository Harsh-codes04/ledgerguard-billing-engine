import mongoose from "mongoose";

export const encryptedEnvelopeSchema = new mongoose.Schema(
  {
    version: { type: Number, default: 1 },
    ciphertextBase64: { type: String, required: true, maxlength: 16384 },
    ivBase64: { type: String, required: true, maxlength: 128 },
    blindIndex: { type: String, default: "", maxlength: 128 },
  },
  { _id: false }
);

export const customerSchema = new mongoose.Schema(
  {
    tenantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Tenant",
      required: true,
      index: true,
    },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, trim: true, lowercase: true, maxlength: 254, default: "" },
    encryptedEnvelope: { type: encryptedEnvelopeSchema, default: null },
    demoBatchId: { type: String, default: null, index: true },
  },
  { timestamps: true }
);

customerSchema.index({ tenantId: 1, "encryptedEnvelope.blindIndex": 1 });

export default mongoose.models.Customer || mongoose.model("Customer", customerSchema);
