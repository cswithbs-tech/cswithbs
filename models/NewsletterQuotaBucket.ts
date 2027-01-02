import mongoose, { Schema } from "mongoose";

/**
 * Shared atomic daily/monthly quota reservation counter across ALL campaigns,
 * individual sends, and internal test sends.
 * Key format: `day:YYYY-MM-DD` or `month:YYYY-MM` (UTC).
 */
const NewsletterQuotaBucketSchema = new Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    reservedCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    knownSentFloor: {
      type: Number,
      default: 0,
      min: 0,
    },
    appliedSettlementIds: {
      type: [String],
      default: () => [],
    },
    updatedAt: {
      type: Date,
      default: () => new Date(),
    },
  },
  { timestamps: true },
);

export default mongoose.models.NewsletterQuotaBucket ||
  mongoose.model("NewsletterQuotaBucket", NewsletterQuotaBucketSchema);
