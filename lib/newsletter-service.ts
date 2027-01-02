import crypto from "node:crypto";
import mongoose from "mongoose";
import { resend, SENDER_NEWSLETTER } from "@/lib/email";
import EmailWebhookEvent from "@/models/EmailWebhookEvent";
import Newsletter from "@/models/Newsletter";
import NewsletterDelivery from "@/models/NewsletterDelivery";
import NewsletterOperation from "@/models/NewsletterOperation";
import NewsletterQuotaBucket from "@/models/NewsletterQuotaBucket";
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
import { computeSendRequestFingerprint } from "./newsletter-security";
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

export interface FrozenRecipientEntry {
  subscriberId: string;
  emailNormalized: string;
}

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
          return item?.id
            ? { id: String(item.id) }
            : { error: "Missing message ID in batch response." };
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
    frozenRecipients: [],
    approvalSnapshotComplete: false,
    dispatchStartedAt: null,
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

/**
 * Reads active shared quota reservations and known provider sent floors
 * from NewsletterQuotaBucket for the current UTC day and month.
 */
export async function getActiveReservations(now: Date = new Date()): Promise<{
  reservedToday: number;
  reservedThisMonth: number;
  knownSentTodayFloor: number;
  knownSentMonthFloor: number;
}> {
  const dayKey = `day:${getUtcDateKey(now)}`;
  const monthKey = `month:${getUtcMonthKey(now)}`;
  const [dayDoc, monthDoc] = await Promise.all([
    NewsletterQuotaBucket.findOne({ key: dayKey }).select("reservedCount knownSentFloor").lean(),
    NewsletterQuotaBucket.findOne({ key: monthKey }).select("reservedCount knownSentFloor").lean(),
  ]);

  return {
    reservedToday: Math.max(0, Number((dayDoc as { reservedCount?: number } | null)?.reservedCount || 0)),
    reservedThisMonth: Math.max(0, Number((monthDoc as { reservedCount?: number } | null)?.reservedCount || 0)),
    knownSentTodayFloor: Math.max(0, Number((dayDoc as { knownSentFloor?: number } | null)?.knownSentFloor || 0)),
    knownSentMonthFloor: Math.max(0, Number((monthDoc as { knownSentFloor?: number } | null)?.knownSentFloor || 0)),
  };
}

/**
 * Atomically reserves `count` slots across BOTH daily and monthly shared quota buckets.
 * Fails cleanly without overbooking even when multiple campaigns or tests race concurrently.
 */
export async function reserveSharedQuotaAtomically(params: {
  count: number;
  dailyLimit: number;
  monthlyLimit: number;
  transactionalReserve: number;
  sentToday: number;
  receivedToday: number;
  sentThisMonth: number;
  enforceTransactionalReserve: boolean;
  now: Date;
}): Promise<{ ok: true; dayKey: string; monthKey: string; count: number } | { ok: false; reason: string }> {
  const { count } = params;
  if (count <= 0) return { ok: false, reason: "Invalid reservation count." };

  const dayKey = `day:${getUtcDateKey(params.now)}`;
  const monthKey = `month:${getUtcMonthKey(params.now)}`;

  const maxDailyReservations =
    params.dailyLimit -
    params.sentToday -
    params.receivedToday -
    (params.enforceTransactionalReserve ? params.transactionalReserve : 0);
  const maxMonthlyReservations = params.monthlyLimit - params.sentThisMonth;

  if (maxDailyReservations < count || maxMonthlyReservations < count) {
    return { ok: false, reason: "Insufficient safe shared quota capacity." };
  }

  // Ensure bucket docs exist safely before conditional $inc
  await Promise.all([
    NewsletterQuotaBucket.updateOne(
      { key: dayKey },
      { $setOnInsert: { key: dayKey, reservedCount: 0 } },
      { upsert: true },
    ).catch((err) => {
      if ((err as { code?: number })?.code !== 11000) throw err;
    }),
    NewsletterQuotaBucket.updateOne(
      { key: monthKey },
      { $setOnInsert: { key: monthKey, reservedCount: 0 } },
      { upsert: true },
    ).catch((err) => {
      if ((err as { code?: number })?.code !== 11000) throw err;
    }),
  ]);

  const dayRes = await NewsletterQuotaBucket.findOneAndUpdate(
    {
      key: dayKey,
      reservedCount: { $lte: maxDailyReservations - count },
    },
    { $inc: { reservedCount: count }, $set: { updatedAt: params.now } },
    { returnDocument: "after" },
  ).lean();

  if (!dayRes) {
    return { ok: false, reason: "Daily shared quota reservation capacity exhausted." };
  }

  const monthRes = await NewsletterQuotaBucket.findOneAndUpdate(
    {
      key: monthKey,
      reservedCount: { $lte: maxMonthlyReservations - count },
    },
    { $inc: { reservedCount: count }, $set: { updatedAt: params.now } },
    { returnDocument: "after" },
  ).lean();

  if (!monthRes) {
    // Roll back daily slot immediately if monthly reservation failed
    await NewsletterQuotaBucket.updateOne(
      { key: dayKey, reservedCount: { $gte: count } },
      { $inc: { reservedCount: -count } },
    );
    return { ok: false, reason: "Monthly shared quota reservation capacity exhausted." };
  }

  return { ok: true, dayKey, monthKey, count };
}

export async function releaseSharedQuota(
  dayKey: string,
  monthKey: string,
  count: number,
): Promise<void> {
  if (count <= 0) return;
  await Promise.all([
    NewsletterQuotaBucket.updateOne(
      { key: dayKey, reservedCount: { $gte: count } },
      { $inc: { reservedCount: -count } },
    ).catch(() => {}),
    NewsletterQuotaBucket.updateOne(
      { key: monthKey, reservedCount: { $gte: count } },
      { $inc: { reservedCount: -count } },
    ).catch(() => {}),
  ]);
}

/**
 * Releases quota for a specific operation AT MOST ONCE for proven-unused slots only.
 * Guards against double-release and never decrements another operation's balance.
 */
export async function releaseOperationQuotaOnce(params: {
  campaignId: string;
  operationId: string;
  dayKey: string;
  monthKey: string;
  count: number;
}): Promise<boolean> {
  if (params.count <= 0 || !params.dayKey || !params.monthKey) return false;
  const updated = await NewsletterOperation.findOneAndUpdate(
    {
      campaignId: new mongoose.Types.ObjectId(params.campaignId),
      operationId: params.operationId,
      reservationState: { $in: ["reserved", "none"] },
      $expr: {
        $gte: [
          { $subtract: ["$reservedCount", { $ifNull: ["$reservationReleasedCount", 0] }] },
          params.count,
        ],
      },
    },
    {
      $inc: { reservationReleasedCount: params.count },
      $set: { reservationState: "released" },
    },
    { returnDocument: "after" },
  ).lean();
  if (!updated) return false;
  await releaseSharedQuota(params.dayKey, params.monthKey, params.count);
  return true;
}

/**
 * Reconciles held accepted provider IDs against live provider usage IDs.
 * - Includes BOTH `accepted_held` AND mixed `unknown_held` operations (retaining all unknown holds!).
 * - Matches by EXACT provider message ID only (never aggregate counts!).
 * - Queries ONLY operations that still have unreconciled IDs or unapplied bucket settlements
 *   for the current period so already-matched mixed ops never starve later ops behind `.limit(100)`.
 * - Uses durable `bucketSettledDayCount`/`bucketSettledMonthCount` so a crash between recording
 *   reconciled IDs and decrementing NewsletterQuotaBucket is recovered automatically.
 * - Advances `knownSentFloor` via `$max` before releasing holds so an older empty report arriving
 *   after a newer complete report can NEVER inflate safe capacity.
 */
