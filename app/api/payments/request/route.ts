import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import PaymentRequest from "@/models/PaymentRequest";
import User from "@/models/User";
import cloudinary from "@/lib/cloudinary";
import { getSiteSettings } from "@/lib/settings";
import {
  getClientIp,
  isValidUploadMagicBytes,
  PayloadTooLargeError,
  readBodyWithinLimit,
} from "@/lib/security";
import { checkSharedRateLimit } from "@/lib/rate-limit";
import { getPaymentScreenshotApiUrl } from "@/lib/payment-screenshot";
import { validateDecodedImage } from "@/lib/upload-validation";
import {
  getPaymentReferenceCode,
  hasActiveProAccess,
  parseProPaymentConfig,
} from "@/lib/pro-settings";

export const dynamic = "force-dynamic";

interface SessionUser {
  id?: string;
  email?: string;
  isPremium?: boolean;
}

const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);
const MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024;
const MAX_MULTIPART_REQUEST_BYTES = 5 * 1024 * 1024;
const MAX_JSON_REQUEST_BYTES = 16 * 1024;
const MAX_REQUESTS_PER_24H = 3;
const UTR_REGEX = /^[A-Z0-9]{10,22}$/;

function isValidUtr(value: string): boolean {
  if (!UTR_REGEX.test(value)) return false;
  const digitCount = (value.match(/\d/g) || []).length;
  return digitCount >= 6;
}

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    const sessionUser = session?.user as SessionUser | undefined;
    if (!session || !sessionUser?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    await dbConnect();
    const requests = await PaymentRequest.find({ user: sessionUser.id })
      .sort({ createdAt: -1 })
      .limit(5)
      .lean();

    const serialized = requests.map((r) => ({
      _id: String(r._id),
      method: r.method,
      amountLabel: r.amountLabel,
      utrNumber: r.utrNumber,
      referenceCode:
        r.referenceCode || getPaymentReferenceCode(sessionUser.id),
      screenshotUrl: getPaymentScreenshotApiUrl(r),
      note: r.note || "",
      status: r.status,
      adminNote: r.adminNote || "",
      createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : null,
      reviewedAt: r.reviewedAt ? new Date(r.reviewedAt).toISOString() : null,
    }));

    return NextResponse.json({ requests: serialized });
  } catch (error) {
    console.error("Failed to load payment requests:", error);
    return NextResponse.json(
      { error: "Failed to load payment requests" },
      { status: 500 },
    );
  }
}

