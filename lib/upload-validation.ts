import crypto from "node:crypto";
import sharp from "sharp";

export const MAX_IMAGE_WIDTH = 8000;
export const MAX_IMAGE_HEIGHT = 8000;
export const MAX_IMAGE_PIXELS = 40_000_000; // 40 MP

const EXPECTED_FORMATS_BY_MIME: Record<string, readonly string[]> = {
  "image/jpeg": ["jpeg"],
  "image/png": ["png"],
  "image/webp": ["webp"],
  "image/gif": ["gif"],
  "image/avif": ["heif", "avif"],
};

export function computeContentHash(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export function validateImageDimensions(
  width: number | undefined,
  height: number | undefined,
): { ok: true } | { ok: false; reason: string } {
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return { ok: false, reason: "Image dimensions could not be verified." };
  }
  if (width > MAX_IMAGE_WIDTH || height > MAX_IMAGE_HEIGHT) {
    return {
      ok: false,
      reason: `Image dimensions exceed maximum allowed (${MAX_IMAGE_WIDTH}x${MAX_IMAGE_HEIGHT}).`,
    };
  }
  if (width * height > MAX_IMAGE_PIXELS) {
    return {
      ok: false,
      reason: "Image resolution exceeds maximum allowed pixel count (40 MP).",
    };
  }
  return { ok: true };
}

export type ImageValidationResult =
  | { ok: true; width: number; height: number; format: string }
  | { ok: false; reason: string };

/**
 * Fully decodes an image buffer with Sharp under strict pixel limits
 * to catch corrupted files, decompression bombs, and MIME/content mismatches.
 */
export async function validateDecodedImage(
  buffer: Buffer,
  declaredMime: string,
): Promise<ImageValidationResult> {
  const expectedFormats = EXPECTED_FORMATS_BY_MIME[declaredMime];
  if (!expectedFormats) {
    return { ok: false, reason: "Unsupported image format." };
  }

  try {
    const instance = sharp(buffer, {
      limitInputPixels: MAX_IMAGE_PIXELS,
      failOn: "error",
      sequentialRead: true,
    });
    const meta = await instance.metadata();
    const detectedFormat = (meta.format || "").toLowerCase();

    if (!expectedFormats.includes(detectedFormat)) {
      return {
        ok: false,
        reason: "Image content format does not match declared MIME type.",
      };
    }

    const dimCheck = validateImageDimensions(meta.width, meta.height);
    if (!dimCheck.ok) {
      return dimCheck;
    }

    // Force full pixel decode (rejects truncated/corrupt payloads that only have valid headers)
    await instance.stats();

    return {
      ok: true,
      width: meta.width!,
      height: meta.height!,
      format: detectedFormat === "heif" && declaredMime === "image/avif" ? "avif" : detectedFormat,
    };
  } catch {
    return {
      ok: false,
      reason: "Image file is corrupted, truncated, or exceeds safe decoding limits.",
    };
  }
}
