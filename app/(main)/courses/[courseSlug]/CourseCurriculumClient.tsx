"use client";

import Link from "next/link";
import { useSession } from "next-auth/react";
import {
  ChevronRight,
  FileText,
  BookOpen,
  ChevronDown,
  Clock,
  Lock,
} from "lucide-react";
import { DataWall } from "@/app/components/DataWall";
import { ResourceLink } from "./components/ResourceLink";
import { getSubjectBadgeStyle } from "@/lib/theme-colors";

interface CourseNoteItem {
  _id: string;
  slug: string;
  title: string;
  order?: number;
  excerpt?: string;
  readTime?: string;
  isFreePreview?: boolean;
}

interface CourseResourceItem {
  _id?: string;
  title: string;
  type: "PDF" | "Image" | "Link" | "Document";
  url: string;
  isPremium: boolean;
}

interface CourseChapterItem {
  _id: string;
  order: number;
  name: string;
  description?: string;
  notes?: CourseNoteItem[];
  resources?: CourseResourceItem[];
}

interface CourseSubjectInfo {
  _id: string;
  name: string;
  slug: string;
  level?: string;
  tags?: string[];
  isRestricted?: boolean;
}

interface SessionUserInfo {
  roles?: string[];
  university?: string;
  semester?: string;
  year?: string;
  isCourseRestricted?: boolean;
}

interface CourseCurriculumClientProps {
  courseSlug: string;
  subject: CourseSubjectInfo;
  chapters: CourseChapterItem[];
  accentColor: string;
  firstNote: CourseNoteItem | null | undefined;
}

