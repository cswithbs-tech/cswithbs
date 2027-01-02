"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import {
  Loader2,
  AlertTriangle,
  RefreshCw,
  ShieldAlert,
  Clock,
  List,
  LogIn,
  Lock,
  Check,
  Copy,
} from "lucide-react";
import { NoteContent } from "@/app/components/notes/NoteContent";
import { AuthWallOverlay } from "@/app/components/ui/AuthWallOverlay";
import { LessonActions } from "./LessonActions";
import { NoteTracker } from "../../components/NoteTracker";
import { NoteResources } from "./NoteResources";
import { Button } from "@/app/components/ui/Button";

interface ResourceMeta {
  _id?: string;
  title: string;
  type?: string;
  isPremium?: boolean;
  url: string;
}

interface SessionUserInfo {
  id?: string;
  roles?: string[];
  isPremium?: boolean;
  isCourseRestricted?: boolean;
}

type AccessPhase =
  | "idle"
  | "loading"
  | "allowed"
  | "account_restricted"
  | "pro_required"
  | "not_found"
  | "session_expired"
  | "error";

interface OutlineHeading {
  id: string;
  text: string;
  level: 2 | 3;
}

interface LessonClientWrapperProps {
  noteMeta: {
    _id: string;
    title: string;
    excerpt?: string;
    readTime?: string;
    isFreePreview?: boolean;
    isRestricted?: boolean;
    level?: string;
    tags?: string[];
  };
  previewContentJson: Record<string, unknown>;
  freeContent: string;
  freeContentJson: Record<string, unknown> | null;
  publicResources: ResourceMeta[];
  accentColor: string;
}

