import sanitizeHtml from "sanitize-html";
import { escapeHtml } from "@/lib/security";
import { EMAIL_LOGO_URL, getSiteUrlFromEnv } from "./newsletter-render-constants";
import {
  buildListUnsubscribeHeaders,
  buildPreferencesUrl,
  buildUnsubscribeUrl,
} from "./newsletter-tokens";

const SAFE_EMAIL_TAGS = [
  "p",
  "br",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "h1",
  "h2",
  "h3",
  "h4",
  "ul",
  "ol",
  "li",
  "blockquote",
  "code",
  "pre",
  "a",
  "img",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "div",
  "span",
  "hr",
];

function isSafeHttpsUrl(raw: string): boolean {
  if (!raw || typeof raw !== "string") return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Strict server-side HTML sanitizer tailored for CSwithBS email templates.
 * Strips scripts, event handlers, javascript:/data: URLs, forms, and iframes
 * while keeping safe formatting, links, images, tables, and inline styling.
 */
export function sanitizeNewsletterHtml(rawHtml: string): string {
  const cleaned = sanitizeHtml(String(rawHtml || ""), {
    allowedTags: SAFE_EMAIL_TAGS,
    allowedAttributes: {
      a: ["href", "target", "rel", "style"],
      img: ["src", "alt", "width", "height", "style"],
      table: ["role", "border", "cellpadding", "cellspacing", "width", "style"],
      td: ["align", "valign", "width", "style", "colspan", "rowspan"],
      th: ["align", "valign", "width", "style", "colspan", "rowspan"],
      "*": ["style"],
    },
    allowedSchemes: ["https", "http", "mailto"],
    allowedSchemesByTag: {
      img: ["https"],
    },
    allowProtocolRelative: false,
    transformTags: {
      a: (tagName, attribs) => {
        const href = (attribs.href || "").trim();
        const isSafe =
          href.startsWith("https://") ||
          href.startsWith("http://") ||
          href.startsWith("mailto:") ||
          href.startsWith("{{unsubscribe_url}}");
        if (!isSafe) {
          return { tagName: "span", attribs: {} };
        }
        return {
          tagName,
          attribs: {
            ...attribs,
            href,
            target: "_blank",
            rel: "noopener noreferrer",
          },
        };
      },
    },
  });

  return cleaned.trim();
}

export function htmlToPlainText(html: string): string {
  return String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, text) => {
      const label = String(text).replace(/<[^>]+>/g, "").trim();
      return label && label !== href ? `${label} (${href})` : href;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h1|h2|h3|h4|li|tr|blockquote)>/gi, "\n\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&mdash;/gi, "—")
    .replace(/&bull;/gi, "•")
    .replace(/&rarr;/gi, "->")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface RenderNewsletterOptions {
  subject: string;
  preheader?: string;
  contentHtml: string;
  plainText?: string;
  bannerUrl?: string;
  bannerAlt?: string;
  recipientName?: string;
  /** Opaque recipient-specific token (NEVER a raw email in real deliveries). */
  recipientToken?: string;
  /** Set true for internal test sends so links NEVER unsubscribe real subscribers. */
  isTest?: boolean;
  /** Optional override for test previews. */
  siteUrl?: string;
}

export interface RenderedNewsletter {
  subject: string;
  preheader: string;
  html: string;
  text: string;
  headers: Record<string, string>;
}

/**
 * Shared pure rendering function used identically by:
 * - Composer Preview (desktop & mobile + plain text)
 * - Verified Internal Test Sends
 * - Real Batch / Resume Deliveries
 */
export function renderNewsletterEmail(
  options: RenderNewsletterOptions,
): RenderedNewsletter {
  const siteUrl = (options.siteUrl || getSiteUrlFromEnv()).replace(/\/+$/, "");
  const isTest = Boolean(options.isTest);
  const rawSubject = String(options.subject || "").trim() || "CSwithBS Newsletter";
  const finalSubject = isTest && !rawSubject.startsWith("[TEST]")
    ? `[TEST] ${rawSubject}`
    : rawSubject;

  const safeTitle = escapeHtml(finalSubject);
  const rawPreheader = String(options.preheader || rawSubject).trim().slice(0, 160);
  const safePreheader = escapeHtml(rawPreheader);

  const safeRecipientName = escapeHtml(
    String(options.recipientName || "").trim() || "Learner",
  );

  const unsubscribeUrl = isTest
    ? `${siteUrl}/unsubscribe`
    : options.recipientToken
      ? buildUnsubscribeUrl(options.recipientToken, siteUrl)
      : `${siteUrl}/unsubscribe`;

  const preferencesUrl = isTest
    ? `${siteUrl}/newsletter/preferences`
    : options.recipientToken
      ? buildPreferencesUrl(options.recipientToken, siteUrl)
      : `${siteUrl}/newsletter/preferences`;

  // Sanitize HTML strictly before token replacement
  let bodyHtml = sanitizeNewsletterHtml(options.contentHtml);

  // Escape personalization and replace safe placeholder tokens
  bodyHtml = bodyHtml
    .replace(/\{\{\s*name\s*\}\}/gi, safeRecipientName)
    .replace(/\{\{\s*unsubscribe_url\s*\}\}/gi, escapeHtml(unsubscribeUrl))
    .replace(/\{\{\s*preferences_url\s*\}\}/gi, escapeHtml(preferencesUrl));

  // Prevent duplicate greetings if body already begins with Dear/Hello/Hi
  const hasGreeting = /^\s*(?:<[^>]+>\s*)*(dear|hello|hi|greetings)\b/i.test(bodyHtml);
  const greetingBlock = hasGreeting
    ? ""
    : `<p style="margin:0 0 16px 0;font-size:15px;line-height:1.65;color:#374151;">Dear ${safeRecipientName},</p>`;

  // Optional banner image (strictly HTTPS only)
  const bannerSrc = String(options.bannerUrl || "").trim();
  const safeBannerAlt = escapeHtml(String(options.bannerAlt || "CSwithBS Banner").trim().slice(0, 160));
  const bannerBlock = isSafeHttpsUrl(bannerSrc)
    ? `<tr><td style="padding:0;background-color:#0f172a;"><img src="${escapeHtml(bannerSrc)}" alt="${safeBannerAlt}" width="600" style="display:block;width:100%;max-width:600px;height:auto;border:0;outline:none;" /></td></tr>`
    : "";

  const testBanner = isTest
    ? `<tr><td style="background-color:#fef3c7;color:#92400e;font-size:12px;font-weight:700;text-align:center;padding:8px 16px;border-bottom:1px solid #fde68a;">INTERNAL TEST PREVIEW — Unsubscribe links do not affect real subscribers.</td></tr>`
    : "";

  // Check if content already contains an explicit footer unsubscribe link to prevent duplication
  const footerUnsubBlock = `<div style="border-top:1px solid #1a1a1a;padding-top:14px;margin-top:16px;">
      <p style="margin:0;font-size:11px;color:#666666;line-height:1.6;">
        ${isTest ? "Internal test preview from CSwithBS." : "You received this email because you subscribed to CSwithBS updates."}
        <span style="display:inline-block;margin:0 4px;color:#333333;">•</span>
        <a href="${escapeHtml(preferencesUrl)}" target="_blank" rel="noopener noreferrer" style="color:#E2C6B9;text-decoration:underline;">Preferences</a>
        <span style="display:inline-block;margin:0 4px;color:#333333;">•</span>
        <a href="${escapeHtml(unsubscribeUrl)}" target="_blank" rel="noopener noreferrer" style="color:#E2C6B9;text-decoration:underline;">Unsubscribe</a>
      </p>
    </div>`;

  const html = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <title>${safeTitle}</title>
  <style>
    body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
    img { -ms-interpolation-mode: bicubic; border: 0; height: auto; line-height: 100%; outline: none; text-decoration: none; max-width: 100%; }
    body { margin: 0; padding: 0; width: 100% !important; background-color: #f4f4f7; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1f2937; }
    a { color: #0284c7; text-decoration: none; font-weight: 500; }
    .prose p { margin: 0 0 16px 0; line-height: 1.65; color: #374151; font-size: 15px; }
    .prose h1, .prose h2, .prose h3 { color: #111827; margin-top: 22px; margin-bottom: 10px; font-weight: 700; line-height: 1.35; overflow-wrap: anywhere; }
    .prose ul, .prose ol { padding-left: 22px; color: #374151; line-height: 1.65; margin: 0 0 16px 0; }
    .prose li { margin-bottom: 6px; }
    .prose code { background: #f1f5f9; padding: 2px 6px; border-radius: 4px; font-family: ui-monospace, monospace; font-size: 13px; color: #0369a1; }
    @media only screen and (max-width: 620px) {
      .email-container { width: 100% !important; border-radius: 0 !important; border: 0 !important; }
      .email-padding { padding: 24px 18px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f7;color:#1f2937;">
  <div style="display:none;max-height:0;overflow:hidden;font-size:1px;line-height:1px;color:#f4f4f7;">${safePreheader}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>
  <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color:#f4f4f7;">
    <tr>
      <td align="center" style="padding:32px 14px 42px 14px;">
        <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" class="email-container" style="max-width:600px;background-color:#ffffff;border:1px solid #e5e7eb;border-radius:16px;border-collapse:separate;overflow:hidden;">
          <tr>
            <td style="height:6px;line-height:6px;font-size:1px;background-color:#00bedc;background:linear-gradient(90deg,#00bedc 0%,#5ac8de 30%,#76a2d5 60%,#8c5fa7 100%);">&nbsp;</td>
          </tr>
          ${testBanner}
          ${bannerBlock}
          <tr>
            <td class="email-padding" style="padding:34px 32px 28px 32px;">
              <div class="prose" style="font-size:15px;line-height:1.65;color:#374151;overflow-wrap:anywhere;">
                ${greetingBlock}
                ${bodyHtml}
              </div>
            </td>
          </tr>
          <tr>
            <td class="email-padding" style="padding:30px 32px 28px 32px;background-color:#000000;border-top:1px solid #1a1a1a;text-align:center;">
              <div style="margin-bottom:14px;">
                <a href="${siteUrl}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;display:inline-block;">
                  <img src="${EMAIL_LOGO_URL}" alt="CSwithBS" width="120" height="36" style="display:block;margin:0 auto;width:120px;max-width:120px;height:auto;border:0;" />
                </a>
              </div>
              <p style="margin:0 0 4px 0;font-size:13.5px;color:#ffffff;line-height:1.5;font-weight:600;">Curated Computer Science Notes &amp; Learning Resources</p>
              <p style="margin:0 0 16px 0;font-size:12px;color:#888888;">Prof. Buddhadev Sasmal &bull; Founder &amp; Lead Educator</p>
              <div style="margin-bottom:16px;">
                <a href="${siteUrl}/courses" target="_blank" rel="noopener noreferrer" style="color:#E2C6B9;font-size:13px;margin:0 10px;text-decoration:none;font-weight:600;">Courses</a>
                <span style="color:#444444;">&bull;</span>
                <a href="${siteUrl}/blog" target="_blank" rel="noopener noreferrer" style="color:#E2C6B9;font-size:13px;margin:0 10px;text-decoration:none;font-weight:600;">Blog</a>
                <span style="color:#444444;">&bull;</span>
                <a href="${siteUrl}/contact" target="_blank" rel="noopener noreferrer" style="color:#E2C6B9;font-size:13px;margin:0 10px;text-decoration:none;font-weight:600;">Contact</a>
              </div>
              ${footerUnsubBlock}
              <p style="margin:10px 0 0 0;font-size:10.5px;color:#444444;">&copy; ${new Date().getUTCFullYear()} CSwithBS. All rights reserved.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const customPlain = String(options.plainText || "").trim();
  const baseText = customPlain
    ? customPlain
        .replace(/\{\{\s*name\s*\}\}/gi, String(options.recipientName || "").trim() || "Learner")
        .replace(/\{\{\s*unsubscribe_url\s*\}\}/gi, unsubscribeUrl)
        .replace(/\{\{\s*preferences_url\s*\}\}/gi, preferencesUrl)
    : htmlToPlainText(`${greetingBlock}${bodyHtml}`);

  const textFooter = [
    "",
    "---",
    isTest
      ? "INTERNAL TEST PREVIEW — Unsubscribe links do not affect real subscribers."
      : "You received this email because you subscribed to CSwithBS updates.",
    `Manage preferences: ${preferencesUrl}`,
    `Unsubscribe: ${unsubscribeUrl}`,
    `CSwithBS · ${siteUrl}`,
  ].join("\n");

  const text = `${baseText}\n${textFooter}`.trim();

  const headers: Record<string, string> =
    !isTest && options.recipientToken
      ? buildListUnsubscribeHeaders(options.recipientToken, siteUrl)
      : {};

  return {
    subject: finalSubject,
    preheader: rawPreheader,
    html,
    text,
    headers,
  };
}
