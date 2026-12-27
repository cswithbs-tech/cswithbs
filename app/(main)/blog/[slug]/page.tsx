import { cache } from "react";
import { Container } from "@/app/components/ui/Container";
import Image from "next/image";
import { TableOfContents } from "@/app/components/TableOfContents";
import { BlogCard } from "@/app/components/BlogCard";
import { Button } from "@/app/components/ui/Button";
import Link from "next/link";
import dbConnect from "@/lib/db";
import Post from "@/models/Post";
import Category from "@/models/Category"; // Required for population
import User from "@/models/User"; // Required for population
import { notFound } from "next/navigation";
import { CommentsSection } from "@/app/components/blog/CommentsSection";
import { SocialShare } from "@/app/components/blog/SocialShare";

import { Metadata } from "next";
import { getSiteSettings } from "@/lib/settings";
import { DraftPostGate } from "./DraftPostGate";
import { RestrictedPostGate } from "./RestrictedPostGate";
import { isPostPaywalled } from "@/lib/post-access";

export const revalidate = 3600;
export const dynamicParams = true;

export async function generateStaticParams() {
  if (process.env.SKIP_DB_STATIC_PARAMS === "true") return [];
  try {
    await dbConnect();
    const now = new Date();
    const posts = await Post.find({
      $or: [
        { status: "published" },
        { status: "scheduled", scheduledPublishDate: { $lte: now } },
      ],
    })
      .select("slug")
      .lean();

    return (posts as Array<{ slug?: string }>)
      .filter((p) => Boolean(p.slug))
      .map((p) => ({ slug: p.slug! }));
  } catch {
    return [];
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const post = await getPost(slug);

  if (!post) {
    return {
      title: "Article Not Found",
      description: "The requested article could not be found.",
    };
  }

  const isScheduledLive =
    post.status === "scheduled" &&
    post.scheduledPublishDate &&
    new Date(post.scheduledPublishDate) <= new Date();
  const isLive = post.status === "published" || isScheduledLive;
  if (!isLive) {
    return {
      title: "Private Draft",
      description: "This article is not publicly available.",
      robots: { index: false, follow: false },
    };
  }

  const title = post.seoTitle || post.title;
  const description = post.seoDescription || post.excerpt || post.title;
  const image = post.ogImage || post.image;
  const canonical =
    post.canonicalUrl || `https://www.cswithbs.com/blog/${slug}`;
  const isRestrictedContent = isPostPaywalled(post);
  const robots: Metadata["robots"] =
    post.noindex || isRestrictedContent
      ? { index: false, follow: false }
      : {
          index: true,
          follow: true,
          "max-snippet": -1,
          "max-image-preview": "large",
          "max-video-preview": -1,
        };

  return {
    title: title,
    description: description,
    openGraph: {
      title: title,
      description: description,
      images: [image],
      type: "article",
      url: canonical,
      publishedTime: post.createdAt
        ? new Date(post.createdAt).toISOString()
        : undefined,
      modifiedTime: post.updatedAt
        ? new Date(post.updatedAt).toISOString()
        : undefined,
      authors: [post.author?.name || "CSwithBS Team"],
    },
    twitter: {
      card: "summary_large_image",
      title: title,
      description: description,
      images: [image],
    },
    alternates: {
      canonical: canonical,
    },
    robots: robots,
  };
}

// Fetch post by slug (memoized per request so generateMetadata + page share 1 DB query)
const getPost = cache(async (slug: string) => {
  await dbConnect();
  const post = await Post.findOne({ slug })
    .populate(
      "author",
      "name image roles bio articleSignature title socialLinks",
    )
    .populate("category", "name slug")
    .lean();
  return post;
});

// Fetch related posts (simple logic: same category, different ID)
async function getRelatedPosts(category: any, currentId: any) {
  await dbConnect();
  const categoryId = category?._id || category;

  const now = new Date();
  const publishedFilter = {
    $or: [
      { status: "published" },
      { status: "scheduled", scheduledPublishDate: { $lte: now } },
    ],
  };

  const related = await Post.find({
    category: categoryId,
    _id: { $ne: currentId },
    ...publishedFilter,
  })
    .populate("author", "name image")
    .populate("category", "name")
    .limit(3)
    .lean();
  return related;
}

// Fetch Author's recent posts
async function getAuthorPosts(authorId: any, currentId: any) {
  const now = new Date();
  const publishedFilter = {
    $or: [
      { status: "published" },
      { status: "scheduled", scheduledPublishDate: { $lte: now } },
    ],
  };

  return await Post.find({
    author: authorId,
    _id: { $ne: currentId },
    ...publishedFilter,
  })
    .select("slug title image createdAt")
    .sort({ createdAt: -1 })
    .limit(2)
    .lean();
}

// Fetch Next Post
async function getNextPost(date: Date) {
  const now = new Date();
  const publishedFilter = {
    $or: [
      { status: "published" },
      { status: "scheduled", scheduledPublishDate: { $lte: now } },
    ],
  };

  return await Post.findOne({
    createdAt: { $gt: date },
    ...publishedFilter,
  })
    .select("slug title")
    .sort({ createdAt: 1 })
    .lean();
}

// Fetch Previous Post
async function getPrevPost(date: Date) {
  const now = new Date();
  const publishedFilter = {
    $or: [
      { status: "published" },
      { status: "scheduled", scheduledPublishDate: { $lte: now } },
    ],
  };

  return await Post.findOne({
    createdAt: { $lt: date },
    ...publishedFilter,
  })
    .select("slug title")
    .sort({ createdAt: -1 })
    .lean();
}

import { NewsletterForm } from "@/app/components/NewsletterForm";
import { ViewCounter } from "@/app/components/blog/ViewCounter";
import { ReadingProgress } from "@/app/components/blog/ReadingProgress";
import { AuthorBio } from "@/app/components/blog/AuthorBio";
import { ArticleContent } from "@/app/components/blog/ArticleContent";
import { JoinCommunityCard } from "@/app/components/blog/JoinCommunityCard";


export default async function BlogPostPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const post = await getPost(slug);

  if (!post) {
    notFound();
  }

  // Hide unpublished posts from public ISR cache; staff previews load securely client-side
  const isScheduled =
    post.status === "scheduled" &&
    post.scheduledPublishDate &&
    new Date(post.scheduledPublishDate) <= new Date();
  const isLive = post.status === "published" || isScheduled;

  if (!isLive) {
    return <DraftPostGate postId={post._id.toString()} />;
  }

  const isPaywalled = isPostPaywalled(post);

  const relatedPosts = await getRelatedPosts(post.category, post._id);
  const nextPost = await getNextPost(post.createdAt);
  const prevPost = await getPrevPost(post.createdAt);
  const authorPosts = post.author ? await getAuthorPosts(post.author._id, post._id) : [];

  // Fetch Global Comment Settings from cached helper
  const config = await getSiteSettings();
  const isCommentsEnabled =
    config.comments_enabled !== undefined ? Boolean(config.comments_enabled) : true;
  const autoCloseDays = parseInt(String(config.auto_close_days || "0"), 10);

  // Logic for Auto-closing
  let isCommentsClosed = false;
  if (autoCloseDays > 0) {
    const postDate = new Date(post.createdAt);
    const now = new Date();
    const diffTime = Math.abs(now.getTime() - postDate.getTime());
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    if (diffDays > autoCloseDays) {
      isCommentsClosed = true;
    }
  }

  return (
    <div className="bg-background min-h-screen pt-20">
      <ReadingProgress />
      <ViewCounter slug={slug} />
      {/* Full Width Hero */}
      <div className="relative w-full min-h-[500px] flex flex-col">
        {post.image ? (
          <Image
            src={post.image}
            alt={post.title}
            fill
            className="object-cover opacity-60 light:opacity-100"
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-zinc-900 via-zinc-800 to-black light:from-[#F2ECE2] light:via-[#FAF7F2] light:to-[#EFE7DA] opacity-80" />
        )}
        <div
          className={`absolute inset-0 bg-gradient-to-t ${
            post.image
              ? "from-background via-background/60 to-transparent light:from-black/85 light:via-black/40 light:to-black/10"
              : "from-background via-background/60 to-transparent"
          }`}
        />

        <Container className="relative flex-1 flex flex-col justify-end pb-16 pt-32">
          <div className="flex justify-between items-end mb-4">
            <div
              className={`inline-block rounded-full border px-4 py-1 text-sm font-medium backdrop-blur-md ${
                post.image
                  ? "border-accent/50 bg-accent/10 text-accent light:border-[#E2C6B9]/50 light:bg-black/45 light:text-[#E2C6B9]"
                  : "border-accent/50 bg-accent/10 text-accent"
              }`}
            >
              {post.category?.name || "Uncategorized"}
            </div>
          </div>

          <h1
            className={`text-4xl md:text-5xl lg:text-6xl font-serif font-medium mb-6 max-w-4xl leading-tight text-balance ${
              post.image ? "text-white" : "text-white light:text-foreground"
            }`}
          >
            {post.title}
          </h1>

          <div className="flex items-center gap-6">
            <div className="flex items-center gap-3">
              <div
                className={`h-12 w-12 rounded-full overflow-hidden border relative ${
                  post.image ? "border-white/25" : "border-white/20 light:border-border"
                }`}
              >
                <Image
                  src={post.author?.image || `https://ui-avatars.com/api/?name=${encodeURIComponent(post.author?.name || "CSWITHBS Admin")}&background=random`}
                  alt={post.author?.name || "Unknown Author"}
                  fill
                  className="object-cover"
                />
              </div>
              <div>
                <p className={post.image ? "text-white font-medium" : "text-white light:text-foreground font-medium"}>
                  {post.author?.name || "CSWITHBS Admin"}
                </p>
                {post.author?.title && (
                  <p className={post.image ? "text-xs text-zinc-200" : "text-xs text-muted"}>
                    {post.author.title}
                  </p>
                )}
              </div>
            </div>
            <div className={post.image ? "h-10 w-px bg-white/25" : "h-10 w-px bg-white/20 light:bg-border"} />
            <div className={post.image ? "text-sm text-zinc-200" : "text-sm text-muted"}>
              <p>{new Date(post.createdAt).toLocaleDateString()}</p>
              <p>{post.readTime}</p>
            </div>
          </div>
        </Container>
      </div>

      <Container className="py-10 md:py-16 !px-4 sm:!px-6 md:!px-12 lg:!px-20">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16">
          {/* Main Content */}
          <article className="lg:col-span-8 flex flex-col">
            {/* Breadcrumbs */}
            <div className="flex items-center gap-3 text-[11px] text-zinc-500 light:text-muted mb-6 md:mb-12 uppercase tracking-[0.2em] font-bold">
              <Link href="/" className="hover:text-accent transition-colors">
                Home
              </Link>
              <span className="opacity-20">/</span>
              <Link
                href="/blog"
                className="hover:text-accent transition-colors"
              >
                Blog
              </Link>
              <span className="opacity-20">/</span>
              <span className="text-zinc-400 light:text-foreground truncate max-w-[200px]">
                {post.category?.name || "Article"}
              </span>
            </div>

            <div className="max-w-3xl">
              {/* Intro (Bold) */}
              <p className="text-[16.5px] md:text-xl font-sans md:font-serif text-white/90 light:text-foreground/90 mb-8 md:mb-12 italic leading-relaxed opacity-90">
                {post.excerpt}
              </p>

              {isPaywalled ? (
                <RestrictedPostGate
                  postId={post._id.toString()}
                  slug={slug}
                />
              ) : (
                <ArticleContent
                  content={post.content}
                  contentJson={post.contentJson}
                />
              )}

              <div className="mt-32">
                <AuthorBio 
                  author={post.author || {
                    _id: "unknown",
                    name: "CSWITHBS Admin",
                    image: "https://ui-avatars.com/api/?name=CSWITHBS+Admin&background=random",
                    roles: ["ADMIN"]
                  }} 
                  authorPosts={authorPosts} 
                />
              </div>

              {/* Tags & Share */}
              <div className="mt-16 pt-10 border-t border-white/5 light:border-border flex flex-wrap gap-6 justify-between items-center">
                <div className="flex flex-wrap gap-2">
                  {post.tags &&
                    post.tags.map((tag: string) => (
                      <span
                        key={tag}
                        className="px-4 py-1.5 rounded-full bg-white/5 light:bg-card border border-white/5 light:border-border text-xs font-bold uppercase tracking-wider text-zinc-500 light:text-muted hover:text-accent hover:border-accent/30 transition-all cursor-pointer"
                      >
                        #{tag}
                      </span>
                    ))}
                </div>
                <div className="flex gap-4">
                  <SocialShare
                    url={`https://www.cswithbs.com/blog/${slug}`}
                    title={post.title}
                    postId={post._id.toString()}
                    initialLikes={post.likes || 0}
                    layout="horizontal"
                  />
                </div>
              </div>

              {/* Next / Previous article navigation */}
              <div className="mt-16 pt-10 border-t border-white/5 light:border-border grid grid-cols-1 md:grid-cols-2 gap-8">
                {prevPost && (
                  <Link
                    href={`/blog/${prevPost.slug}`}
                    className="group flex flex-col gap-3 p-6 rounded-2xl bg-white/5 light:bg-card border border-white/5 light:border-border hover:border-accent/30 transition-all"
                  >
                    <span className="text-[10px] uppercase font-bold tracking-widest text-zinc-500 light:text-muted group-hover:text-accent italic">
                      Previous Article
                    </span>
                    <span className="text-white light:text-foreground font-medium line-clamp-2 group-hover:translate-x-1 transition-transform">
                      {prevPost.title}
                    </span>
                  </Link>
                )}
                {nextPost && (
                  <Link
                    href={`/blog/${nextPost.slug}`}
                    className="group flex flex-col gap-3 p-6 rounded-2xl bg-white/5 light:bg-card border border-white/5 light:border-border hover:border-accent/30 transition-all text-right items-end"
                  >
                    <span className="text-[10px] uppercase font-bold tracking-widest text-zinc-500 light:text-muted group-hover:text-accent italic">
                      Next Article
                    </span>
                    <span className="text-white light:text-foreground font-medium line-clamp-2 group-hover:-translate-x-1 transition-transform">
                      {nextPost.title}
                    </span>
                  </Link>
                )}
              </div>

              {isCommentsEnabled && (
                <div className="mt-16">
                  <CommentsSection
                    postId={post._id.toString()}
                    isClosed={isCommentsClosed}
                  />
                </div>
              )}
            </div>
          </article>

          <aside className="lg:col-span-4 space-y-12 h-fit md:sticky md:top-24">
            {/* Table of Contents */}
            <div className="hidden lg:block">
              <TableOfContents />
            </div>

            {/* Newsletter Widget - Premium Look */}
            <div className="rounded-3xl border border-white/5 light:border-border bg-gradient-to-br from-zinc-900 via-zinc-900 to-black light:from-[#FFFDF9] light:via-[#FAF7F2] light:to-[#F3EDE3] p-8 relative overflow-hidden group light:shadow-sm">
              <div className="absolute top-0 right-0 w-32 h-32 bg-accent/10 rounded-full blur-[80px] -mr-10 -mt-10 group-hover:bg-accent/20 transition-all duration-500"></div>
              <h4 className="text-2xl font-serif font-medium text-white light:text-foreground mb-3 relative z-10">
                Knowledge Weekly
              </h4>
              <p className="text-sm text-zinc-400 light:text-muted mb-8 relative z-10 leading-relaxed">
                Unlock exclusive technical deep-dives and philosophical insights
                delivered to your inbox every Sunday.
              </p>
              <div className="relative z-10">
                <NewsletterForm variant="sidebar" source="blog-post" />
              </div>
            </div>

            {/* Join Community Card */}
            <JoinCommunityCard />
          </aside>
        </div>

        {/* Related Posts */}
        {relatedPosts.length > 0 && (
          <div className="mt-32 pt-16 border-t border-white/5 light:border-border">
            <div className="flex items-center justify-between mb-12">
              <h3 className="text-3xl font-serif font-medium text-white light:text-foreground">
                Continue Reading
              </h3>
              <Link
                href="/blog"
                className="text-sm text-accent hover:underline"
              >
                View all stories →
              </Link>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
              {relatedPosts.map((related: any) => (
                <BlogCard
                  key={related._id}
                  post={{
                    slug: related.slug,
                    title: related.title,
                    excerpt: related.excerpt,
                    date: new Date(related.createdAt).toLocaleDateString(),
                    createdAt: new Date(related.createdAt).toISOString(),
                    category: related.category?.name || "Article",
                    imageUrl: related.image,
                    likes: related.likes || 0,
                    views: related.views || 0,
                  }}
                />
              ))}
            </div>
          </div>
        )}
      </Container>
    </div>
  );
}
