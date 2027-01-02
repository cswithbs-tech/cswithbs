"use client";

import React, {
  useEffect,
  useId,
  useRef,
  useState,
  createContext,
  useContext,
} from "react";
import Link from "next/link";
import hljs from "highlight.js";
import "highlight.js/styles/atom-one-dark.css";
import * as katex from "katex";
import "katex/dist/katex.min.css";
import * as mermaid from "mermaid";
import { getEditorTextColorStyle } from "@/lib/theme-colors";
import { lessonAnchor, resolveHeadingAnchor } from "@/lib/lesson-anchor";

/* --------------------------------------------------------------------------------
 * TYPES
 * -------------------------------------------------------------------------------- */
type JSONContent = {
  type?: string;
  attrs?: Record<string, any>;
  content?: JSONContent[];
  marks?: {
    type: string;
    attrs?: Record<string, any>;
  }[];
  text?: string;
  [key: string]: any;
};

/* --------------------------------------------------------------------------------
 * CONTEXT: Renderer Config
 * -------------------------------------------------------------------------------- */
type RendererContextType = {
  onImageClick?: (src: string) => void;
  usedHeadingIds?: Set<string>;
};

const RendererContext = createContext<RendererContextType>({});

/* --------------------------------------------------------------------------------
 * HELPERS: Client-safe URL & Video Embed Validation
 * -------------------------------------------------------------------------------- */
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

const ALLOWED_VIDEO_HOSTS = new Set([
  "www.youtube.com",
  "youtube.com",
  "www.youtube-nocookie.com",
  "youtu.be",
  "player.vimeo.com",
  "vimeo.com",
]);

const isSafeUrl = (url: unknown): boolean => {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return false;
  if (
    trimmed.startsWith("/") &&
    !trimmed.startsWith("//") &&
    !trimmed.startsWith("/\\")
  ) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
};

const getSafeLinkHref = (url: unknown): string | null => {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return null;
  if (trimmed.startsWith("#")) return trimmed;
  if (isSafeUrl(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "mailto:") return trimmed;
  } catch {
    return null;
  }
  return null;
};

const getSafeImageSrc = (url: unknown): string | null => {
  if (!isSafeUrl(url)) return null;
  return (url as string).trim();
};