export function CourseCurriculumClient({
  courseSlug,
  subject,
  chapters,
  accentColor,
  firstNote,
}: CourseCurriculumClientProps) {
  const { data: session } = useSession();
  const user = session?.user as SessionUserInfo | undefined;
  const roles = user?.roles || [];
  const isPrivileged =
    Array.isArray(roles) &&
    roles.some((r: string) =>
      ["ADMIN", "SUPER_ADMIN", "WRITER", "admin", "super_admin", "writer"].includes(r)
    );

  const hasCompleteProfile = user?.university && user?.semester && user?.year;
  let isRestricted = false;

  if (!user || user.isCourseRestricted) {
    isRestricted = true;
  } else if (!hasCompleteProfile && !isPrivileged) {
    if (subject.isRestricted === true) {
      isRestricted = true;
    } else if (subject.isRestricted !== false) {
      const isAdvancedOrIntermediateTag = subject.tags?.some(
        (tag: string) =>
          tag.toLowerCase().includes("advanced") ||
          tag.toLowerCase().includes("intermediate")
      );
      const isAdvancedOrIntermediateLevel =
        subject.level &&
        (subject.level.toLowerCase().includes("advanced") ||
          subject.level.toLowerCase().includes("intermediate"));
      if (isAdvancedOrIntermediateTag || isAdvancedOrIntermediateLevel) {
        isRestricted = true;
      }
    }
  }

  return (
    <>
      {firstNote && (
        <div className="mb-10 -mt-2">
          <Link
            href={isRestricted ? "#curriculum-data-wall" : `/courses/${courseSlug}/${firstNote.slug}`}
            className="accent-solid-btn inline-flex items-center gap-2 px-8 py-4 rounded-full font-bold text-sm transition-all hover:opacity-90 active:scale-95 hover:gap-3 shadow-[0_0_20px_rgba(255,255,255,0.1)] light:shadow-md"
            style={getSubjectBadgeStyle(accentColor)}
          >
            Start Learning
            <ChevronRight className="w-4 h-4" />
          </Link>
        </div>
      )}

      {/* ── Chapter Accordion ─────────────────────────────────── */}
      <div id="curriculum-data-wall" className="scroll-mt-24">
        <DataWall article={subject} session={session}>
          <div>
            <div className="flex items-baseline gap-4 mb-8">
              <h2 className="text-2xl font-black text-white light:text-foreground font-display">
                Curriculum
              </h2>
              <div className="h-px flex-1 bg-white/5 light:bg-border" />
              <span className="text-xs font-mono text-zinc-600 light:text-muted">
                {chapters.length} chapters
              </span>
            </div>

            {chapters.length > 0 ? (
              <div className="space-y-4">
                {chapters.map((chapter, idx) => {
                  const isLockedTeaser = !session && idx >= 2;

                  return (
                    <details
                      key={chapter._id}
                      className={`group border border-white/10 light:border-border rounded-2xl bg-white/[0.02] light:bg-card light:shadow-sm overflow-hidden transition-all ${
                        isLockedTeaser
                          ? "opacity-40 grayscale pointer-events-none select-none blur-[1px]"
                          : "open:border-white/20 light:open:border-accent/40"
                      }`}
                      open={idx === 0}
                    >
                      <summary className="flex items-center justify-between px-6 py-5 cursor-pointer select-none list-none">
                        <div className="flex items-center gap-4">
                          <div
                            className="accent-badge w-9 h-9 rounded-xl shrink-0 flex items-center justify-center text-sm font-black border"
                            style={getSubjectBadgeStyle(accentColor)}
                          >
                            {chapter.order}
                          </div>
                          <div>
                            <h3 className="text-base font-bold text-white light:text-foreground font-display">
                              {chapter.name}
                            </h3>
                            {chapter.description && (
                              <p className="text-xs text-zinc-500 light:text-muted mt-0.5 line-clamp-1">
                                {chapter.description}
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-3 shrink-0 ml-4">
                          <span className="hidden sm:flex items-center gap-1.5 text-xs font-mono text-zinc-600 light:text-muted">
                            <FileText className="w-3.5 h-3.5" />
                            {chapter.notes?.length || 0} notes
                          </span>
                          <ChevronDown className="w-4 h-4 text-zinc-500 light:text-muted transition-transform duration-200 group-open:rotate-180" />
                        </div>
                      </summary>

                      <div className="px-6 pb-6 border-t border-white/5 light:border-border">
                        {chapter.notes && chapter.notes.length > 0 ? (
                          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {chapter.notes.map((note) => (
                              <Link
                                key={note._id}
                                href={`/courses/${courseSlug}/${note.slug}`}
                                className="group/note flex items-start gap-3 p-4 bg-white/[0.02] light:bg-background border border-white/5 light:border-border rounded-xl hover:bg-white/[0.05] light:hover:bg-surface-elevated hover:border-white/15 light:hover:border-accent/40 transition-all"
                              >
                                <div
                                  className="w-8 h-8 rounded-lg shrink-0 flex items-center justify-center border mt-0.5 transition-transform group-hover/note:scale-110"
                                  style={{
                                    backgroundColor: `${accentColor}10`,
                                    borderColor: `${accentColor}20`,
                                  }}
                                >
                                  <FileText
                                    className="w-4 h-4"
                                    style={{ color: accentColor }}
                                  />
                                </div>
                                <div className="min-w-0">
                                  <h4 className="text-sm font-bold text-white light:text-foreground group-hover/note:text-accent transition-colors leading-tight mb-1">
                                    {note.order ? `${note.order}. ` : ""}
                                    {note.title}
                                  </h4>
                                  {note.excerpt && (
                                    <p className="text-xs text-zinc-500 light:text-muted line-clamp-2 leading-relaxed">
                                      {note.excerpt}
                                    </p>
                                  )}
                                  {note.readTime && (
                                    <div className="flex items-center gap-2 mt-2">
                                      <div className="flex items-center gap-1 text-[10px] font-mono text-zinc-700 light:text-muted">
                                        <Clock className="w-3 h-3" />
                                        {note.readTime}
                                      </div>
                                      {!session && !note.isFreePreview && (
                                        <Lock className="w-3 h-3 text-zinc-600 light:text-muted" />
                                      )}
                                    </div>
                                  )}
                                </div>
                              </Link>
                            ))}
                          </div>
                        ) : (
                          <p className="text-sm text-zinc-600 light:text-muted italic mt-4 text-center py-6 border border-dashed border-white/5 light:border-border rounded-xl">
                            No notes added to this chapter yet.
                          </p>
                        )}

                        {chapter.resources && chapter.resources.length > 0 && (
                          <div className="mt-6 pt-6 border-t border-white/5 light:border-border">
                            <h4 className="text-xs font-bold text-white light:text-foreground uppercase tracking-widest mb-3 flex items-center gap-2">
                              <BookOpen className="w-3.5 h-3.5" style={{ color: accentColor }} />
                              Study Materials
                            </h4>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              {chapter.resources.map((res, rIdx) => (
                                <ResourceLink
                                  key={rIdx}
                                  resource={{ ...res, isPremium: Boolean(res.isPremium) }}
                                  accentColor={accentColor}
                                  chapterId={chapter._id}
                                  resourceIndex={rIdx}
                                />
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </details>
                  );
                })}
              </div>
            ) : (
              <div className="py-24 text-center border border-dashed border-white/10 light:border-border rounded-2xl flex flex-col items-center gap-4">
                <BookOpen className="w-12 h-12 text-zinc-700 light:text-muted" />
                <p className="text-zinc-500 light:text-muted text-sm">
                  This course is currently empty. Chapters will appear here soon.
                </p>
              </div>
            )}
          </div>
        </DataWall>
      </div>
    </>
  );
}
