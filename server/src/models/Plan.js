import mongoose from "mongoose";

export const planSchema = new mongoose.Schema(
  {
    tenantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Tenant",
      required: true,
      index: true,
    },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    unitLabel: { type: String, required: true, trim: true, maxlength: 30, default: "unit" },
    unitPricePaise: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isSafeInteger, message: "Price must be a whole number of paise." },
    },
    active: { type: Boolean, default: true },
    demoBatchId: { type: String, default: null, index: true },
  },
  { timestamps: true }
);

planSchema.index({ tenantId: 1, name: 1 }, { unique: true });

export default mongoose.models.Plan || mongoose.model("Plan", planSchema);
