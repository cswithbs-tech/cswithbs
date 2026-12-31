import mongoose, { Schema } from "mongoose";

export const SUBSCRIBER_STATUSES = [
  "pending",
  "confirmed",
  "unsubscribed",
  "bounced",
  "complained",
  "suppressed",
] as const;

export type SubscriberStatus = (typeof SUBSCRIBER_STATUSES)[number];

export const CONSENT_STATUSES = [
  "explicit",
  "double_opt_in",
  "legacy_unverified",
  "none",
] as const;

export type ConsentStatus = (typeof CONSENT_STATUSES)[number];

export const NEWSLETTER_TOPIC_KEYS = [
  "digest",
  "courses",
  "research",
  "announcements",
  "seasonal",
] as const;

export type NewsletterTopicKey = (typeof NEWSLETTER_TOPIC_KEYS)[number];

const SubscriberSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    active: { type: Boolean, default: false },
    status: {
      type: String,
      enum: SUBSCRIBER_STATUSES,
      default: "pending",
    },
    source: { type: String, default: "homepage", trim: true },
    topics: {
      type: [String],
      enum: NEWSLETTER_TOPIC_KEYS,
      default: () => ["digest", "courses", "announcements"],
    },
    consentStatus: {
      type: String,
      enum: CONSENT_STATUSES,
      default: "none",
    },
    consentSource: { type: String, default: "" },
    consentEvidence: { type: String, default: "" },
    consentRequestedAt: { type: Date, default: null },
    confirmedAt: { type: Date, default: null },
    unsubscribedAt: { type: Date, default: null },
    suppressedAt: { type: Date, default: null },
    suppressionReason: { type: String, default: "" },
    bounceType: { type: String, enum: ["", "soft", "hard"], default: "" },
    confirmTokenHash: { type: String, default: null, select: false },
    confirmTokenExpiresAt: { type: Date, default: null },
    tokenVersion: { type: Number, default: 1 },
    lastProviderEventAt: { type: Date, default: null },
    lastProviderEventType: { type: String, default: "" },
    legacyVerified: { type: Boolean, default: false },
  },
  { timestamps: true },
);

SubscriberSchema.index({ status: 1, active: 1, createdAt: -1 });
SubscriberSchema.index({ topics: 1, status: 1 });
SubscriberSchema.index({ confirmTokenHash: 1 }, { sparse: true });

export default mongoose.models.Subscriber ||
  mongoose.model("Subscriber", SubscriberSchema);
