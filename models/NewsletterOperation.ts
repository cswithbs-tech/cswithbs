import mongoose, { Schema } from "mongoose";

const NewsletterOperationSchema = new Schema(
  {
    campaignId: {
      type: Schema.Types.ObjectId,
      ref: "Newsletter",
      required: true,
    },
    operationId: {
      type: String,
      required: true,
      trim: true,
    },
    mode: {
      type: String,
      enum: ["test", "individual", "broadcast", "resume"],
      required: true,
    },
    requestFingerprint: {
      type: String,
      default: "",
    },
    requestedBy: {
      type: String,
      default: "",
    },
    batchLimit: {
      type: Number,
      default: 0,
    },
    reservedCount: {
      type: Number,
      default: 0,
    },
    reservationReleasedCount: {
      type: Number,
      default: 0,
    },
    reservationDayKey: {
      type: String,
      default: "",
    },
    reservationState: {
      type: String,
      enum: ["none", "reserved", "accepted_held", "unknown_held", "released"],
      default: "none",
    },
    acceptedProviderIds: {
      type: [String],
      default: () => [],
    },
    reconciledProviderIds: {
      type: [String],
      default: () => [],
    },
    reconciledDayProviderIds: {
      type: [String],
      default: () => [],
    },
    reconciledMonthProviderIds: {
      type: [String],
      default: () => [],
    },
    bucketSettledDayIds: {
      type: [String],
      default: () => [],
    },
    bucketSettledMonthIds: {
      type: [String],
      default: () => [],
    },
    bucketSettledDayCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    bucketSettledMonthCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    reservationUnknownCount: {
      type: Number,
      default: 0,
    },
    reservationDateKey: {
      type: String, // YYYY-MM-DD (UTC)
      default: "",
    },
    reservationMonthKey: {
      type: String, // YYYY-MM (UTC)
      default: "",
    },
    status: {
      type: String,
      enum: ["reserved", "running", "completed", "paused", "failed"],
      default: "reserved",
    },
    result: {
      type: Schema.Types.Mixed,
      default: null,
    },
    expiresAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true },
);

NewsletterOperationSchema.index({ campaignId: 1, operationId: 1 }, { unique: true });
NewsletterOperationSchema.index({ status: 1, reservationDateKey: 1 });
NewsletterOperationSchema.index({ status: 1, reservationMonthKey: 1 });

export default mongoose.models.NewsletterOperation ||
  mongoose.model("NewsletterOperation", NewsletterOperationSchema);
