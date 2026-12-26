import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Gallery from '@/models/Gallery';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { revalidatePath } from 'next/cache';
import { pickAllowedFields } from '@/lib/security';

// GET all active gallery items for the public
export async function GET(request: Request) {
    try {
        const { searchParams } = new URL(request.url);
        const adminView = searchParams.get('admin') === 'true';

        let query: Record<string, unknown> = { isActive: true };
        if (adminView) {
            const session = await getServerSession(authOptions);
            const user = session?.user as { roles?: string[] } | undefined;
            const isAdmin = Array.isArray(user?.roles) && user.roles.some((r) =>
                ['ADMIN', 'SUPER_ADMIN'].includes(String(r).toUpperCase())
            );
            if (!session || !isAdmin) {
                return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
            }
            query = {};
        }

        await dbConnect();
        const galleryItems = await Gallery.find(query).sort({ order: 1, createdAt: -1 }).populate('uploadedBy', 'name image');
        
        return NextResponse.json(galleryItems);
    } catch {
        return NextResponse.json({ error: 'Failed to load gallery' }, { status: 500 });
    }
}

// POST new gallery item (Admins only)
export async function POST(request: Request) {
    try {
        const session = await getServerSession(authOptions);
        const user = session?.user as any;

        if (!session || !user?.roles?.some((r: string) => ['ADMIN', 'SUPER_ADMIN'].includes(r))) {
            return NextResponse.json({ error: 'Unauthorized: Only admins can manage the gallery' }, { status: 403 });
        }

        const rawBody = await request.json();
        const body = pickAllowedFields<Record<string, unknown>>(rawBody, [
            'title', 'description', 'imageUrl', 'category', 'order', 'isActive', 'date', 'location', 'tags'
        ]);
        
        if (!body.imageUrl) {
            return NextResponse.json({ error: 'Image URL is required' }, { status: 400 });
        }

        await dbConnect();
        
        const newGalleryItem = await Gallery.create({
            ...body,
            uploadedBy: user.id
        });

        revalidatePath('/gallery');

        return NextResponse.json(newGalleryItem, { status: 201 });
    } catch (error) {
        console.error('POST /api/gallery failed:', error);
        return NextResponse.json({ error: 'Failed to create gallery item' }, { status: 500 });
    }
}
