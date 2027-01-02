export const MAX_GMAIL_COMPOSE_URL_LENGTH = 1850;

export interface AdminDirectoryEntry {
  id: string;
  name: string;
  email: string;
  role: string;
  emailVerified: boolean;
}

export interface GmailDraftPayload {
  composeUrl: string;
  separateUrls: Array<{ email: string; url: string }>;
  usedBcc: boolean;
  tooLong: boolean;
  copyText: string;
  recipientCount: number;
}

/**
 * Pure helper to build a privacy-preserving Gmail web compose draft URL.
 * - Uses `bcc` when multiple recipients are selected so addresses are not exposed to one another.
 * - Encodes all parameters safely with URLSearchParams.
 * - Never embeds credentials or triggers automatic sending.
 * - Flags drafts whose URL exceeds safe browser limits so the UI can show Copy Details fallback.
 */
export function buildAdminGmailDraft(params: {
  recipientEmails: string[];
  subject: string;
  body: string;
}): GmailDraftPayload {
  const uniqueEmails = Array.from(
    new Set(
      params.recipientEmails
        .map((e) => String(e || "").trim().toLowerCase())
        .filter(Boolean),
    ),
  );
  const subject = String(params.subject || "").trim().slice(0, 200);
  const body = String(params.body || "").trim().slice(0, 10_000);
  const usedBcc = uniqueEmails.length > 1;

  const qs = new URLSearchParams();
  qs.set("view", "cm");
  qs.set("fs", "1");
  if (usedBcc) {
    qs.set("bcc", uniqueEmails.join(","));
  } else if (uniqueEmails.length === 1) {
    qs.set("to", uniqueEmails[0]);
  }
  if (subject) qs.set("su", subject);
  if (body) qs.set("body", body);

  const composeUrl = `https://mail.google.com/mail/?${qs.toString()}`;
  const separateUrls = uniqueEmails.map((email) => {
    const single = new URLSearchParams();
    single.set("view", "cm");
    single.set("fs", "1");
    single.set("to", email);
    if (subject) single.set("su", subject);
    if (body) single.set("body", body);
    return { email, url: `https://mail.google.com/mail/?${single.toString()}` };
  });

  const copyLines = [
    usedBcc ? `Bcc: ${uniqueEmails.join(", ")}` : `To: ${uniqueEmails[0] || ""}`,
    `Subject: ${subject}`,
    "",
    body,
  ];

  return {
    composeUrl,
    separateUrls,
    usedBcc,
    tooLong: composeUrl.length > MAX_GMAIL_COMPOSE_URL_LENGTH,
    copyText: copyLines.join("\n"),
    recipientCount: uniqueEmails.length,
  };
}
