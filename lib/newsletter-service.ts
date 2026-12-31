import crypto from "node:crypto";
import mongoose from "mongoose";
import { resend, SENDER_NEWSLETTER } from "@/lib/email";
import Newsletter from "@/models/Newsletter";
import NewsletterDelivery from "@/models/NewsletterDelivery";
import NewsletterOperation from "@/models/NewsletterOperation";
import Subscriber from "@/models/Subscriber";
import User from "@/models/User";
import {
  getNewsletterQuotaConfig,
  getUtcDateKey,
  getUtcMonthKey,
  isNewsletterSendingEnabled,
  isPreviewDeployment,
  NEWSLETTER_LOCK_TTL_MS,
  normalizeEmail,
} from "./newsletter-config";
import {
  buildDeterministicIdempotencyKey,
  computeDeliverySummaryFromStatuses,
  isRetryableProviderError,
  type MailBatchResult,
  type MailMessage,
  type MailTransport,
  resolveNextDeliveryStatus,
} from "./newsletter-dispatch";
import {
  type DraftInput,
  canEditCampaign,
  generateApprovalNonce,
  prepareNewsletterDraftFields,
} from "./newsletter-drafts";
import {
  type AudienceBreakdown,
  computeAudienceBreakdown,
  evaluateSubscriberEligibility,
  type SubscriberLike,
} from "./newsletter-eligibility";
import {
  computeQuotaSummary,
  fetchResendUsage,
  type QuotaFetcher,
  type QuotaSummary,
} from "./newsletter-quota";
import { renderNewsletterEmail } from "./newsletter-render";
import { signRecipientToken } from "./newsletter-tokens";

export interface ServiceResult<T> {
  ok: true;
  data: T;
  status: number;
}

export interface ServiceError {
  ok: false;
  error: string;
  code: string;
  status: number;
  details?: Record<string, unknown>;
}

export type ServiceOutcome<T> = ServiceResult<T> | ServiceError;

/**
 * Default live Resend transport adapter (supports headers, plain text, and idempotencyKey).
 */
export function createResendMailTransport(client = resend): MailTransport | null {
  if (!client) return null;
  return {
    async sendBatch(
      messages: MailMessage[],
      opts: { idempotencyKey: string },
    ): Promise<MailBatchResult> {
      const { data, error } = await client.batch.send(
        messages.map((m) => ({
          from: m.from,
          to: m.to,
          subject: m.subject,
          html: m.html,
          text: m.text,
          ...(m.headers && Object.keys(m.headers).length > 0
            ? { headers: m.headers }
            : {}),
        })),
        { idempotencyKey: opts.idempotencyKey },
      );

      if (error) {
        return {
          results: messages.map(() => ({ error: error.message || "Provider batch error" })),
          partialError: error.message || "Provider batch error",
        };
      }

      const items = Array.isArray(data?.data) ? data.data : [];
      if (items.length === 0) {
        return {
          results: messages.map(() => ({ error: "Provider returned empty batch response." })),
          partialError: "Provider returned empty batch response.",
        };
      }

      return {
        results: messages.map((_m, idx) => {
          const item = items[idx] as { id?: string } | undefined;
          return item?.id ? { id: String(item.id) } : { error: "Missing message ID in batch response." };
        }),
      };
    },

    async sendSingle(
      message: MailMessage,
      opts?: { idempotencyKey?: string },
    ): Promise<{ id?: string; error?: string }> {
      const { data, error } = await client.emails.send(
        {
          from: message.from,
          to: message.to,
          subject: message.subject,
          html: message.html,
          text: message.text,
          ...(message.headers && Object.keys(message.headers).length > 0
            ? { headers: message.headers }
            : {}),
        },
        opts?.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : undefined,
      );

      if (error) {
        return { error: error.message || "Provider send error" };
      }
      if (!data?.id) {
        return { error: "Provider returned missing message ID." };
      }
      return { id: String(data.id) };
    },
  };
}

/**
 * Pure reusable server function to create a sanitized newsletter draft.
 * Deliberately separated from rendering, eligibility, and dispatch so a future
 * external integration can reuse draft creation alone without send access.
 */
export async function createNewsletterDraft(input: DraftInput): Promise<
  ServiceOutcome<{ newsletter: Record<string, unknown> }>
> {
  let fields;
  try {
    fields = prepareNewsletterDraftFields(input);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Invalid draft input.",
      code: "INVALID_DRAFT",
      status: 400,
    };
  }

  const created = await Newsletter.create({
    ...fields,
    status: "draft",
    revision: 1,
    frozenRecipientIds: [],
    approvedAt: null,
    approvedBy: "",
    approvedRevision: null,
    approvedEligibleCount: 0,
    approvalNonce: "",
    recipientCount: 0,
    sentRecipients: [],
  });

  return { ok: true, status: 201, data: { newsletter: created.toObject() } };
}

export async function getAdminEmailSet(): Promise<Set<string>> {
  const admins = await User.find(
    { roles: { $in: ["ADMIN", "SUPER_ADMIN", "admin", "super_admin"] } },
    "email",
  ).lean();
  return new Set(
    admins
      .map((u) => normalizeEmail((u as { email?: string }).email))
      .filter(Boolean),
  );
}

export async function getActiveReservations(now: Date = new Date()): Promise<{
  reservedToday: number;
  reservedThisMonth: number;
}> {
  const dateKey = getUtcDateKey(now);
  const monthKey = getUtcMonthKey(now);

  const [dailyRows, monthlyRows] = await Promise.all([
    NewsletterOperation.aggregate([
      {
        $match: {
          status: { $in: ["reserved", "running"] },
          reservationDateKey: dateKey,
          $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
        },
      },
      { $group: { _id: null, total: { $sum: "$reservedCount" } } },
    ]),
    NewsletterOperation.aggregate([
      {
        $match: {
          status: { $in: ["reserved", "running"] },
          reservationMonthKey: monthKey,
          $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
        },
      },
      { $group: { _id: null, total: { $sum: "$reservedCount" } } },
    ]),
  ]);

  return {
    reservedToday: Number(dailyRows?.[0]?.total || 0),
    reservedThisMonth: Number(monthlyRows?.[0]?.total || 0),
  };
}

export async function getNewsletterQuotaSummary(params?: {
  quotaFetcher?: QuotaFetcher;
  now?: Date;
}): Promise<QuotaSummary> {
  const now = params?.now || new Date();
  const fetcher: QuotaFetcher =
    params?.quotaFetcher || ((ts) => fetchResendUsage(resend, ts));

  const [usage, reservations] = await Promise.all([
    fetcher(now),
    getActiveReservations(now),
  ]);

  return computeQuotaSummary({
    usage,
    reservedToday: reservations.reservedToday,
    reservedThisMonth: reservations.reservedThisMonth,
    config: getNewsletterQuotaConfig(),
    now,
  });
}

export async function getCampaignAudienceBreakdown(campaign: {
  audienceMode?: string;
  targetTopics?: string[];
  sentRecipients?: string[];
}): Promise<AudienceBreakdown> {
  const [adminEmails, subscribers] = await Promise.all([
    getAdminEmailSet(),
    Subscriber.find(
      {},
      "email active status consentStatus suppressionReason bounceType topics",
    ).lean(),
  ]);

  const alreadySentEmails = new Set(
    (Array.isArray(campaign.sentRecipients) ? campaign.sentRecipients : []).map((e) =>
      normalizeEmail(e),
    ),
  );

  return computeAudienceBreakdown(subscribers as SubscriberLike[], adminEmails, {
    audienceMode:
      campaign.audienceMode === "topic_segment" ? "topic_segment" : "all_confirmed",
    targetTopics: Array.isArray(campaign.targetTopics) ? campaign.targetTopics : [],
    alreadySentEmails,
  });
}