const getSafeVideoEmbedUrl = (rawSrc: unknown): string | null => {
  if (typeof rawSrc !== "string") return null;
  const trimmed = rawSrc.trim();
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_VIDEO_HOSTS.has(host)) return null;

  if (host === "youtu.be") {
    const id = parsed.pathname.slice(1).split("/")[0];
    if (!id || !/^[a-zA-Z0-9_-]{6,20}$/.test(id)) return null;
    const params = new URLSearchParams();
    const t = parsed.searchParams.get("t") || parsed.searchParams.get("start");
    if (t && /^\d+s?$/.test(t)) params.set("start", t.replace(/s$/, ""));
    const qs = params.toString();
    return `https://www.youtube-nocookie.com/embed/${id}${qs ? `?${qs}` : ""}`;
  }

  if (
    host === "www.youtube.com" ||
    host === "youtube.com" ||
    host === "www.youtube-nocookie.com"
  ) {
    if (parsed.pathname === "/watch") {
      const id = parsed.searchParams.get("v");
      if (!id || !/^[a-zA-Z0-9_-]{6,20}$/.test(id)) return null;
      const params = new URLSearchParams();
      const start =
        parsed.searchParams.get("start") || parsed.searchParams.get("t");
      if (start && /^\d+s?$/.test(start)) {
        params.set("start", start.replace(/s$/, ""));
      }
      const list = parsed.searchParams.get("list");
      if (list && /^[a-zA-Z0-9_-]+$/.test(list)) params.set("list", list);
      const qs = params.toString();
      return `https://www.youtube-nocookie.com/embed/${id}${qs ? `?${qs}` : ""}`;
    }

    if (
      parsed.pathname.startsWith("/embed/") ||
      parsed.pathname.startsWith("/shorts/")
    ) {
      const prefix = parsed.pathname.startsWith("/embed/")
        ? "/embed/"
        : "/shorts/";
      const id = parsed.pathname.slice(prefix.length).split("/")[0];
      if (!id || !/^[a-zA-Z0-9_-]{6,20}$/.test(id)) return null;
      const params = new URLSearchParams();
      const start = parsed.searchParams.get("start");
      if (start && /^\d+s?$/.test(start)) {
        params.set("start", start.replace(/s$/, ""));
      }
      const list = parsed.searchParams.get("list");
      if (list && /^[a-zA-Z0-9_-]+$/.test(list)) params.set("list", list);
      const rel = parsed.searchParams.get("rel");
      if (rel === "0" || rel === "1") params.set("rel", rel);
      const qs = params.toString();
      const embedHost =
        host === "www.youtube-nocookie.com"
          ? "www.youtube-nocookie.com"
          : "www.youtube.com";
      return `https://${embedHost}/embed/${id}${qs ? `?${qs}` : ""}`;
    }

    return null;
  }

  if (host === "player.vimeo.com") {
    const match = parsed.pathname.match(/^\/video\/(\d+)$/);
    if (!match) return null;
    const h = parsed.searchParams.get("h");
    const params = new URLSearchParams();
    if (h && /^[a-zA-Z0-9]+$/.test(h)) params.set("h", h);
    const qs = params.toString();
    return `https://player.vimeo.com/video/${match[1]}${qs ? `?${qs}` : ""}`;
  }

  if (host === "vimeo.com") {
    const match = parsed.pathname.match(/^\/(\d+)(?:\/([a-zA-Z0-9]+))?\/?$/);
    if (!match) return null;
    const h = match[2] || parsed.searchParams.get("h");
    const params = new URLSearchParams();
    if (h && /^[a-zA-Z0-9]+$/.test(h)) params.set("h", h);
    const qs = params.toString();
    return `https://player.vimeo.com/video/${match[1]}${qs ? `?${qs}` : ""}`;
  }

  return null;
};

let mermaidInitialized = false;

const ensureMermaidInitialized = () => {
  if (mermaidInitialized || typeof window === "undefined") return;
  const m = (mermaid as any).default || mermaid;
  if (typeof m.initialize === "function") {
    m.initialize({
      startOnLoad: false,
      theme: "dark",
      securityLevel: "strict",
      fontFamily: "Inter, system-ui, sans-serif",
    });
    mermaidInitialized = true;
  }
};

/* --------------------------------------------------------------------------------
 * HELPER: Render Marks (Bold, Italic, Link, etc.)
 * -------------------------------------------------------------------------------- */
const renderTextWithMarks = (node: JSONContent, key: React.Key) => {
  if (!node.text) return null;

  let element: React.ReactNode = node.text;

  // Mark Order Priority: Link > Code > Bold/Italic
  if (node.marks) {
    node.marks.forEach((mark) => {
      switch (mark.type) {
        case "bold":
          element = <strong>{element}</strong>;
          break;
        case "italic":
          element = <em>{element}</em>;
          break;
        case "strike":
          element = <s>{element}</s>;
          break;
        case "underline":
          element = <u>{element}</u>;
          break;
        case "code":
          // Output semantic code tag. Prose styles handle the look.
          element = <code className={mark.attrs?.class}>{element}</code>;
          break;
        case "link": {
          const safeHref = getSafeLinkHref(mark.attrs?.href);
          if (!safeHref) break;
          // Uses Next.js Link for optimized routing, but relies on Prose for styling
          const isBlank = mark.attrs?.target === "_blank";
          element = (
            <Link
              href={safeHref}
              target={isBlank ? "_blank" : undefined}
              rel={isBlank ? "noopener noreferrer" : undefined}
              className={mark.attrs?.class}
            >
              {element}
            </Link>
          );
          break;
        }
        case "highlight":
          element = (
            <mark
              className={mark.attrs?.class}
              style={{ backgroundColor: mark.attrs?.color }}
              data-color={mark.attrs?.color} // Also save as data attr just in case
            >
              {element}
            </mark>
          );
          break;
        case "textStyle":
          if (mark.attrs?.color) {
            element = (
              <span
                className="editor-text-color"
                style={getEditorTextColorStyle(mark.attrs.color)}
              >
                {element}
              </span>
            );
          }
          break;
      }
    });
  }

  return <React.Fragment key={key}>{element}</React.Fragment>;
};

