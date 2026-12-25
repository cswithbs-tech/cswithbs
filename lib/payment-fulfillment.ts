import dbConnect from "@/lib/db";
import PaymentOrder from "@/models/PaymentOrder";
import PaymentRequest from "@/models/PaymentRequest";
import User from "@/models/User";
import Notification from "@/models/Notification";
import {
  RAZORPAY_ORDER_ID_REGEX,
  RAZORPAY_PAYMENT_ID_REGEX,
  validateFulfillmentAgainstOrder,
  type FulfillmentInput,
  type FulfillmentErrorCode,
} from "@/lib/razorpay-verify";

export { validateFulfillmentAgainstOrder, type FulfillmentInput };

export type FulfillmentResult =
  | {
      ok: true;
      alreadyFulfilled: boolean;
      orderId: string;
      paymentId: string;
      userId: string;
    }
  | {
      ok: false;
      status: number;
      code: FulfillmentErrorCode;
      error: string;
    };

/**
 * Single source of truth for Razorpay fulfillment across BOTH verify & webhook.
 * Guarantees:
 *  - State machine: created/failed -> processing -> fulfilled
 *  - Same paymentId can NEVER activate two orders or two accounts
 *  - PaymentRequest uniqueness is confirmed BEFORE granting User entitlement
 *  - DB User existence & isPremium + PREMIUM role are verified BEFORE returning ok:true
 *  - Welcome notification is sent at most once
 */
