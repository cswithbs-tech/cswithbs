import { NextResponse } from 'next/server';
import cloudinary from '@/lib/cloudinary';
import dbConnect from '@/lib/db';
import Media from '@/models/Media';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    const user = session?.user as any;
    
    if (!session || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const formData = await request.formData();
    const file = formData.get('file') as File;
    const rawFolder = (formData.get('folder') as string) || 'general';

    const allowedFolders = ['avatars', 'posts', 'resources', 'general', 'gallery'];
    const folderName = allowedFolders.includes(rawFolder) ? rawFolder : 'general';
    const targetFolder = `cswithbs/${folderName}`;

    // Non-staff users may only upload their own avatar
    const roles: string[] = Array.isArray(user.roles) ? user.roles : [];
    const isStaff = roles.some((r) => ['ADMIN', 'SUPER_ADMIN', 'WRITER', 'EDITOR'].includes(r.toUpperCase()));
    if (!isStaff && folderName !== 'avatars') {
      return NextResponse.json({ error: 'Forbidden: Only writers and admins can upload to this folder.' }, { status: 403 });
    }

    if (!file) {
      return NextResponse.json(
        { error: 'No file received.' },
        { status: 400 }
      );
    }

    // Validate MIME type & file size
    const allowedImageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];
    const allowedStaffTypes = [...allowedImageTypes, 'application/pdf'];
    const allowedTypes = folderName === 'avatars' ? allowedImageTypes : allowedStaffTypes;

    if (!allowedTypes.includes(file.type)) {
      return NextResponse.json(
        { error: `Unsupported file type (${file.type || 'unknown'}). Allowed: ${folderName === 'avatars' ? 'JPEG, PNG, WEBP, GIF, AVIF' : 'Images and PDF'}.` },
        { status: 400 }
      );
    }

    const maxBytes = folderName === 'avatars' ? 4 * 1024 * 1024 : 25 * 1024 * 1024;
    if (file.size > maxBytes) {
      return NextResponse.json(
        { error: `File too large. Maximum size is ${folderName === 'avatars' ? '4 MB' : '25 MB'}.` },
        { status: 413 }
      );
    }

    await dbConnect();

    // Convert file to buffer
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Prevent duplicate uploads: check if file with same filename & size already exists
    const existingMedia = await Media.findOne({
      filename: file.name,
      size: buffer.length,
    }).lean();

    if (existingMedia) {
      return NextResponse.json({
        url: existingMedia.url,
        public_id: existingMedia.publicId,
        media_id: existingMedia._id,
        isExisting: true,
        message: `File "${file.name}" is already in your Media Library. Reusing existing file.`,
      });
    }

    // Upload to Cloudinary
    // We use a promise wrapper because cloudinary.uploader.upload_stream accepts a callback
    const result = await new Promise<any>((resolve, reject) => {
      cloudinary.uploader.upload_stream(
        {
          folder: targetFolder,
          resource_type: "auto",
        },
        (error, result) => {
          if (error) {
            reject(error);
          } else {
            resolve(result);
          }
        }
      ).end(buffer);
    });

    // Save to Database
    const newMedia = await Media.create({
        url: result.secure_url,
        publicId: result.public_id,
        filename: file.name,
        format: result.format,
        size: result.bytes,
        width: result.width,
        height: result.height,
        folder: folderName,
        altText: '',
        uploadedBy: user.id
    });

    return NextResponse.json({ 
        url: result.secure_url,
        public_id: result.public_id,
        media_id: newMedia._id
    });

  } catch (error: any) {
    console.error('Upload Error:', error);
    return NextResponse.json(
      { error: error.message || 'Something went wrong.' },
      { status: 500 }
    );
  }
}
