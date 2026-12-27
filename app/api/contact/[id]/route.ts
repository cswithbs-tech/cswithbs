import mongoose from 'mongoose';
import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Contact from '@/models/Contact';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !((session.user as any)?.roles || []).some((r: string) => ['ADMIN', 'SUPER_ADMIN'].includes(r))) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: 'Invalid message ID' }, { status: 400 });
    }
    await dbConnect();
    
    await Contact.findByIdAndDelete(id);

    return NextResponse.json({ message: 'Message deleted' });
  } catch (error) {
    console.error('DELETE /api/contact/[id] failed:', error);
    return NextResponse.json({ error: 'Failed to delete message' }, { status: 500 });
  }
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
    try {
      const session = await getServerSession(authOptions);
      if (!session || !((session.user as any)?.roles || []).some((r: string) => ['ADMIN', 'SUPER_ADMIN'].includes(r))) {
          return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
      }
  
      const { id } = await params;
      if (!mongoose.Types.ObjectId.isValid(id)) {
          return NextResponse.json({ error: 'Invalid message ID' }, { status: 400 });
      }
      const { read } = await req.json();

      await dbConnect();
      
      const updated = await Contact.findByIdAndUpdate(id, { read }, { new: true });
  
      return NextResponse.json(updated);
    } catch (error) {
      console.error('PATCH /api/contact/[id] failed:', error);
      return NextResponse.json({ error: 'Failed to update message' }, { status: 500 });
    }
}
