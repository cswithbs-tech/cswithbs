import mongoose, { Schema } from "mongoose";

export const DELIVERY_STATUSES = [
  "pending",
  "claiming",
  "submitted",
  "accepted",
  "delivered",
  "bounced",
  "complained",
  "failed",
  "unknown",
  "skipped",
] as const;

export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

const NewsletterDeliverySchema = new Schema(
  {
    campaignId: {
      type: Schema.Types.ObjectId,
      ref: "Newsletter",
      required: true,
    },
    subscriberId: {
      type: Schema.Types.ObjectId,
      ref: "Subscriber",
      required: true,
    },
    approvalGeneration: {
      type: String,
      default: "",
    },
    emailNormalized: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    batchIndex: {
      type: Number,
      default: 0,
    },
    operationId: {
      type: String,
      default: "",
    },
    attemptId: {
      type: String,
      default: "",
    },
    attemptCount: {
      type: Number,
      default: 0,
    },
    idempotencyKey: {
      type: String,
      default: "",
    },
    provider: {
      type: String,
      default: "resend",
    },
    providerMessageId: {
      type: String,
      default: "",
    },
    status: {
      type: String,
      enum: DELIVERY_STATUSES,
      default: "pending",
    },
    skipReason: {
      type: String,
      default: "",
    },
    lastError: {
      type: String,
      default: "",
    },
    claimOwner: {
      type: String,
      default: "",
    },
    claimExpiresAt: {
      type: Date,
      default: null,
    },
    submittedAt: { type: Date, default: null },
    acceptedAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    bouncedAt: { type: Date, default: null },
    complainedAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
    skippedAt: { type: Date, default: null },
    lastEventAt: { type: Date, default: null },
    revision: { type: Number, default: 1 },
  },
  { timestamps: true },
);

// Prevent duplicate sends to the same subscriber or email within one campaign
NewsletterDeliverySchema.index({ campaignId: 1, subscriberId: 1 }, { unique: true });
NewsletterDeliverySchema.index({ campaignId: 1, emailNormalized: 1 }, { unique: true });
NewsletterDeliverySchema.index({ campaignId: 1, status: 1, batchIndex: 1 });
NewsletterDeliverySchema.index({ campaignId: 1, approvalGeneration: 1, status: 1 });
NewsletterDeliverySchema.index({ providerMessageId: 1 }, { sparse: true });

export default mongoose.models.NewsletterDelivery ||
  mongoose.model("NewsletterDelivery", NewsletterDeliverySchema);
