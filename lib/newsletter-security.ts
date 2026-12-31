import crypto from "node:crypto";
import { getSiteUrl, isValidEmail, normalizeEmail } from "./newsletter-config";

const OPERATION_ID_REGEX = /^[a-zA-Z0-9_-]{8,100}$/;
const OBJECT_ID_REGEX = /^[a-fA-F0-9]{24}$/;

/**
 * Verifies same-origin / anti-CSRF intent for authenticated admin mutations.
 * Checks Sec-Fetch-Site and Origin/Referer against the request host and configured site URL.
 */
export function verifySameOriginRequest(
  req: Request,
): { ok: true } | { ok: false; error: string } {
  const secFetchSite = req.headers.get("sec-fetch-site");
  if (secFetchSite && !["same-origin", "same-site", "none"].includes(secFetchSite)) {
    return { ok: false, error: "Cross-site request blocked." };
  }

  const allowedOrigins = new Set<string>();
  try {
    allowedOrigins.add(new URL(getSiteUrl()).origin);
  } catch {
    // ignore malformed env
  }
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  if (host) {
    const proto =
      req.headers.get("x-forwarded-proto") ||
      (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");
    allowedOrigins.add(`${proto}://${host}`);
  }
  try {
    allowedOrigins.add(new URL(req.url).origin);
  } catch {
    // ignore
  }

  const origin = req.headers.get("origin");
  if (origin) {
    try {
      if (!allowedOrigins.has(new URL(origin).origin)) {
        return { ok: false, error: "Invalid request origin." };
      }
    } catch {
      return { ok: false, error: "Malformed request origin." };
    }
    return { ok: true };
  }

  const referer = req.headers.get("referer");
  if (referer) {
    try {
      if (!allowedOrigins.has(new URL(referer).origin)) {
        return { ok: false, error: "Invalid request referer." };
      }
    } catch {
      return { ok: false, error: "Malformed request referer." };
    }
  }

  return { ok: true };
}

export type ParsedSendRequest =
  | {
      mode: "test";
      recipientEmails: string[];
      toAllAdmins: boolean;
      operationId: string;
    }
  | {
      mode: "individual";
      subscriberId: string;
      operationId: string;
      approvedRevision: number;
      approvalNonce: string;
      approvedEligibleCount: number;
    }
  | {
      mode: "broadcast";
      operationId: string;
      approvalNonce: string;
      approvedRevision: number;
      approvedEligibleCount: number;
      batchLimit?: number;
    }
  | {
      mode: "resume";
      operationId: string;
      approvalNonce: string;
      approvedRevision: number;
      approvedEligibleCount: number;
      batchLimit?: number;
    };

export function computeSendRequestFingerprint(req: ParsedSendRequest): string {
  const canonical =
    req.mode === "test"
      ? {
          mode: req.mode,
          toAllAdmins: req.toAllAdmins,
          recipientEmails: [...req.recipientEmails].sort(),
        }
      : req.mode === "individual"
        ? {
            mode: req.mode,
            subscriberId: req.subscriberId,
            approvedRevision: req.approvedRevision,
            approvalNonce: req.approvalNonce,
            approvedEligibleCount: req.approvedEligibleCount,
          }
        : {
            mode: req.mode,
            approvedRevision: req.approvedRevision,
            approvalNonce: req.approvalNonce,
            approvedEligibleCount: req.approvedEligibleCount,
            batchLimit: req.batchLimit ?? null,
          };
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonical))
    .digest("hex");
}

function parseBatchLimit(raw: unknown, maxAllowed: number): { ok: true; value?: number } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > maxAllowed) {
    return {
      ok: false,
      error: `batchLimit must be an integer between 1 and ${maxAllowed}.`,
    };
  }
  return { ok: true, value: raw };
}

/**
 * Strictly validates newsletter send requests.
 * Rejects empty, null, malformed, ambiguous, conflicting, or legacy implicit-broadcast bodies.
 */
