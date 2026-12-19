import type { CSSProperties } from "react";

const NAMED_LIGHT_NEUTRALS = new Set([
  "white",
  "ivory",
  "snow",
  "whitesmoke",
  "linen",
  "ghostwhite",
  "seashell",
  "floralwhite",
  "aliceblue",
  "mintcream",
  "azure",
  "honeydew",
  "lavenderblush",
  "beige",
  "cornsilk",
  "lightgray",
  "lightgrey",
  "silver",
  "gainsboro",
]);

function parseRgbColor(input: string): [number, number, number] | null {
  const c = input.trim().toLowerCase();

  if (c.startsWith("#")) {
    const raw = c.slice(1);
    if (raw.length === 3 || raw.length === 4) {
      const r = parseInt(raw[0] + raw[0], 16);
      const g = parseInt(raw[1] + raw[1], 16);
      const b = parseInt(raw[2] + raw[2], 16);
      if ([r, g, b].every((n) => !Number.isNaN(n))) return [r, g, b];
    }
    if (raw.length === 6 || raw.length === 8) {
      const r = parseInt(raw.slice(0, 2), 16);
      const g = parseInt(raw.slice(2, 4), 16);
      const b = parseInt(raw.slice(4, 6), 16);
      if ([r, g, b].every((n) => !Number.isNaN(n))) return [r, g, b];
    }
    return null;
  }

  const rgbMatch = c.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/);
  if (rgbMatch) {
    const r = Math.min(255, Math.max(0, Math.round(Number(rgbMatch[1]))));
    const g = Math.min(255, Math.max(0, Math.round(Number(rgbMatch[2]))));
    const b = Math.min(255, Math.max(0, Math.round(Number(rgbMatch[3]))));
    if ([r, g, b].every((n) => !Number.isNaN(n))) return [r, g, b];
  }

  return null;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;

  if (max === min) return [0, 0, l];

  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;

  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;

  return [h / 6, s, l];
}

function hslToHex(h: number, s: number, l: number): string {
  const hue2rgb = (p: number, q: number, t: number) => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };

  let r: number;
  let g: number;
  let b: number;

  if (s === 0) {
    r = g = b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }

  const toHex = (x: number) =>
    Math.round(x * 255)
      .toString(16)
      .padStart(2, "0");

  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Ensures subject/badge accent colors meet readable WCAG contrast in Cream Light Mode.
 * Dark mode keeps the untouched brand/subject color (`#E2C6B9` or DB hex).
 */
export function toLightReadableAccent(color?: string | null): string {
  const trimmed = color?.trim();
  if (!trimmed || trimmed.toLowerCase() === "#e2c6b9") {
    return "#9E583D";
  }

  const rgb = parseRgbColor(trimmed);
  if (!rgb) return "#9E583D";

  const [h, s, l] = rgbToHsl(...rgb);
  if (l <= 0.38) return trimmed;

  if (s < 0.12) {
    return "#37332E";
  }

  return hslToHex(h, Math.max(s, 0.52), 0.34);
}

/**
 * Converts dark-mode inline editor text colors (e.g. light zinc/white) into readable
 * light-mode ink while darkening saturated pastel text colors cleanly.
 */
export function toLightSafeTextColor(color?: string | null): string {
  const trimmed = color?.trim();
  if (!trimmed) return "#2A2622";

  if (NAMED_LIGHT_NEUTRALS.has(trimmed.toLowerCase())) {
    return "#2A2622";
  }

  const rgb = parseRgbColor(trimmed);
  if (!rgb) return trimmed;

  const [h, s, l] = rgbToHsl(...rgb);
  if (s < 0.16 && l > 0.45) {
    return "#2A2622";
  }
  if (l > 0.42) {
    return hslToHex(h, Math.max(s, 0.55), 0.34);
  }

  return trimmed;
}

/**
 * Provides dual dark/light CSS custom properties so theme switching works cleanly via CSS.
 */
export function getSubjectBadgeStyle(accentColor?: string | null): CSSProperties {
  const darkColor = accentColor?.trim() || "#E2C6B9";
  const lightColor = toLightReadableAccent(darkColor);
  return {
    "--badge-dark": darkColor,
    "--badge-light": lightColor,
  } as CSSProperties;
}

/**
 * Provides dual dark/light CSS variables for inline rich-text `textStyle` spans.
 */
export function getEditorTextColorStyle(color: string): CSSProperties {
  return {
    "--editor-color": color,
    "--editor-light-color": toLightSafeTextColor(color),
  } as CSSProperties;
}

/**
 * Normalizes inline `style="color: ..."` attributes inside rendered HTML articles/notes
 * so dark-mode ink becomes readable in Cream Light Mode while preserving dark code blocks.
 */
export function normalizeInlineColorsForTheme(container: HTMLElement): void {
  const coloredElements = container.querySelectorAll<HTMLElement>("[style*='color']");
  coloredElements.forEach((el) => {
    if (el.closest("pre, code, .katex, .mermaid-svg-container")) return;
    const inlineColor = el.style.color?.trim();
    if (!inlineColor) return;
    el.style.setProperty("--editor-color", inlineColor);
    el.style.setProperty("--editor-light-color", toLightSafeTextColor(inlineColor));
    el.style.removeProperty("color");
    el.classList.add("editor-text-color");
  });
}
