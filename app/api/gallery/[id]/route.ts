import mongoose from 'mongoose';
import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Gallery from '@/models/Gallery';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { revalidatePath } from 'next/cache';
import { pickAllowedFields } from '@/lib/security';

// UPDATE gallery item
export async function PATCH(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await getServerSession(authOptions);
        const user = session?.user as any;
        if (!session || !user?.roles?.some((r: string) => ['ADMIN', 'SUPER_ADMIN'].includes(r))) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
        }

        const { id } = await params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return NextResponse.json({ error: 'Invalid item ID' }, { status: 400 });
        }
        const rawBody = await request.json();
        const body = pickAllowedFields<Record<string, any>>(rawBody, [
            'title', 'description', 'imageUrl', 'publicId', 'isActive', 'order'
        ]);
        
        await dbConnect();
        const updatedItem = await Gallery.findByIdAndUpdate(id, body, { new: true });
        
        if (!updatedItem) {
            return NextResponse.json({ error: 'Item not found' }, { status: 404 });
        }

        revalidatePath('/gallery');
        return NextResponse.json(updatedItem);
    } catch (error) {
        console.error('PATCH /api/gallery/[id] failed:', error);
        return NextResponse.json({ error: 'Failed to update item' }, { status: 500 });
    }
}

// DELETE gallery item
export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await getServerSession(authOptions);
        const user = session?.user as any;
        if (!session || !user?.roles?.some((r: string) => ['ADMIN', 'SUPER_ADMIN'].includes(r))) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
        }

        const { id } = await params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return NextResponse.json({ error: 'Invalid item ID' }, { status: 400 });
        }
        
        await dbConnect();
        const deletedItem = await Gallery.findByIdAndDelete(id);
        
        if (!deletedItem) {
            return NextResponse.json({ error: 'Item not found' }, { status: 404 });
        }

        revalidatePath('/gallery');
        return NextResponse.json({ message: 'Deleted successfully' });
    } catch (error) {
        console.error('DELETE /api/gallery/[id] failed:', error);
        return NextResponse.json({ error: 'Failed to delete item' }, { status: 500 });
    }
}