export function LessonClientWrapper({
  noteMeta,
  previewContentJson,
  freeContent,
  freeContentJson,
  publicResources,
  accentColor,
}: LessonClientWrapperProps) {
  const { data: session, status } = useSession();
  const user = session?.user as SessionUserInfo | undefined;
  const userId = user?.id || "";
  const isLoggedIn = status === "authenticated" && Boolean(user);
  const scopeKey = `${userId || "guest"}:${noteMeta._id}`;

  const [retryToken, setRetryToken] = useState(0);
  const [accessState, setAccessState] = useState<{
    scopeKey: string;
    phase: AccessPhase;
    isPremiumUser: boolean;
    initialBookmarked: boolean;
    content: string;
    contentJson: Record<string, unknown> | null;
    resources: ResourceMeta[];
  }>({
    scopeKey: "",
    phase: "idle",
    isPremiumUser: false,
    initialBookmarked: false,
    content: freeContent,
    contentJson: freeContentJson,
    resources: publicResources,
  });

  const bodyRef = useRef<HTMLDivElement>(null);
  const [headings, setHeadings] = useState<OutlineHeading[]>([]);
  const [activeHeadingId, setActiveHeadingId] = useState("");
  const [readProgress, setReadProgress] = useState(0);
  const [tocOpen, setTocOpen] = useState(false);
  const [copiedId, setCopiedId] = useState("");
  const tocRef = useRef<HTMLDivElement>(null);

  const isFree = Boolean(noteMeta.isFreePreview);

  // Scoped access fetch — clears previous private data immediately when user or note changes
  useEffect(() => {
    if (status !== "authenticated" || !userId) {
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    queueMicrotask(() => {
      if (cancelled) return;
      setAccessState({
        scopeKey,
        phase: "loading",
        isPremiumUser: false,
        initialBookmarked: false,
        content: freeContent,
        contentJson: freeContentJson,
        resources: publicResources,
      });
      setHeadings([]);
      setActiveHeadingId("");
    });

    fetch(`/api/courses/lesson-access?noteId=${encodeURIComponent(noteMeta._id)}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (res) => {
        if (cancelled) return;
        const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (cancelled) return;

        if (res.status === 401) {
          setAccessState({
            scopeKey,
            phase: "session_expired",
            isPremiumUser: false,
            initialBookmarked: false,
            content: freeContent,
            contentJson: freeContentJson,
            resources: publicResources,
          });
          return;
        }

        if (res.status === 404 || data?.reason === "not_found") {
          setAccessState({
            scopeKey,
            phase: "not_found",
            isPremiumUser: false,
            initialBookmarked: false,
            content: freeContent,
            contentJson: freeContentJson,
            resources: publicResources,
          });
          return;
        }

        if (!res.ok || !data) {
          setAccessState({
            scopeKey,
            phase: "error",
            isPremiumUser: false,
            initialBookmarked: false,
            content: freeContent,
            contentJson: freeContentJson,
            resources: publicResources,
          });
          return;
        }

        if (data.isRestrictedForUser) {
          const deniedPhase: AccessPhase =
            data.reason === "account_restricted" ? "account_restricted" : "pro_required";
          setAccessState({
            scopeKey,
            phase: deniedPhase,
            isPremiumUser: Boolean(data.isPremiumUser),
            initialBookmarked: Boolean(data.initialBookmarked),
            content: freeContent,
            contentJson: freeContentJson,
            resources: Array.isArray(data.resources)
              ? (data.resources as ResourceMeta[])
              : publicResources,
          });
          return;
        }

        setAccessState({
          scopeKey,
          phase: "allowed",
          isPremiumUser: Boolean(data.isPremiumUser),
          initialBookmarked: Boolean(data.initialBookmarked),
          content: typeof data.content === "string" ? data.content : freeContent,
          contentJson: (data.contentJson as Record<string, unknown> | null) || freeContentJson,
          resources: Array.isArray(data.resources)
            ? (data.resources as ResourceMeta[])
            : publicResources,
        });
      })
      .catch((err: unknown) => {
        if (cancelled || (err as { name?: string })?.name === "AbortError") return;
        setAccessState({
          scopeKey,
          phase: "error",
          isPremiumUser: false,
          initialBookmarked: false,
          content: freeContent,
          contentJson: freeContentJson,
          resources: publicResources,
        });
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [status, userId, noteMeta._id, scopeKey, retryToken, freeContent, freeContentJson, publicResources]);

  const currentScoped = accessState.scopeKey === scopeKey ? accessState : null;
  const phase: AccessPhase = !isLoggedIn ? "idle" : currentScoped?.phase || "loading";
  const isFullReadable = isFree || (isLoggedIn && phase === "allowed");
  const effectiveContent =
    isLoggedIn && phase === "allowed" ? currentScoped?.content || "" : freeContent;
  const effectiveContentJson =
    isLoggedIn && phase === "allowed" ? currentScoped?.contentJson || null : freeContentJson;
  const effectiveResources =
    currentScoped?.resources && (phase === "allowed" || phase === "pro_required")
      ? currentScoped.resources
      : publicResources;
  const isPremiumUser = Boolean(currentScoped?.isPremiumUser);

  // Close desktop outline popover on outside click or Escape
  useEffect(() => {
    if (!tocOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (tocRef.current && !tocRef.current.contains(e.target as Node)) {
        setTocOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTocOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [tocOpen]);

  // Build "On this page" outline from actual visible lesson body ref once ready
  useEffect(() => {
    if (!isFullReadable) {
      queueMicrotask(() => {
        setHeadings([]);
        setActiveHeadingId("");
      });
      return;
    }

    const container = bodyRef.current;
    if (!container) return;

    const timer = setTimeout(() => {
      const nodes = Array.from(container.querySelectorAll("h2, h3")).filter((el) => {
        // Ignore hidden nodes or headings inside embedded widgets/diagrams
        if (el.closest(".mermaid-svg-container")) return false;
        const text = (el.textContent || "").replace(/#$/, "").trim();
        return Boolean(el.id && text.length > 0);
      });

      const extracted: OutlineHeading[] = nodes.map((el) => ({
        id: el.id,
        text: (el.textContent || "").replace(/#$/, "").trim(),
        level: el.tagName === "H3" ? 3 : 2,
      }));
      setHeadings(extracted);

      // Scroll to URL hash if user opened a deep link directly before async body loaded
      if (typeof window !== "undefined" && window.location.hash) {
        const targetId = decodeURIComponent(window.location.hash.slice(1));
        const match = targetId ? document.getElementById(targetId) : null;
        if (match && container.contains(match)) {
          const prefersReduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
          match.scrollIntoView({ behavior: prefersReduced ? "auto" : "smooth", block: "start" });
          setActiveHeadingId(targetId);
        }
      }
    }, 60);

    return () => clearTimeout(timer);
  }, [isFullReadable, noteMeta._id, effectiveContent, effectiveContentJson]);

  // Highlight active heading with IntersectionObserver
  useEffect(() => {
    if (headings.length < 2 || typeof IntersectionObserver === "undefined") return;
    const container = bodyRef.current;
    if (!container) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target?.id) {
          setActiveHeadingId(visible[0].target.id);
        }
      },
      { rootMargin: "-96px 0px -65% 0px", threshold: 0.1 },
    );

    for (const h of headings) {
      const el = document.getElementById(h.id);
      if (el && container.contains(el)) observer.observe(el);
    }

    return () => observer.disconnect();
  }, [headings]);

  // Reading-position progress bar scoped strictly to the lesson body (not chrome/resources/footer)
  useEffect(() => {
    if (!isFullReadable) {
      queueMicrotask(() => setReadProgress(0));
      return;
    }

    const updateProgress = () => {
      const el = bodyRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const total = Math.max(1, el.offsetHeight - window.innerHeight * 0.5);
      const passed = Math.max(0, -rect.top + 100);
      setReadProgress(Math.min(100, Math.round((passed / total) * 100)));
    };

    updateProgress();
    window.addEventListener("scroll", updateProgress, { passive: true });
    window.addEventListener("resize", updateProgress, { passive: true });
    return () => {
      window.removeEventListener("scroll", updateProgress);
      window.removeEventListener("resize", updateProgress);
    };
  }, [isFullReadable, noteMeta._id]);

  const jumpToHeading = useCallback((id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: prefersReduced ? "auto" : "smooth", block: "start" });
    setActiveHeadingId(id);
    setTocOpen(false);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", `#${encodeURIComponent(id)}`);
    }
  }, []);

  const copySectionLink = useCallback(async (id: string) => {
    try {
      const url = `${window.location.origin}${window.location.pathname}#${encodeURIComponent(id)}`;
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      setTimeout(() => setCopiedId(""), 1500);
    } catch {
      // non-fatal
    }
  }, []);

  const showOutline = isFullReadable && headings.length >= 2;

  return (
    <>
      {/* Track view ONLY when content is actually readable */}
      {isFullReadable && <NoteTracker noteId={noteMeta._id} isRestricted={false} />}

      {/* Thin reading-position bar limited to readable lesson body */}
      {isFullReadable && (
        <div
          aria-hidden="true"
          className="fixed top-20 left-0 right-0 z-30 h-[2px] bg-transparent pointer-events-none"
        >
          <div
            className="h-full bg-accent transition-[width] duration-150 ease-out"
            style={{ width: `${readProgress}%` }}
          />
        </div>
      )}

      {/* ── Top bar: Read time + On this page + Save/Share ───────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6 pb-4 border-b border-white/10 light:border-border">
        <div className="flex flex-wrap items-center gap-3">
          {noteMeta.readTime && (
            <span className="inline-flex items-center gap-1.5 text-xs font-mono text-zinc-500 light:text-muted">
              <Clock className="w-3.5 h-3.5" />
              {noteMeta.readTime}
            </span>
          )}

          {showOutline && (
            <div className="relative" ref={tocRef}>
              <button
                type="button"
                onClick={() => setTocOpen((o) => !o)}
                aria-expanded={tocOpen}
                aria-haspopup="menu"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/10 light:border-border bg-white/5 light:bg-card text-xs font-medium text-zinc-300 light:text-foreground hover:border-accent/40 hover:text-accent transition-colors"
              >
                <List className="w-3.5 h-3.5" />
                On this page
              </button>

              {tocOpen && (
                <div
                  role="menu"
                  className="absolute left-0 mt-2 w-72 max-w-[calc(100vw-2rem)] max-h-80 overflow-y-auto rounded-xl border border-white/10 light:border-border bg-zinc-950/95 light:bg-card p-2 shadow-2xl backdrop-blur-xl z-40"
                >
                  <ul className="space-y-0.5">
                    {headings.map((h) => {
                      const active = h.id === activeHeadingId;
                      return (
                        <li key={h.id} className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => jumpToHeading(h.id)}
                            className={`flex-1 text-left rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
                              h.level === 3 ? "pl-5" : ""
                            } ${
                              active
                                ? "bg-accent/15 text-accent font-semibold"
                                : "text-zinc-300 light:text-muted hover:bg-white/5 light:hover:bg-surface-elevated hover:text-white light:hover:text-foreground"
                            }`}
                          >
                            {h.text}
                          </button>
                          <button
                            type="button"
                            onClick={() => copySectionLink(h.id)}
                            aria-label={`Copy link to ${h.text}`}
                            className="p-1.5 rounded text-zinc-500 hover:text-accent"
                          >
                            {copiedId === h.id ? (
                              <Check className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        {isFullReadable && (
          <LessonActions
            noteId={noteMeta._id}
            initialBookmarked={Boolean(currentScoped?.initialBookmarked)}
          />
        )}
      </div>

      {/* ── Main lesson body / distinct access states ───────────────────────── */}
      <div id="lesson-body-anchor" ref={bodyRef}>
        {isFullReadable ? (
          <NoteContent
            content={effectiveContent}
            contentJson={effectiveContentJson}
            showHeadingAnchors={true}
            pageTitle={noteMeta.title}
          />
        ) : !isLoggedIn ? (
          <div className="relative">
            <div className="max-h-[300px] overflow-hidden relative">
              <NoteContent
                content=""
                contentJson={previewContentJson}
                showHeadingAnchors={false}
                pageTitle={noteMeta.title}
              />
              <div className="absolute bottom-0 left-0 w-full h-32 bg-gradient-to-t from-background to-transparent pointer-events-none" />
            </div>
            <div className="-mt-16 relative z-10">
              <AuthWallOverlay
                title="Unlock Full Lesson"
                message="Join CSWITHBS for free to unlock this full lesson, track your progress, and access premium resources."
              />
            </div>
          </div>
        ) : phase === "loading" ? (
          <div className="py-16 flex items-center justify-center gap-3 text-zinc-400 light:text-muted text-sm">
            <Loader2 className="w-5 h-5 animate-spin text-accent" />
            Loading full lesson...
          </div>
        ) : phase === "account_restricted" ? (
          <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-8 text-center space-y-4">
            <ShieldAlert className="w-9 h-9 text-amber-400 mx-auto" />
            <h2 className="text-xl font-bold text-white light:text-foreground">
              Course Access Restricted
            </h2>
            <p className="text-sm text-zinc-300 light:text-muted max-w-md mx-auto leading-relaxed">
              Your account currently has a course access restriction. Please contact support if you believe this is a mistake.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <Link href="/contact">
                <Button variant="primary" size="sm">Contact Support</Button>
              </Link>
              <Link href="/profile">
                <Button variant="outline" size="sm">View Profile</Button>
              </Link>
            </div>
          </div>
        ) : phase === "pro_required" ? (
          <div className="rounded-2xl border border-accent/30 bg-accent/10 p-8 text-center space-y-4">
            <Lock className="w-9 h-9 text-accent mx-auto" />
            <h2 className="text-xl font-bold text-white light:text-foreground">
              PRO Lesson
            </h2>
            <p className="text-sm text-zinc-300 light:text-muted max-w-md mx-auto leading-relaxed">
              This lesson is part of CSwithBS PRO. Upgrade to unlock the full lesson and downloadable study materials.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <Link href="/pricing">
                <Button variant="primary" size="sm">View PRO Options</Button>
              </Link>
            </div>
          </div>
        ) : phase === "not_found" ? (
          <div className="rounded-2xl border border-white/10 light:border-border bg-white/5 light:bg-card p-8 text-center space-y-3">
            <h2 className="text-xl font-bold text-white light:text-foreground">
              Lesson No Longer Available
            </h2>
            <p className="text-sm text-zinc-400 light:text-muted">
              This lesson may have been unpublished, moved, or removed.
            </p>
          </div>
        ) : phase === "session_expired" ? (
          <div className="rounded-2xl border border-cyan-500/30 bg-cyan-500/10 p-8 text-center space-y-4">
            <LogIn className="w-9 h-9 text-cyan-400 mx-auto" />
            <h2 className="text-xl font-bold text-white light:text-foreground">
              Session Expired
            </h2>
            <p className="text-sm text-zinc-300 light:text-muted">
              Please sign in again to continue reading this lesson.
            </p>
            <Link href="/login">
              <Button variant="primary" size="sm">Sign In</Button>
            </Link>
          </div>
        ) : (
          <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-8 text-center space-y-4">
            <AlertTriangle className="w-9 h-9 text-red-400 mx-auto" />
            <h2 className="text-xl font-bold text-white light:text-foreground">
              Couldn&apos;t Load This Lesson
            </h2>
            <p className="text-sm text-zinc-300 light:text-muted">
              A temporary network or server issue prevented loading the lesson. Please try again.
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setRetryToken((t) => t + 1)}
            >
              <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Retry
            </Button>
          </div>
        )}
      </div>

      {/* ── Attached Study Materials (PDF & Downloads) ─────────────── */}
      {effectiveResources.length > 0 && (phase !== "account_restricted" || isFree) && (
        <NoteResources
          resources={effectiveResources}
          isLoggedIn={isLoggedIn}
          isPremiumUser={isPremiumUser}
          accentColor={accentColor}
        />
      )}
    </>
  );
}