export async function POST(req: Request) {
  let uploadedPublicId: string | null = null;

  try {
    const session = await getServerSession(authOptions);
    const sessionUser = session?.user as SessionUser | undefined;
    if (!session || !sessionUser?.id) {
      return NextResponse.json(
        { error: "Please log in before submitting a payment request." },
        { status: 401 },
      );
    }

    // Enforce shared rate limiting by account + IP BEFORE settings/DB/body parsing
    const ip = getClientIp(req);
    const [acctRl, ipRl] = await Promise.all([
      checkSharedRateLimit(`payment-req:${sessionUser.id}`, 10, 15 * 60 * 1000),
      checkSharedRateLimit(`payment-req-ip:${ip}`, 20, 15 * 60 * 1000),
    ]);
    if (!acctRl.allowed || !ipRl.allowed) {
      const retryAfter = Math.max(acctRl.retryAfterSeconds, ipRl.retryAfterSeconds);
      return NextResponse.json(
        { error: "Too many payment submission attempts. Please wait and try again." },
        { status: 429, headers: { "Retry-After": String(retryAfter) } },
      );
    }

    // Enforce declared request size BEFORE settings/DB/body parsing
    const contentType = req.headers.get("content-type") || "";
    const isMultipart = contentType.includes("multipart/form-data");
    const maxRequestBytes = isMultipart
      ? MAX_MULTIPART_REQUEST_BYTES
      : MAX_JSON_REQUEST_BYTES;
    const contentLengthHeader = req.headers.get("content-length");
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > maxRequestBytes) {
        return NextResponse.json(
          {
            error: isMultipart
              ? "Screenshot upload request is too large (max 4 MB)."
              : "Request payload is too large.",
          },
          { status: 413 },
        );
      }
    }

    const settings = await getSiteSettings();
    const config = parseProPaymentConfig(settings);
    if (!config.paymentsEnabled || !config.upiEnabled) {
      return NextResponse.json(
        { error: "UPI payment requests are currently disabled." },
        { status: 403 },
      );
    }

    await dbConnect();
    const dbUser = await User.findById(sessionUser.id)
      .select("isPremium roles premiumExpiryDate")
      .lean();
    if (!dbUser) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }
    if (
      hasActiveProAccess({
        isPremium: dbUser.isPremium,
        roles: dbUser.roles as string[],
        premiumExpiryDate: dbUser.premiumExpiryDate,
      })
    ) {
      return NextResponse.json(
        { error: "Your account already has active PRO access." },
        { status: 400 },
      );
    }

    const existingPending = await PaymentRequest.findOne({
      user: sessionUser.id,
      status: "pending",
    }).lean();
    if (existingPending) {
      return NextResponse.json(
        {
          error:
            "You already have a pending payment request under review. Please wait for verification.",
        },
        { status: 409 },
      );
    }

    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const recentCount = await PaymentRequest.countDocuments({
      user: sessionUser.id,
      createdAt: { $gte: twentyFourHoursAgo },
    });
    if (recentCount >= MAX_REQUESTS_PER_24H) {
      return NextResponse.json(
        {
          error:
            "Too many payment submissions in the last 24 hours. Please try again later or contact support.",
        },
        { status: 429 },
      );
    }

    let rawBody: Uint8Array;
    try {
      rawBody = await readBodyWithinLimit(req, maxRequestBytes);
    } catch (readErr) {
      if (readErr instanceof PayloadTooLargeError) {
        return NextResponse.json(
          {
            error: isMultipart
              ? "Screenshot upload request is too large (max 4 MB)."
              : "Request payload is too large.",
          },
          { status: 413 },
        );
      }
      return NextResponse.json(
        { error: "Failed to read request payload." },
        { status: 400 },
      );
    }

    let utrNumber = "";
    let note = "";
    let screenshotPublicId = "";
    let screenshotFormat = "";
    let pendingFile: File | null = null;

    if (isMultipart) {
      const formData = await new Response(Buffer.from(rawBody), {
        headers: { "content-type": contentType },
      }).formData();
      utrNumber = String(formData.get("utrNumber") || "")
        .replace(/\s+/g, "")
        .toUpperCase();
      note = String(formData.get("note") || "").trim().slice(0, 300);

      const file = formData.get("screenshot");
      if (file instanceof File && file.size > 0) {
        if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
          return NextResponse.json(
            { error: "Screenshot must be JPEG, PNG, WEBP, GIF, or AVIF." },
            { status: 400 },
          );
        }
        if (file.size > MAX_SCREENSHOT_BYTES) {
          return NextResponse.json(
            { error: "Screenshot must be 4 MB or smaller." },
            { status: 413 },
          );
        }
        pendingFile = file;
      }
    } else {
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(Buffer.from(rawBody).toString("utf8")) as Record<string, unknown>;
      } catch {
        return NextResponse.json(
          { error: "Invalid request payload." },
          { status: 400 },
        );
      }
      utrNumber = String(body.utrNumber || "")
        .replace(/\s+/g, "")
        .toUpperCase();
      note = String(body.note || "").trim().slice(0, 300);
      // Ignore arbitrary client-supplied screenshot URLs for security.
      screenshotPublicId = "";
      screenshotFormat = "";
    }

    // Validate UTR and duplicate BEFORE uploading screenshot to Cloudinary (prevents orphaned assets)
    if (!isValidUtr(utrNumber)) {
      return NextResponse.json(
        {
          error:
            "Please enter a valid 10–22 character UTR / Transaction ID (e.g. 12-digit UPI reference number).",
        },
        { status: 400 },
      );
    }

    const duplicateUtr = await PaymentRequest.findOne({ utrNumber }).lean();
    if (duplicateUtr) {
      return NextResponse.json(
        {
          error:
            "This UTR / Transaction ID has already been submitted. If you believe this is a mistake, please contact us on WhatsApp.",
        },
        { status: 409 },
      );
    }

    if (pendingFile) {
      const buffer = Buffer.from(await pendingFile.arrayBuffer());
      if (!isValidUploadMagicBytes(buffer, pendingFile.type)) {
        return NextResponse.json(
          { error: "Invalid image file content. Please upload a valid screenshot." },
          { status: 400 },
        );
      }

      const decoded = await validateDecodedImage(buffer, pendingFile.type);
      if (!decoded.ok) {
        return NextResponse.json(
          { error: decoded.reason },
          { status: 400 },
        );
      }

      const uploaded = await new Promise<{ public_id: string; format: string }>(
        (resolve, reject) => {
          cloudinary.uploader
            .upload_stream(
              {
                folder: "cswithbs/payment_proofs",
                resource_type: "image",
                type: "authenticated",
              },
              (err, result) => {
                if (err || !result?.public_id) {
                  reject(err || new Error("Upload failed"));
                } else {
                  resolve({
                    public_id: result.public_id,
                    format: (
                      result.format ||
                      pendingFile.type.split("/")[1] ||
                      "png"
                    ).toLowerCase(),
                  });
                }
              },
            )
            .end(buffer);
        },
      );
      screenshotPublicId = uploaded.public_id;
      screenshotFormat = uploaded.format;
      uploadedPublicId = uploaded.public_id;
    }

    const referenceCode = getPaymentReferenceCode(sessionUser.id);

    const created = await PaymentRequest.create({
      user: sessionUser.id,
      method: "upi_request",
      amountLabel: config.priceLabel,
      utrNumber,
      referenceCode,
      screenshotUrl: "",
      screenshotPublicId,
      screenshotFormat,
      screenshotDeliveryType: "authenticated",
      note,
      status: "pending",
    });

    uploadedPublicId = null;

    return NextResponse.json(
      {
        message: "Payment proof submitted! We will verify and activate your Lifetime PRO access soon.",
        request: {
          _id: String(created._id),
          method: created.method,
          amountLabel: created.amountLabel,
          utrNumber: created.utrNumber,
          referenceCode: created.referenceCode || referenceCode,
          screenshotUrl: getPaymentScreenshotApiUrl(created),
          note: created.note || "",
          status: created.status,
          adminNote: "",
          createdAt: created.createdAt.toISOString(),
          reviewedAt: null,
        },
      },
      { status: 201 },
    );
  } catch (error: unknown) {
    if (uploadedPublicId) {
      try {
        await cloudinary.uploader.destroy(uploadedPublicId, {
          resource_type: "image",
          type: "authenticated",
        });
      } catch (cleanupError) {
        console.error("Failed to clean up orphaned payment screenshot:", cleanupError);
      }
    }
    const mongoError = error as { code?: number; keyPattern?: Record<string, number> };
    if (mongoError?.code === 11000) {
      const isPendingDup = Boolean(mongoError.keyPattern?.user);
      return NextResponse.json(
        {
          error: isPendingDup
            ? "You already have a pending payment request under review. Please wait for verification."
            : "This UTR / Transaction ID has already been submitted.",
        },
        { status: 409 },
      );
    }
    console.error("Failed to submit payment request:", error);
    return NextResponse.json(
      { error: "Failed to submit payment request" },
      { status: 500 },
    );
  }
}
