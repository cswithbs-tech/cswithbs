"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import Link from "next/link";
import Image from "next/image";
import { Container } from "@/app/components/ui/Container";
import { ArticleContent } from "@/app/components/blog/ArticleContent";
import { Loader2 } from "lucide-react";

interface DraftPostData {
  _id: string;
  status: string;
  title: string;
  excerpt?: string;
  image?: string;
  content: string;
  contentJson?: Record<string, unknown> | null;
}

export function DraftPostGate({ postId }: { postId: string }) {
  const { data: session, status } = useSession();
  const [post, setPost] = useState<DraftPostData | null>(null);
  const [fetched, setFetched] = useState(false);

  const sessionUser = session?.user as { roles?: string[] } | undefined;
  const roles = Array.isArray(sessionUser?.roles) ? sessionUser.roles : [];
  const canPreview = roles.some((r) =>
    ["ADMIN", "SUPER_ADMIN", "WRITER", "EDITOR"].includes(String(r).toUpperCase())
  );

  useEffect(() => {
    if (status !== "authenticated" || !canPreview) return;
    let cancelled = false;

    fetch(`/api/posts/${postId}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: DraftPostData | null) => {
        if (!cancelled && data && !("error" in data)) setPost(data);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setFetched(true);
      });

    return () => {
      cancelled = true;
    };
  }, [status, canPreview, postId]);

  const isLoading = status === "loading" || (status === "authenticated" && canPreview && !fetched);

  if (isLoading) {
    return (
      <Container className="pt-40 pb-24 min-h-screen flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-accent" />
      </Container>
    );
  }

  if (!post) {
    return (
      <Container className="pt-40 pb-24 min-h-screen flex flex-col items-center justify-center text-center">
        <h1 className="text-4xl font-serif font-bold text-white light:text-foreground mb-4">Article Not Found</h1>
        <p className="text-zinc-400 light:text-muted mb-8 max-w-md">
          This article does not exist or has not been published yet.
        </p>
        <Link
          href="/blog"
          className="px-6 py-3 rounded-full bg-accent text-black light:text-accent-foreground font-bold text-sm hover:opacity-90 transition-opacity"
        >
          Browse Published Articles
        </Link>
      </Container>
    );
  }

  return (
    <div className="bg-background min-h-screen pt-28 pb-24">
      <Container className="max-w-4xl mx-auto">
        <div className="mb-8 px-4 py-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 light:text-amber-700 text-xs font-bold uppercase tracking-wider flex items-center justify-between">
          <span>Staff Draft Preview ({post.status})</span>
          <Link href={`/writers-hub/editor?id=${post._id}&type=post`} className="underline hover:text-white light:hover:text-foreground">
            Edit in Writers Hub
          </Link>
        </div>

        <h1 className="text-4xl md:text-5xl font-serif font-medium text-white light:text-foreground mb-6 leading-tight">
          {post.title}
        </h1>
        {post.excerpt && (
          <p className="text-xl font-serif text-white/80 light:text-foreground/80 mb-8 italic leading-relaxed">
            {post.excerpt}
          </p>
        )}
        {post.image && (
          <div className="relative w-full h-72 md:h-96 rounded-2xl overflow-hidden mb-10 border border-white/10 light:border-border">
            <Image src={post.image} alt={post.title} fill className="object-cover" />
          </div>
        )}
        <ArticleContent content={post.content} contentJson={post.contentJson} />
      </Container>
    </div>
  );
}
