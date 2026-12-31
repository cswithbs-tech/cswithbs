import mongoose, { Schema } from "mongoose";

export const WEBHOOK_PROCESSING_STATES = [
  "pending",
  "processing",
  "processed",
  "unmatched",
  "failed",
] as const;

export type WebhookProcessingState = (typeof WEBHOOK_PROCESSING_STATES)[number];

const EmailWebhookEventSchema = new Schema(
  {
    provider: {
      type: String,
      required: true,
      default: "resend",
    },
    eventId: {
      type: String,
      required: true,
      trim: true,
    },
    eventType: {
      type: String,
      required: true,
      trim: true,
    },
    providerMessageId: {
      type: String,
      default: "",
    },
    eventTimestamp: {
      type: Date,
      default: null,
    },
    processingState: {
      type: String,
      enum: WEBHOOK_PROCESSING_STATES,
      default: "pending",
    },
    claimOwner: {
      type: String,
      default: "",
    },
    claimExpiresAt: {
      type: Date,
      default: null,
    },
    attemptCount: {
      type: Number,
      default: 0,
    },
    lastError: {
      type: String,
      default: "",
    },
    mappedOutcome: {
      type: String,
      default: "",
    },
    suppressType: {
      type: String,
      enum: ["", "hard_bounce", "complaint"],
      default: "",
    },
    bounceType: {
      type: String,
      enum: ["", "soft", "hard"],
      default: "",
    },
    processedAt: {
      type: Date,
      default: null,
    },
    outcome: {
      type: String,
      default: "",
    },
  },
  { timestamps: true },
);

EmailWebhookEventSchema.index({ provider: 1, eventId: 1 }, { unique: true });
EmailWebhookEventSchema.index({ providerMessageId: 1, processingState: 1 }, { sparse: true });

export default mongoose.models.EmailWebhookEvent ||
  mongoose.model("EmailWebhookEvent", EmailWebhookEventSchema);
