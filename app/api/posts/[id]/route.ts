import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Post from '@/models/Post';
import PostRevision from '@/models/PostRevision';
import Notification from '@/models/Notification';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { revalidatePath } from 'next/cache';
import { pickAllowedFields } from '@/lib/security';

export async function GET(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params;
        await dbConnect();
        
        const post = await Post.findById(id).lean();
        if (!post) {
            return NextResponse.json({ error: "Post not found" }, { status: 404 });
        }

        const isScheduledLive =
            post.status === "scheduled" &&
            post.scheduledPublishDate &&
            new Date(post.scheduledPublishDate) <= new Date();
        const isLive = post.status === "published" || isScheduledLive;

        if (!isLive) {
            const session = await getServerSession(authOptions);
            const user = session?.user as any;
            const roles: string[] = Array.isArray(user?.roles) ? user.roles : [];
            const isStaff = roles.some((r) => ["ADMIN", "SUPER_ADMIN", "WRITER", "EDITOR"].includes(r.toUpperCase()));
            const isAuthor = user?.id && post.author?.toString() === user.id;

            if (!session || (!isStaff && !isAuthor)) {
                return NextResponse.json({ error: "Post not found" }, { status: 404 });
            }
        }

        return NextResponse.json(post);
    } catch (error: any) {
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}

export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await getServerSession(authOptions);
        const user = session?.user as any;
        
        if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const { id } = await params;
        await dbConnect();
        
        const post = await Post.findById(id);
        if (!post) {
            return NextResponse.json({ error: "Post not found" }, { status: 404 });
        }

        // PERMISSION CHECK
        // Super Admin: Can delete anything.
        // Others: Can ONLY delete their own posts.
        
        const canDelete = 
            user.roles?.includes('SUPER_ADMIN') || 
            user.roles?.includes('ADMIN') ||
            (post.author.toString() === user.id);

        if (!canDelete) {
            return NextResponse.json({ error: "Unauthorized: You can only delete your own posts." }, { status: 403 });
        }

        await Post.findByIdAndDelete(id);
        
        // BUST CACHE
        revalidatePath("/writers-hub/posts");
        revalidatePath(`/blog/${post.slug}`);
        revalidatePath("/");

        return NextResponse.json({ message: "Post deleted" });
    } catch (error: any) {
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}

