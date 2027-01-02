"use client";

import { useEffect, useRef, useState } from "react";
import { X, Monitor, Smartphone, Eye, Lock, FileText } from "lucide-react";
import { NoteContent } from "@/app/components/notes/NoteContent";
import {
  buildLessonGuestTeaser,
  type LessonJsonNode,
  type LessonResourceLike,
} from "@/lib/lesson-preview";

export interface NotePreviewSnapshot {
  title: string;
  excerpt: string;
  chapterName: string;
  coverImage: string;
  content: string;
  contentJson: LessonJsonNode | null;
  isFreePreview: boolean;
  resources: LessonResourceLike[];
}

interface NotePreviewModalProps {
  open: boolean;
  snapshot: NotePreviewSnapshot | null;
  onClose: () => void;
}

/**
 * Isolated in-editor visual preview for unsaved or draft lessons.
 * - Zero saves, zero view increments, zero access fetches, zero public URLs.
 * - Never mounts NoteTracker, LessonActions, or live private resource URLs.
 */
export function NotePreviewModal({ open, snapshot, onClose }: NotePreviewModalProps) {
  const [viewport, setViewport] = useState<"desktop" | "phone">("desktop");
  const [viewMode, setViewMode] = useState<"full" | "guest">("full");
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const priorFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    priorFocusRef.current = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = prevOverflow;
      priorFocusRef.current?.focus?.();
    };
  }, [open, onClose]);

  if (!open || !snapshot) return null;

  const showGuestTeaser = viewMode === "guest" && !snapshot.isFreePreview;
  const guestTeaserJson = buildLessonGuestTeaser(snapshot.contentJson, snapshot.excerpt);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Lesson preview"
      className="fixed inset-0 z-[200] flex flex-col bg-black/90 backdrop-blur-md"
    >
      {/* Controls bar */}
      <div className="shrink-0 border-b border-white/10 bg-zinc-950 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Eye className="w-4 h-4 text-accent" />
          <span>Lesson Preview</span>
          <span className="text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
            Visual only · Not saved
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Width switcher */}
          <div className="inline-flex rounded-lg border border-white/10 bg-zinc-900 p-0.5">
            <button
              type="button"
              onClick={() => setViewport("desktop")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                viewport === "desktop" ? "bg-accent text-black" : "text-zinc-400 hover:text-white"
              }`}
            >
              <Monitor className="w-3.5 h-3.5" /> Desktop
            </button>
            <button
              type="button"
              onClick={() => setViewport("phone")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                viewport === "phone" ? "bg-accent text-black" : "text-zinc-400 hover:text-white"
              }`}
            >
              <Smartphone className="w-3.5 h-3.5" /> Phone
            </button>
          </div>

          {/* Access view switcher */}
          <div className="inline-flex rounded-lg border border-white/10 bg-zinc-900 p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("full")}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                viewMode === "full" ? "bg-white text-black" : "text-zinc-400 hover:text-white"
              }`}
            >
              Full lesson
            </button>
            <button
              type="button"
              onClick={() => setViewMode("guest")}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                viewMode === "guest" ? "bg-white text-black" : "text-zinc-400 hover:text-white"
              }`}
            >
              Guest view
            </button>
          </div>

          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close lesson preview"
            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 hover:text-white"
          >
            <X className="w-4 h-4" /> Close
          </button>
        </div>
      </div>

      {/* Scrollable preview canvas */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-8 flex justify-center">
        <div
          className={`w-full rounded-2xl border border-white/10 bg-background text-foreground p-6 sm:p-10 shadow-2xl h-fit ${
            viewport === "phone" ? "max-w-[390px]" : "max-w-4xl"
          }`}
        >
          {snapshot.chapterName && (
            <span className="inline-block px-3 py-1 rounded-full text-xs font-bold border border-accent/30 bg-accent/10 text-accent mb-4">
              {snapshot.chapterName}
            </span>
          )}

          <h1 className="text-3xl sm:text-4xl font-black text-white light:text-foreground leading-tight font-display tracking-wide mb-6">
            {snapshot.title || "Untitled Lesson"}
          </h1>

          {snapshot.coverImage && (
            <div className="w-full rounded-2xl overflow-hidden border border-white/10 light:border-border mb-8">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={snapshot.coverImage}
                alt={snapshot.title || "Lesson cover"}
                className="w-full object-cover"
              />
            </div>
          )}

          {showGuestTeaser ? (
            <div className="relative">
              <div className="max-h-[300px] overflow-hidden relative">
                <NoteContent
                  content=""
                  contentJson={guestTeaserJson}
                  showHeadingAnchors={false}
                  pageTitle={snapshot.title}
                />
                <div className="absolute bottom-0 left-0 w-full h-32 bg-gradient-to-t from-background to-transparent pointer-events-none" />
              </div>
              <div className="mt-4 rounded-xl border border-accent/30 bg-accent/10 p-5 text-center space-y-1.5">
                <Lock className="w-5 h-5 text-accent mx-auto" />
                <p className="text-sm font-bold text-white light:text-foreground">
                  Guest Teaser Cutoff
                </p>
                <p className="text-xs text-zinc-400 light:text-muted">
                  Signed-out visitors see only the first 3 blocks (or excerpt) until they sign in.
                </p>
              </div>
            </div>
          ) : (
            <NoteContent
              content={snapshot.content}
              contentJson={snapshot.contentJson}
              showHeadingAnchors={true}
              pageTitle={snapshot.title}
            />
          )}

          {/* Resource labels & lock indicators ONLY (never fetch or expose private URLs) */}
          {snapshot.resources && snapshot.resources.length > 0 && (
            <div className="mt-10 pt-6 border-t border-white/10 light:border-border space-y-3">
              <h2 className="text-sm font-bold uppercase tracking-wider text-zinc-400 light:text-muted">
                Study Materials ({snapshot.resources.length})
              </h2>
              <ul className="space-y-2">
                {snapshot.resources.map((res, idx) => (
                  <li
                    key={idx}
                    className="flex items-center justify-between gap-3 rounded-lg border border-white/10 light:border-border bg-white/5 light:bg-card px-4 py-2.5 text-xs"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <FileText className="w-4 h-4 text-accent shrink-0" />
                      <span className="truncate font-medium text-white light:text-foreground">
                        {res.title || "Untitled resource"}
                      </span>
                      <span className="text-[10px] font-mono text-zinc-500 uppercase">
                        {res.type || "PDF"}
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 shrink-0">
                      <Lock className="w-3 h-3" />
                      {res.isPremium ? "PRO" : "Sign in"}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
