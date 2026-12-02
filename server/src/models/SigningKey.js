import mongoose from "mongoose";

const signingKeySchema = new mongoose.Schema(
  {
    tenantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Tenant",
      required: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    keyId: { type: String, required: true, unique: true, trim: true },
    publicKeyPem: { type: String, required: true },
    algorithm: { type: String, default: "RSASSA-PKCS1-v1_5-SHA256" },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

signingKeySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.models.SigningKey || mongoose.model("SigningKey", signingKeySchema);