/* --------------------------------------------------------------------------------
 * COMPONENT: Mermaid Block
 * -------------------------------------------------------------------------------- */
const MermaidBlock = ({ code }: { code: string }) => {
  const [svg, setSvg] = useState<string>("");
  const reactId = useId();
  const renderCountRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const renderChart = async () => {
      try {
        ensureMermaidInitialized();
        const m = (mermaid as any).default || mermaid;
        renderCountRef.current += 1;
        const safeReactId = reactId.replace(/[^a-zA-Z0-9_-]/g, "");
        const id = `mermaid-${safeReactId}-${renderCountRef.current}`;
        if (typeof m.render === "function") {
          const { svg } = await m.render(id, code);
          if (!cancelled) setSvg(svg);
        }
      } catch (e) {
        console.error("Mermaid render error", e);
      }
    };
    renderChart();
    return () => {
      cancelled = true;
    };
  }, [code, reactId]);

  if (!svg)
    return (
      <div className="text-zinc-500 animate-pulse font-mono text-xs p-4 border border-white/10 rounded">
        Loading diagram...
      </div>
    );

  return (
    <div
      className="mermaid-svg-container w-full flex justify-center py-4 [&>svg]:max-w-full [&>svg]:h-auto"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
};

/* --------------------------------------------------------------------------------
 * COMPONENT: Code Block (Semantic Match)
 * -------------------------------------------------------------------------------- */
// CodeBlock component is now imported from ./CodeBlock.tsx
// Using the dedicated component for consistent industry-standard styling
import { CodeBlock } from "./NoteCodeBlock"; // Ensure this import path is correct based on file structure

/* --------------------------------------------------------------------------------
 * COMPONENT: Math Block (Katex)
 * -------------------------------------------------------------------------------- */