export async function updateNewsletterDraft(params: {
  id: string;
  expectedRevision?: number;
  patch: Partial<DraftInput>;
}): Promise<ServiceOutcome<{ newsletter: Record<string, unknown> }>> {
  const existing = await Newsletter.findById(params.id);
  if (!existing) {
    return { ok: false, error: "Newsletter not found.", code: "NOT_FOUND", status: 404 };
  }

  if (!canEditCampaign(existing.status)) {
    return {
      ok: false,
      error: `Campaign cannot be edited in '${existing.status}' state. Use 'Duplicate as new draft' to make corrections.`,
      code: "CAMPAIGN_LOCKED",
      status: 409,
    };
  }

  const currentRevision = Number(existing.revision || 1);
  if (
    params.expectedRevision !== undefined &&
    params.expectedRevision !== currentRevision
  ) {
    return {
      ok: false,
      error:
        "This draft was updated in another tab or session. Reload to get the latest version before saving.",
      code: "STALE_REVISION",
      status: 409,
      details: { currentRevision },
    };
  }

  let fields;
  try {
    fields = prepareNewsletterDraftFields({
      subject: params.patch.subject ?? existing.subject,
      preheader: params.patch.preheader ?? existing.preheader,
      content: params.patch.content ?? existing.content,
      plainText: params.patch.plainText ?? existing.plainText,
      templateId: params.patch.templateId ?? existing.templateId,
      bannerUrl: params.patch.bannerUrl ?? existing.bannerUrl,
      bannerAlt: params.patch.bannerAlt ?? existing.bannerAlt,
      audienceMode:
        (params.patch.audienceMode as "all_confirmed" | "topic_segment" | undefined) ??
        (existing.audienceMode === "topic_segment" ? "topic_segment" : "all_confirmed"),
      targetTopics: params.patch.targetTopics ?? existing.targetTopics,
    });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Invalid update payload.",
      code: "INVALID_DRAFT",
      status: 400,
    };
  }

  // Atomic optimistic concurrency update; ANY edit invalidates prior approval!
  const updated = await Newsletter.findOneAndUpdate(
    {
      _id: existing._id,
      revision: currentRevision,
      status: { $in: ["draft", "approved", "paused", "scheduled"] },
    },
    {
      $set: {
        ...fields,
        status: "draft",
        approvedAt: null,
        approvedBy: "",
        approvedRevision: null,
        approvedEligibleCount: 0,
        approvalNonce: "",
        frozenRecipientIds: [],
        pauseReason: "",
      },
      $inc: { revision: 1 },
    },
    { returnDocument: "after" },
  ).lean();

  if (!updated) {
    return {
      ok: false,
      error: "Draft changed concurrently. Reload and try again.",
      code: "STALE_REVISION",
      status: 409,
    };
  }

  return {
    ok: true,
    status: 200,
    data: { newsletter: updated as Record<string, unknown> },
  };
}

export async function approveNewsletterCampaign(params: {
  id: string;
  expectedRevision: number;
  actorEmail: string;
  audienceMode?: "all_confirmed" | "topic_segment";
  targetTopics?: string[];
}): Promise<
  ServiceOutcome<{
    newsletter: Record<string, unknown>;
    audience: AudienceBreakdown;
    quota: QuotaSummary;
  }>
> {
  const existing = await Newsletter.findById(params.id);
  if (!existing) {
    return { ok: false, error: "Newsletter not found.", code: "NOT_FOUND", status: 404 };
  }
  if (!canEditCampaign(existing.status)) {
    return {
      ok: false,
      error: `Campaign cannot be approved from '${existing.status}' state.`,
      code: "CAMPAIGN_LOCKED",
      status: 409,
    };
  }

  const currentRevision = Number(existing.revision || 1);
  if (params.expectedRevision !== currentRevision) {
    return {
      ok: false,
      error: "Campaign changed since you opened audience review. Please reload and review again.",
      code: "STALE_REVISION",
      status: 409,
      details: { currentRevision },
    };
  }

  const audienceMode =
    params.audienceMode ??
    (existing.audienceMode === "topic_segment" ? "topic_segment" : "all_confirmed");
  const targetTopics =
    audienceMode === "topic_segment"
      ? Array.isArray(params.targetTopics)
        ? params.targetTopics
        : existing.targetTopics || []
      : [];

  const [audience, quota] = await Promise.all([
    getCampaignAudienceBreakdown({
      audienceMode,
      targetTopics,
      sentRecipients: existing.sentRecipients || [],
    }),
    getNewsletterQuotaSummary(),
  ]);

  if (audience.eligibleCount === 0) {
    return {
      ok: false,
      error: "Cannot approve: there are zero eligible confirmed subscribers for this audience.",
      code: "EMPTY_AUDIENCE",
      status: 400,
    };
  }

  const approvalNonce = generateApprovalNonce();
  const frozenIds = audience.eligibleIds
    .filter((sid) => mongoose.Types.ObjectId.isValid(sid))
    .map((sid) => new mongoose.Types.ObjectId(sid));

  const updated = await Newsletter.findOneAndUpdate(
    {
      _id: existing._id,
      revision: currentRevision,
      status: { $in: ["draft", "approved", "paused", "scheduled"] },
    },
    {
      $set: {
        status: "approved",
        audienceMode,
        targetTopics,
        frozenRecipientIds: frozenIds,
        approvedAt: new Date(),
        approvedBy: normalizeEmail(params.actorEmail),
        approvedRevision: currentRevision,
        approvedEligibleCount: frozenIds.length,
        approvalNonce,
        pauseReason: "",
        "deliverySummary.remaining": frozenIds.length,
      },
    },
    { returnDocument: "after" },
  ).lean();

  if (!updated) {
    return {
      ok: false,
      error: "Campaign changed concurrently during approval. Please retry.",
      code: "STALE_REVISION",
      status: 409,
    };
  }

  return {
    ok: true,
    status: 200,
    data: {
      newsletter: updated as Record<string, unknown>,
      audience,
      quota,
    },
  };
}

export async function reconcileCampaignState(campaignId: string): Promise<{
  summary: ReturnType<typeof computeDeliverySummaryFromStatuses>;
  status: string;
  recipientCount: number;
}> {
  const objId = new mongoose.Types.ObjectId(campaignId);
  const deliveries = await NewsletterDelivery.find(
    { campaignId: objId },
    "status",
  ).lean();

  const summary = computeDeliverySummaryFromStatuses(
    deliveries as Array<{ status: string }>,
  );
  const campaign = await Newsletter.findById(objId).lean();
  const sentCount =
    summary.accepted + summary.delivered + summary.bounced + summary.complained;
  const legacySentCount = Array.isArray((campaign as { sentRecipients?: string[] } | null)?.sentRecipients)
    ? new Set(
        ((campaign as { sentRecipients?: string[] }).sentRecipients || []).map((e) =>
          normalizeEmail(e),
        ),
      ).size
    : 0;
  const recipientCount = Math.max(sentCount, legacySentCount);

  let nextStatus = String((campaign as { status?: string } | null)?.status || "draft");
  if (deliveries.length > 0 && nextStatus !== "archived") {
    if (summary.remaining === 0 && summary.unknown === 0 && summary.failed === 0) {
      nextStatus = "completed";
    } else if (summary.unknown > 0) {
      nextStatus = "paused";
    } else if (sentCount > 0 || summary.skipped > 0) {
      nextStatus = nextStatus === "paused" ? "paused" : "partially_sent";
    }
  }

  await Newsletter.findByIdAndUpdate(objId, {
    $set: {
      deliverySummary: summary,
      recipientCount,
      status: nextStatus,
    },
  });

  return { summary, status: nextStatus, recipientCount };
}