export async function reconcileAcceptedReservations(
  usage: {
    sentToday?: number;
    sentThisMonth?: number;
    sentTodayIds?: string[];
    sentThisMonthIds?: string[];
  },
  now: Date = new Date(),
): Promise<{ settledDayCount: number; settledMonthCount: number; legacyWarnings: number }> {
  const todayBucketKey = `day:${getUtcDateKey(now)}`;
  const monthBucketKey = `month:${getUtcMonthKey(now)}`;
  const todayIdSet = new Set((usage.sentTodayIds || []).filter(Boolean));
  const monthIdSet = new Set((usage.sentThisMonthIds || []).filter(Boolean));

  // Persist monotonic provider sent floors FIRST (before any hold decrement!)
  const observedToday = Math.max(0, Number(usage.sentToday ?? todayIdSet.size));
  const observedMonth = Math.max(0, Number(usage.sentThisMonth ?? monthIdSet.size));
  await Promise.all([
    NewsletterQuotaBucket.updateOne(
      { key: todayBucketKey },
      {
        $setOnInsert: { key: todayBucketKey, reservedCount: 0 },
        $max: { knownSentFloor: observedToday },
        $set: { updatedAt: now },
      },
      { upsert: true },
    ).catch((err) => {
      if ((err as { code?: number })?.code !== 11000) throw err;
    }),
    NewsletterQuotaBucket.updateOne(
      { key: monthBucketKey },
      {
        $setOnInsert: { key: monthBucketKey, reservedCount: 0 },
        $max: { knownSentFloor: observedMonth },
        $set: { updatedAt: now },
      },
      { upsert: true },
    ).catch((err) => {
      if ((err as { code?: number })?.code !== 11000) throw err;
    }),
  ]);

  // Select ONLY operations in current day/month with unreconciled IDs OR pending bucket decrements
  const ops = await NewsletterOperation.find({
    reservationState: { $in: ["accepted_held", "unknown_held"] },
    acceptedProviderIds: { $exists: true, $ne: [] },
    $or: [
      {
        reservationDayKey: todayBucketKey,
        $expr: {
          $or: [
            {
              $gt: [
                { $size: { $ifNull: ["$acceptedProviderIds", []] } },
                { $size: { $ifNull: ["$reconciledDayProviderIds", []] } },
              ],
            },
            {
              $gt: [
                { $size: { $ifNull: ["$reconciledDayProviderIds", []] } },
                { $size: { $ifNull: ["$bucketSettledDayIds", []] } },
              ],
            },
            {
              $gt: [
                { $size: { $ifNull: ["$reconciledDayProviderIds", []] } },
                { $ifNull: ["$bucketSettledDayCount", 0] },
              ],
            },
          ],
        },
      },
      {
        reservationMonthKey: monthBucketKey,
        $expr: {
          $or: [
            {
              $gt: [
                { $size: { $ifNull: ["$acceptedProviderIds", []] } },
                { $size: { $ifNull: ["$reconciledMonthProviderIds", []] } },
              ],
            },
            {
              $gt: [
                { $size: { $ifNull: ["$reconciledMonthProviderIds", []] } },
                { $size: { $ifNull: ["$bucketSettledMonthIds", []] } },
              ],
            },
            {
              $gt: [
                { $size: { $ifNull: ["$reconciledMonthProviderIds", []] } },
                { $ifNull: ["$bucketSettledMonthCount", 0] },
              ],
            },
          ],
        },
      },
    ],
  })
    .select(
      "_id reservedCount reservationReleasedCount reservationUnknownCount reservationState reservationDayKey reservationMonthKey acceptedProviderIds reconciledDayProviderIds reconciledMonthProviderIds bucketSettledDayIds bucketSettledMonthIds bucketSettledDayCount bucketSettledMonthCount",
    )
    .limit(100)
    .lean();

  let settledDayCount = 0;
  let settledMonthCount = 0;
  let legacyWarnings = 0;

  async function settlePeriodForOp(params: {
    opId: mongoose.Types.ObjectId;
    bucketKey: string;
    acceptedIds: string[];
    observedIdSet: Set<string>;
    alreadyReconciled: Set<string>;
    alreadySettled: Set<string>;
    numericSettled: number;
    reconciledField: "reconciledDayProviderIds" | "reconciledMonthProviderIds";
    settledIdsField: "bucketSettledDayIds" | "bucketSettledMonthIds";
    settledCountField: "bucketSettledDayCount" | "bucketSettledMonthCount";
  }): Promise<{ appliedHere: number; settledCount: number; ambiguous: boolean }> {
    const {
      opId,
      bucketKey,
      acceptedIds,
      observedIdSet,
      alreadyReconciled,
      alreadySettled,
      numericSettled,
      reconciledField,
      settledIdsField,
      settledCountField,
    } = params;

    let appliedHere = 0;
    const opIdStr = String(opId);

    // --- LEGACY UPGRADE COMPATIBILITY ---
    // Operations created before `bucketSettled*Ids` / `appliedSettlementIds` existed
    // have numeric settled counts + reconciled IDs, but empty per-ID settled arrays.
    // Run this BEFORE recording any newly observed IDs so concurrent readers cannot
    // race into falsely treating a newly observed ID as ambiguous.
    if (alreadySettled.size === 0 && numericSettled > 0) {
      const legacyIds = Array.from(alreadyReconciled).filter(Boolean);
      if (legacyIds.length === numericSettled) {
        // Every already-reconciled ID is demonstrably settled under the prior schema.
        // Atomically claim & backfill the per-ID settled arrays WITHOUT decrementing the bucket!
        const claimedBackfill = await NewsletterOperation.findOneAndUpdate(
          {
            _id: opId,
            [settledCountField]: numericSettled,
            $and: [
              {
                $or: [
                  { [settledIdsField]: { $exists: false } },
                  { [settledIdsField]: { $size: 0 } },
                ],
              },
              {
                $expr: {
                  $eq: [{ $size: { $ifNull: [`$${reconciledField}`, []] } }, numericSettled],
                },
              },
            ],
          },
          { $set: { [settledIdsField]: legacyIds } },
          { returnDocument: "after" },
        )
          .select(settledIdsField)
          .lean();

        const settleKeysToAdd = legacyIds.map((pid) => `${opIdStr}:${pid}`);
        if (claimedBackfill) {
          await NewsletterQuotaBucket.updateOne(
            { key: bucketKey },
            {
              $addToSet: { appliedSettlementIds: { $each: settleKeysToAdd } },
              $set: { updatedAt: now },
            },
          );
          for (const pid of legacyIds) alreadySettled.add(pid);
        } else {
          // Another concurrent reader may have already backfilled; re-read fresh settled state
          const recheck = await NewsletterOperation.findById(opId)
            .select(`${settledIdsField} ${settledCountField}`)
            .lean();
          const recheckArr = Array.isArray((recheck as Record<string, unknown> | null)?.[settledIdsField])
            ? ((recheck as Record<string, unknown>)[settledIdsField] as string[])
            : [];
          if (recheckArr.length > 0) {
            await NewsletterQuotaBucket.updateOne(
              { key: bucketKey },
              {
                $addToSet: {
                  appliedSettlementIds: { $each: recheckArr.map((pid) => `${opIdStr}:${pid}`) },
                },
                $set: { updatedAt: now },
              },
            );
            for (const pid of recheckArr) alreadySettled.add(pid);
          } else {
            // Truly ambiguous legacy state — preserve hold and warn!
            console.warn(
              `[newsletter-quota] Ambiguous legacy settlement on operation ${opIdStr} (${bucketKey}); preserving hold.`,
            );
            return { appliedHere: 0, settledCount: numericSettled, ambiguous: true };
          }
        }
      } else {
        // Ambiguous partial legacy count (e.g., reconciled IDs != numeric settled count).
        // NEVER guess which IDs were decremented — preserve hold and surface warning!
        console.warn(
          `[newsletter-quota] Ambiguous legacy settlement on operation ${opIdStr} (${bucketKey}: reconciled=${legacyIds.length}, settled=${numericSettled}); preserving hold.`,
        );
        return { appliedHere: 0, settledCount: numericSettled, ambiguous: true };
      }
    }

    const newlyMatched = new Set<string>();
    for (const pid of acceptedIds) {
      if (!pid) continue;
      const inAlready = alreadyReconciled.has(pid);
      const inObserved = observedIdSet.has(pid);
      if (!inAlready && !inObserved) continue;

      if (!inAlready && inObserved) {
        await NewsletterOperation.updateOne(
          { _id: opId, [reconciledField]: { $ne: pid } },
          { $addToSet: { [reconciledField]: pid, reconciledProviderIds: pid } },
        );
      }
      newlyMatched.add(pid);
    }

    // Apply bucket decrements per-ID with durable idempotency key on the bucket document.
    // Single-document atomicity on NewsletterQuotaBucket guarantees zero double-decrements
    // and zero lost decrements even under concurrent readers or crashes between updates.
    for (const pid of newlyMatched) {
      if (alreadySettled.has(pid)) continue;
      const settleKey = `${opIdStr}:${pid}`;

      const dec = await NewsletterQuotaBucket.updateOne(
        {
          key: bucketKey,
          reservedCount: { $gte: 1 },
          appliedSettlementIds: { $ne: settleKey },
        },
        {
          $inc: { reservedCount: -1 },
          $addToSet: { appliedSettlementIds: settleKey },
          $set: { updatedAt: now },
        },
      );

      let confirmedApplied = dec.modifiedCount > 0;
      if (confirmedApplied) {
        appliedHere += 1;
      } else {
        // Check if another concurrent reader or pre-crash run already applied this exact key
        const exists = await NewsletterQuotaBucket.exists({
          key: bucketKey,
          appliedSettlementIds: settleKey,
        });
        confirmedApplied = Boolean(exists);
      }

      if (confirmedApplied) {
        const updatedOp = await NewsletterOperation.findOneAndUpdate(
          { _id: opId },
          { $addToSet: { [settledIdsField]: pid } },
          { returnDocument: "after" },
        )
          .select(settledIdsField)
          .lean();
        const freshIds = Array.isArray((updatedOp as Record<string, unknown> | null)?.[settledIdsField])
          ? ((updatedOp as Record<string, unknown>)[settledIdsField] as string[])
          : [];
        if (freshIds.length > 0) {
          await NewsletterOperation.updateOne(
            { _id: opId },
            { $max: { [settledCountField]: freshIds.length } },
          );
        }
        alreadySettled.add(pid);
      }
    }

    const freshOp = await NewsletterOperation.findById(opId)
      .select(`${settledIdsField} ${settledCountField}`)
      .lean();
    const freshArr = Array.isArray((freshOp as Record<string, unknown> | null)?.[settledIdsField])
      ? ((freshOp as Record<string, unknown>)[settledIdsField] as string[])
      : [];
    const freshCount = Math.max(
      freshArr.length,
      Number((freshOp as Record<string, unknown> | null)?.[settledCountField] || 0),
    );
    return { appliedHere, settledCount: freshCount, ambiguous: false };
  }

  for (const raw of ops) {
    const op = raw as {
      _id: mongoose.Types.ObjectId;
      reservationState?: string;
      reservationUnknownCount?: number;
      reservationDayKey?: string;
      reservationMonthKey?: string;
      acceptedProviderIds?: string[];
      reconciledDayProviderIds?: string[];
      reconciledMonthProviderIds?: string[];
      bucketSettledDayIds?: string[];
      bucketSettledMonthIds?: string[];
      bucketSettledDayCount?: number;
      bucketSettledMonthCount?: number;
    };

    const acceptedIds = Array.isArray(op.acceptedProviderIds)
      ? Array.from(new Set(op.acceptedProviderIds.filter(Boolean)))
      : [];
    const alreadyDay = new Set(Array.isArray(op.reconciledDayProviderIds) ? op.reconciledDayProviderIds : []);
    const alreadyMonth = new Set(Array.isArray(op.reconciledMonthProviderIds) ? op.reconciledMonthProviderIds : []);
    const alreadySettledDay = new Set(Array.isArray(op.bucketSettledDayIds) ? op.bucketSettledDayIds : []);
    const alreadySettledMonth = new Set(Array.isArray(op.bucketSettledMonthIds) ? op.bucketSettledMonthIds : []);

    let freshSettledDay = Math.max(alreadySettledDay.size, Number(op.bucketSettledDayCount || 0));
    let freshSettledMonth = Math.max(alreadySettledMonth.size, Number(op.bucketSettledMonthCount || 0));
    let hadAmbiguous = false;

    // --- TODAY BUCKET ---
    if (op.reservationDayKey === todayBucketKey) {
      const res = await settlePeriodForOp({
        opId: op._id,
        bucketKey: todayBucketKey,
        acceptedIds,
        observedIdSet: todayIdSet,
        alreadyReconciled: alreadyDay,
        alreadySettled: alreadySettledDay,
        numericSettled: Math.max(0, Number(op.bucketSettledDayCount || 0)),
        reconciledField: "reconciledDayProviderIds",
        settledIdsField: "bucketSettledDayIds",
        settledCountField: "bucketSettledDayCount",
      });
      settledDayCount += res.appliedHere;
      freshSettledDay = res.settledCount;
      if (res.ambiguous) {
        hadAmbiguous = true;
        legacyWarnings += 1;
      }
    }

    // --- MONTH BUCKET ---
    if (op.reservationMonthKey === monthBucketKey) {
      const res = await settlePeriodForOp({
        opId: op._id,
        bucketKey: monthBucketKey,
        acceptedIds,
        observedIdSet: monthIdSet,
        alreadyReconciled: alreadyMonth,
        alreadySettled: alreadySettledMonth,
        numericSettled: Math.max(0, Number(op.bucketSettledMonthCount || 0)),
        reconciledField: "reconciledMonthProviderIds",
        settledIdsField: "bucketSettledMonthIds",
        settledCountField: "bucketSettledMonthCount",
      });
      settledMonthCount += res.appliedHere;
      freshSettledMonth = res.settledCount;
      if (res.ambiguous) {
        hadAmbiguous = true;
        legacyWarnings += 1;
      }
    }

    // Mark operation `released` ONLY when ALL accepted IDs are reconciled & settled
    // in the month bucket (AND day bucket if still in the same UTC day), zero unknown holds remain,
    // AND no ambiguous legacy settlement was detected!
    const unknownCount = Number(op.reservationUnknownCount || 0);
    const daySatisfied =
      op.reservationDayKey !== todayBucketKey || freshSettledDay >= acceptedIds.length;
    if (
      !hadAmbiguous &&
      op.reservationState === "accepted_held" &&
      acceptedIds.length > 0 &&
      freshSettledMonth >= acceptedIds.length &&
      daySatisfied &&
      unknownCount === 0
    ) {
      await NewsletterOperation.updateOne(
        { _id: op._id, reservationState: "accepted_held" },
        { $set: { reservationState: "released" } },
      );
    }
  }

  return { settledDayCount, settledMonthCount, legacyWarnings };
}

