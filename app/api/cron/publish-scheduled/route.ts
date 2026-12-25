import crypto from 'crypto';
import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Post from '@/models/Post';
import { revalidatePath } from 'next/cache';
import { CRON_JOBS_ENABLED, disabledFeatureResponse } from '@/lib/features';

// This route is called by an external Cron Service (e.g. GitHub Actions, Cron-Job.org)
export async function GET(request: Request) {
    if (!CRON_JOBS_ENABLED) {
        return disabledFeatureResponse('Automatic cron jobs');
    }

    try {
        // SECURITY CHECK
        // CRON_SECRET must be explicitly configured in environment variables
        const CRON_SECRET = process.env.CRON_SECRET?.trim();
        if (!CRON_SECRET) {
            return NextResponse.json({ error: 'Cron secret not configured' }, { status: 503 });
        }

        const authHeader = request.headers.get('authorization');
        const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

        const tokenBuf = Buffer.from(bearerToken, 'utf8');
        const secretBuf = Buffer.from(CRON_SECRET, 'utf8');
        const authorized =
            tokenBuf.length === secretBuf.length &&
            crypto.timingSafeEqual(tokenBuf, secretBuf);

        if (!authorized) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        await dbConnect();

        const now = new Date();

        // Find posts that are 'scheduled' AND their date has passed
        const postsToPublish = await Post.find({
            status: 'scheduled',
            scheduledPublishDate: { $lte: now }
        });

        if (postsToPublish.length === 0) {
             return NextResponse.json({ message: 'No posts to publish', count: 0 });
        }

        // Update them all to 'published'
        // We do this individually to ensure hooks or revalidation works if needed, usually redundant but safer
        const updatePromises = postsToPublish.map(post => 
            Post.findByIdAndUpdate(post._id, { status: 'published' })
        );

        await Promise.all(updatePromises);

        // Revalidate Cache so they appear on the homepage immediately
        revalidatePath('/');
        revalidatePath('/blog');
        revalidatePath('/feed.xml'); // Re-generate RSS if applicable

        return NextResponse.json({ 
            success: true, 
            count: postsToPublish.length,
            ids: postsToPublish.map(p => p._id)
        });

    } catch (error: any) {
        console.error("Cron Error:", error);
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}