/* =========================================================================
 * PURE INJECTABLE DISPATCH ENGINE (TESTABLE OFFLINE WITH ZERO LIVE DB/MAIL)
 * ========================================================================= */

export interface CampaignRecord {
  _id: string;
  subject: string;
  preheader?: string;
  content: string;
  plainText?: string;
  bannerUrl?: string;
  bannerAlt?: string;
  status: string;
  revision: number;
  audienceMode: "all_confirmed" | "topic_segment";
  targetTopics: string[];
  frozenRecipientIds: string[];
  approvedAt: Date | null;
  approvedBy: string;
  approvedRevision: number | null;
  approvedEligibleCount: number;
  approvalNonce: string;
  pauseReason: string;
  sendingLockedAt: Date | null;
  sendingLockOwner: string;
  sentRecipients: string[];
}

export interface DeliveryRecord {
  _id: string;
  campaignId: string;
  subscriberId: string;
  emailNormalized: string;
  batchIndex: number;
  operationId: string;
  attemptId: string;
  attemptCount: number;
  idempotencyKey: string;
  providerMessageId: string;
  status: string;
  skipReason: string;
  lastError: string;
  claimOwner: string;
  claimExpiresAt: Date | null;
  submittedAt: Date | null;
  acceptedAt: Date | null;
  deliveredAt: Date | null;
  bouncedAt: Date | null;
  complainedAt: Date | null;
  failedAt: Date | null;
  skippedAt: Date | null;
}

export interface OperationRecord {
  campaignId: string;
  operationId: string;
  mode: "test" | "individual" | "broadcast" | "resume";
  requestedBy: string;
  batchLimit: number;
  reservedCount: number;
  reservationDateKey: string;
  reservationMonthKey: string;
  status: "reserved" | "running" | "completed" | "paused" | "failed";
  result: Record<string, unknown> | null;
  expiresAt: Date | null;
}

export interface DispatchStore {
  getCampaign(id: string): Promise<CampaignRecord | null>;
  getAdminEmails(): Promise<Set<string>>;
  getSubscribersByIds(ids: string[]): Promise<Array<SubscriberLike & { _id: string; name?: string; tokenVersion?: number }>>;
  getUserNamesByEmails(emails: string[]): Promise<Map<string, string>>;
  getExistingOperation(campaignId: string, operationId: string): Promise<OperationRecord | null>;
  createOperationReservation(op: OperationRecord): Promise<{ created: true } | { created: false; existing: OperationRecord | null }>;
  updateOperation(campaignId: string, operationId: string, patch: Partial<OperationRecord>): Promise<void>;
  acquireCampaignLock(campaignId: string, owner: string, now: Date, ttlMs: number): Promise<boolean>;
  releaseCampaignLock(campaignId: string, owner: string): Promise<void>;
  updateCampaign(campaignId: string, patch: Record<string, unknown>, addSentEmails?: string[]): Promise<void>;
  ensureDeliveryRows(campaignId: string, rows: Array<{ subscriberId: string; emailNormalized: string; batchIndex: number }>): Promise<void>;
  listDeliveries(campaignId: string): Promise<DeliveryRecord[]>;
  updateDelivery(id: string, patch: Partial<DeliveryRecord>, incAttempt?: boolean): Promise<void>;
  getQuotaSummary(now: Date): Promise<QuotaSummary>;
}

