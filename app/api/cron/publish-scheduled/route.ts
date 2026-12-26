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

        // Atomically transition posts still in 'scheduled' state to prevent duplicate concurrent publishes
        const updatedPosts = await Promise.all(
            postsToPublish.map(post =>
                Post.findOneAndUpdate(
                    { _id: post._id, status: 'scheduled' },
                    { $set: { status: 'published' } },
                    { new: true }
                )
            )
        );
        const published = updatedPosts.filter((p): p is NonNullable<typeof p> => Boolean(p));

        if (published.length > 0) {
            // Revalidate Cache so they appear on the homepage immediately
            revalidatePath('/');
            revalidatePath('/blog');
            revalidatePath('/feed.xml');
        }

        return NextResponse.json({ 
            success: true, 
            count: published.length,
            ids: published.map(p => p._id)
        });

    } catch (error) {
        console.error("Cron Error:", error);
        return NextResponse.json({ error: 'Scheduled publishing failed' }, { status: 500 });
    }
}
