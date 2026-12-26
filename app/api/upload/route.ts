import { NextResponse } from "next/server";
import cloudinary from "@/lib/cloudinary";
import dbConnect from "@/lib/db";
import Media from "@/models/Media";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { isStaff } from "@/lib/authz";
import { checkRateLimit, isValidUploadMagicBytes } from "@/lib/security";

const ALLOWED_FOLDERS = new Set([
  "avatars",
  "posts",
  "resources",
  "general",
  "gallery",
]);
const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);
const ALLOWED_STAFF_TYPES = new Set([...ALLOWED_IMAGE_TYPES, "application/pdf"]);

function sanitizeFilename(name: string): string {
  const base = name.split(/[/\\]/).pop() || "upload";
  return base.replace(/[^\w.\- ()]/g, "_").slice(0, 120) || "upload";
}

const MAX_REQUEST_BYTES = 26 * 1024 * 1024; // 25 MB max file + multipart overhead

export async function POST(request: Request) {
  let uploadedAsset: { publicId: string; resourceType: "image" | "raw" } | null = null;

  try {
    const session = await getServerSession(authOptions);
    const user = session?.user as { id?: string; roles?: unknown; role?: unknown } | undefined;

    if (!session || !user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const rl = checkRateLimit(`upload:${user.id}`, 30, 10 * 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many uploads. Please wait a few minutes and try again." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } },
      );
    }

    const contentLengthHeader = request.headers.get("content-length");
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
        return NextResponse.json(
          { error: "Upload request exceeds maximum allowed size (25 MB)." },
          { status: 413 },
        );
      }
    }

    const formData = await request.formData();
    const file = formData.get("file");
    const rawFolder = String(formData.get("folder") || "general").trim();

    if (!ALLOWED_FOLDERS.has(rawFolder)) {
      return NextResponse.json(
        { error: "Invalid upload folder." },
        { status: 400 },
      );
    }
    const folderName = rawFolder;
    const targetFolder = `cswithbs/${folderName}`;

    // Non-staff users may only upload their own avatar
    if (!isStaff(user) && folderName !== "avatars") {
      return NextResponse.json(
        { error: "Forbidden: Only writers and admins can upload to this folder." },
        { status: 403 },
      );
    }

    if (!(file instanceof File) || file.size <= 0) {
      return NextResponse.json({ error: "No file received." }, { status: 400 });
    }

    const allowedTypes =
      folderName === "avatars" ? ALLOWED_IMAGE_TYPES : ALLOWED_STAFF_TYPES;

    if (!allowedTypes.has(file.type)) {
      return NextResponse.json(
        {
          error: `Unsupported file type (${file.type || "unknown"}). Allowed: ${
            folderName === "avatars"
              ? "JPEG, PNG, WEBP, GIF, AVIF"
              : "Images and PDF"
          }.`,
        },
        { status: 400 },
      );
    }

    const maxBytes =
      folderName === "avatars" ? 4 * 1024 * 1024 : 25 * 1024 * 1024;
    if (file.size > maxBytes) {
      return NextResponse.json(
        {
          error: `File too large. Maximum size is ${
            folderName === "avatars" ? "4 MB" : "25 MB"
          }.`,
        },
        { status: 413 },
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    if (!isValidUploadMagicBytes(buffer, file.type)) {
      return NextResponse.json(
        { error: "File content does not match its declared format." },
        { status: 400 },
      );
    }

    const safeFilename = sanitizeFilename(file.name);
    await dbConnect();

    // Scoped deduplication: only reuse existing files within the same user + folder
    const existingMedia = await Media.findOne({
      filename: safeFilename,
      size: buffer.length,
      folder: folderName,
      uploadedBy: user.id,
    }).lean();

    if (existingMedia) {
      return NextResponse.json({
        url: existingMedia.url,
        public_id: existingMedia.publicId,
        media_id: existingMedia._id,
        isExisting: true,
        message: `File "${safeFilename}" is already in your Media Library. Reusing existing file.`,
      });
    }

    const resourceType = file.type === "application/pdf" ? "raw" : "image";

    const result = await new Promise<{
      secure_url: string;
      public_id: string;
      format?: string;
      bytes?: number;
      width?: number;
      height?: number;
    }>((resolve, reject) => {
      cloudinary.uploader
        .upload_stream(
          {
            folder: targetFolder,
            resource_type: resourceType,
          },
          (error, uploadResult) => {
            if (error || !uploadResult?.secure_url) {
              reject(error || new Error("Upload failed"));
            } else {
              resolve(uploadResult);
            }
          },
        )
        .end(buffer);
    });

    uploadedAsset = { publicId: result.public_id, resourceType };

    const newMedia = await Media.create({
      url: result.secure_url,
      publicId: result.public_id,
      filename: safeFilename,
      format: result.format || (resourceType === "raw" ? "pdf" : ""),
      size: result.bytes || buffer.length,
      width: result.width,
      height: result.height,
      folder: folderName,
      altText: "",
      uploadedBy: user.id,
    });

    uploadedAsset = null;

    return NextResponse.json({
      url: result.secure_url,
      public_id: result.public_id,
      media_id: newMedia._id,
    });
  } catch (error) {
    if (uploadedAsset) {
      try {
        await cloudinary.uploader.destroy(uploadedAsset.publicId, {
          resource_type: uploadedAsset.resourceType,
        });
      } catch (cleanupError) {
        console.error("Failed to clean up orphaned Cloudinary upload:", cleanupError);
      }
    }
    console.error("Upload Error:", error);
    return NextResponse.json(
      { error: "Failed to upload file." },
      { status: 500 },
    );
  }
}
