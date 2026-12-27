import mongoose, { Schema, Document } from "mongoose";

export interface IPaymentRequest extends Document {
  user: mongoose.Types.ObjectId;
  method: "upi_request" | "whatsapp_upi" | "razorpay_link" | "razorpay_checkout";
  amountLabel: string;
  utrNumber: string;
  referenceCode?: string;
  screenshotUrl?: string;
  screenshotPublicId?: string;
  screenshotFormat?: string;
  screenshotDeliveryType?: "upload" | "authenticated" | "private";
  note?: string;
  status: "pending" | "approved" | "rejected";
  fulfillmentStatus?:
    | "pending"
    | "processing"
    | "fulfilled"
    | "failed"
    | "not_required";
  fulfillmentAttempts?: number;
  fulfillmentLastError?: string;
  fulfillmentLockedAt?: Date | null;
  fulfillmentLockToken?: string;
  fulfilledAt?: Date | null;
  notificationSentAt?: Date | null;
  notificationLockedAt?: Date | null;
  notificationLockToken?: string;
  adminNote?: string;
  reviewedBy?: string;
  reviewedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const PaymentRequestSchema = new Schema<IPaymentRequest>(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    method: {
      type: String,
      enum: ["upi_request", "whatsapp_upi", "razorpay_link", "razorpay_checkout"],
      default: "upi_request",
    },
    amountLabel: {
      type: String,
      required: true,
      trim: true,
    },
    utrNumber: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      unique: true,
    },
    referenceCode: {
      type: String,
      default: "",
      trim: true,
      uppercase: true,
      index: true,
    },
    screenshotUrl: {
      type: String,
      default: "",
      trim: true,
    },
    screenshotPublicId: {
      type: String,
      default: "",
      trim: true,
    },
    screenshotFormat: {
      type: String,
      default: "",
      trim: true,
      lowercase: true,
    },
    screenshotDeliveryType: {
      type: String,
      enum: ["upload", "authenticated", "private"],
      default: "authenticated",
    },
    note: {
      type: String,
      default: "",
      trim: true,
      maxlength: 300,
    },
    status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
      index: true,
    },
    fulfillmentStatus: {
      type: String,
      enum: ["pending", "processing", "fulfilled", "failed", "not_required"],
      default: "pending",
      index: true,
    },
    fulfillmentAttempts: {
      type: Number,
      default: 0,
    },
    fulfillmentLastError: {
      type: String,
      default: "",
      trim: true,
      maxlength: 200,
    },
    fulfillmentLockedAt: {
      type: Date,
      default: null,
    },
    fulfillmentLockToken: {
      type: String,
      default: "",
    },
    fulfilledAt: {
      type: Date,
      default: null,
    },
    notificationSentAt: {
      type: Date,
      default: null,
    },
    notificationLockedAt: {
      type: Date,
      default: null,
    },
    notificationLockToken: {
      type: String,
      default: "",
    },
    adminNote: {
      type: String,
      default: "",
      trim: true,
      maxlength: 300,
    },
    reviewedBy: {
      type: String,
      default: "",
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true },
);

PaymentRequestSchema.index({ user: 1, createdAt: -1 });
PaymentRequestSchema.index(
  { user: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "pending" },
  },
);

const PaymentRequest =
  mongoose.models.PaymentRequest ||
  mongoose.model<IPaymentRequest>("PaymentRequest", PaymentRequestSchema);

export default PaymentRequest;
