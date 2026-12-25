import mongoose, { Schema, Document } from "mongoose";

export type PaymentOrderStatus =
  | "created"
  | "processing"
  | "fulfilled"
  | "paid" // legacy status kept for backwards compatibility
  | "failed";

export interface IPaymentOrder extends Document {
  orderId: string;
  user: mongoose.Types.ObjectId;
  expectedAmountPaise: number;
  amountLabel: string;
  currency: string;
  mode: "test" | "live";
  status: PaymentOrderStatus;
  paymentId?: string;
  attempts: number;
  lastError?: string;
  paidAt?: Date | null;
  fulfilledAt?: Date | null;
  notificationSentAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const PaymentOrderSchema = new Schema<IPaymentOrder>(
  {
    orderId: {
      type: String,
      required: true,
      trim: true,
      unique: true,
    },
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    expectedAmountPaise: {
      type: Number,
      required: true,
      min: 100,
    },
    amountLabel: {
      type: String,
      required: true,
      trim: true,
    },
    currency: {
      type: String,
      default: "INR",
      uppercase: true,
      trim: true,
    },
    mode: {
      type: String,
      enum: ["test", "live"],
      required: true,
    },
    status: {
      type: String,
      enum: ["created", "processing", "fulfilled", "paid", "failed"],
      default: "created",
      index: true,
    },
    paymentId: {
      type: String,
      default: undefined,
      trim: true,
    },
    attempts: {
      type: Number,
      default: 0,
    },
    lastError: {
      type: String,
      default: "",
      maxlength: 240,
    },
    paidAt: {
      type: Date,
      default: null,
    },
    fulfilledAt: {
      type: Date,
      default: null,
    },
    notificationSentAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true },
);

PaymentOrderSchema.index(
  { paymentId: 1 },
  {
    unique: true,
    partialFilterExpression: { paymentId: { $type: "string" } },
  },
);

const PaymentOrder =
  mongoose.models.PaymentOrder ||
  mongoose.model<IPaymentOrder>("PaymentOrder", PaymentOrderSchema);

export default PaymentOrder;