export async function runCampaignDispatchWithStore(params: {
  store: DispatchStore;
  transport: MailTransport | null;
  campaignId: string;
  mode: "broadcast" | "resume" | "individual";
  operationId: string;
  actorEmail: string;
  approvalNonce?: string;
  approvedRevision?: number;
  approvedEligibleCount?: number;
  batchLimit?: number;
  subscriberId?: string;
  sendingEnabled?: boolean;
  isPreview?: boolean;
  now?: Date;
  fromAddress?: string;
}): Promise<ServiceOutcome<Record<string, unknown>>> {
  const now = params.now || new Date();
  const isPreview = params.isPreview ?? isPreviewDeployment();
  const sendingEnabled = params.sendingEnabled ?? isNewsletterSendingEnabled();

  if (isPreview) {
    return {
      ok: false,
      error: "Preview deployments are blocked from sending newsletters to live lists.",
      code: "PREVIEW_BLOCKED",
      status: 403,
    };
  }
  if (!sendingEnabled) {
    return {
      ok: false,
      error: "Live newsletter sending is currently disabled (NEWSLETTER_SENDING_ENABLED=false).",
      code: "SENDING_DISABLED",
      status: 403,
    };
  }
  if (!params.transport) {
    return {
      ok: false,
      error: "Resend email transport is not configured.",
      code: "TRANSPORT_MISSING",
      status: 500,
    };
  }

  // Idempotency check BEFORE lock or provider call
  const priorOp = await params.store.getExistingOperation(params.campaignId, params.operationId);
  if (priorOp) {
    if (priorOp.status === "running" || priorOp.status === "reserved") {
      return {
        ok: false,
        error: "This operation is already running.",
        code: "OPERATION_IN_PROGRESS",
        status: 409,
      };
    }
    return {
      ok: true,
      status: 200,
      data: {
        idempotentReplay: true,
        ...(priorOp.result || { status: priorOp.status }),
      },
    };
  }

  const lockOwner = crypto.randomUUID();
  const acquired = await params.store.acquireCampaignLock(
    params.campaignId,
    lockOwner,
    now,
    NEWSLETTER_LOCK_TTL_MS,
  );
  if (!acquired) {
    return {
      ok: false,
      error: "Another send operation holds the lock for this campaign. Wait and try again.",
      code: "LOCK_HELD",
      status: 409,
    };
  }

  const config = getNewsletterQuotaConfig();
  const dateKey = getUtcDateKey(now);
  const monthKey = getUtcMonthKey(now);

  try {
    const campaign = await params.store.getCampaign(params.campaignId);
    if (!campaign) {
      return { ok: false, error: "Newsletter not found.", code: "NOT_FOUND", status: 404 };
    }

    // Approval & revision verification
    if (!campaign.approvedAt || !campaign.approvalNonce || campaign.approvedRevision !== campaign.revision) {
      return {
        ok: false,
        error: "Campaign requires fresh approval of the current revision before sending.",
        code: "APPROVAL_REQUIRED",
        status: 409,
      };
    }

    if (params.mode === "broadcast" || params.mode === "individual") {
      if (
        params.approvalNonce !== campaign.approvalNonce ||
        params.approvedRevision !== campaign.revision
      ) {
        return {
          ok: false,
          error: "Stale or mismatched approval token. Reload audience review and confirm again.",
          code: "STALE_APPROVAL",
          status: 409,
        };
      }
      if (
        params.mode === "broadcast" &&
        params.approvedEligibleCount !== campaign.approvedEligibleCount
      ) {
        return {
          ok: false,
          error: "Approved audience count changed. Reload audience review and confirm again.",
          code: "STALE_APPROVAL_COUNT",
          status: 409,
        };
      }
    }

    if (campaign.status === "completed" || campaign.status === "sent" || campaign.status === "archived") {
      return {
        ok: false,
        error: `Campaign is already '${campaign.status}' and cannot dispatch further batches.`,
        code: "CAMPAIGN_DONE",
        status: 409,
      };
    }

    // Reserve operation row FIRST (unique index prevents double-click race)
    const opRes = await params.store.createOperationReservation({
      campaignId: params.campaignId,
      operationId: params.operationId,
      mode: params.mode,
      requestedBy: normalizeEmail(params.actorEmail),
      batchLimit: params.batchLimit || config.maxBatchSize,
      reservedCount: 0,
      reservationDateKey: dateKey,
      reservationMonthKey: monthKey,
      status: "reserved",
      result: null,
      expiresAt: new Date(now.getTime() + NEWSLETTER_LOCK_TTL_MS),
    });

    if (!opRes.created) {
      return {
        ok: true,
        status: 200,
        data: {
          idempotentReplay: true,
          ...(opRes.existing?.result || { status: opRes.existing?.status || "running" }),
        },
      };
    }

    // Check quota BEFORE touching provider (FAIL CLOSED!)
    const quota = await params.store.getQuotaSummary(now);
    if (!quota.available) {
      const pauseReason = `Paused: ${quota.unavailableReason || "Email provider usage could not be verified."}`;
      await params.store.updateCampaign(params.campaignId, {
        status: "paused",
        pauseReason,
      });
      const result = {
        paused: true,
        pauseReason,
        sentThisRun: 0,
        skippedThisRun: 0,
        unknownThisRun: 0,
        quota,
      };
      await params.store.updateOperation(params.campaignId, params.operationId, {
        status: "paused",
        result,
        reservedCount: 0,
        expiresAt: null,
      });
      return { ok: false, error: pauseReason, code: "QUOTA_UNAVAILABLE", status: 503, details: result };
    }

    const adminEmails = await params.store.getAdminEmails();
    const alreadySentSet = new Set(
      (campaign.sentRecipients || []).map((e) => normalizeEmail(e)),
    );

    // Individual mode enforces identical consent, suppression, approval & duplicate checks
    if (params.mode === "individual") {
      if (!params.subscriberId) {
        await params.store.updateOperation(params.campaignId, params.operationId, {
          status: "failed",
          reservedCount: 0,
          expiresAt: null,
        });
        return { ok: false, error: "subscriberId is required.", code: "INVALID_REQUEST", status: 400 };
      }

      if (quota.safeCapacity < 1) {
        const pauseReason = `Paused: Safe remaining capacity is 0 (resets ${quota.resetTime}).`;
        await params.store.updateOperation(params.campaignId, params.operationId, {
          status: "paused",
          result: { paused: true, pauseReason, quota },
          reservedCount: 0,
          expiresAt: null,
        });
        return { ok: false, error: pauseReason, code: "QUOTA_EXHAUSTED", status: 429, details: { quota } };
      }

      const [sub] = await params.store.getSubscribersByIds([params.subscriberId]);
      const eligibility = evaluateSubscriberEligibility(sub, adminEmails, {
        audienceMode: campaign.audienceMode,
        targetTopics: campaign.targetTopics,
        alreadySentEmails: alreadySentSet,
      });
      if (!sub || !eligibility.eligible) {
        const reason = !sub
          ? "not_found"
          : !eligibility.eligible
            ? eligibility.reason
            : "ineligible";
        await params.store.updateOperation(params.campaignId, params.operationId, {
          status: "failed",
          result: { rejectedReason: reason },
          reservedCount: 0,
          expiresAt: null,
        });
        return {
          ok: false,
          error: `Recipient is not eligible (${reason}).`,
          code: "RECIPIENT_INELIGIBLE",
          status: 400,
          details: { reason },
        };
      }

      const existingDeliveries = await params.store.listDeliveries(params.campaignId);
      const duplicate = existingDeliveries.find(
        (d) =>
          (d.subscriberId === sub._id || d.emailNormalized === eligibility.emailNormalized) &&
          ["accepted", "delivered", "submitted", "unknown", "bounced", "complained"].includes(d.status),
      );
      if (duplicate) {
        await params.store.updateOperation(params.campaignId, params.operationId, {
          status: "failed",
          result: { rejectedReason: "already_sent" },
          reservedCount: 0,
          expiresAt: null,
        });
        return {
          ok: false,
          error: "Recipient already has a delivery record for this campaign.",
          code: "DUPLICATE_RECIPIENT",
          status: 409,
        };
      }

      await params.store.ensureDeliveryRows(params.campaignId, [
        { subscriberId: sub._id, emailNormalized: eligibility.emailNormalized, batchIndex: 0 },
      ]);
      const refreshed = await params.store.listDeliveries(params.campaignId);
      const row = refreshed.find((d) => d.subscriberId === sub._id);
      if (!row) {
        throw new Error("Failed to create delivery ledger record.");
      }

      await params.store.updateOperation(params.campaignId, params.operationId, {
        status: "running",
        reservedCount: 1,
      });

      const attemptId = crypto.randomUUID();
      const idempotencyKey = buildDeterministicIdempotencyKey(params.campaignId, `${row.subscriberId}:rev${campaign.revision}`);
      await params.store.updateDelivery(
        row._id,
        {
          status: "submitted",
          operationId: params.operationId,
          attemptId,
          idempotencyKey,
          claimOwner: lockOwner,
          claimExpiresAt: new Date(now.getTime() + NEWSLETTER_LOCK_TTL_MS),
          submittedAt: now,
        },
        true,
      );

      const userNames = await params.store.getUserNamesByEmails([eligibility.emailNormalized]);
      const recipientToken = signRecipientToken(sub._id, Number(sub.tokenVersion || 1));
      const rendered = renderNewsletterEmail({
        subject: campaign.subject,
        preheader: campaign.preheader,
        contentHtml: campaign.content,
        plainText: campaign.plainText,
        bannerUrl: campaign.bannerUrl,
        bannerAlt: campaign.bannerAlt,
        recipientName: userNames.get(eligibility.emailNormalized) || "",
        recipientToken,
        isTest: false,
      });

      let sendRes: { id?: string; error?: string };
      try {
        sendRes = await params.transport.sendSingle(
          {
            from: params.fromAddress || SENDER_NEWSLETTER,
            to: eligibility.emailNormalized,
            subject: rendered.subject,
            html: rendered.html,
            text: rendered.text,
            headers: rendered.headers,
          },
          { idempotencyKey },
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Network/timeout error";
        await params.store.updateDelivery(row._id, {
          status: "unknown",
          lastError: msg,
          claimOwner: "",
          claimExpiresAt: null,
        });
        await params.store.updateCampaign(params.campaignId, {
          status: "paused",
          pauseReason: `Delivery outcome unknown after timeout/error (${msg}). Reconcile before retrying.`,
        });
        const result = { unknown: true, error: msg };
        await params.store.updateOperation(params.campaignId, params.operationId, {
          status: "paused",
          result,
          reservedCount: 0,
          expiresAt: null,
        });
        return { ok: false, error: msg, code: "OUTCOME_UNKNOWN", status: 502, details: result };
      }

      if (sendRes.error || !sendRes.id) {
        const msg = sendRes.error || "Missing provider message ID.";
        const retryable = isRetryableProviderError(msg);
        await params.store.updateDelivery(row._id, {
          status: sendRes.id ? "accepted" : retryable ? "failed" : "unknown",
          lastError: msg,
          failedAt: retryable ? now : null,
          claimOwner: "",
          claimExpiresAt: null,
        });
        const result = { sentThisRun: 0, error: msg };
        await params.store.updateOperation(params.campaignId, params.operationId, {
          status: "failed",
          result,
          reservedCount: 0,
          expiresAt: null,
        });
        return { ok: false, error: msg, code: "PROVIDER_ERROR", status: 502, details: result };
      }

      await params.store.updateDelivery(row._id, {
        status: "accepted",
        providerMessageId: sendRes.id,
        acceptedAt: now,
        lastError: "",
        claimOwner: "",
        claimExpiresAt: null,
      });
      await params.store.updateCampaign(
        params.campaignId,
        { sentAt: now, lastOperationId: params.operationId },
        [eligibility.emailNormalized],
      );
      const result = {
        mode: "individual",
        sentThisRun: 1,
        providerMessageId: sendRes.id,
        recipientId: sub._id,
      };
      await params.store.updateOperation(params.campaignId, params.operationId, {
        status: "completed",
        result,
        reservedCount: 0,
        expiresAt: null,
      });
      return { ok: true, status: 200, data: result };
    }

    // BROADCAST / RESUME: Initialize frozen delivery rows ONCE from frozenRecipientIds
    let deliveries = await params.store.listDeliveries(params.campaignId);
    if (deliveries.length === 0) {
      const frozenSubs = await params.store.getSubscribersByIds(campaign.frozenRecipientIds);
      const seenEmails = new Set<string>();
      const rowsToSeed: Array<{ subscriberId: string; emailNormalized: string; batchIndex: number }> = [];
      // Deterministic ordering by subscriberId
      const sortedSubs = [...frozenSubs].sort((a, b) => a._id.localeCompare(b._id));
      for (let i = 0; i < sortedSubs.length; i++) {
        const sub = sortedSubs[i];
        const emailNorm = normalizeEmail(sub.email);
        if (!emailNorm || seenEmails.has(emailNorm)) continue;
        seenEmails.add(emailNorm);
        rowsToSeed.push({
          subscriberId: sub._id,
          emailNormalized: emailNorm,
          batchIndex: Math.floor(rowsToSeed.length / config.maxBatchSize),
        });
      }
      if (rowsToSeed.length > 0) {
        await params.store.ensureDeliveryRows(params.campaignId, rowsToSeed);
      }
      deliveries = await params.store.listDeliveries(params.campaignId);
    }

    // Never blind-retry rows in `unknown` or `submitted` state!
    const hasAmbiguousInFlight = deliveries.some(
      (d) => d.status === "unknown" || d.status === "submitted",
    );
    const pendingRows = deliveries
      .filter((d) => d.status === "pending" || d.status === "failed")
      .sort((a, b) => a.batchIndex - b.batchIndex || a.subscriberId.localeCompare(b.subscriberId));

    if (pendingRows.length === 0) {
      const summary = computeDeliverySummaryFromStatuses(deliveries);
      const nextStatus = hasAmbiguousInFlight ? "paused" : "completed";
      const pauseReason = hasAmbiguousInFlight
        ? "Some deliveries have an unknown provider status and require reconciliation before completing."
        : "";
      await params.store.updateCampaign(params.campaignId, {
        status: nextStatus,
        pauseReason,
        deliverySummary: summary,
        recipientCount: summary.accepted + summary.delivered + summary.bounced + summary.complained,
      });
      const result = {
        status: nextStatus,
        sentThisRun: 0,
        skippedThisRun: 0,
        unknownThisRun: 0,
        summary,
        pauseReason,
        remainingCount: summary.remaining,
      };
      await params.store.updateOperation(params.campaignId, params.operationId, {
        status: nextStatus === "paused" ? "paused" : "completed",
        result,
        reservedCount: 0,
        expiresAt: null,
      });
      return { ok: true, status: 200, data: result };
    }

    // Safe batch capacity derived on server (never allows "all" to exceed capacity!)
    const requestedCap = Math.min(
      params.batchLimit || config.maxBatchSize,
      config.maxBatchSize,
    );
    const allowedToSend = Math.min(requestedCap, quota.safeCapacity);

    if (allowedToSend <= 0) {
      const summary = computeDeliverySummaryFromStatuses(deliveries);
      const pauseReason = `Paused: Safe capacity exhausted (daily remaining: ${quota.remainingDaily}, transactional reserve: ${quota.transactionalReserve}, resets ${quota.resetTime}).`;
      await params.store.updateCampaign(params.campaignId, {
        status: "paused",
        pauseReason,
        deliverySummary: summary,
      });
      const result = {
        paused: true,
        pauseReason,
        sentThisRun: 0,
        skippedThisRun: 0,
        unknownThisRun: 0,
        remainingCount: summary.remaining,
        summary,
        quota,
      };
      await params.store.updateOperation(params.campaignId, params.operationId, {
        status: "paused",
        result,
        reservedCount: 0,
        expiresAt: null,
      });
      return { ok: true, status: 200, data: result };
    }

    // Re-check live eligibility immediately before dispatch (skip newly opted-out / suppressed / changed / admin / already sent)
    const allSubIds = pendingRows.map((d) => d.subscriberId);
    const liveSubs = await params.store.getSubscribersByIds(allSubIds);
    const liveSubMap = new Map(liveSubs.map((s) => [s._id, s]));

    const eligibleTargets: Array<{
      delivery: DeliveryRecord;
      subscriber: SubscriberLike & { _id: string; name?: string; tokenVersion?: number };
      emailNormalized: string;
    }> = [];
    let skippedThisRun = 0;

    for (const row of pendingRows) {
      if (eligibleTargets.length >= allowedToSend) break;
      const liveSub = liveSubMap.get(row.subscriberId);
      if (!liveSub) {
        await params.store.updateDelivery(row._id, {
          status: "skipped",
          skipReason: "subscriber_deleted",
          skippedAt: now,
          claimOwner: "",
          claimExpiresAt: null,
        });
        skippedThisRun += 1;
        continue;
      }

      const liveEmail = normalizeEmail(liveSub.email);
      if (liveEmail !== row.emailNormalized) {
        await params.store.updateDelivery(row._id, {
          status: "skipped",
          skipReason: "email_changed",
          skippedAt: now,
          claimOwner: "",
          claimExpiresAt: null,
        });
        skippedThisRun += 1;
        continue;
      }

      const elig = evaluateSubscriberEligibility(liveSub, adminEmails, {
        audienceMode: campaign.audienceMode,
        targetTopics: campaign.targetTopics,
        alreadySentEmails: alreadySentSet,
      });

      if (!elig.eligible) {
        await params.store.updateDelivery(row._id, {
          status: "skipped",
          skipReason: elig.reason,
          skippedAt: now,
          claimOwner: "",
          claimExpiresAt: null,
        });
        skippedThisRun += 1;
        continue;
      }

      eligibleTargets.push({
        delivery: row,
        subscriber: liveSub,
        emailNormalized: elig.emailNormalized,
      });
    }

    if (eligibleTargets.length === 0) {
      const updatedDeliveries = await params.store.listDeliveries(params.campaignId);
      const summary = computeDeliverySummaryFromStatuses(updatedDeliveries);
      const nextStatus =
        summary.remaining === 0 && summary.unknown === 0 ? "completed" : "paused";
      await params.store.updateCampaign(params.campaignId, {
        status: nextStatus,
        pauseReason: nextStatus === "paused" ? "Remaining items require review." : "",
        deliverySummary: summary,
        recipientCount: summary.accepted + summary.delivered + summary.bounced + summary.complained,
      });
      const result = {
        status: nextStatus,
        sentThisRun: 0,
        skippedThisRun,
        unknownThisRun: 0,
        remainingCount: summary.remaining,
        summary,
      };
      await params.store.updateOperation(params.campaignId, params.operationId, {
        status: "completed",
        result,
        reservedCount: 0,
        expiresAt: null,
      });
      return { ok: true, status: 200, data: result };
    }

    // Reserve exact count atomically before calling provider
    await params.store.updateOperation(params.campaignId, params.operationId, {
      status: "running",
      reservedCount: eligibleTargets.length,
    });
    await params.store.updateCampaign(params.campaignId, {
      status: "sending",
      pauseReason: "",
      lastOperationId: params.operationId,
    });

    const attemptId = crypto.randomUUID();
    const idempotencyKey = buildDeterministicIdempotencyKey(
      params.campaignId,
      eligibleTargets
        .map((t) => `${t.delivery.subscriberId}:rev${campaign.revision}`)
        .join("|"),
    );

    // Pre-persist EVERY target as `submitted` BEFORE provider call (crash-safe!)
    for (const t of eligibleTargets) {
      await params.store.updateDelivery(
        t.delivery._id,
        {
          status: "submitted",
          operationId: params.operationId,
          attemptId,
          idempotencyKey,
          claimOwner: lockOwner,
          claimExpiresAt: new Date(now.getTime() + NEWSLETTER_LOCK_TTL_MS),
          submittedAt: now,
          lastError: "",
        },
        true,
      );
    }

    const userNames = await params.store.getUserNamesByEmails(
      eligibleTargets.map((t) => t.emailNormalized),
    );

    const messages: MailMessage[] = eligibleTargets.map((t) => {
      const token = signRecipientToken(
        t.subscriber._id,
        Number(t.subscriber.tokenVersion || 1),
      );
      const rendered = renderNewsletterEmail({
        subject: campaign.subject,
        preheader: campaign.preheader,
        contentHtml: campaign.content,
        plainText: campaign.plainText,
        bannerUrl: campaign.bannerUrl,
        bannerAlt: campaign.bannerAlt,
        recipientName: userNames.get(t.emailNormalized) || t.subscriber.name || "",
        recipientToken: token,
        isTest: false,
      });
      return {
        from: params.fromAddress || SENDER_NEWSLETTER,
        to: t.emailNormalized,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        headers: rendered.headers,
      };
    });

    let sentThisRun = 0;
    let unknownThisRun = 0;
    let failedThisRun = 0;
    let pauseReason = "";
    const acceptedEmails: string[] = [];

    try {
      const batchRes = await params.transport.sendBatch(messages, { idempotencyKey });
      for (let i = 0; i < eligibleTargets.length; i++) {
        const target = eligibleTargets[i];
        const outcome = batchRes.results[i];
        if (outcome?.id) {
          await params.store.updateDelivery(target.delivery._id, {
            status: "accepted",
            providerMessageId: outcome.id,
            acceptedAt: now,
            lastError: "",
            claimOwner: "",
            claimExpiresAt: null,
          });
          acceptedEmails.push(target.emailNormalized);
          sentThisRun += 1;
        } else {
          const errMsg = outcome?.error || batchRes.partialError || "Missing provider message ID.";
          const retryable = Boolean(outcome?.error) && isRetryableProviderError(errMsg);
          await params.store.updateDelivery(target.delivery._id, {
            status: retryable ? "failed" : "unknown",
            lastError: errMsg,
            failedAt: retryable ? now : null,
            claimOwner: "",
            claimExpiresAt: null,
          });
          if (retryable) failedThisRun += 1;
          else unknownThisRun += 1;
        }
      }

      if (unknownThisRun > 0) {
        pauseReason = `Paused: ${unknownThisRun} delivery result(s) are unknown (partial or missing provider ID). Reconcile before retrying those recipients.`;
      } else if (failedThisRun > 0) {
        pauseReason = `Paused: ${failedThisRun} recipient(s) encountered a retryable provider error.`;
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "Provider timeout or network failure.";
      // Crash/timeout after submission MUST leave affected records `unknown` (never blind retry!)
      for (const target of eligibleTargets) {
        await params.store.updateDelivery(target.delivery._id, {
          status: "unknown",
          lastError: errMsg,
          claimOwner: "",
          claimExpiresAt: null,
        });
        unknownThisRun += 1;
      }
      pauseReason = `Paused: Provider call timed out or failed (${errMsg}). Affected records are marked 'unknown' to prevent duplicates.`;
    }

    const finalDeliveries = await params.store.listDeliveries(params.campaignId);
    const summary = computeDeliverySummaryFromStatuses(finalDeliveries);

    let nextStatus = "partially_sent";
    if (unknownThisRun > 0 || failedThisRun > 0) {
      nextStatus = "paused";
    } else if (summary.remaining === 0 && summary.unknown === 0 && summary.failed === 0) {
      nextStatus = "completed";
    } else if (summary.remaining > 0 && quota.safeCapacity - sentThisRun <= 0) {
      nextStatus = "paused";
      pauseReason = `Paused after sending ${sentThisRun}. Safe capacity reached; resume after ${quota.resetTime}.`;
    }

    await params.store.updateCampaign(
      params.campaignId,
      {
        status: nextStatus,
        pauseReason,
        deliverySummary: summary,
        recipientCount:
          summary.accepted + summary.delivered + summary.bounced + summary.complained,
        ...(sentThisRun > 0 ? { sentAt: now } : {}),
      },
      acceptedEmails,
    );

    const result = {
      mode: params.mode,
      status: nextStatus,
      sentThisRun,
      skippedThisRun,
      failedThisRun,
      unknownThisRun,
      remainingCount: summary.remaining,
      pauseReason,
      summary,
      quota,
    };

    await params.store.updateOperation(params.campaignId, params.operationId, {
      status: nextStatus === "paused" ? "paused" : "completed",
      result,
      reservedCount: 0,
      expiresAt: null,
    });

    return { ok: true, status: 200, data: result };
  } finally {
    await params.store.releaseCampaignLock(params.campaignId, lockOwner);
  }
}

/**
 * Real Mongoose-backed DispatchStore adapter.
 */
export function createMongooseDispatchStore(quotaFetcher?: QuotaFetcher): DispatchStore {
  return {
    async getCampaign(id) {
      const doc = await Newsletter.findById(id).lean();
      if (!doc) return null;
      const d = doc as Record<string, unknown>;
      return {
        _id: String(d._id),
        subject: String(d.subject || ""),
        preheader: String(d.preheader || ""),
        content: String(d.content || ""),
        plainText: String(d.plainText || ""),
        bannerUrl: String(d.bannerUrl || ""),
        bannerAlt: String(d.bannerAlt || ""),
        status: String(d.status || "draft"),
        revision: Number(d.revision || 1),
        audienceMode: d.audienceMode === "topic_segment" ? "topic_segment" : "all_confirmed",
        targetTopics: Array.isArray(d.targetTopics) ? (d.targetTopics as string[]) : [],
        frozenRecipientIds: Array.isArray(d.frozenRecipientIds)
          ? (d.frozenRecipientIds as Array<{ toString(): string }>).map((x) => x.toString())
          : [],
        approvedAt: (d.approvedAt as Date | null) || null,
        approvedBy: String(d.approvedBy || ""),
        approvedRevision: d.approvedRevision != null ? Number(d.approvedRevision) : null,
        approvedEligibleCount: Number(d.approvedEligibleCount || 0),
        approvalNonce: String(d.approvalNonce || ""),
        pauseReason: String(d.pauseReason || ""),
        sendingLockedAt: (d.sendingLockedAt as Date | null) || null,
        sendingLockOwner: String(d.sendingLockOwner || ""),
        sentRecipients: Array.isArray(d.sentRecipients) ? (d.sentRecipients as string[]) : [],
      };
    },

    async getAdminEmails() {
      return getAdminEmailSet();
    },

    async getSubscribersByIds(ids) {
      const validIds = ids
        .filter((sid) => mongoose.Types.ObjectId.isValid(sid))
        .map((sid) => new mongoose.Types.ObjectId(sid));
      if (validIds.length === 0) return [];
      const docs = await Subscriber.find(
        { _id: { $in: validIds } },
        "email active status consentStatus suppressionReason bounceType topics tokenVersion",
      ).lean();
      return docs.map((s) => {
        const x = s as Record<string, unknown>;
        return {
          _id: String(x._id),
          email: String(x.email || ""),
          active: Boolean(x.active),
          status: String(x.status || "pending"),
          consentStatus: String(x.consentStatus || "none"),
          suppressionReason: String(x.suppressionReason || ""),
          bounceType: String(x.bounceType || ""),
          topics: Array.isArray(x.topics) ? (x.topics as string[]) : [],
          tokenVersion: Number(x.tokenVersion || 1),
        };
      });
    },

    async getUserNamesByEmails(emails) {
      const map = new Map<string, string>();
      if (emails.length === 0) return map;
      const users = await User.find(
        { email: { $in: emails.map((e) => normalizeEmail(e)) } },
        "email name",
      ).lean();
      for (const u of users) {
        const x = u as { email?: string; name?: string };
        const key = normalizeEmail(x.email);
        if (key && x.name) map.set(key, String(x.name));
      }
      return map;
    },

    async getExistingOperation(campaignId, operationId) {
      const doc = await NewsletterOperation.findOne({
        campaignId: new mongoose.Types.ObjectId(campaignId),
        operationId,
      }).lean();
      if (!doc) return null;
      const x = doc as Record<string, unknown>;
      return {
        campaignId: String(x.campaignId),
        operationId: String(x.operationId),
        mode: x.mode as OperationRecord["mode"],
        requestedBy: String(x.requestedBy || ""),
        batchLimit: Number(x.batchLimit || 0),
        reservedCount: Number(x.reservedCount || 0),
        reservationDateKey: String(x.reservationDateKey || ""),
        reservationMonthKey: String(x.reservationMonthKey || ""),
        status: x.status as OperationRecord["status"],
        result: (x.result as Record<string, unknown> | null) || null,
        expiresAt: (x.expiresAt as Date | null) || null,
      };
    },

    async createOperationReservation(op) {
      try {
        await NewsletterOperation.create({
          ...op,
          campaignId: new mongoose.Types.ObjectId(op.campaignId),
        });
        return { created: true };
      } catch (err) {
        const code = (err as { code?: number })?.code;
        if (code === 11000) {
          const existing = await this.getExistingOperation(op.campaignId, op.operationId);
          return { created: false, existing };
        }
        throw err;
      }
    },

    async updateOperation(campaignId, operationId, patch) {
      await NewsletterOperation.updateOne(
        { campaignId: new mongoose.Types.ObjectId(campaignId), operationId },
        { $set: patch },
      );
    },

    async acquireCampaignLock(campaignId, owner, now, ttlMs) {
      const staleBefore = new Date(now.getTime() - ttlMs);
      const locked = await Newsletter.collection.findOneAndUpdate(
        {
          _id: new mongoose.Types.ObjectId(campaignId),
          $or: [
            { sendingLockedAt: { $exists: false } },
            { sendingLockedAt: null },
            { sendingLockedAt: { $lt: staleBefore } },
          ],
        },
        { $set: { sendingLockedAt: now, sendingLockOwner: owner } },
        { returnDocument: "after" },
      );
      return Boolean(locked);
    },

    async releaseCampaignLock(campaignId, owner) {
      await Newsletter.collection
        .updateOne(
          { _id: new mongoose.Types.ObjectId(campaignId), sendingLockOwner: owner },
          { $set: { sendingLockedAt: null, sendingLockOwner: "" } },
        )
        .catch(() => {});
    },

    async updateCampaign(campaignId, patch, addSentEmails) {
      const update: Record<string, unknown> = { $set: patch };
      if (addSentEmails && addSentEmails.length > 0) {
        update.$addToSet = { sentRecipients: { $each: addSentEmails } };
      }
      await Newsletter.findByIdAndUpdate(campaignId, update);
    },

    async ensureDeliveryRows(campaignId, rows) {
      const objId = new mongoose.Types.ObjectId(campaignId);
      const ops = rows.map((r) => ({
        updateOne: {
          filter: {
            campaignId: objId,
            subscriberId: new mongoose.Types.ObjectId(r.subscriberId),
          },
          update: {
            $setOnInsert: {
              campaignId: objId,
              subscriberId: new mongoose.Types.ObjectId(r.subscriberId),
              emailNormalized: r.emailNormalized,
              batchIndex: r.batchIndex,
              status: "pending",
              attemptCount: 0,
            },
          },
          upsert: true,
        },
      }));
      if (ops.length > 0) {
        await NewsletterDelivery.bulkWrite(ops, { ordered: false }).catch((err) => {
          // Ignore duplicate key races on concurrent initialization
          if ((err as { code?: number })?.code !== 11000) throw err;
        });
      }
    },

    async listDeliveries(campaignId) {
      const docs = await NewsletterDelivery.find({
        campaignId: new mongoose.Types.ObjectId(campaignId),
      }).lean();
      return docs.map((doc) => {
        const x = doc as Record<string, unknown>;
        return {
          _id: String(x._id),
          campaignId: String(x.campaignId),
          subscriberId: String(x.subscriberId),
          emailNormalized: String(x.emailNormalized || ""),
          batchIndex: Number(x.batchIndex || 0),
          operationId: String(x.operationId || ""),
          attemptId: String(x.attemptId || ""),
          attemptCount: Number(x.attemptCount || 0),
          idempotencyKey: String(x.idempotencyKey || ""),
          providerMessageId: String(x.providerMessageId || ""),
          status: String(x.status || "pending"),
          skipReason: String(x.skipReason || ""),
          lastError: String(x.lastError || ""),
          claimOwner: String(x.claimOwner || ""),
          claimExpiresAt: (x.claimExpiresAt as Date | null) || null,
          submittedAt: (x.submittedAt as Date | null) || null,
          acceptedAt: (x.acceptedAt as Date | null) || null,
          deliveredAt: (x.deliveredAt as Date | null) || null,
          bouncedAt: (x.bouncedAt as Date | null) || null,
          complainedAt: (x.complainedAt as Date | null) || null,
          failedAt: (x.failedAt as Date | null) || null,
          skippedAt: (x.skippedAt as Date | null) || null,
        };
      });
    },

    async updateDelivery(id, patch, incAttempt) {
      const update: Record<string, unknown> = { $set: patch };
      if (incAttempt) update.$inc = { attemptCount: 1 };
      await NewsletterDelivery.findByIdAndUpdate(id, update);
    },

    async getQuotaSummary(now) {
      return getNewsletterQuotaSummary({ quotaFetcher, now });
    },
  };
}

/**
 * Verified internal test email dispatch.
 * Counts against quota, NEVER modifies NewsletterDelivery, sentRecipients, or campaign status.
 * Unsubscribe links inside test emails are safe non-mutating links.
 */
export async function sendNewsletterTest(params: {
  campaignId: string;
  operationId: string;
  actorEmail: string;
  recipientEmails: string[];
  toAllAdmins: boolean;
  transport?: MailTransport | null;
  quotaFetcher?: QuotaFetcher;
  now?: Date;
}): Promise<ServiceOutcome<Record<string, unknown>>> {
  const now = params.now || new Date();
  const transport = params.transport ?? createResendMailTransport();
  if (!transport) {
    return {
      ok: false,
      error: "Resend email transport is not configured.",
      code: "TRANSPORT_MISSING",
      status: 500,
    };
  }

  const campaign = await Newsletter.findById(params.campaignId).lean();
  if (!campaign) {
    return { ok: false, error: "Newsletter not found.", code: "NOT_FOUND", status: 404 };
  }

  // Only verified internal ADMIN / SUPER_ADMIN accounts may receive test sends
  const internalUsers = await User.find(
    { roles: { $in: ["ADMIN", "SUPER_ADMIN", "admin", "super_admin"] } },
    "name email",
  ).lean();
  const verifiedMap = new Map<string, string>();
  for (const u of internalUsers) {
    const x = u as { email?: string; name?: string };
    const e = normalizeEmail(x.email);
    if (e) verifiedMap.set(e, String(x.name || "Admin"));
  }

  const targets = params.toAllAdmins
    ? Array.from(verifiedMap.keys())
    : params.recipientEmails.map((e) => normalizeEmail(e));

  if (targets.length === 0) {
    return {
      ok: false,
      error: "No verified internal admin recipients found.",
      code: "NO_INTERNAL_RECIPIENTS",
      status: 400,
    };
  }

  const unauthorized = targets.filter((e) => !verifiedMap.has(e));
  if (unauthorized.length > 0) {
    return {
      ok: false,
      error:
        "Test emails can only be sent to verified internal ADMIN/SUPER_ADMIN accounts.",
      code: "UNVERIFIED_TEST_RECIPIENT",
      status: 403,
    };
  }

  // Idempotency for double clicks
  const existingOp = await NewsletterOperation.findOne({
    campaignId: new mongoose.Types.ObjectId(params.campaignId),
    operationId: params.operationId,
  }).lean();
  if (existingOp) {
    const x = existingOp as { result?: Record<string, unknown> };
    return {
      ok: true,
      status: 200,
      data: { idempotentReplay: true, ...(x.result || {}) },
    };
  }

  // Quota check (tests count against daily/monthly quota, though not transactional reserve if remainingDaily > 0)
  const quota = await getNewsletterQuotaSummary({
    quotaFetcher: params.quotaFetcher,
    now,
  });
  if (!quota.available) {
    return {
      ok: false,
      error: `Cannot verify email quota before sending test: ${quota.unavailableReason}`,
      code: "QUOTA_UNAVAILABLE",
      status: 503,
    };
  }
  if (quota.remainingDaily < targets.length || quota.remainingMonthly < targets.length) {
    return {
      ok: false,
      error: `Insufficient email quota for ${targets.length} test message(s). Resets ${quota.resetTime}.`,
      code: "QUOTA_EXHAUSTED",
      status: 429,
    };
  }

  await NewsletterOperation.create({
    campaignId: new mongoose.Types.ObjectId(params.campaignId),
    operationId: params.operationId,
    mode: "test",
    requestedBy: normalizeEmail(params.actorEmail),
    batchLimit: targets.length,
    reservedCount: targets.length,
    reservationDateKey: getUtcDateKey(now),
    reservationMonthKey: getUtcMonthKey(now),
    status: "running",
    expiresAt: new Date(now.getTime() + 5 * 60 * 1000),
  });

  const c = campaign as Record<string, unknown>;
  const messages: MailMessage[] = targets.map((email) => {
    const rendered = renderNewsletterEmail({
      subject: String(c.subject || ""),
      preheader: String(c.preheader || ""),
      contentHtml: String(c.content || ""),
      plainText: String(c.plainText || ""),
      bannerUrl: String(c.bannerUrl || ""),
      bannerAlt: String(c.bannerAlt || ""),
      recipientName: verifiedMap.get(email) || "Admin",
      isTest: true,
    });
    return {
      from: SENDER_NEWSLETTER,
      to: email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
    };
  });

  try {
    const idempotencyKey = buildDeterministicIdempotencyKey(params.campaignId, `test:${params.operationId}`);
    const sendRes =
      messages.length === 1
        ? { results: [await transport.sendSingle(messages[0], { idempotencyKey })] }
        : await transport.sendBatch(messages, { idempotencyKey });

    const accepted = sendRes.results.filter((r) => Boolean(r.id)).length;
    const result = {
      isTest: true,
      acceptedCount: accepted,
      recipientCount: targets.length,
      recipients: targets,
      message:
        accepted === targets.length
          ? `Internal test sent to ${accepted} verified team member(s). Campaign progress was NOT changed.`
          : `Test partially accepted (${accepted}/${targets.length}).`,
    };

    await NewsletterOperation.updateOne(
      { campaignId: new mongoose.Types.ObjectId(params.campaignId), operationId: params.operationId },
      { $set: { status: accepted > 0 ? "completed" : "failed", result, reservedCount: 0, expiresAt: null } },
    );

    if (accepted === 0) {
      return {
        ok: false,
        error: sendRes.results[0]?.error || "Failed to send test email.",
        code: "PROVIDER_ERROR",
        status: 502,
      };
    }

    return { ok: true, status: 200, data: result };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Test send failed.";
    await NewsletterOperation.updateOne(
      { campaignId: new mongoose.Types.ObjectId(params.campaignId), operationId: params.operationId },
      { $set: { status: "failed", result: { error: msg }, reservedCount: 0, expiresAt: null } },
    );
    return { ok: false, error: msg, code: "PROVIDER_ERROR", status: 502 };
  }
}

export { resolveNextDeliveryStatus };
