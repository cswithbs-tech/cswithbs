/**
 * Shared Unicode-safe heading anchor generator for BOTH NoteJsonRenderer and
 * NoteHtmlRenderer. Uses NFC normalization with Unicode letters, combining marks,
 * and numbers so Bengali/Indic headings never collapse to "-".
 *
 * Always pass a fresh per-lesson `Set<string>` in document order (never global state).
 */
export function lessonAnchor(text: string, used: Set<string>): string {
  const base =
    text
      .normalize("NFC")
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "") || "section";
  let id = base;
  for (let i = 2; used.has(id); i += 1) {
    id = `${base}-${i}`;
  }
  used.add(id);
  return id;
}

/**
 * Detects malformed legacy heading IDs (empty, hyphens only, whitespace).
 */
export function isMalformedAnchorId(rawId: string | null | undefined): boolean {
  if (!rawId || typeof rawId !== "string") return true;
  const trimmed = rawId.trim();
  if (!trimmed) return true;
  return /^-+$/.test(trimmed);
}

/**
 * Resolves a heading's final ID while preserving valid unique existing IDs
 * and regenerating malformed or colliding ones.
 */
export function resolveHeadingAnchor(
  existingId: string | null | undefined,
  headingText: string,
  used: Set<string>,
): string {
  if (!isMalformedAnchorId(existingId)) {
    const clean = existingId!.trim();
    if (!used.has(clean)) {
      used.add(clean);
      return clean;
    }
  }
  return lessonAnchor(headingText, used);
}
