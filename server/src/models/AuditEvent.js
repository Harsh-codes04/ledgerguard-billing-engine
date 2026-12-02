import mongoose from "mongoose";

export const auditEventSchema = new mongoose.Schema(
  {
    tenantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Tenant",
      required: true,
      index: true,
      immutable: true,
    },
    sequence: {
      type: Number,
      required: true,
      min: 1,
      immutable: true,
    },
    prevHash: { type: String, required: true, immutable: true },
    entryHash: { type: String, required: true, immutable: true },
    actorId: { type: String, required: true, immutable: true },
    actorEmail: { type: String, required: true, immutable: true },
    actorRole: { type: String, required: true, immutable: true },
    action: { type: String, required: true, immutable: true },
    resource: { type: String, required: true, immutable: true },
    resourceId: { type: String, default: "", immutable: true },
    payloadHash: { type: String, required: true, immutable: true },
    payloadSignatureVerified: { type: Boolean, default: false, immutable: true },
    requestId: { type: String, default: "", immutable: true },
    recordedAt: { type: Date, required: true, default: Date.now, immutable: true },
  },
  { versionKey: false }
);

auditEventSchema.index({ tenantId: 1, sequence: 1 }, { unique: true });
auditEventSchema.index({ tenantId: 1, recordedAt: -1 });

export default mongoose.models.AuditEvent || mongoose.model("AuditEvent", auditEventSchema);
