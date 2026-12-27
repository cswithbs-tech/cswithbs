"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Crown, Loader2, Lock } from "lucide-react";
import { ArticleContent } from "@/app/components/blog/ArticleContent";
import { useToast } from "@/app/context/ToastContext";

interface UnlockedPostPayload {
  content?: string;
  contentJson?: Record<string, unknown> | null;
  isLocked?: boolean;
}

interface RestrictedPostGateProps {
  postId: string;
  slug: string;
}

/**
 * Client-side paywall gate for restricted published blog posts.
 * Keeps `/blog/[slug]` statically cacheable (ISR) while ensuring full
 * `content` and `contentJson` are never serialized into SSR HTML/RSC props.
 */
export function RestrictedPostGate({ postId, slug }: RestrictedPostGateProps) {
  const { status } = useSession();
  const router = useRouter();
  const { showToast } = useToast();
  const [state, setState] = useState<{
    loaded: boolean;
    unlocked: boolean;
    content: string;
    contentJson: Record<string, unknown> | null;
  }>({
    loaded: false,
    unlocked: false,
    content: "",
    contentJson: null,
  });

  useEffect(() => {
    if (status !== "authenticated") return;
    let cancelled = false;

    fetch(`/api/posts/${encodeURIComponent(postId)}`, {
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: UnlockedPostPayload | null) => {
        if (cancelled) return;
        if (data && !data.isLocked && (data.content || data.contentJson)) {
          setState({
            loaded: true,
            unlocked: true,
            content: data.content || "",
            contentJson: data.contentJson || null,
          });
          return;
        }
        setState({
          loaded: true,
          unlocked: false,
          content: "",
          contentJson: null,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setState({
            loaded: true,
            unlocked: false,
            content: "",
            contentJson: null,
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [status, postId]);

  if (status === "loading" || (status === "authenticated" && !state.loaded)) {
    return (
      <div className="my-8 rounded-2xl border border-white/10 light:border-border bg-white/[0.03] light:bg-card p-10 flex items-center justify-center gap-3 text-zinc-400 light:text-muted text-sm">
        <Loader2 className="w-5 h-5 animate-spin text-accent" />
        Checking article access...
      </div>
    );
  }

  if (status === "authenticated" && state.unlocked) {
    return (
      <ArticleContent
        content={state.content}
        contentJson={state.contentJson}
      />
    );
  }

  const loginCallback = `/login?callbackUrl=${encodeURIComponent(`/blog/${slug}`)}`;
  const isLoggedInWithoutAccess = status === "authenticated";

  const handleViewProPlans = async () => {
    try {
      const res = await fetch("/api/payments/config");
      if (res.ok) {
        const cfg = await res.json();
        if (cfg.paymentsEnabled) {
          router.push("/pricing");
          return;
        }
      }
    } catch {
      // Fallback to coming-soon notice
    }
    showToast("PRO is coming soon! Stay tuned.", "info");
  };

  return (
    <div className="relative my-8 rounded-3xl border border-accent/30 bg-gradient-to-br from-zinc-900 via-zinc-900/95 to-black light:from-[#FFFDF9] light:via-[#FAF7F2] light:to-[#F2EAE0] p-8 md:p-10 text-center overflow-hidden light:shadow-sm">
      <div className="pointer-events-none absolute inset-x-0 -top-24 h-48 bg-accent/15 blur-3xl rounded-full" />

      <div className="relative z-10 flex flex-col items-center max-w-lg mx-auto">
        <div className="mb-5 inline-flex h-14 w-14 items-center justify-center rounded-2xl border border-accent/30 bg-accent/10 text-accent">
          {isLoggedInWithoutAccess ? <Crown className="h-7 w-7" /> : <Lock className="h-7 w-7" />}
        </div>

        <span className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.18em] text-accent">
          CSwithBS PRO Article
        </span>

        <h3 className="text-2xl md:text-3xl font-serif font-medium text-white light:text-foreground mb-3">
          {isLoggedInWithoutAccess
            ? "Upgrade to read the full article"
            : "This deep-dive is for PRO members"}
        </h3>

        <p className="text-sm md:text-base text-zinc-400 light:text-muted leading-relaxed mb-8">
          {isLoggedInWithoutAccess
            ? "Your account does not currently have active PRO access. Upgrade once for permanent Lifetime PRO access to all restricted articles and study materials."
            : "Sign in with a PRO account or upgrade once for permanent Lifetime PRO access to read the full article."}
        </p>

        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={handleViewProPlans}
            className="inline-flex items-center justify-center rounded-full bg-accent px-6 py-3 text-sm font-bold text-black light:text-accent-foreground hover:opacity-90 transition-opacity cursor-pointer"
          >
            View PRO Plans
          </button>
          {!isLoggedInWithoutAccess && (
            <Link
              href={loginCallback}
              className="inline-flex items-center justify-center rounded-full border border-white/15 light:border-border bg-white/5 light:bg-white px-6 py-3 text-sm font-medium text-white light:text-foreground hover:border-accent/40 transition-colors"
            >
              Sign in
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
