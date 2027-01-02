"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ChevronDown,
  ChevronRight,
  BookOpen,
  FileText,
  LayoutList,
  Search,
  X,
  Lock,
} from "lucide-react";
import { useState, useEffect, useMemo, useRef } from "react";
import { useSession } from "next-auth/react";
import { AnimatePresence, motion } from "framer-motion";
import type { OutlineGroup, OutlineChapterInput, OutlineNoteInput } from "@/lib/course-outline";

interface SidebarProps {
  courseSlug: string;
  subject: {
    _id?: string;
    name?: string;
    tags?: string[];
    level?: string;
    isRestricted?: boolean;
  };
  chapters: OutlineGroup<OutlineChapterInput, OutlineNoteInput>[];
  hasSession?: boolean;
  isLockedForUser?: boolean;
}

export function SidebarClient({
  courseSlug,
  subject,
  chapters,
  hasSession: hasSessionProp,
  isLockedForUser: isLockedProp,
}: SidebarProps) {
  const { data: session, status } = useSession();
  const routeParams = useParams<{ courseSlug?: string; lessonSlug?: string }>();
  const activeLessonSlug =
    typeof routeParams?.lessonSlug === "string" ? routeParams.lessonSlug : "";

  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const savedOpenRef = useRef<Record<string, boolean> | null>(null);

  // Derive session and lock state client-side so CourseLayout remains ISR-cacheable
  const hasSession =
    hasSessionProp !== undefined ? hasSessionProp : Boolean(session?.user);

  const isAdvanced =
    subject?.tags?.some(
      (tag: string) =>
        tag.toLowerCase().includes("advanced") ||
        tag.toLowerCase().includes("intermediate")
    ) ||
    (subject?.level &&
      (subject.level.toLowerCase().includes("advanced") ||
        subject.level.toLowerCase().includes("intermediate"))) ||
    subject?.isRestricted === true;

  const isLockedForUser =
    isLockedProp !== undefined
      ? isLockedProp
      : !session?.user
        ? status !== "loading" && Boolean(isAdvanced)
        : Boolean((session.user as { isCourseRestricted?: boolean }).isCourseRestricted);

  // Exact slug match -> find parent chapter by stable _id
  const activeChapterId = useMemo(() => {
    if (!activeLessonSlug) return "";
    const match = chapters.find((ch) =>
      ch.notes?.some((n) => n.slug === activeLessonSlug),
    );
    return match ? String(match._id) : "";
  }, [chapters, activeLessonSlug]);

  const [openChapters, setOpenChapters] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    const defaultId = activeChapterId || (chapters[0]?._id ? String(chapters[0]._id) : "");
    if (defaultId) init[defaultId] = true;
    return init;
  });

  // When navigating to a new lesson, open its parent WITHOUT closing user-opened chapters
  useEffect(() => {
    if (!activeChapterId) return;
    queueMicrotask(() => {
      setOpenChapters((prev) =>
        prev[activeChapterId] ? prev : { ...prev, [activeChapterId]: true },
      );
    });
  }, [activeChapterId]);

  const toggleChapter = (chapterId: string) => {
    setOpenChapters((prev) => ({ ...prev, [chapterId]: !prev[chapterId] }));
  };

  const handleSearchChange = (value: string) => {
    const wasEmpty = searchQuery.trim() === "";
    const willBeEmpty = value.trim() === "";
    if (wasEmpty && !willBeEmpty) {
      savedOpenRef.current = { ...openChapters };
    }
    setSearchQuery(value);
    if (!wasEmpty && willBeEmpty && savedOpenRef.current) {
      setOpenChapters(savedOpenRef.current);
      savedOpenRef.current = null;
    }
  };

  const totalNotes = useMemo(
    () => chapters.reduce((acc, ch) => acc + (ch.notes?.length || 0), 0),
    [chapters],
  );

  // Keep original chapter index so lock rules never shift when filtering
  const filteredEntries = useMemo(() => {
    const q = searchQuery.normalize("NFC").trim().toLowerCase();
    const withOrigIndex = chapters.map((chapter, origIdx) => ({ chapter, origIdx }));
    if (!q) return withOrigIndex;

    return withOrigIndex
      .map(({ chapter, origIdx }) => {
        const chapterMatches = chapter.name.normalize("NFC").toLowerCase().includes(q);
        const matchedNotes = chapterMatches
          ? chapter.notes || []
          : (chapter.notes || []).filter((n) =>
              n.title.normalize("NFC").toLowerCase().includes(q),
            );
        if (!chapterMatches && matchedNotes.length === 0) return null;
        return {
          origIdx,
          chapter: { ...chapter, notes: matchedNotes },
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }, [chapters, searchQuery]);

  const isSearching = searchQuery.trim().length > 0;

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="p-5 border-b border-white/10 light:border-border shrink-0">
        <Link
          href="/courses"
          className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-zinc-500 light:text-muted hover:text-accent transition-colors mb-4"
        >
          <ChevronRight className="w-3.5 h-3.5 rotate-180" />
          All Subjects
        </Link>
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-accent/10 border border-accent/20 flex items-center justify-center shrink-0 mt-0.5">
            <BookOpen className="w-4 h-4 text-accent" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold text-white light:text-foreground font-display leading-tight">
              {subject?.name}
            </h2>
            <p className="text-xs text-zinc-600 light:text-muted font-mono mt-0.5">
              {chapters.filter((c) => !c.isVirtualUnassigned).length} chapters · {totalNotes} notes
            </p>
          </div>
        </div>

        {/* Find a lesson search */}
        <div className="relative mt-4">
          <Search className="w-3.5 h-3.5 text-zinc-500 light:text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder="Find a lesson..."
            aria-label="Find a lesson in this course"
            className="w-full bg-white/5 light:bg-card border border-white/10 light:border-border rounded-lg pl-8 pr-8 py-2 text-xs text-white light:text-foreground placeholder:text-zinc-500 focus:outline-none focus:border-accent/50"
          />
          {isSearching && (
            <button
              type="button"
              onClick={() => handleSearchChange("")}
              aria-label="Clear lesson search"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-zinc-400 hover:text-white light:hover:text-foreground"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Chapter nav — scrollable */}
      <nav aria-label="Course syllabus" className="flex-1 overflow-y-auto p-4 space-y-2 pb-32 custom-scrollbar">
        {filteredEntries.length > 0 ? (
          filteredEntries.map(({ chapter, origIdx }) => {
            const chapterId = String(chapter._id);
            const isOpen = isSearching ? true : Boolean(openChapters[chapterId]);
            const hasActiveNote = chapter.notes?.some((n) => n.slug === activeLessonSlug);
            const panelId = `chapter-panel-${chapterId}`;

            // Preserve original chapter lock rules even during filtering
            const isLockedTeaser = isLockedForUser ? true : !hasSession && origIdx >= 2;
            const chapterPrefix =
              chapter.isVirtualUnassigned || chapter.order === null
                ? ""
                : `Ch ${chapter.order}. `;

            return (
              <div
                key={chapterId}
                className={
                  isLockedTeaser
                    ? "opacity-50 grayscale select-none"
                    : ""
                }
              >
                <button
                  type="button"
                  onClick={() => toggleChapter(chapterId)}
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  disabled={isLockedTeaser}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-left transition-all duration-200 group ${
                    hasActiveNote
                      ? "bg-accent/10 text-accent"
                      : "text-zinc-400 light:text-[#4A433B] hover:bg-white/5 light:hover:bg-background hover:text-white light:hover:text-foreground"
                  } ${isLockedTeaser ? "cursor-not-allowed" : "cursor-pointer"}`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {isLockedTeaser ? (
                      <Lock className="w-3.5 h-3.5 shrink-0 opacity-70" />
                    ) : (
                      <LayoutList className="w-3.5 h-3.5 shrink-0 opacity-60" />
                    )}
                    <span className="text-xs font-bold uppercase tracking-wide break-words">
                      {chapterPrefix}
                      {chapter.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 ml-2">
                    {chapter.notes?.length > 0 && (
                      <span className="text-[10px] font-mono opacity-60">
                        {chapter.notes.length}
                      </span>
                    )}
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform duration-200 ${
                        isOpen ? "rotate-180" : ""
                      }`}
                    />
                  </div>
                </button>

                {/* Real collapsed state — removes hidden links from tab sequence & never clips wrapped titles */}
                {isOpen && !isLockedTeaser && (
                  <div id={panelId}>
                    {chapter.notes && chapter.notes.length > 0 ? (
                      <ul className="mt-1 ml-3 pl-3 border-l border-white/10 light:border-border space-y-0.5 pb-2">
                        {chapter.notes.map((note) => {
                          const isActive = activeLessonSlug === note.slug;
                          return (
                            <li key={note._id}>
                              <Link
                                href={`/courses/${courseSlug}/${note.slug}`}
                                onClick={() => setIsMobileMenuOpen(false)}
                                aria-current={isActive ? "page" : undefined}
                                className={`flex items-start gap-2.5 px-3 py-2 rounded-lg text-sm transition-all duration-150 ${
                                  isActive
                                    ? "bg-accent/10 text-accent font-medium border border-accent/20"
                                    : "text-zinc-400 light:text-muted hover:bg-white/5 light:hover:bg-background hover:text-white light:hover:text-foreground"
                                }`}
                              >
                                <FileText
                                  className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                                    isActive ? "text-accent" : "text-zinc-600 light:text-muted/70"
                                  }`}
                                />
                                <span className="leading-snug break-words flex-1">{note.title}</span>
                                {isActive && (
                                  <ChevronRight className="w-3 h-3 ml-auto shrink-0 mt-1 text-accent" />
                                )}
                              </Link>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p className="text-xs text-zinc-700 light:text-muted px-6 py-2 italic">
                        No notes yet.
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })
        ) : (
          <p className="text-sm text-zinc-500 text-center py-10">
            {isSearching ? "No matching lessons found." : "No syllabus available yet."}
          </p>
        )}
      </nav>
    </div>
  );

  return (
    <>
      {/* ── Mobile top bar ─────────────────────────────────────── */}
      <div className="md:hidden sticky top-20 z-30 flex items-center justify-between px-4 py-3 border-b border-white/10 light:border-border bg-black/80 light:bg-surface-elevated/95 backdrop-blur-xl">
        <div className="flex items-center gap-2 min-w-0">
          <BookOpen className="w-4 h-4 text-accent shrink-0" />
          <span className="font-bold text-white light:text-foreground text-sm truncate max-w-[200px]">
            {subject?.name}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setIsMobileMenuOpen(true)}
          className="text-xs font-bold bg-white/10 light:bg-card border border-white/10 light:border-border px-4 py-1.5 rounded-full text-white light:text-foreground hover:bg-white/20 light:hover:bg-background transition-all active:scale-95"
        >
          Contents
        </button>
      </div>

      {/* ── Mobile Bottom Sheet ───────────────────────────── */}
      <AnimatePresence>
        {isMobileMenuOpen && (
          <div className="md:hidden fixed inset-x-0 bottom-0 top-20 z-50 flex flex-col justify-end overflow-hidden">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
              onClick={() => setIsMobileMenuOpen(false)}
            />

            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="Course table of contents"
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ type: "spring", damping: 25, stiffness: 200 }}
              className="relative w-full h-[85vh] bg-[#0d0d0d] light:bg-background rounded-t-3xl border-t border-white/10 light:border-border shadow-2xl flex flex-col overflow-hidden"
            >
              <div className="flex flex-col items-center pt-3 pb-2 border-b border-white/10 light:border-border shrink-0 bg-black/40 light:bg-surface-elevated">
                <div className="w-12 h-1.5 bg-white/20 light:bg-border rounded-full mb-3" />
                <div className="w-full flex justify-between items-center px-5">
                  <span className="font-bold text-white light:text-foreground">Table of Contents</span>
                  <button
                    type="button"
                    onClick={() => setIsMobileMenuOpen(false)}
                    className="text-xs font-bold text-zinc-400 light:text-muted bg-white/5 light:bg-card px-3 py-1.5 rounded-full hover:text-white light:hover:text-foreground border border-transparent light:border-border transition-colors"
                  >
                    Close
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto">
                {renderSidebarContent()}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ── Desktop sidebar ─────────────────────────────────────── */}
      <aside className="hidden md:flex flex-col w-72 xl:w-80 shrink-0 border-r border-white/10 light:border-border bg-[#0a0a0a] light:bg-surface-elevated/60 h-[calc(100vh-80px)] sticky top-20">
        {renderSidebarContent()}
      </aside>
    </>
  );
}
