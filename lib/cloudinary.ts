import { v2 as cloudinary } from 'cloudinary';

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

export function extractCloudinaryPublicId(url: string): string | null {
  try {
    const match = url.match(/\/upload\/(?:v\d+\/)?(.+?)(?:\.[^.?#]+)?(?:[?#].*)?$/);
    return match?.[1] ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

export async function deleteCloudinaryImageByUrl(url?: string | null): Promise<boolean> {
  if (!url || !url.includes("cloudinary.com")) return false;
  const publicId = extractCloudinaryPublicId(url);
  if (!publicId) return false;
  try {
    await cloudinary.uploader.destroy(publicId, { resource_type: "image" });
    return true;
  } catch (error) {
    console.error("Failed to delete Cloudinary image:", publicId, error);
    return false;
  }
}

export default cloudinary;
