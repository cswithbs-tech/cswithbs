import mongoose from "mongoose";

export const NEWSLETTER_STATUSES = [
  "draft",
  "approved",
  "sending",
  "paused",
  "partially_sent",
  "sent",
  "completed",
  "archived",
  "scheduled",
] as const;

export type NewsletterStatus = (typeof NEWSLETTER_STATUSES)[number];

const DeliverySummarySchema = new mongoose.Schema(
  {
    accepted: { type: Number, default: 0 },
    delivered: { type: Number, default: 0 },
    bounced: { type: Number, default: 0 },
    complained: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    unknown: { type: Number, default: 0 },
    skipped: { type: Number, default: 0 },
    remaining: { type: Number, default: 0 },
  },
  { _id: false },
);

const FrozenRecipientSchema = new mongoose.Schema(
  {
    subscriberId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Subscriber",
      required: true,
    },
    emailNormalized: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
  },
  { _id: false },
);

const NewsletterSchema = new mongoose.Schema(
  {
    subject: {
      type: String,
      required: true,
      trim: true,
    },
    preheader: {
      type: String,
      default: "",
      trim: true,
    },
    content: {
      type: String, // Sanitized HTML body content
      required: true,
    },
    plainText: {
      type: String,
      default: "",
    },
    templateId: {
      type: String,
      default: "",
    },
    bannerUrl: {
      type: String,
      default: "",
      trim: true,
    },
    bannerAlt: {
      type: String,
      default: "",
      trim: true,
    },
    status: {
      type: String,
      enum: NEWSLETTER_STATUSES,
      default: "draft",
    },
    revision: {
      type: Number,
      default: 1,
    },
    audienceMode: {
      type: String,
      enum: ["all_confirmed", "topic_segment"],
      default: "all_confirmed",
    },
    targetTopics: {
      type: [String],
      default: () => [],
    },
    frozenRecipientIds: {
      type: [mongoose.Schema.Types.ObjectId],
      default: () => [],
    },
    frozenRecipients: {
      type: [FrozenRecipientSchema],
      default: () => [],
    },
    approvalSnapshotComplete: {
      type: Boolean,
      default: false,
    },
    dispatchStartedAt: {
      type: Date,
      default: null,
    },
    approvedAt: {
      type: Date,
      default: null,
    },
    approvedBy: {
      type: String,
      default: "",
    },
    approvedRevision: {
      type: Number,
      default: null,
    },
    approvedEligibleCount: {
      type: Number,
      default: 0,
    },
    approvalNonce: {
      type: String,
      default: "",
    },
    pauseReason: {
      type: String,
      default: "",
    },
    sendingLockedAt: {
      type: Date,
      default: null,
    },
    sendingLockOwner: {
      type: String,
      default: "",
    },
    lastOperationId: {
      type: String,
      default: "",
    },
    duplicatedFromId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Newsletter",
      default: null,
    },
    archivedAt: {
      type: Date,
      default: null,
    },
    sentAt: {
      type: Date,
    },
    recipientCount: {
      type: Number,
      default: 0,
    },
    sentRecipients: {
      type: [String],
      default: [],
    },
    providerId: {
      type: String, // ID returned by provider
    },
    metricsAvailable: {
      type: Boolean,
      default: false,
    },
    stats: {
      opens: { type: Number, default: 0 },
      clicks: { type: Number, default: 0 },
    },
    deliverySummary: {
      type: DeliverySummarySchema,
      default: () => ({}),
    },
  },
  { timestamps: true },
);

NewsletterSchema.index({ status: 1, createdAt: -1 });
NewsletterSchema.index({ updatedAt: -1 });

export default mongoose.models.Newsletter ||
  mongoose.model("Newsletter", NewsletterSchema);