export async function getNewsletterQuotaSummary(params?: {
  quotaFetcher?: QuotaFetcher;
  now?: Date;
}): Promise<QuotaSummary> {
  const now = params?.now || new Date();
  const fetcher: QuotaFetcher =
    params?.quotaFetcher || ((ts) => fetchResendUsage(resend, ts));

  const usage = await fetcher(now);
  if (usage.ok) {
    // Reconcile exact provider-ID overlap & advance knownSentFloor BEFORE reading bucket balances
    await reconcileAcceptedReservations(usage, now);
  }
  const reservations = await getActiveReservations(now);

  // Never let an older/regressed provider report drop usage below the durable knownSentFloor!
  const flooredUsage = usage.ok
    ? {
        ...usage,
        sentToday: Math.max(usage.sentToday, reservations.knownSentTodayFloor),
        sentThisMonth: Math.max(usage.sentThisMonth, reservations.knownSentMonthFloor),
      }
    : usage;

  return computeQuotaSummary({
    usage: flooredUsage,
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

  // Freeze editing once dispatch has started (including individual mode!)
  if (!canEditCampaign(existing.status) || existing.dispatchStartedAt) {
    return {
      ok: false,
      error: `Campaign cannot be edited after dispatch has started ('${existing.status}'). Use 'Duplicate as new draft' to make corrections.`,
      code: "CAMPAIGN_LOCKED",
      status: 409,
    };
  }

  const hasCommittedDeliveries = await NewsletterDelivery.exists({
    campaignId: existing._id,
    status: { $ne: "pending" },
  });
  if (hasCommittedDeliveries) {
    return {
      ok: false,
      error: "Campaign already has delivery records and is locked. Use 'Duplicate as new draft'.",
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

  const staleLockBefore = new Date(Date.now() - NEWSLETTER_LOCK_TTL_MS);
  // Atomic optimistic concurrency update; blocks edits during live dispatch claim!
  const updated = await Newsletter.findOneAndUpdate(
    {
      _id: existing._id,
      revision: currentRevision,
      dispatchStartedAt: null,
      status: { $in: ["draft", "approved", "paused", "scheduled"] },
      $or: [
        { sendingLockedAt: null },
        { sendingLockedAt: { $exists: false } },
        { sendingLockedAt: { $lt: staleLockBefore } },
      ],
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
        frozenRecipients: [],
        approvalSnapshotComplete: false,
        pauseReason: "",
      },
      $inc: { revision: 1 },
    },
    { returnDocument: "after" },
  ).lean();

  if (!updated) {
    return {
      ok: false,
      error: "Draft changed concurrently or dispatch started. Reload and try again.",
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
  quotaFetcher?: QuotaFetcher;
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
  if (!canEditCampaign(existing.status) || existing.dispatchStartedAt) {
    return {
      ok: false,
      error: `Campaign cannot be re-approved after dispatch has started ('${existing.status}').`,
      code: "CAMPAIGN_LOCKED",
      status: 409,
    };
  }

  // Reject immediately if a live dispatch lock is currently held (before expensive audience/quota calls!)
  const staleCheckBefore = new Date(Date.now() - NEWSLETTER_LOCK_TTL_MS);
  if (
    existing.sendingLockedAt &&
    new Date(existing.sendingLockedAt).getTime() >= staleCheckBefore.getTime()
  ) {
    return {
      ok: false,
      error: "Campaign is currently locked by an active dispatch operation.",
      code: "LOCK_HELD",
      status: 409,
    };
  }

  const hasCommittedDeliveries = await NewsletterDelivery.exists({
    campaignId: existing._id,
    status: { $ne: "pending" },
  });
  if (hasCommittedDeliveries) {
    return {
      ok: false,
      error: "Campaign already has delivery records and cannot be re-approved.",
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
    getNewsletterQuotaSummary({ quotaFetcher: params.quotaFetcher }),
  ]);

  if (audience.eligibleCount === 0) {
    return {
      ok: false,
      error: "Cannot approve: there are zero eligible confirmed subscribers for this audience.",
      code: "EMPTY_AUDIENCE",
      status: 400,
    };
  }

  // Build immutable snapshot binding each subscriberId -> normalized email at approval time
  const frozenRecipients: Array<{
    subscriberId: mongoose.Types.ObjectId;
    emailNormalized: string;
  }> = [];
  const seenIds = new Set<string>();
  const seenEmails = new Set<string>();

  for (let i = 0; i < audience.eligibleIds.length; i++) {
    const sid = audience.eligibleIds[i];
    const emailNorm = normalizeEmail(audience.eligibleEmails[i]);
    if (!mongoose.Types.ObjectId.isValid(sid) || !emailNorm) continue;
    if (seenIds.has(sid) || seenEmails.has(emailNorm)) continue;
    seenIds.add(sid);
    seenEmails.add(emailNorm);
    frozenRecipients.push({
      subscriberId: new mongoose.Types.ObjectId(sid),
      emailNormalized: emailNorm,
    });
  }

  if (frozenRecipients.length === 0) {
    return {
      ok: false,
      error: "Could not build a valid approval snapshot.",
      code: "SNAPSHOT_FAILED",
      status: 500,
    };
  }

  const approvalNonce = generateApprovalNonce();
  const frozenIds = frozenRecipients.map((r) => r.subscriberId);
  const staleLockBefore = new Date(Date.now() - NEWSLETTER_LOCK_TTL_MS);

  const updated = await Newsletter.findOneAndUpdate(
    {
      _id: existing._id,
      revision: currentRevision,
      dispatchStartedAt: null,
      status: { $in: ["draft", "approved", "paused", "scheduled"] },
      $or: [
        { sendingLockedAt: null },
        { sendingLockedAt: { $exists: false } },
        { sendingLockedAt: { $lt: staleLockBefore } },
      ],
    },
    {
      $set: {
        status: "approved",
        audienceMode,
        targetTopics,
        frozenRecipientIds: frozenIds,
        frozenRecipients,
        approvalSnapshotComplete: true,
        approvedAt: new Date(),
        approvedBy: normalizeEmail(params.actorEmail),
        approvedRevision: currentRevision,
        approvedEligibleCount: frozenRecipients.length,
        approvalNonce,
        pauseReason: "",
        "deliverySummary.remaining": frozenRecipients.length,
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

/**
 * Reconciles any early unmatched Resend webhook events that arrived BEFORE
 * `providerMessageId` was saved on the NewsletterDelivery ledger row.
 */
export async function reconcileUnmatchedWebhooksForMessage(
  providerMessageId: string,
  deliveryId: string,
  emailNormalized: string,
  now: Date = new Date(),
): Promise<void> {
  if (!providerMessageId) return;
  const unmatched = await EmailWebhookEvent.find({
    provider: "resend",
    providerMessageId,
    processingState: "unmatched",
  })
    .limit(25)
    .lean();

  if (!unmatched.length) return;

  for (const rawEv of unmatched) {
    const ev = rawEv as Record<string, unknown>;
    const outcome = String(ev.mappedOutcome || "");
    const suppressType = String(ev.suppressType || "");
    const bounceType = String(ev.bounceType || "");

    // Apply delivery outcome conditionally; if all retries conflict, KEEP `unmatched`!
    let deliveryApplied = !outcome;
    if (outcome) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const cur = await NewsletterDelivery.findById(deliveryId)
          .select("status acceptedAt deliveredAt bouncedAt complainedAt failedAt")
          .lean();
        if (!cur) break;
        const c = cur as Record<string, unknown>;
        const curStatus = String(c.status || "pending");
        const nextStatus = resolveNextDeliveryStatus(curStatus, outcome);
        const setFields: Record<string, unknown> = { lastEventAt: now };
        if (nextStatus !== curStatus) {
          setFields.status = nextStatus;
          if (nextStatus === "accepted" && !c.acceptedAt) setFields.acceptedAt = now;
          if (nextStatus === "delivered" && !c.deliveredAt) setFields.deliveredAt = now;
          if (nextStatus === "bounced" && !c.bouncedAt) setFields.bouncedAt = now;
          if (nextStatus === "complained" && !c.complainedAt) setFields.complainedAt = now;
          if (nextStatus === "failed" && !c.failedAt) setFields.failedAt = now;
        }
        const ok = await NewsletterDelivery.findOneAndUpdate(
          { _id: deliveryId, status: curStatus },
          { $set: setFields },
        );
        if (ok) {
          deliveryApplied = true;
          break;
        }
      }
    }

    if (!deliveryApplied) {
      // Leave event `unmatched` so it remains recoverable on the next bounded reconciliation pass
      continue;
    }

    if (suppressType === "complaint" || suppressType === "hard_bounce") {
      await Subscriber.updateOne(
        suppressType === "complaint"
          ? { email: emailNormalized }
          : { email: emailNormalized, status: { $ne: "complained" } },
        {
          $set: {
            status: suppressType === "complaint" ? "complained" : "bounced",
            active: false,
            suppressedAt: now,
            suppressionReason: suppressType,
            ...(bounceType === "hard" ? { bounceType: "hard" } : {}),
            confirmTokenHash: null,
            confirmTokenExpiresAt: null,
            lastProviderEventAt: now,
            lastProviderEventType: String(ev.eventType || ""),
          },
        },
      );
    }

    await EmailWebhookEvent.updateOne(
      { _id: ev._id, processingState: "unmatched" },
      { $set: { processingState: "processed", outcome: outcome || "reconciled", processedAt: now } },
    );
  }
}

export async function reconcileCampaignState(campaignId: string): Promise<{
  summary: ReturnType<typeof computeDeliverySummaryFromStatuses>;
  status: string;
  recipientCount: number;
}> {
  const objId = new mongoose.Types.ObjectId(campaignId);
  const campaign = await Newsletter.findById(objId).lean();
  const c = (campaign || {}) as Record<string, unknown>;
  const approvalGeneration = String(c.approvalNonce || "");
  const deliveryQuery: Record<string, unknown> = { campaignId: objId };
  if (approvalGeneration) {
    deliveryQuery.approvalGeneration = approvalGeneration;
  }
  const deliveries = await NewsletterDelivery.find(deliveryQuery, "status").lean();
  const summary = computeDeliverySummaryFromStatuses(
    deliveries as Array<{ status: string }>,
  );

  const expectedTotal = Math.max(
    Number(c.approvedEligibleCount || 0),
    Array.isArray(c.frozenRecipients) ? c.frozenRecipients.length : 0,
  );
  const missingCoverage = Math.max(0, expectedTotal - deliveries.length);
  if (missingCoverage > 0) {
    summary.remaining += missingCoverage;
  }

  const sentCount =
    summary.accepted + summary.delivered + summary.bounced + summary.complained;
  const legacySentCount = Array.isArray(c.sentRecipients)
    ? new Set((c.sentRecipients as string[]).map((e) => normalizeEmail(e))).size
    : 0;
  const recipientCount = Math.max(sentCount, legacySentCount);

  let nextStatus = String(c.status || "draft");
  if (deliveries.length > 0 && nextStatus !== "archived") {
    if (
      missingCoverage === 0 &&
      summary.remaining === 0 &&
      summary.unknown === 0 &&
      summary.failed === 0
    ) {
      nextStatus = "completed";
    } else if (summary.unknown > 0 || missingCoverage > 0) {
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
  frozenRecipients: FrozenRecipientEntry[];
  approvalSnapshotComplete: boolean;
  dispatchStartedAt: Date | null;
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
  approvalGeneration?: string;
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
  requestFingerprint: string;
  requestedBy: string;
  batchLimit: number;
  reservedCount: number;
  reservationReleasedCount?: number;
  reservationUnknownCount?: number;
  acceptedProviderIds?: string[];
  reservationDayKey?: string;
  reservationState?: "none" | "reserved" | "accepted_held" | "unknown_held" | "released";
  reservationDateKey: string;
  reservationMonthKey: string;
  status: "reserved" | "running" | "completed" | "paused" | "failed";
  result: Record<string, unknown> | null;
  expiresAt: Date | null;
}

export interface DispatchStore {
  getCampaign(id: string): Promise<CampaignRecord | null>;
  getAdminEmails(): Promise<Set<string>>;
  getSubscribersByIds(
    ids: string[],
  ): Promise<Array<SubscriberLike & { _id: string; name?: string; tokenVersion?: number }>>;
  getUserNamesByEmails(emails: string[]): Promise<Map<string, string>>;
  getExistingOperation(campaignId: string, operationId: string): Promise<OperationRecord | null>;
  createOperationReservation(
    op: OperationRecord,
  ): Promise<{ created: true } | { created: false; existing: OperationRecord | null }>;
  updateOperation(campaignId: string, operationId: string, patch: Partial<OperationRecord>): Promise<void>;
  acquireCampaignLock(campaignId: string, owner: string, now: Date, ttlMs: number): Promise<boolean>;
  releaseCampaignLock(campaignId: string, owner: string): Promise<void>;
  updateCampaignIfOwner(
    campaignId: string,
    owner: string,
    patch: Record<string, unknown>,
    addSentEmails?: string[],
    expected?: { status?: string | string[]; revision?: number; approvalNonce?: string; now?: Date },
  ): Promise<boolean>;
  ensureDeliveryRows(
    campaignId: string,
    approvalGeneration: string,
    rows: Array<{ subscriberId: string; emailNormalized: string; batchIndex: number }>,
  ): Promise<void>;
  listDeliveries(campaignId: string, approvalGeneration?: string): Promise<DeliveryRecord[]>;
  claimDeliveryForDispatch?(
    id: string,
    owner: string,
    approvalGeneration: string,
    now: Date,
    ttlMs: number,
  ): Promise<boolean>;
  updateDeliveryIfOwner(
    id: string,
    owner: string | null,
    patch: Partial<DeliveryRecord>,
    incAttempt?: boolean,
  ): Promise<boolean>;
  getQuotaSummary(now: Date): Promise<QuotaSummary>;
  reserveQuota(params: {
    count: number;
    quota: QuotaSummary;
    enforceTransactionalReserve: boolean;
    now: Date;
  }): Promise<{ ok: true; dayKey: string; monthKey: string; count: number } | { ok: false; reason: string }>;
  releaseQuota(dayKey: string, monthKey: string, count: number): Promise<void>;
  releaseOperationQuotaOnce?(params: {
    campaignId: string;
    operationId: string;
    dayKey: string;
    monthKey: string;
    count: number;
  }): Promise<boolean>;
  reconcileUnmatchedWebhooks?(providerMessageId: string, deliveryId: string, emailNormalized: string, now: Date): Promise<void>;
}

const SNAPSHOT_INIT_CHUNK_SIZE = 100;

async function ensureSnapshotCoverage(params: {
  store: DispatchStore;
  campaign: CampaignRecord;
  maxBatchSize: number;
}): Promise<{ ok: true; deliveries: DeliveryRecord[] } | { ok: false; reason: string; deliveries: DeliveryRecord[] }> {
  const { store, campaign, maxBatchSize } = params;
  const approvalGeneration = campaign.approvalNonce;
  const snapshot = [...campaign.frozenRecipients].sort((a, b) =>
    a.subscriberId.localeCompare(b.subscriberId),
  );
  const snapshotMap = new Map(
    snapshot.map((entry) => [entry.subscriberId, normalizeEmail(entry.emailNormalized)]),
  );

  // Repair missing rows in bounded chunks tagged to this exact approval generation.
  // Never reset existing submitted/accepted/delivered/unknown/skipped/bounced/complained rows!
  const allExisting = await store.listDeliveries(campaign._id);
  const existingBySubId = new Map(allExisting.map((d) => [d.subscriberId, d]));
  const missing = snapshot
    .map((entry, idx) => ({
      subscriberId: entry.subscriberId,
      emailNormalized: normalizeEmail(entry.emailNormalized),
      batchIndex: Math.floor(idx / maxBatchSize),
    }))
    .filter((entry) => {
      const prev = existingBySubId.get(entry.subscriberId);
      if (!prev) return true;
      // Pre-send pending row from an older approval generation can be safely bound ONLY if email matches
      if (
        prev.status === "pending" &&
        prev.approvalGeneration !== approvalGeneration &&
        normalizeEmail(prev.emailNormalized) === entry.emailNormalized
      ) {
        return true;
      }
      return false;
    });

  for (let i = 0; i < missing.length; i += SNAPSHOT_INIT_CHUNK_SIZE) {
    const chunk = missing.slice(i, i + SNAPSHOT_INIT_CHUNK_SIZE);
    await store.ensureDeliveryRows(campaign._id, approvalGeneration, chunk);
  }

  // Strictly scope returned rows to THIS approval generation AND exact snapshot membership + email!
  const scoped = await store.listDeliveries(campaign._id, approvalGeneration);
  const matched = scoped.filter(
    (d) =>
      snapshotMap.has(d.subscriberId) &&
      snapshotMap.get(d.subscriberId) === normalizeEmail(d.emailNormalized),
  );
  const coveredIds = new Set(matched.map((d) => d.subscriberId));
  const stillMissing = snapshot.filter((entry) => !coveredIds.has(entry.subscriberId));
  if (stillMissing.length > 0) {
    return {
      ok: false,
      reason: `Snapshot coverage incomplete for approval generation: ${stillMissing.length} of ${snapshot.length} approved recipient(s) missing or inconsistent.`,
      deliveries: matched,
    };
  }
  return { ok: true, deliveries: matched };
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

  const requestFingerprint = computeSendRequestFingerprint(
    params.mode === "individual"
      ? {
          mode: "individual",
          subscriberId: params.subscriberId || "",
          operationId: params.operationId,
          approvedRevision: params.approvedRevision || 0,
          approvalNonce: params.approvalNonce || "",
          approvedEligibleCount: params.approvedEligibleCount || 0,
        }
      : {
          mode: params.mode,
          operationId: params.operationId,
          approvalNonce: params.approvalNonce || "",
          approvedRevision: params.approvedRevision || 0,
          approvedEligibleCount: params.approvedEligibleCount || 0,
          batchLimit: params.batchLimit,
        },
  );

  // Idempotency check BEFORE lock or provider call (with fingerprint conflict detection!)
  const priorOp = await params.store.getExistingOperation(params.campaignId, params.operationId);
  if (priorOp) {
    if (priorOp.requestFingerprint && priorOp.requestFingerprint !== requestFingerprint) {
      return {
        ok: false,
        error: "operationId was already used with different request parameters.",
        code: "OPERATION_CONFLICT",
        status: 409,
      };
    }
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

    // Approval, revision, nonce, count, and immutable snapshot checks apply to ALL dispatch modes!
    if (
      !campaign.approvedAt ||
      !campaign.approvalNonce ||
      campaign.approvedRevision !== campaign.revision ||
      !campaign.approvalSnapshotComplete ||
      !Array.isArray(campaign.frozenRecipients) ||
      campaign.frozenRecipients.length === 0 ||
      campaign.frozenRecipients.length !== campaign.approvedEligibleCount
    ) {
      return {
        ok: false,
        error: "Campaign requires a complete, current approved audience snapshot before sending.",
        code: "APPROVAL_REQUIRED",
        status: 409,
      };
    }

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

    if (params.approvedEligibleCount !== campaign.approvedEligibleCount) {
      return {
        ok: false,
        error: "Approved audience count mismatch. Reload audience review and confirm again.",
        code: "STALE_APPROVAL_COUNT",
        status: 409,
      };
    }

    // Strict lifecycle state machine
    if (params.mode === "broadcast") {
      if (campaign.status !== "approved" || campaign.dispatchStartedAt) {
        return {
          ok: false,
          error:
            campaign.dispatchStartedAt || ["paused", "partially_sent"].includes(campaign.status)
              ? "Campaign dispatch has already started. Use mode: 'resume' to continue safely."
              : `Cannot start broadcast from '${campaign.status}' state.`,
          code: "INVALID_STATE_FOR_BROADCAST",
          status: 409,
        };
      }
    } else if (params.mode === "resume") {
      if (!["paused", "partially_sent"].includes(campaign.status)) {
        return {
          ok: false,
          error: `Cannot resume from '${campaign.status}' state. Only paused or partially sent campaigns can be resumed.`,
          code: "INVALID_STATE_FOR_RESUME",
          status: 409,
        };
      }
    } else if (params.mode === "individual") {
      if (!["approved", "paused", "partially_sent"].includes(campaign.status)) {
        return {
          ok: false,
          error: `Cannot send individual email from '${campaign.status}' state.`,
          code: "INVALID_STATE_FOR_INDIVIDUAL",
          status: 409,
        };
      }
    }

    // Reserve unique operation row FIRST (fingerprint-bound)
    const opRes = await params.store.createOperationReservation({
      campaignId: params.campaignId,
      operationId: params.operationId,
      mode: params.mode,
      requestFingerprint,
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
      if (
        opRes.existing?.requestFingerprint &&
        opRes.existing.requestFingerprint !== requestFingerprint
      ) {
        return {
          ok: false,
          error: "operationId was already used with different request parameters.",
          code: "OPERATION_CONFLICT",
          status: 409,
        };
      }
      return {
        ok: true,
        status: 200,
        data: {
          idempotentReplay: true,
          ...(opRes.existing?.result || { status: opRes.existing?.status || "running" }),
        },
      };
    }

    // Always ensure FULL snapshot coverage in bounded chunks (repairs after individual send or interrupted init!)
    const coverage = await ensureSnapshotCoverage({
      store: params.store,
      campaign,
      maxBatchSize: config.maxBatchSize,
    });
    if (!coverage.ok) {
      await params.store.updateCampaignIfOwner(params.campaignId, lockOwner, {
        status: "paused",
        pauseReason: coverage.reason,
      });
      const result = { paused: true, pauseReason: coverage.reason, sentThisRun: 0 };
      await params.store.updateOperation(params.campaignId, params.operationId, {
        status: "paused",
        result,
        reservedCount: 0,
        expiresAt: null,
      });
      return { ok: false, error: coverage.reason, code: "SNAPSHOT_COVERAGE_GAP", status: 500, details: result };
    }

    const quota = await params.store.getQuotaSummary(now);
    if (!quota.available) {
      const pauseReason = `Paused: ${quota.unavailableReason || "Email provider usage could not be verified."}`;
      await params.store.updateCampaignIfOwner(params.campaignId, lockOwner, {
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
    const snapshotMap = new Map(
      campaign.frozenRecipients.map((r) => [r.subscriberId, normalizeEmail(r.emailNormalized)]),
    );

    // =========================================================================
    // INDIVIDUAL MODE (must belong to immutable approved snapshot!)
    // =========================================================================
    if (params.mode === "individual") {
      const subId = params.subscriberId || "";
      const approvedEmail = snapshotMap.get(subId);
      if (!subId || !approvedEmail) {
        await params.store.updateOperation(params.campaignId, params.operationId, {
          status: "failed",
          result: { rejectedReason: "not_in_approved_snapshot" },
          reservedCount: 0,
          expiresAt: null,
        });
        return {
          ok: false,
          error: "Recipient is not part of this campaign's approved audience snapshot.",
          code: "RECIPIENT_NOT_IN_SNAPSHOT",
          status: 400,
        };
      }

      const row = coverage.deliveries.find((d) => d.subscriberId === subId);
      if (!row) {
        throw new Error("Approved recipient missing from delivery ledger.");
      }
      if (["accepted", "delivered", "submitted", "unknown", "bounced", "complained", "skipped"].includes(row.status)) {
        await params.store.updateOperation(params.campaignId, params.operationId, {
          status: "failed",
          result: { rejectedReason: `already_${row.status}` },
          reservedCount: 0,
          expiresAt: null,
        });
        return {
          ok: false,
          error: `Recipient already has delivery status '${row.status}' in this campaign.`,
          code: "DUPLICATE_RECIPIENT",
          status: 409,
        };
      }

      const [sub] = await params.store.getSubscribersByIds([subId]);
      if (!sub || normalizeEmail(sub.email) !== approvedEmail) {
        const reason = !sub ? "subscriber_deleted" : "email_changed";
        await params.store.updateDeliveryIfOwner(row._id, null, {
          status: "skipped",
          skipReason: reason,
          skippedAt: now,
        });
        await params.store.updateOperation(params.campaignId, params.operationId, {
          status: "failed",
          result: { rejectedReason: reason },
          reservedCount: 0,
          expiresAt: null,
        });
        return {
          ok: false,
          error: `Recipient is no longer eligible (${reason}).`,
          code: "RECIPIENT_INELIGIBLE",
          status: 400,
          details: { reason },
        };
      }

      const elig = evaluateSubscriberEligibility(sub, adminEmails, {
        audienceMode: campaign.audienceMode,
        targetTopics: campaign.targetTopics,
        alreadySentEmails: alreadySentSet,
      });
      if (!elig.eligible) {
        await params.store.updateDeliveryIfOwner(row._id, null, {
          status: "skipped",
          skipReason: elig.reason,
          skippedAt: now,
        });
        await params.store.updateOperation(params.campaignId, params.operationId, {
          status: "failed",
          result: { rejectedReason: elig.reason },
          reservedCount: 0,
          expiresAt: null,
        });
        return {
          ok: false,
          error: `Recipient is not eligible (${elig.reason}).`,
          code: "RECIPIENT_INELIGIBLE",
          status: 400,
          details: { reason: elig.reason },
        };
      }

      const reservation = await params.store.reserveQuota({
        count: 1,
        quota,
        enforceTransactionalReserve: true,
        now,
      });
      if (!reservation.ok) {
        const pauseReason = `Paused: ${reservation.reason} (resets ${quota.resetTime}).`;
        await params.store.updateOperation(params.campaignId, params.operationId, {
          status: "paused",
          result: { paused: true, pauseReason, quota },
          reservedCount: 0,
          expiresAt: null,
        });
        return { ok: false, error: pauseReason, code: "QUOTA_EXHAUSTED", status: 429, details: { quota } };
      }

      // Freeze editing & re-approval immediately on first dispatch (including individual mode!)
      const lockedCamp = await params.store.updateCampaignIfOwner(
        params.campaignId,
        lockOwner,
        {
          dispatchStartedAt: campaign.dispatchStartedAt || now,
          lastOperationId: params.operationId,
        },
        undefined,
        {
          status: ["approved", "paused", "partially_sent"],
          revision: campaign.revision,
          approvalNonce: campaign.approvalNonce,
          now,
        },
      );
      if (!lockedCamp) {
        await params.store.releaseQuota(reservation.dayKey, reservation.monthKey, 1);
        return { ok: false, error: "Campaign lock or approval changed before dispatch.", code: "LOCK_LOST", status: 409 };
      }

      await params.store.updateOperation(params.campaignId, params.operationId, {
        status: "running",
        reservedCount: 1,
        reservationDayKey: reservation.dayKey,
        reservationMonthKey: reservation.monthKey,
        reservationState: "reserved",
      });

      const attemptId = crypto.randomUUID();
      const idempotencyKey = buildDeterministicIdempotencyKey(
        params.campaignId,
        `${row.subscriberId}:gen${campaign.approvalNonce}`,
      );
      const claimed = params.store.claimDeliveryForDispatch
        ? await params.store.claimDeliveryForDispatch(
            row._id,
            lockOwner,
            campaign.approvalNonce,
            now,
            NEWSLETTER_LOCK_TTL_MS,
          )
        : await params.store.updateDeliveryIfOwner(
            row._id,
            null,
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
      if (!claimed) {
        if (params.store.releaseOperationQuotaOnce) {
          await params.store.releaseOperationQuotaOnce({
            campaignId: params.campaignId,
            operationId: params.operationId,
            dayKey: reservation.dayKey,
            monthKey: reservation.monthKey,
            count: 1,
          });
        } else {
          await params.store.releaseQuota(reservation.dayKey, reservation.monthKey, 1);
        }
        return {
          ok: false,
          error: "Recipient delivery row could not be claimed safely (concurrent state change).",
          code: "DELIVERY_CLAIM_LOST",
          status: 409,
        };
      }
      await params.store.updateDeliveryIfOwner(
        row._id,
        lockOwner,
        {
          operationId: params.operationId,
          attemptId,
          idempotencyKey,
          submittedAt: now,
        },
        true,
      );

      const userNames = await params.store.getUserNamesByEmails([approvedEmail]);
      const recipientToken = signRecipientToken(sub._id, Number(sub.tokenVersion || 1));
      const rendered = renderNewsletterEmail({
        subject: campaign.subject,
        preheader: campaign.preheader,
        contentHtml: campaign.content,
        plainText: campaign.plainText,
        bannerUrl: campaign.bannerUrl,
        bannerAlt: campaign.bannerAlt,
        recipientName: userNames.get(approvedEmail) || "",
        recipientToken,
        isTest: false,
      });

      let sendRes: { id?: string; error?: string };
      try {
        sendRes = await params.transport.sendSingle(
          {
            from: params.fromAddress || SENDER_NEWSLETTER,
            to: approvedEmail,
            subject: rendered.subject,
            html: rendered.html,
            text: rendered.text,
            headers: rendered.headers,
          },
          { idempotencyKey },
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Network/timeout error";
        // Retain quota reservation conservatively for uncertain outcome!
        await params.store.updateDeliveryIfOwner(row._id, lockOwner, {
          status: "unknown",
          lastError: msg,
          claimOwner: "",
          claimExpiresAt: null,
        });
        await params.store.updateCampaignIfOwner(params.campaignId, lockOwner, {
          status: "paused",
          pauseReason: `Delivery outcome unknown after timeout/error (${msg}). Reconcile before retrying.`,
        });
        const result = { unknown: true, error: msg };
        await params.store.updateOperation(params.campaignId, params.operationId, {
          status: "paused",
          result,
          reservedCount: 1,
          expiresAt: null,
        });
        return { ok: false, error: msg, code: "OUTCOME_UNKNOWN", status: 502, details: result };
      }

      if (sendRes.error || !sendRes.id) {
        const msg = sendRes.error || "Missing provider message ID.";
        const retryable = isRetryableProviderError(msg);
        await params.store.updateDeliveryIfOwner(row._id, lockOwner, {
          status: retryable ? "failed" : "unknown",
          lastError: msg,
          failedAt: retryable ? now : null,
          claimOwner: "",
          claimExpiresAt: null,
        });
        if (retryable) {
          await params.store.releaseQuota(reservation.dayKey, reservation.monthKey, 1);
        }
        const result = { sentThisRun: 0, error: msg };
        await params.store.updateOperation(params.campaignId, params.operationId, {
          status: retryable ? "failed" : "paused",
          result,
          reservedCount: retryable ? 0 : 1,
          expiresAt: null,
        });
        return { ok: false, error: msg, code: "PROVIDER_ERROR", status: 502, details: result };
      }

      await params.store.updateDeliveryIfOwner(row._id, lockOwner, {
        status: "accepted",
        providerMessageId: sendRes.id,
        acceptedAt: now,
        lastError: "",
        claimOwner: "",
        claimExpiresAt: null,
      });

      if (params.store.reconcileUnmatchedWebhooks) {
        await params.store.reconcileUnmatchedWebhooks(sendRes.id, row._id, approvedEmail, now);
      }

      const finalDeliveries = await params.store.listDeliveries(
        params.campaignId,
        campaign.approvalNonce,
      );
      const summary = computeDeliverySummaryFromStatuses(finalDeliveries);
      const nextStatus =
        finalDeliveries.length >= campaign.approvedEligibleCount &&
        summary.remaining === 0 &&
        summary.unknown === 0 &&
        summary.failed === 0
          ? "completed"
          : "partially_sent";

      await params.store.updateCampaignIfOwner(
        params.campaignId,
        lockOwner,
        {
          status: nextStatus,
          dispatchStartedAt: campaign.dispatchStartedAt || now,
          sentAt: now,
          lastOperationId: params.operationId,
          deliverySummary: summary,
          recipientCount: summary.accepted + summary.delivered + summary.bounced + summary.complained,
        },
        [approvedEmail],
      );

      const result = {
        mode: "individual",
        sentThisRun: 1,
        providerMessageId: sendRes.id,
        recipientId: sub._id,
        status: nextStatus,
        remainingCount: summary.remaining,
        summary,
      };
      // KEEP accepted slot charged WITH exact providerMessageId until provider usage lists that exact ID!
      await params.store.updateOperation(params.campaignId, params.operationId, {
        status: "completed",
        result,
        reservedCount: 1,
        acceptedProviderIds: [sendRes.id],
        reservationUnknownCount: 0,
        reservationState: "accepted_held",
        expiresAt: null,
      });
      return { ok: true, status: 200, data: result };
    }

    // =========================================================================
    // BROADCAST / RESUME
    // =========================================================================
    const deliveries = coverage.deliveries;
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
      await params.store.updateCampaignIfOwner(params.campaignId, lockOwner, {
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

    const requestedCap = Math.min(
      params.batchLimit || config.maxBatchSize,
      config.maxBatchSize,
    );
    const allowedToSend = Math.min(requestedCap, quota.safeCapacity);

    if (allowedToSend <= 0) {
      const summary = computeDeliverySummaryFromStatuses(deliveries);
      const pauseReason = `Paused: Safe capacity exhausted (daily remaining: ${quota.remainingDaily}, transactional reserve: ${quota.transactionalReserve}, resets ${quota.resetTime}).`;
      await params.store.updateCampaignIfOwner(params.campaignId, lockOwner, {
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

    // Re-check live eligibility against snapshot email immediately before dispatch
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
      const expectedEmail = snapshotMap.get(row.subscriberId);
      // NEVER fall back to ledger email when absent from current approval snapshot!
      if (!expectedEmail || normalizeEmail(row.emailNormalized) !== expectedEmail) {
        await params.store.updateDeliveryIfOwner(row._id, null, {
          status: "skipped",
          skipReason: !expectedEmail ? "not_in_approved_snapshot" : "email_changed",
          skippedAt: now,
          claimOwner: "",
          claimExpiresAt: null,
        });
        skippedThisRun += 1;
        continue;
      }

      const liveSub = liveSubMap.get(row.subscriberId);
      if (!liveSub) {
        await params.store.updateDeliveryIfOwner(row._id, null, {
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
      if (liveEmail !== expectedEmail) {
        await params.store.updateDeliveryIfOwner(row._id, null, {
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
        await params.store.updateDeliveryIfOwner(row._id, null, {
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
        emailNormalized: expectedEmail,
      });
    }

    if (eligibleTargets.length === 0) {
      const updatedDeliveries = await params.store.listDeliveries(params.campaignId);
      const summary = computeDeliverySummaryFromStatuses(updatedDeliveries);
      const nextStatus =
        summary.remaining === 0 && summary.unknown === 0 && summary.failed === 0
          ? "completed"
          : "paused";
      await params.store.updateCampaignIfOwner(params.campaignId, lockOwner, {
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

    // ATOMIC SHARED QUOTA RESERVATION across ALL campaigns & tests!
    const reservation = await params.store.reserveQuota({
      count: eligibleTargets.length,
      quota,
      enforceTransactionalReserve: true,
      now,
    });
    if (!reservation.ok) {
      const summary = computeDeliverySummaryFromStatuses(await params.store.listDeliveries(params.campaignId));
      const pauseReason = `Paused: ${reservation.reason} (resets ${quota.resetTime}).`;
      await params.store.updateCampaignIfOwner(params.campaignId, lockOwner, {
        status: "paused",
        pauseReason,
        deliverySummary: summary,
      });
      const result = {
        paused: true,
        pauseReason,
        sentThisRun: 0,
        skippedThisRun,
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

    await params.store.updateOperation(params.campaignId, params.operationId, {
      status: "running",
      reservedCount: eligibleTargets.length,
      reservationDayKey: reservation.dayKey,
      reservationMonthKey: reservation.monthKey,
      reservationState: "reserved",
    });
    const stillOwner = await params.store.updateCampaignIfOwner(
      params.campaignId,
      lockOwner,
      {
        status: "sending",
        dispatchStartedAt: campaign.dispatchStartedAt || now,
        pauseReason: "",
        lastOperationId: params.operationId,
      },
      undefined,
      {
        status: params.mode === "broadcast" ? "approved" : ["paused", "partially_sent"],
        revision: campaign.revision,
        approvalNonce: campaign.approvalNonce,
        now,
      },
    );
    if (!stillOwner) {
      if (params.store.releaseOperationQuotaOnce) {
        await params.store.releaseOperationQuotaOnce({
          campaignId: params.campaignId,
          operationId: params.operationId,
          dayKey: reservation.dayKey,
          monthKey: reservation.monthKey,
          count: reservation.count,
        });
      } else {
        await params.store.releaseQuota(reservation.dayKey, reservation.monthKey, reservation.count);
      }
      return { ok: false, error: "Campaign lock or approval changed before dispatch.", code: "LOCK_LOST", status: 409 };
    }

    const attemptId = crypto.randomUUID();
    const idempotencyKey = buildDeterministicIdempotencyKey(
      params.campaignId,
      eligibleTargets
        .map((t) => `${t.delivery.subscriberId}:gen${campaign.approvalNonce}`)
        .join("|"),
    );

    // Conditionally claim EVERY target as `submitted` BEFORE provider call (abort any lost claim!)
    const claimedTargets: typeof eligibleTargets = [];
    for (const t of eligibleTargets) {
      const ok = params.store.claimDeliveryForDispatch
        ? await params.store.claimDeliveryForDispatch(
            t.delivery._id,
            lockOwner,
            campaign.approvalNonce,
            now,
            NEWSLETTER_LOCK_TTL_MS,
          )
        : await params.store.updateDeliveryIfOwner(
            t.delivery._id,
            null,
            {
              status: "submitted",
              claimOwner: lockOwner,
              claimExpiresAt: new Date(now.getTime() + NEWSLETTER_LOCK_TTL_MS),
            },
            false,
          );
      if (!ok) continue;
      await params.store.updateDeliveryIfOwner(
        t.delivery._id,
        lockOwner,
        {
          operationId: params.operationId,
          attemptId,
          idempotencyKey,
          submittedAt: now,
          lastError: "",
        },
        true,
      );
      claimedTargets.push(t);
    }

    // Release any proven-unused slots if fewer targets could be claimed
    const unclaimedCount = eligibleTargets.length - claimedTargets.length;
    if (unclaimedCount > 0) {
      await params.store.releaseQuota(reservation.dayKey, reservation.monthKey, unclaimedCount);
    }
    if (claimedTargets.length === 0) {
      await params.store.updateOperation(params.campaignId, params.operationId, {
        status: "paused",
        result: { paused: true, pauseReason: "Delivery rows changed concurrently before submission." },
        reservedCount: 0,
        reservationState: "released",
        expiresAt: null,
      });
      return {
        ok: false,
        error: "Delivery rows changed concurrently before submission.",
        code: "DELIVERY_CLAIM_LOST",
        status: 409,
      };
    }

    const activeTargets = claimedTargets;

    const userNames = await params.store.getUserNamesByEmails(
      activeTargets.map((t) => t.emailNormalized),
    );

    const messages: MailMessage[] = activeTargets.map((t) => {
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
    const acceptedProviderIds: string[] = [];

    try {
      const batchRes = await params.transport.sendBatch(messages, { idempotencyKey });
      for (let i = 0; i < activeTargets.length; i++) {
        const target = activeTargets[i];
        const outcome = batchRes.results[i];
        if (outcome?.id) {
          const updated = await params.store.updateDeliveryIfOwner(target.delivery._id, lockOwner, {
            status: "accepted",
            providerMessageId: outcome.id,
            acceptedAt: now,
            lastError: "",
            claimOwner: "",
            claimExpiresAt: null,
          });
          if (updated) {
            acceptedEmails.push(target.emailNormalized);
            acceptedProviderIds.push(String(outcome.id));
            sentThisRun += 1;
            if (params.store.reconcileUnmatchedWebhooks) {
              await params.store.reconcileUnmatchedWebhooks(
                outcome.id,
                target.delivery._id,
                target.emailNormalized,
                now,
              );
            }
          }
        } else {
          const errMsg = outcome?.error || batchRes.partialError || "Missing provider message ID.";
          const retryable = Boolean(outcome?.error) && isRetryableProviderError(errMsg);
          await params.store.updateDeliveryIfOwner(target.delivery._id, lockOwner, {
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
      for (const target of activeTargets) {
        await params.store.updateDeliveryIfOwner(target.delivery._id, lockOwner, {
          status: "unknown",
          lastError: errMsg,
          claimOwner: "",
          claimExpiresAt: null,
        });
        unknownThisRun += 1;
      }
      pauseReason = `Paused: Provider call timed out or failed (${errMsg}). Affected records are marked 'unknown' to prevent duplicates.`;
    }

    // Release ONLY proven retryable-failed slots!
    // KEEP `accepted` AND `unknown` slots charged so stale provider usage cannot expose the same capacity again.
    if (failedThisRun > 0) {
      await params.store.releaseQuota(reservation.dayKey, reservation.monthKey, failedThisRun);
    }

    const finalDeliveries = await params.store.listDeliveries(
      params.campaignId,
      campaign.approvalNonce,
    );
    const summary = computeDeliverySummaryFromStatuses(finalDeliveries);

    let nextStatus = "partially_sent";
    if (unknownThisRun > 0 || failedThisRun > 0) {
      nextStatus = "paused";
    } else if (
      finalDeliveries.length >= campaign.approvedEligibleCount &&
      summary.remaining === 0 &&
      summary.unknown === 0 &&
      summary.failed === 0
    ) {
      nextStatus = "completed";
    } else if (summary.remaining > 0 && quota.safeCapacity - sentThisRun <= 0) {
      nextStatus = "paused";
      pauseReason = `Paused after sending ${sentThisRun}. Safe capacity reached; resume after ${quota.resetTime}.`;
    }

    await params.store.updateCampaignIfOwner(
      params.campaignId,
      lockOwner,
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

    const heldCount = sentThisRun + unknownThisRun;
    await params.store.updateOperation(params.campaignId, params.operationId, {
      status: nextStatus === "paused" ? "paused" : "completed",
      result,
      reservedCount: heldCount,
      acceptedProviderIds,
      reservationUnknownCount: unknownThisRun,
      reservationState:
        unknownThisRun > 0
          ? "unknown_held"
          : sentThisRun > 0
            ? "accepted_held"
            : "released",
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
      const frozenRecipients = Array.isArray(d.frozenRecipients)
        ? (d.frozenRecipients as Array<{ subscriberId?: unknown; emailNormalized?: string }>)
            .map((r) => ({
              subscriberId: String(r.subscriberId || ""),
              emailNormalized: normalizeEmail(r.emailNormalized),
            }))
            .filter((r) => r.subscriberId && r.emailNormalized)
        : [];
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
        frozenRecipients,
        approvalSnapshotComplete: Boolean(d.approvalSnapshotComplete),
        dispatchStartedAt: (d.dispatchStartedAt as Date | null) || null,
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
        requestFingerprint: String(x.requestFingerprint || ""),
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

    async updateCampaignIfOwner(campaignId, owner, patch, addSentEmails, expected) {
      const filter: Record<string, unknown> = {
        _id: new mongoose.Types.ObjectId(campaignId),
        sendingLockOwner: owner,
      };
      if (expected?.now) {
        filter.sendingLockedAt = { $gt: new Date(expected.now.getTime() - NEWSLETTER_LOCK_TTL_MS) };
      }
      if (expected?.status !== undefined) {
        filter.status = Array.isArray(expected.status)
          ? { $in: expected.status }
          : expected.status;
      }
      if (expected?.revision !== undefined) {
        filter.revision = expected.revision;
      }
      if (expected?.approvalNonce !== undefined) {
        filter.approvalNonce = expected.approvalNonce;
      }
      const update: Record<string, unknown> = { $set: patch };
      if (addSentEmails && addSentEmails.length > 0) {
        update.$addToSet = { sentRecipients: { $each: addSentEmails } };
      }
      const res = await Newsletter.collection.updateOne(filter, update);
      return res.matchedCount > 0;
    },

    async ensureDeliveryRows(campaignId, approvalGeneration, rows) {
      const objId = new mongoose.Types.ObjectId(campaignId);
      const ops: Array<{ updateOne: { filter: Record<string, unknown>; update: Record<string, unknown>; upsert: boolean } }> = [];
      for (const r of rows) {
        const subObjId = new mongoose.Types.ObjectId(r.subscriberId);
        // Only insert new row if subscriber does not exist yet in this campaign
        const existing = await NewsletterDelivery.findOne({
          campaignId: objId,
          subscriberId: subObjId,
        })
          .select("status emailNormalized approvalGeneration")
          .lean();

        if (!existing) {
          ops.push({
            updateOne: {
              filter: { campaignId: objId, subscriberId: subObjId },
              update: {
                $setOnInsert: {
                  campaignId: objId,
                  subscriberId: subObjId,
                  approvalGeneration,
                  emailNormalized: r.emailNormalized,
                  batchIndex: r.batchIndex,
                  status: "pending",
                  attemptCount: 0,
                },
              },
              upsert: true,
            },
          });
        } else {
          const ex = existing as { status?: string; emailNormalized?: string; approvalGeneration?: string };
          // Only re-tag a NEVER-DISPATCHED pending row from an older generation when email matches
          if (
            ex.status === "pending" &&
            normalizeEmail(ex.emailNormalized) === normalizeEmail(r.emailNormalized) &&
            ex.approvalGeneration !== approvalGeneration
          ) {
            ops.push({
              updateOne: {
                filter: {
                  campaignId: objId,
                  subscriberId: subObjId,
                  status: "pending",
                  emailNormalized: r.emailNormalized,
                },
                update: {
                  $set: { approvalGeneration, batchIndex: r.batchIndex },
                },
                upsert: false,
              },
            });
          }
        }
      }
      if (ops.length > 0) {
        await NewsletterDelivery.bulkWrite(ops as never, { ordered: false }).catch((err) => {
          if ((err as { code?: number })?.code !== 11000) throw err;
        });
      }
    },

    async listDeliveries(campaignId, approvalGeneration) {
      const filter: Record<string, unknown> = {
        campaignId: new mongoose.Types.ObjectId(campaignId),
      };
      if (approvalGeneration) {
        filter.approvalGeneration = approvalGeneration;
      }
      const docs = await NewsletterDelivery.find(filter).lean();
      return docs.map((doc) => {
        const x = doc as Record<string, unknown>;
        return {
          _id: String(x._id),
          campaignId: String(x.campaignId),
          subscriberId: String(x.subscriberId),
          approvalGeneration: String(x.approvalGeneration || ""),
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

    async claimDeliveryForDispatch(id, owner, approvalGeneration, now, ttlMs) {
      const res = await NewsletterDelivery.collection.updateOne(
        {
          _id: new mongoose.Types.ObjectId(id),
          approvalGeneration,
          status: { $in: ["pending", "failed"] },
        },
        {
          $set: {
            status: "submitted",
            claimOwner: owner,
            claimExpiresAt: new Date(now.getTime() + ttlMs),
          },
        },
      );
      return res.matchedCount > 0;
    },

    async updateDeliveryIfOwner(id, owner, patch, incAttempt) {
      const filter: Record<string, unknown> = { _id: new mongoose.Types.ObjectId(id) };
      if (owner !== null) {
        filter.claimOwner = owner;
      }
      const update: Record<string, unknown> = { $set: patch };
      if (incAttempt) update.$inc = { attemptCount: 1 };
      const res = await NewsletterDelivery.collection.updateOne(filter, update);
      return res.matchedCount > 0;
    },

    async getQuotaSummary(now) {
      return getNewsletterQuotaSummary({ quotaFetcher, now });
    },

    async reserveQuota({ count, quota, enforceTransactionalReserve, now }) {
      return reserveSharedQuotaAtomically({
        count,
        dailyLimit: quota.dailyLimit,
        monthlyLimit: quota.monthlyLimit,
        transactionalReserve: quota.transactionalReserve,
        sentToday: quota.sentToday,
        receivedToday: quota.receivedToday,
        sentThisMonth: quota.sentThisMonth,
        enforceTransactionalReserve,
        now,
      });
    },

    async releaseQuota(dayKey, monthKey, count) {
      await releaseSharedQuota(dayKey, monthKey, count);
    },

    async releaseOperationQuotaOnce(p) {
      return releaseOperationQuotaOnce(p);
    },

    async reconcileUnmatchedWebhooks(providerMessageId, deliveryId, emailNormalized, now) {
      await reconcileUnmatchedWebhooksForMessage(providerMessageId, deliveryId, emailNormalized, now);
    },
  };
}

/**
 * Verified internal test email dispatch.
 * Shares atomic quota reservation with real campaigns so tests + broadcasts never overbook.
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

  const requestFingerprint = computeSendRequestFingerprint({
    mode: "test",
    operationId: params.operationId,
    recipientEmails: targets,
    toAllAdmins: params.toAllAdmins,
  });

  // 1. Claim idempotent test operation FIRST BEFORE allocating quota capacity!
  const campaignObjId = new mongoose.Types.ObjectId(params.campaignId);
  try {
    await NewsletterOperation.create({
      campaignId: campaignObjId,
      operationId: params.operationId,
      mode: "test",
      requestFingerprint,
      requestedBy: normalizeEmail(params.actorEmail),
      batchLimit: targets.length,
      reservedCount: 0,
      reservationState: "none",
      reservationDateKey: getUtcDateKey(now),
      reservationMonthKey: getUtcMonthKey(now),
      status: "reserved",
      expiresAt: new Date(now.getTime() + 5 * 60 * 1000),
    });
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) {
      const existingOp = await NewsletterOperation.findOne({
        campaignId: campaignObjId,
        operationId: params.operationId,
      }).lean();
      const x = (existingOp || {}) as {
        requestFingerprint?: string;
        status?: string;
        result?: Record<string, unknown>;
      };
      if (x.requestFingerprint && x.requestFingerprint !== requestFingerprint) {
        return {
          ok: false,
          error: "operationId was already used with different request parameters.",
          code: "OPERATION_CONFLICT",
          status: 409,
        };
      }
      if (x.status === "reserved" || x.status === "running") {
        return {
          ok: false,
          error: "This test operation is already in progress.",
          code: "OPERATION_IN_PROGRESS",
          status: 409,
        };
      }
      return {
        ok: true,
        status: 200,
        data: { idempotentReplay: true, ...(x.result || {}) },
      };
    }
    throw err;
  }

  const quota = await getNewsletterQuotaSummary({
    quotaFetcher: params.quotaFetcher,
    now,
  });
  if (!quota.available) {
    await NewsletterOperation.updateOne(
      { campaignId: campaignObjId, operationId: params.operationId },
      { $set: { status: "failed", result: { error: quota.unavailableReason }, expiresAt: null } },
    );
    return {
      ok: false,
      error: `Cannot verify email quota before sending test: ${quota.unavailableReason}`,
      code: "QUOTA_UNAVAILABLE",
      status: 503,
    };
  }

  // 2. Enforce transactional reserve for tests too!
  const reservation = await reserveSharedQuotaAtomically({
    count: targets.length,
    dailyLimit: quota.dailyLimit,
    monthlyLimit: quota.monthlyLimit,
    transactionalReserve: quota.transactionalReserve,
    sentToday: quota.sentToday,
    receivedToday: quota.receivedToday,
    sentThisMonth: quota.sentThisMonth,
    enforceTransactionalReserve: true,
    now,
  });
  if (!reservation.ok) {
    await NewsletterOperation.updateOne(
      { campaignId: campaignObjId, operationId: params.operationId },
      { $set: { status: "failed", result: { error: reservation.reason }, expiresAt: null } },
    );
    return {
      ok: false,
      error: `Insufficient safe quota for ${targets.length} test message(s) (transactional reserve protected). Resets ${quota.resetTime}.`,
      code: "QUOTA_EXHAUSTED",
      status: 429,
    };
  }

  await NewsletterOperation.updateOne(
    { campaignId: campaignObjId, operationId: params.operationId },
    {
      $set: {
        status: "running",
        reservedCount: targets.length,
        reservationDayKey: reservation.dayKey,
        reservationMonthKey: reservation.monthKey,
        reservationState: "reserved",
      },
    },
  );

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

  let providerAccepted = 0;
  let providerRejected = 0;
  let providerUnknown = 0;
  let providerErrorMsg = "";
  let providerThrew = false;
  const acceptedProviderIds: string[] = [];

  try {
    const idempotencyKey = buildDeterministicIdempotencyKey(
      params.campaignId,
      `test:${params.operationId}`,
    );
    const sendRes =
      messages.length === 1
        ? { results: [await transport.sendSingle(messages[0], { idempotencyKey })] }
        : await transport.sendBatch(messages, { idempotencyKey });

    // Missing/truncated/ambiguous entries (no id, or non-retryable error) MUST be held as unknown!
    for (let i = 0; i < messages.length; i++) {
      const entry = sendRes.results[i];
      if (entry?.id) {
        providerAccepted += 1;
        acceptedProviderIds.push(String(entry.id));
      } else if (entry?.error && isRetryableProviderError(entry.error)) {
        providerRejected += 1;
        if (!providerErrorMsg) providerErrorMsg = entry.error;
      } else {
        providerUnknown += 1;
        if (!providerErrorMsg) {
          providerErrorMsg = entry?.error || "Provider returned missing or ambiguous result.";
        }
      }
    }
  } catch (err) {
    providerThrew = true;
    providerUnknown = messages.length;
    providerErrorMsg = err instanceof Error ? err.message : "Test send timed out.";
  }

  // Only release slots PROVEN explicitly rejected by the provider.
  // Keep `accepted` AND `unknown` slots charged conservatively!
  if (!providerThrew && providerRejected > 0) {
    if (providerAccepted === 0 && providerUnknown === 0) {
      await releaseOperationQuotaOnce({
        campaignId: params.campaignId,
        operationId: params.operationId,
        dayKey: reservation.dayKey,
        monthKey: reservation.monthKey,
        count: providerRejected,
      });
    } else {
      await releaseSharedQuota(reservation.dayKey, reservation.monthKey, providerRejected);
    }
  }

  const hasUnknown = providerThrew || providerUnknown > 0;
  const heldCount = providerAccepted + providerUnknown;

  const result = providerThrew
    ? { isTest: true, unknown: true, error: providerErrorMsg }
    : {
        isTest: true,
        acceptedCount: providerAccepted,
        rejectedCount: providerRejected,
        unknownCount: providerUnknown,
        recipientCount: targets.length,
        recipients: targets,
        message:
          providerAccepted === targets.length
            ? `Internal test sent to ${providerAccepted} verified team member(s). Campaign progress was NOT changed.`
            : `Test result: ${providerAccepted} accepted, ${providerUnknown} unknown (held), ${providerRejected} rejected.`,
      };

  try {
    await NewsletterOperation.updateOne(
      { campaignId: campaignObjId, operationId: params.operationId },
      {
        $set: {
          status: hasUnknown ? "paused" : providerAccepted > 0 ? "completed" : "failed",
          result,
          reservedCount: heldCount,
          acceptedProviderIds,
          reservationUnknownCount: providerUnknown,
          reservationState: hasUnknown
            ? "unknown_held"
            : providerAccepted > 0
              ? "accepted_held"
              : "released",
          expiresAt: null,
        },
      },
    );
  } catch {
    // Do NOT release quota reservation if saving the local result fails after provider acceptance!
    return {
      ok: false,
      error: "Test email may have been accepted by provider, but saving operation result failed. Do not send again blindly.",
      code: "RESULT_PERSISTENCE_FAILED",
      status: 500,
    };
  }

  if (hasUnknown) {
    return { ok: false, error: providerErrorMsg, code: "OUTCOME_UNKNOWN", status: 502 };
  }
  if (providerAccepted === 0) {
    return { ok: false, error: providerErrorMsg, code: "PROVIDER_ERROR", status: 502 };
  }

  return { ok: true, status: 200, data: result };
}

export { resolveNextDeliveryStatus };
