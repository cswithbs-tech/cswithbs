import mongoose from "mongoose";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import cloudinary from "@/lib/cloudinary";
import PaymentRequest from "@/models/PaymentRequest";
import User from "@/models/User";
import {
  canViewPaymentScreenshot,
  isSafeLegacyCloudinaryUrl,
} from "@/lib/payment-screenshot";

export const dynamic = "force-dynamic";

const SIGNED_URL_TTL_SECONDS = 300; // 5 minutes

const PRIVATE_RESPONSE_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
};

export async function GET(
  _req: Request,
  props: { params: Promise<{ id: string }> },
) {
  try {
    const session = await getServerSession(authOptions);
    const sessionUserId = (session?.user as { id?: string } | undefined)?.id;
    if (!session || !sessionUserId || !mongoose.Types.ObjectId.isValid(sessionUserId)) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: PRIVATE_RESPONSE_HEADERS },
      );
    }

    const { id } = await props.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json(
        { error: "Payment request not found" },
        { status: 404, headers: PRIVATE_RESPONSE_HEADERS },
      );
    }

    await dbConnect();

    // Always re-read live roles from MongoDB so revoked admins lose access immediately
    const dbUser = await User.findById(sessionUserId).select("_id roles").lean();
    if (!dbUser) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: PRIVATE_RESPONSE_HEADERS },
      );
    }

    const paymentReq = await PaymentRequest.findById(id)
      .select("user screenshotUrl screenshotPublicId screenshotFormat screenshotDeliveryType")
      .lean();
    if (!paymentReq) {
      return NextResponse.json(
        { error: "Payment request not found" },
        { status: 404, headers: PRIVATE_RESPONSE_HEADERS },
      );
    }

    const allowed = canViewPaymentScreenshot(
      { id: dbUser._id.toString(), roles: dbUser.roles },
      String(paymentReq.user),
    );
    if (!allowed) {
      return NextResponse.json(
        { error: "Forbidden" },
        { status: 403, headers: PRIVATE_RESPONSE_HEADERS },
      );
    }

    if (paymentReq.screenshotPublicId) {
      const deliveryType =
        paymentReq.screenshotDeliveryType === "private"
          ? "private"
          : paymentReq.screenshotDeliveryType === "upload"
            ? "upload"
            : "authenticated";
      const format = (paymentReq.screenshotFormat || "png").toLowerCase();
      const expiresAt = Math.floor(Date.now() / 1000) + SIGNED_URL_TTL_SECONDS;

      const signedUrl = cloudinary.utils.private_download_url(
        paymentReq.screenshotPublicId,
        format,
        {
          resource_type: "image",
          type: deliveryType,
          expires_at: expiresAt,
          attachment: false,
        },
      );

      return NextResponse.redirect(signedUrl, {
        status: 302,
        headers: PRIVATE_RESPONSE_HEADERS,
      });
    }

    // Refuse redirecting to legacy public `upload` URLs unless explicitly opted in during migration
    if (isSafeLegacyCloudinaryUrl(paymentReq.screenshotUrl)) {
      if (process.env.ALLOW_LEGACY_PUBLIC_SCREENSHOTS === "true") {
        return NextResponse.redirect(paymentReq.screenshotUrl, {
          status: 302,
          headers: PRIVATE_RESPONSE_HEADERS,
        });
      }
      return NextResponse.json(
        {
          error:
            "Legacy public screenshot must be migrated to authenticated Cloudinary storage or deleted.",
        },
        { status: 410, headers: PRIVATE_RESPONSE_HEADERS },
      );
    }

    return NextResponse.json(
      { error: "No screenshot available" },
      { status: 404, headers: PRIVATE_RESPONSE_HEADERS },
    );
  } catch (error) {
    console.error("Failed to serve payment screenshot:", error);
    return NextResponse.json(
      { error: "Failed to load screenshot" },
      { status: 500, headers: PRIVATE_RESPONSE_HEADERS },
    );
  }
}
