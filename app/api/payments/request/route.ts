import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import PaymentRequest from "@/models/PaymentRequest";
import User from "@/models/User";
import cloudinary from "@/lib/cloudinary";
import { getSiteSettings } from "@/lib/settings";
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

function isValidImageBuffer(buf: Buffer): boolean {
  if (buf.length < 12) return false;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  // PNG: 89 50 4E 47
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return true;
  }
  // GIF: GIF87a / GIF89a
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    return true;
  }
  // WEBP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return true;
  }
  // AVIF / HEIF: ....ftyp + valid image brand (avif, avis, heic, heix, mif1, msf1)
  if (
    buf[4] === 0x66 &&
    buf[5] === 0x74 &&
    buf[6] === 0x79 &&
    buf[7] === 0x70
  ) {
    const brand = buf.subarray(8, 12).toString("ascii").toLowerCase();
    return ["avif", "avis", "heic", "heix", "hevc", "hevx", "mif1", "msf1"].includes(
      brand,
    );
  }
  return false;
}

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
      screenshotUrl: r.screenshotUrl || "",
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

    const contentType = req.headers.get("content-type") || "";
    const contentLengthHeader = req.headers.get("content-length");
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      const maxRequestBytes = contentType.includes("multipart/form-data")
        ? MAX_MULTIPART_REQUEST_BYTES
        : MAX_JSON_REQUEST_BYTES;
      if (Number.isFinite(contentLength) && contentLength > maxRequestBytes) {
        return NextResponse.json(
          {
            error: contentType.includes("multipart/form-data")
              ? "Screenshot upload request is too large (max 4 MB)."
              : "Request payload is too large.",
          },
          { status: 413 },
        );
      }
    }

    let utrNumber = "";
    let note = "";
    let screenshotUrl = "";
    let pendingFile: File | null = null;

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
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
        body = (await req.json()) as Record<string, unknown>;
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
      screenshotUrl = "";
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
      if (!isValidImageBuffer(buffer)) {
        return NextResponse.json(
          { error: "Invalid image file content. Please upload a valid screenshot." },
          { status: 400 },
        );
      }

      const uploaded = await new Promise<{ secure_url: string; public_id: string }>(
        (resolve, reject) => {
          cloudinary.uploader
            .upload_stream(
              {
                folder: "cswithbs/payment_proofs",
                resource_type: "image",
              },
              (err, result) => {
                if (err || !result?.secure_url || !result?.public_id) {
                  reject(err || new Error("Upload failed"));
                } else {
                  resolve({
                    secure_url: result.secure_url,
                    public_id: result.public_id,
                  });
                }
              },
            )
            .end(buffer);
        },
      );
      screenshotUrl = uploaded.secure_url;
      uploadedPublicId = uploaded.public_id;
    }

    const referenceCode = getPaymentReferenceCode(sessionUser.id);

    const created = await PaymentRequest.create({
      user: sessionUser.id,
      method: "upi_request",
      amountLabel: config.priceLabel,
      utrNumber,
      referenceCode,
      screenshotUrl,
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
          screenshotUrl: created.screenshotUrl || "",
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