export async function PATCH(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await getServerSession(authOptions);
        const user = session?.user as any;
        if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const { id } = await params;
        const rawBody = await request.json();
        const allowedPostFields = [
            'title', 'slug', 'excerpt', 'content', 'contentJson',
            'category', 'language', 'image', 'author', 'tags',
            'featured', 'status', 'scheduledPublishDate', 'isFreePreview',
            'isRestricted', 'seoTitle', 'seoDescription', 'canonicalUrl',
            'ogImage', 'noindex'
        ] as const;
        const body = pickAllowedFields<Record<string, any>>(rawBody, allowedPostFields);
        await dbConnect();

        const post = await Post.findById(id);
        if (!post) {
            return NextResponse.json({ error: "Post not found" }, { status: 404 });
        }

        // PERMISSION CHECK
        const canEdit = 
            user.roles?.includes('SUPER_ADMIN') || 
            user.roles?.includes('ADMIN') ||
            (post.author.toString() === user.id);

        if (!canEdit) {
            return NextResponse.json({ error: "Unauthorized: You can only edit your own posts." }, { status: 403 });
        }

        const isSuperOrAdmin = user?.roles?.includes('ADMIN') || user?.roles?.includes('SUPER_ADMIN');
        if (body.status === 'published' || body.status === 'scheduled') {
            if (!isSuperOrAdmin) {
                body.status = 'pending_approval';
            }
        }

        // VALIDATION UPDATES
        // If they are trying to publish, ensure requirements are met
        if (body.status === 'published') {
            // Merge existing data with update data to check completeness
            const merged = { ...post.toObject(), ...body };
            if (!merged.excerpt || !merged.content || !merged.image) {
                return NextResponse.json({ error: 'Cannot publish without Content, Excerpt, and Featured Image.' }, { status: 400 });
            }
        }

        if (body.status === 'scheduled') {
             // If scheduling, ensure they provided a date OR it already has one
             if (!body.scheduledPublishDate && !post.scheduledPublishDate) {
                 return NextResponse.json({ error: 'Cannot schedule without a date.' }, { status: 400 });
             }
             const merged = { ...post.toObject(), ...body };
             if (!merged.excerpt || !merged.content || !merged.image) {
                 return NextResponse.json({ error: 'Cannot schedule without Content, Excerpt, and Featured Image.' }, { status: 400 });
             }
        }

        // PERMISSION: Only Super Admin and Admin can change the Author
        if (!user.roles?.includes('SUPER_ADMIN') && !user.roles?.includes('ADMIN')) {
            delete body.author;
        } else if (!body.author) {
            delete body.author; // Prevent erasing the author if sent as empty string
        }

        // Recalculate read time if content is being updated
        if (body.content || body.contentJson) {
            let plainText = "";
            if (body.contentJson) {
                // Extract text from JSON
                const getText = (node: any): string => {
                    if (node.type === 'text') return node.text || '';
                    if (node.content && Array.isArray(node.content)) {
                        return node.content.map(getText).join(' ');
                    }
                    return '';
                };
                plainText = getText(body.contentJson);
            } else if (body.content) {
                plainText = body.content.replace(/<[^>]*>/g, ' ');
            }
            
            const words = plainText.trim().split(/\s+/).length;
            body.readTime = `${Math.ceil(words / 200)} min read`;
        }

        // SAVE REVISION BEFORE UPDATE
        // We only save a revision if we are actually changing content/title/status
        // and if the post is already published or draft (not just a minor view count update, though that's usually separate)
        // Here we assume all PATCHes to this endpoint are content updates.
        
        try {
            await PostRevision.create({
                postId: post._id,
                title: post.title,
                excerpt: post.excerpt,
                content: post.content,
                contentJson: post.contentJson,
                author: user.id || post.author, // The person performing the overwrite (current user)
                tags: post.tags,
                image: post.image
            });
        } catch (revError) {
             console.error("Failed to create revision", revError);
             // We don't block the main update if revision fails, but we log it.
        }

        const finalPost = await Post.findByIdAndUpdate(id, body, { new: true });

        // Auto-broadcast if the post was just published
        const wasPublished = post.status === 'published';
        const isPublishingNow = body.status === 'published';
        if (!wasPublished && isPublishingNow) {
            try {
                // Global broadcast
                await Notification.create({
                    type: 'NEW_BLOG',
                    recipient: null, // Global
                    title: `New Post: ${finalPost.title}`,
                    message: finalPost.excerpt || 'Check out our latest blog post!',
                    link: `/blog/${finalPost.slug}`
                });

                console.log(`[DEBUG NOTIFICATION] finalPost.author = ${finalPost.author}, user.id = ${user.id}`);
                // Personal notification to author (only if someone else approved it)
                if (String(finalPost.author) !== String(user.id)) {
                    console.log("[DEBUG NOTIFICATION] Sending 'Your post was approved!' because author !== user.id");
                    await Notification.create({
                        type: 'PERSONAL',
                        recipient: finalPost.author,
                        title: 'Your post was approved! 🎉',
                        message: `Your article "${finalPost.title}" has been published to the site.`,
                        link: `/blog/${finalPost.slug}`
                    });
                }
            } catch (notifError) {
                console.error("Failed to send post notifications:", notifError);
            }
        }

        // BUST CACHE
        revalidatePath("/writers-hub/posts");
        revalidatePath(`/blog/${finalPost.slug}`);
        revalidatePath("/");

        return NextResponse.json(finalPost);
    } catch (error: any) {
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}
