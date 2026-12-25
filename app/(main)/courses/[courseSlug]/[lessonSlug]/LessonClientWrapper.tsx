"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { NoteContent } from "@/app/components/notes/NoteContent";
import { AuthWallOverlay } from "@/app/components/ui/AuthWallOverlay";
import { DataWall } from "@/app/components/DataWall";
import { LessonActions } from "./LessonActions";
import { NoteTracker } from "../../components/NoteTracker";
import { NoteResources } from "./NoteResources";
import { Loader2 } from "lucide-react";

interface ResourceMeta {
  _id?: string;
  title: string;
  type?: string;
  isPremium?: boolean;
  url: string;
}

interface SessionUserInfo {
  roles?: string[];
  isPremium?: boolean;
  isCourseRestricted?: boolean;
}

interface LessonClientWrapperProps {
  noteMeta: {
    _id: string;
    title: string;
    excerpt?: string;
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
  const [accessState, setAccessState] = useState<{
    loaded: boolean;
    isRestrictedForUser: boolean;
    isPremiumUser: boolean;
    initialBookmarked: boolean;
    content: string;
    contentJson: Record<string, unknown> | null;
    resources: ResourceMeta[];
  }>({
    loaded: false,
    isRestrictedForUser: !noteMeta.isFreePreview,
    isPremiumUser: false,
    initialBookmarked: false,
    content: freeContent,
    contentJson: freeContentJson,
    resources: publicResources,
  });

  const user = session?.user as SessionUserInfo | undefined;
  const roles = Array.isArray(user?.roles) ? user.roles : [];
  const isPrivileged = roles.some((r: string) =>
    ["ADMIN", "SUPER_ADMIN", "WRITER", "admin", "super_admin", "writer"].includes(r)
  );
  const isLoggedIn = status === "authenticated" && Boolean(user);
  const isPremiumUser =
    accessState.loaded ? accessState.isPremiumUser : Boolean(user?.isPremium) || isPrivileged;

  useEffect(() => {
    if (status !== "authenticated") return;
    let cancelled = false;
    fetch(`/api/courses/lesson-access?noteId=${encodeURIComponent(noteMeta._id)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (!data) {
          setAccessState((prev) => ({
            ...prev,
            loaded: true,
            isRestrictedForUser: true,
          }));
          return;
        }
        setAccessState({
          loaded: true,
          isRestrictedForUser: Boolean(data.isRestrictedForUser),
          isPremiumUser: Boolean(data.isPremiumUser),
          initialBookmarked: Boolean(data.initialBookmarked),
          content: data.content || freeContent,
          contentJson: data.contentJson || freeContentJson,
          resources: Array.isArray(data.resources) ? data.resources : publicResources,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setAccessState((prev) => ({
            ...prev,
            loaded: true,
            isRestrictedForUser: true,
          }));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [status, noteMeta._id, freeContent, freeContentJson, publicResources]);

  const effectiveRestricted = isLoggedIn
    ? accessState.loaded
      ? accessState.isRestrictedForUser
      : Boolean(user?.isCourseRestricted)
    : !noteMeta.isFreePreview;

  const showLockedTeaser =
    !noteMeta.isFreePreview && (!isLoggedIn || (accessState.loaded && accessState.isRestrictedForUser));

  return (
    <>
      <NoteTracker noteId={noteMeta._id} isRestricted={effectiveRestricted} />

      {/* ── Top bar: actions only ───────────────────── */}
      <div className="flex flex-wrap items-center justify-end gap-4 mb-6 pb-4 border-b border-white/10 light:border-border">
        <LessonActions
          noteId={noteMeta._id}
          initialBookmarked={accessState.initialBookmarked}
        />
      </div>

      <div id="lesson-body-anchor">
        {!noteMeta.isFreePreview && isLoggedIn && !accessState.loaded ? (
          <div className="py-16 flex items-center justify-center gap-3 text-zinc-400 light:text-muted text-sm">
            <Loader2 className="w-5 h-5 animate-spin text-accent" />
            Loading full lesson...
          </div>
        ) : showLockedTeaser && !isLoggedIn ? (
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
        ) : (
          <DataWall article={noteMeta} session={session}>
            <NoteContent
              content={accessState.content || ""}
              contentJson={accessState.contentJson}
              showHeadingAnchors={false}
              pageTitle={noteMeta.title}
            />
          </DataWall>
        )}
      </div>

      {/* ── Attached Study Materials (PDF & Downloads) ─────────────── */}
      {(accessState.resources.length > 0 || publicResources.length > 0) && (
        <NoteResources
          resources={accessState.loaded ? accessState.resources : publicResources}
          isLoggedIn={isLoggedIn}
          isPremiumUser={isPremiumUser}
          accentColor={accentColor}
        />
      )}
    </>
  );
}
