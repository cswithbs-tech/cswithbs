import mongoose, { Schema } from "mongoose";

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
    processedAt: {
      type: Date,
      default: () => new Date(),
    },
    outcome: {
      type: String,
      default: "",
    },
  },
  { timestamps: true },
);

EmailWebhookEventSchema.index({ provider: 1, eventId: 1 }, { unique: true });
EmailWebhookEventSchema.index({ providerMessageId: 1 }, { sparse: true });

export default mongoose.models.EmailWebhookEvent ||
  mongoose.model("EmailWebhookEvent", EmailWebhookEventSchema);