export async function fulfillRazorpayOrder(
  input: FulfillmentInput,
): Promise<FulfillmentResult> {
  if (
    !RAZORPAY_ORDER_ID_REGEX.test(input.orderId) ||
    !RAZORPAY_PAYMENT_ID_REGEX.test(input.paymentId)
  ) {
    return {
      ok: false,
      status: 400,
      code: "invalid_identifiers",
      error: "Malformed Razorpay payment identifiers.",
    };
  }

  await dbConnect();

  const orderDoc = await PaymentOrder.findOne({ orderId: input.orderId }).lean();
  if (!orderDoc) {
    return {
      ok: false,
      status: 404,
      code: "order_not_found",
      error: "Order not found or was not created by this platform.",
    };
  }

  const userId = String(orderDoc.user);
  const normalizedPaymentId = input.paymentId.toUpperCase();

  const validation = validateFulfillmentAgainstOrder({
    orderDoc: {
      orderId: orderDoc.orderId,
      user: userId,
      expectedAmountPaise: Number(orderDoc.expectedAmountPaise),
      currency: String(orderDoc.currency || "INR"),
      mode: orderDoc.mode,
      paymentId: orderDoc.paymentId,
    },
    input,
  });
  if (!validation.ok) {
    return validation;
  }

  // 1. Block paymentId reused on ANY other PaymentOrder
  const otherOrderWithPayment = await PaymentOrder.findOne({
    paymentId: input.paymentId,
    orderId: { $ne: input.orderId },
  })
    .select("orderId user")
    .lean();
  if (otherOrderWithPayment) {
    return {
      ok: false,
      status: 409,
      code: "duplicate_payment",
      error: "This payment ID has already been used for another order.",
    };
  }

  // 2. If already fulfilled/legacy-paid, verify DB user & entitlement really exist before reporting OK
  if (orderDoc.status === "fulfilled" || orderDoc.status === "paid") {
    const dbUser = await User.findById(userId)
      .select("_id isPremium roles")
      .lean();
    if (!dbUser) {
      return {
        ok: false,
        status: 404,
        code: "user_not_found",
        error: "Order owner account no longer exists.",
      };
    }

    const hasRole = Array.isArray(dbUser.roles) && dbUser.roles.includes("PREMIUM");
    if (dbUser.isPremium && hasRole && orderDoc.status === "fulfilled") {
      return {
        ok: true,
        alreadyFulfilled: true,
        orderId: input.orderId,
        paymentId: input.paymentId,
        userId,
      };
    }
    // Otherwise fall through into recovery/repair flow!
  }

  // 3. Atomic claim into "processing" (allows retry recovery from "failed", "processing" retry, or legacy "paid" missing entitlement)
  let claimedOrder = null;
  try {
    claimedOrder = await PaymentOrder.findOneAndUpdate(
      {
        orderId: input.orderId,
        status: { $in: ["created", "failed", "processing", "paid"] },
        $or: [
          { paymentId: { $exists: false } },
          { paymentId: null },
          { paymentId: input.paymentId },
        ],
      },
      {
        $set: {
          status: "processing",
          paymentId: input.paymentId,
          paidAt: orderDoc.paidAt || new Date(),
          lastError: "",
        },
        $inc: { attempts: 1 },
      },
      { new: true },
    ).lean();
  } catch (claimErr: unknown) {
    const mongoErr = claimErr as { code?: number };
    if (mongoErr?.code === 11000) {
      return {
        ok: false,
        status: 409,
        code: "duplicate_payment",
        error: "This payment ID has already been redeemed.",
      };
    }
    throw claimErr;
  }

  if (!claimedOrder) {
    return {
      ok: false,
      status: 409,
      code: "order_conflict",
      error: "Payment order is already settled or bound to a different payment.",
    };
  }

  // 4. Confirm/create PaymentRequest FIRST (guarantees same paymentId can NEVER activate two accounts)
  const existingReq = await PaymentRequest.findOne({
    utrNumber: normalizedPaymentId,
  })
    .select("user note status")
    .lean();

  if (existingReq) {
    if (String(existingReq.user) !== userId) {
      await PaymentOrder.findOneAndUpdate(
        { orderId: input.orderId },
        {
          $set: {
            status: "failed",
            lastError: "duplicate_payment_other_account",
          },
        },
      );
      return {
        ok: false,
        status: 409,
        code: "duplicate_payment",
        error: "This payment ID has already been redeemed by another account.",
      };
    }
  } else {
    try {
      await PaymentRequest.create({
        user: userId,
        method: "razorpay_checkout",
        amountLabel: orderDoc.amountLabel,
        utrNumber: normalizedPaymentId,
        note: `Order ID: ${input.orderId} (${input.source === "webhook" ? "Webhook" : "Checkout"})`,
        status: "approved",
        adminNote:
          input.source === "webhook"
            ? "Auto-verified via Razorpay Webhook"
            : "Auto-verified via Razorpay Checkout",
        reviewedBy:
          input.source === "webhook" ? "Razorpay Webhook" : "Razorpay Auto-Verify",
        reviewedAt: new Date(),
      });
    } catch (createErr: unknown) {
      const mongoErr = createErr as { code?: number };
      if (mongoErr?.code === 11000) {
        const racer = await PaymentRequest.findOne({
          utrNumber: normalizedPaymentId,
        })
          .select("user")
          .lean();
        if (!racer || String(racer.user) !== userId) {
          await PaymentOrder.findOneAndUpdate(
            { orderId: input.orderId },
            {
              $set: {
                status: "failed",
                lastError: "duplicate_payment_race",
              },
            },
          );
          return {
            ok: false,
            status: 409,
            code: "duplicate_payment",
            error: "This payment ID has already been redeemed by another account.",
          };
        }
      } else {
        await PaymentOrder.findOneAndUpdate(
          { orderId: input.orderId },
          {
            $set: {
              status: "failed",
              lastError: "payment_request_write_failed",
            },
          },
        );
        throw createErr;
      }
    }
  }

  // 5. Confirm DB user exists & grant permanent PRO entitlement BEFORE marking fulfilled
  const updatedUser = await User.findByIdAndUpdate(
    userId,
    {
      $set: { isPremium: true, premiumExpiryDate: null },
      $addToSet: { roles: "PREMIUM" },
    },
    { new: true },
  )
    .select("_id isPremium roles")
    .lean();

  if (!updatedUser) {
    await PaymentOrder.findOneAndUpdate(
      { orderId: input.orderId },
      { $set: { status: "failed", lastError: "user_not_found" } },
    );
    return {
      ok: false,
      status: 404,
      code: "user_not_found",
      error: "Order owner account no longer exists.",
    };
  }

  const entitled =
    Boolean(updatedUser.isPremium) &&
    Array.isArray(updatedUser.roles) &&
    updatedUser.roles.includes("PREMIUM");

  if (!entitled) {
    await PaymentOrder.findOneAndUpdate(
      { orderId: input.orderId },
      { $set: { status: "failed", lastError: "entitlement_not_persisted" } },
    );
    return {
      ok: false,
      status: 500,
      code: "entitlement_failed",
      error: "Could not confirm PRO entitlement update. Please retry.",
    };
  }

  // 6. Finalize state machine to "fulfilled"
  await PaymentOrder.findOneAndUpdate(
    { orderId: input.orderId, paymentId: input.paymentId },
    {
      $set: {
        status: "fulfilled",
        fulfilledAt: new Date(),
        lastError: "",
      },
    },
  );

  // 7. Send welcome notification AT MOST ONCE across concurrent verify + webhook calls
  const notifClaim = await PaymentOrder.findOneAndUpdate(
    { orderId: input.orderId, notificationSentAt: null },
    { $set: { notificationSentAt: new Date() } },
    { new: true },
  ).lean();

  if (notifClaim) {
    try {
      await Notification.create({
        type: "PERSONAL",
        recipient: userId,
        title: "Welcome to CSwithBS Lifetime PRO!",
        message: `Your Razorpay payment (${input.paymentId}) has been verified automatically. Your permanent PRO access is now active.`,
        link: "/courses",
      });
    } catch (notifErr) {
      console.error("Failed to create PRO welcome notification:", notifErr);
    }
  }

  return {
    ok: true,
    alreadyFulfilled: false,
    orderId: input.orderId,
    paymentId: input.paymentId,
    userId,
  };
}