const MathBlock = ({ node }: { node: JSONContent }) => {
  const latex = node.content?.[0]?.text || node.attrs?.latex || "";
  const isBlock = node.attrs?.isBlock ?? true; // Default to block if undefined, or check your specific node logic

  const html = React.useMemo(() => {
    try {
      return katex.renderToString(latex, {
        displayMode: isBlock, // Respect the attribute
        throwOnError: false,
        errorColor: "#cc0000",
      });
    } catch (e) {
      return "Math Error";
    }
  }, [latex, isBlock]);

  // If Block: Centered div with margin
  if (isBlock) {
    return (
      <div
        style={{
          display: "flex",
          justifyContent: "center",
          margin: "1.5rem 0", // Reduced from 2.5rem for tighter fit
          overflowX: "auto",
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }

  // If Inline: Span with no extra margin
  return (
    <span className="math-inline" dangerouslySetInnerHTML={{ __html: html }} />
  );
};

/* --------------------------------------------------------------------------------
 * HELPER: Class Sanitizer
 * Removes explicit Tailwind utility classes saved by the editor,
 * keeping only semantic classes (callouts, custom lists, alignments).
 * -------------------------------------------------------------------------------- */
const sanitizeClass = (cls: string | undefined): string | undefined => {
  return cls; // Return the exact classes saved by the editor to preserve custom styling
};

/* --------------------------------------------------------------------------------
 * MAIN RENDERER
 * -------------------------------------------------------------------------------- */
export const NoteJsonRenderer = ({
  content,
  onImageClick,
  pageTitle,
}: {
  content: JSONContent | JSONContent[];
  onImageClick?: (src: string) => void;
  pageTitle?: string;
}) => {
  const nodes = Array.isArray(content) ? content : content.content;
  if (!nodes) return null;

  // Fresh per-lesson Set in document order (never global state!)
  const usedHeadingIds = new Set<string>();

  return (
    <RendererContext.Provider value={{ onImageClick, usedHeadingIds }}>
      {nodes.map((node, index) => (
        <NodeRenderer
          key={`node-${index}`}
          node={node}
          path={`node-${index}`}
          isFirst={index === 0}
          pageTitle={pageTitle}
        />
      ))}
    </RendererContext.Provider>
  );
};

const NodeRenderer = ({
  node,
  path,
  isFirst,
  pageTitle,
}: {
  node: JSONContent;
  path: string;
  isFirst?: boolean;
  pageTitle?: string;
}) => {
  const { onImageClick, usedHeadingIds } = useContext(RendererContext);

  switch (node.type) {
    case "doc":
      return (
        <NoteJsonRenderer
          content={node.content || []}
          onImageClick={onImageClick}
          pageTitle={pageTitle}
        />
      );

    case "paragraph":
      return (
        <p 
          className={sanitizeClass(node.attrs?.class)}
          style={{ textAlign: node.attrs?.textAlign }}
        >
          {node.content?.map((c, i) =>
            c.type === "text" ? (
              renderTextWithMarks(c, `${path}-${i}`)
            ) : (
              <NodeRenderer key={`${path}-${i}`} node={c} path={`${path}-${i}`} />
            ),
          )}
        </p>
      );

    case "heading": {
      const rawLevel = Number(node.attrs?.level);
      const level =
        Number.isInteger(rawLevel) && rawLevel >= 1 && rawLevel <= 6
          ? rawLevel
          : 1;
      const Tag = `h${level}` as React.ElementType;
      const textContent = node.content?.map((c) => c.text || "").join(" ") || "";

      // Hide if it's the very first node, it's an H1, and it exactly matches the page title
      if (isFirst && level === 1 && pageTitle && textContent.trim().toLowerCase() === pageTitle.trim().toLowerCase()) {
        return null;
      }

      const idSet = usedHeadingIds || new Set<string>();
      const slug = node.attrs?.id
        ? resolveHeadingAnchor(String(node.attrs.id), textContent, idSet)
        : lessonAnchor(textContent, idSet);

      return (
        <Tag 
          id={slug} 
          className={`group flex items-center scroll-mt-28 ${sanitizeClass(node.attrs?.class) || ''}`.trim()}
          style={{ textAlign: node.attrs?.textAlign }}
        >
          {node.content?.map((c, i) =>
            c.type === "text" ? (
              renderTextWithMarks(c, `${path}-${i}`)
            ) : (
              <NodeRenderer key={`${path}-${i}`} node={c} path={`${path}-${i}`} />
            ),
          )}
        </Tag>
      );
    }

    case "image": {
      const safeSrc = getSafeImageSrc(node.attrs?.src);
      if (!safeSrc) return null;

      const { width, height, textAlign } = node.attrs || {};

      // Calculate alignment styles for the FIGURE container
      const figureStyle: React.CSSProperties = {
        textAlign: (textAlign as any) || "center",
        // If the editor saves specific alignments, handle them (e.g. float? usually just text-align for simple block images)
        display: "block",
        margin: "2em auto", // Default vertical spacing
      };

      // Calculate image specific styles
      const imgStyle: React.CSSProperties = {
        width: width || "100%",
        maxWidth: "100%",
        height: height || "auto",
        display: "inline-block", // Allows text-align on parent to work
      };

      return (
        <figure style={figureStyle} className={sanitizeClass(node.attrs?.class)}>
          <img
            src={safeSrc}
            alt={node.attrs?.alt || ""}
            title={node.attrs?.title}
            onClick={() => onImageClick?.(safeSrc)}
            style={imgStyle}
            className={onImageClick ? "cursor-zoom-in" : ""}
            data-align={textAlign}
          />
          {node.attrs?.title && (
            <figcaption className="text-center text-sm text-zinc-500 mt-3 italic">
              {node.attrs.title}
            </figcaption>
          )}
        </figure>
      );
    }

    case "codeBlock":
      const language = node.attrs?.language || "text";
      const rawCode = node.content?.map((c) => c.text).join("") || "";
      return <CodeBlock language={language} code={rawCode} />;

    case "blockquote":
      // Rely on globals.css for styling (including callouts)
      return (
        <blockquote className={sanitizeClass(node.attrs?.class)}>
          {node.content?.map((c, i) => (
            <NodeRenderer key={`${path}-${i}`} node={c} path={`${path}-${i}`} />
          ))}
        </blockquote>
      );

    case "bulletList":
      return (
        <ul className={sanitizeClass(node.attrs?.class)}>
          {node.content?.map((c, i) => (
            <NodeRenderer key={`${path}-${i}`} node={c} path={`${path}-${i}`} />
          ))}
        </ul>
      );

    case "orderedList":
      return (
        <ol className={sanitizeClass(node.attrs?.class)}>
          {node.content?.map((c, i) => (
            <NodeRenderer key={`${path}-${i}`} node={c} path={`${path}-${i}`} />
          ))}
        </ol>
      );

    case "listItem":
      return (
        <li>
          {node.content?.map((c, i) => (
            <NodeRenderer key={`${path}-${i}`} node={c} path={`${path}-${i}`} />
          ))}
        </li>
      );

    case "horizontalRule":
      return <hr />;

    case "youtube": {
      const safeEmbedSrc = getSafeVideoEmbedUrl(node.attrs?.src);
      if (!safeEmbedSrc) return null;
      return (
        <div className="relative aspect-video my-10 rounded-xl overflow-hidden shadow-xl border border-white/10 bg-black">
          <iframe
            src={safeEmbedSrc}
            className="absolute inset-0 w-full h-full"
            allowFullScreen
            loading="lazy"
            referrerPolicy="strict-origin-when-cross-origin"
            title="Video embed"
          />
        </div>
      );
    }

    case "mathEquation":
      return <MathBlock node={node} />;

    case "mermaid":
      // Supports standard Tiptap Mermaid nodes
      const code = node.attrs?.code || node.content?.[0]?.text || "";
      return <MermaidBlock code={code} />;

    case "table":
      // Output raw table, let Prose handle styling/scrolling
      // Wrapped in a div for responsive scrolling (Industrial Standard)
      return (
        <div className="overflow-x-auto my-8 w-full">
          <table className="w-auto text-left border-collapse border border-white/10 rounded-lg shadow-sm">
            <tbody>
              {node.content?.map((c, i) => (
                <NodeRenderer key={`${path}-${i}`} node={c} path={`${path}-${i}`} />
              ))}
            </tbody>
          </table>
        </div>
      );

    case "tableRow":
      return (
        <tr className={sanitizeClass(node.attrs?.class)}>
          {node.content?.map((c, i) => (
            <NodeRenderer key={`${path}-${i}`} node={c} path={`${path}-${i}`} />
          ))}
        </tr>
      );

    case "tableHeader":
      return (
        <th 
          className={sanitizeClass(node.attrs?.class)}
          colSpan={node.attrs?.colspan}
          rowSpan={node.attrs?.rowspan}
          style={{ 
            backgroundColor: node.attrs?.colwidth ? 'rgba(255,255,255,0.05)' : undefined,
            width: node.attrs?.colwidth ? `${node.attrs.colwidth[0]}px` : undefined 
          }}
        >
          {node.content?.map((c, i) => (
            <NodeRenderer key={`${path}-${i}`} node={c} path={`${path}-${i}`} />
          ))}
        </th>
      );

    case "tableCell":
      return (
        <td
          className={sanitizeClass(node.attrs?.class)}
          colSpan={node.attrs?.colspan}
          rowSpan={node.attrs?.rowspan}
        >
          {node.content?.map((c, i) => (
            <NodeRenderer key={`${path}-${i}`} node={c} path={`${path}-${i}`} />
          ))}
        </td>
      );

    case "text":
      return renderTextWithMarks(node, path);

    default:
      console.warn("Unknown node type:", node.type);
      return null;
  }
};
