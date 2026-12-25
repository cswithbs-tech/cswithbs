"use client";

import { useEffect, useRef } from "react";

export function NoteTracker({
  noteId,
  isRestricted = false,
}: {
  noteId: string;
  isRestricted?: boolean;
}) {
  const tracked = useRef(false);

  useEffect(() => {
    if (tracked.current || isRestricted) return;
    tracked.current = true;

    try {
      const key = `cswithbs_note_vw_${noteId}`;
      const last = sessionStorage.getItem(key);
      if (last && Date.now() - parseInt(last, 10) < 30 * 60 * 1000) {
        return;
      }
      sessionStorage.setItem(key, String(Date.now()));
    } catch {
      // Ignore storage errors
    }

    fetch(`/api/writers-hub/notes/${noteId}/view`, {
      method: "POST",
      keepalive: true,
    }).catch(() => {});
  }, [noteId, isRestricted]);

  return null;
}