export function validateSendRequestBody(
  rawBody: unknown,
  maxBatchSize: number = 50,
): { ok: true; data: ParsedSendRequest } | { ok: false; error: string } {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, error: "Request body must be a JSON object with an explicit mode." };
  }

  const body = rawBody as Record<string, unknown>;
  if (Object.keys(body).length === 0) {
    return { ok: false, error: "Empty request body rejected. Provide an explicit mode." };
  }

  const mode = typeof body.mode === "string" ? body.mode.trim() : "";
  if (!["test", "individual", "broadcast", "resume"].includes(mode)) {
    return {
      ok: false,
      error: "Explicit mode is required: 'test', 'individual', 'broadcast', or 'resume'.",
    };
  }

  // Reject conflicting legacy fields
  if (body.individualEmail !== undefined) {
    return {
      ok: false,
      error: "Raw individualEmail is not allowed. Use subscriberId with mode: 'individual'.",
    };
  }
  if (body.sendToAllAdmins !== undefined && mode !== "test") {
    return { ok: false, error: "Conflicting field sendToAllAdmins for non-test mode." };
  }
  if (body.testEmail !== undefined && mode !== "test") {
    return { ok: false, error: "Conflicting field testEmail for non-test mode." };
  }

  const operationId = typeof body.operationId === "string" ? body.operationId.trim() : "";
  if (!OPERATION_ID_REGEX.test(operationId)) {
    return {
      ok: false,
      error: "A valid unique operationId (8-100 alphanumeric, _ or - chars) is required.",
    };
  }

  if (mode === "test") {
    const toAllAdmins = Boolean(body.toAllAdmins);
    const singleEmail = normalizeEmail(body.testEmail);
    const multiEmails = Array.isArray(body.recipientEmails)
      ? body.recipientEmails.map((e) => normalizeEmail(e)).filter(Boolean)
      : [];

    const combined = Array.from(
      new Set([...(singleEmail ? [singleEmail] : []), ...multiEmails]),
    );
    if (!toAllAdmins && combined.length === 0) {
      return { ok: false, error: "Select at least one verified internal recipient for test mode." };
    }
    if (combined.some((e) => !isValidEmail(e))) {
      return { ok: false, error: "Invalid internal test email address." };
    }
    return {
      ok: true,
      data: { mode: "test", recipientEmails: combined, toAllAdmins, operationId },
    };
  }

  if (mode === "individual") {
    const subscriberId = typeof body.subscriberId === "string" ? body.subscriberId.trim() : "";
    if (!OBJECT_ID_REGEX.test(subscriberId)) {
      return { ok: false, error: "A valid subscriberId is required for individual mode." };
    }
    const approvedRevision = body.approvedRevision;
    const approvalNonce = typeof body.approvalNonce === "string" ? body.approvalNonce.trim() : "";
    const approvedEligibleCount = body.approvedEligibleCount;
    if (
      typeof approvedRevision !== "number" ||
      !Number.isInteger(approvedRevision) ||
      approvedRevision < 1 ||
      !approvalNonce ||
      approvalNonce.length < 8 ||
      typeof approvedEligibleCount !== "number" ||
      !Number.isInteger(approvedEligibleCount) ||
      approvedEligibleCount < 1
    ) {
      return {
        ok: false,
        error:
          "Individual sends require approvedRevision, approvalNonce, and approvedEligibleCount matching the current campaign approval.",
      };
    }
    return {
      ok: true,
      data: {
        mode: "individual",
        subscriberId,
        operationId,
        approvedRevision,
        approvalNonce,
        approvedEligibleCount,
      },
    };
  }

  if (mode === "broadcast" || mode === "resume") {
    const approvalNonce = typeof body.approvalNonce === "string" ? body.approvalNonce.trim() : "";
    const approvedRevision = body.approvedRevision;
    const approvedEligibleCount = body.approvedEligibleCount;
    if (!approvalNonce || approvalNonce.length < 8) {
      return { ok: false, error: `A valid approvalNonce is required to ${mode} a campaign.` };
    }
    if (typeof approvedRevision !== "number" || !Number.isInteger(approvedRevision) || approvedRevision < 1) {
      return { ok: false, error: "approvedRevision must be a positive integer." };
    }
    if (
      typeof approvedEligibleCount !== "number" ||
      !Number.isInteger(approvedEligibleCount) ||
      approvedEligibleCount < 1
    ) {
      return { ok: false, error: "approvedEligibleCount must be a positive integer." };
    }
    const limitRes = parseBatchLimit(body.batchLimit, maxBatchSize);
    if (!limitRes.ok) return limitRes;

    return {
      ok: true,
      data: {
        mode,
        operationId,
        approvalNonce,
        approvedRevision,
        approvedEligibleCount,
        batchLimit: limitRes.value,
      },
    };
  }

  return { ok: false, error: "Unsupported send mode." };
}
