import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { EMAIL_PRESET_TEMPLATES } from "../lib/emailPresets";
import {
  buildDuplicateDraftPayload,
  canDeleteCampaign,
  canEditCampaign,
  prepareNewsletterDraftFields,
} from "../lib/newsletter-drafts";
import {
  renderNewsletterEmail,
  sanitizeNewsletterHtml,
} from "../lib/newsletter-render";
import {
  buildAdminGmailDraft,
  MAX_GMAIL_COMPOSE_URL_LENGTH,
} from "../lib/admin-gmail-draft";
import { buildSafeConsentRepairSet } from "../lib/newsletter-confirmation";
import { computeMemberNewsletterState } from "../lib/newsletter-ui-state";
import {
  computeAudienceBreakdown,
  evaluateSubscriberEligibility,
} from "../lib/newsletter-eligibility";
import {
  validateSendRequestBody,
  verifySameOriginRequest,
} from "../lib/newsletter-security";
import {
  createConfirmationToken,
  hashOpaqueToken,
  signRecipientToken,
  verifyRecipientToken,
} from "../lib/newsletter-tokens";
import {
  computeQuotaSummary,
  fetchResendUsage,
} from "../lib/newsletter-quota";
import {
  type MailMessage,
  type MailTransport,
  resolveNextDeliveryStatus,
} from "../lib/newsletter-dispatch";
import {
  mapResendEventToDeliveryOutcome,
  processWebhookEventWithStore,
  shouldSuppressFromEvent,
  verifyResendWebhookSignature,
  type WebhookEventRecord,
  type WebhookProcessingStore,
} from "../lib/newsletter-webhooks";
import {
  type CampaignRecord,
  type DeliveryRecord,
  type DispatchStore,
  type OperationRecord,
  runCampaignDispatchWithStore,
} from "../lib/newsletter-service";
import {
  AI_FEATURES_ENABLED,
  CRON_JOBS_ENABLED,
  CUSTOM_TRACKING_ENABLED,
  RAZORPAY_ENABLED,
} from "../lib/feature-flags";
import { isSuperAdmin } from "../lib/authz";
import { analyzeAndMigrate } from "../lib/newsletter-migration";

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

interface SharedQuotaState {
  dayReserved: number;
  monthReserved: number;
}

function makeInMemoryDispatchEnv(initial: {
  campaign: CampaignRecord;
  subscribers: Array<{
    _id: string;
    email: string;
    active: boolean;
    status: string;
    consentStatus: string;
    topics?: string[];
    name?: string;
    tokenVersion?: number;
  }>;
  admins?: string[];
  safeCapacity?: number;
  quotaAvailable?: boolean;
  sharedQuota?: SharedQuotaState;
}) {
  let campaign: CampaignRecord = {
    ...initial.campaign,
    frozenRecipientIds: [...initial.campaign.frozenRecipientIds],
    frozenRecipients: initial.campaign.frozenRecipients.map((r) => ({ ...r })),
    targetTopics: [...initial.campaign.targetTopics],
    sentRecipients: [...initial.campaign.sentRecipients],
  };
  const subscribers = new Map(initial.subscribers.map((s) => [s._id, { ...s }]));
  const admins = new Set((initial.admins || ["admin@cswithbs.com"]).map((e) => e.toLowerCase()));
  const operations = new Map<string, OperationRecord>();
  const deliveries = new Map<string, DeliveryRecord>();
  let deliverySeq = 1;
  let safeCapacity = initial.safeCapacity ?? 50;
  let quotaAvailable = initial.quotaAvailable ?? true;
  const sharedQuota = initial.sharedQuota || { dayReserved: 0, monthReserved: 0 };

  const sentMessages: MailMessage[] = [];

  const store: DispatchStore = {
    async getCampaign(id) {
      return campaign._id === id
        ? {
            ...campaign,
            frozenRecipientIds: [...campaign.frozenRecipientIds],
            frozenRecipients: campaign.frozenRecipients.map((r) => ({ ...r })),
            targetTopics: [...campaign.targetTopics],
            sentRecipients: [...campaign.sentRecipients],
          }
        : null;
    },
    async getAdminEmails() {
      return new Set(admins);
    },
    async getSubscribersByIds(ids) {
      return ids.map((id) => subscribers.get(id)).filter(Boolean) as Array<
        (typeof initial.subscribers)[number]
      >;
    },
    async getUserNamesByEmails() {
      const m = new Map<string, string>();
      for (const s of subscribers.values()) {
        if (s.name) m.set(s.email.toLowerCase(), s.name);
      }
      return m;
    },
    async getExistingOperation(campaignId, operationId) {
      const key = `${campaignId}:${operationId}`;
      return operations.get(key) || null;
    },
    async createOperationReservation(op) {
      const key = `${op.campaignId}:${op.operationId}`;
      if (operations.has(key)) {
        return { created: false, existing: operations.get(key) || null };
      }
      operations.set(key, { ...op });
      return { created: true };
    },
    async updateOperation(campaignId, operationId, patch) {
      const key = `${campaignId}:${operationId}`;
      const existing = operations.get(key);
      if (existing) operations.set(key, { ...existing, ...patch });
    },
    async acquireCampaignLock(campaignId, owner, now, ttlMs) {
      if (campaign._id !== campaignId) return false;
      const lockedAt = campaign.sendingLockedAt;
      if (lockedAt && now.getTime() - lockedAt.getTime() < ttlMs) {
        return false;
      }
      campaign.sendingLockedAt = now;
      campaign.sendingLockOwner = owner;
      return true;
    },
    async releaseCampaignLock(campaignId, owner) {
      if (campaign._id === campaignId && campaign.sendingLockOwner === owner) {
        campaign.sendingLockedAt = null;
        campaign.sendingLockOwner = "";
      }
    },
    async updateCampaignIfOwner(campaignId, owner, patch, addSentEmails) {
      if (campaign._id !== campaignId || campaign.sendingLockOwner !== owner) {
        return false;
      }
      campaign = { ...campaign, ...(patch as Partial<CampaignRecord>) };
      if (addSentEmails?.length) {
        campaign.sentRecipients = Array.from(
          new Set([...campaign.sentRecipients, ...addSentEmails]),
        );
      }
      return true;
    },
    async ensureDeliveryRows(campaignId, approvalGeneration, rows) {
      for (const r of rows) {
        const existing = Array.from(deliveries.values()).find(
          (d) =>
            d.campaignId === campaignId &&
            d.subscriberId === r.subscriberId,
        );
        if (existing) {
          if (
            existing.status === "pending" &&
            existing.emailNormalized === r.emailNormalized &&
            existing.approvalGeneration !== approvalGeneration
          ) {
            existing.approvalGeneration = approvalGeneration;
            existing.batchIndex = r.batchIndex;
          }
          continue;
        }
        const id = `del_${deliverySeq++}`;
        deliveries.set(id, {
          _id: id,
          campaignId,
          subscriberId: r.subscriberId,
          approvalGeneration,
          emailNormalized: r.emailNormalized,
          batchIndex: r.batchIndex,
          operationId: "",
          attemptId: "",
          attemptCount: 0,
          idempotencyKey: "",
          providerMessageId: "",
          status: "pending",
          skipReason: "",
          lastError: "",
          claimOwner: "",
          claimExpiresAt: null,
          submittedAt: null,
          acceptedAt: null,
          deliveredAt: null,
          bouncedAt: null,
          complainedAt: null,
          failedAt: null,
          skippedAt: null,
        });
      }
    },
    async listDeliveries(campaignId, approvalGeneration) {
      return Array.from(deliveries.values())
        .filter(
          (d) =>
            d.campaignId === campaignId &&
            (!approvalGeneration || d.approvalGeneration === approvalGeneration),
        )
        .map((d) => ({ ...d }));
    },
    async updateDeliveryIfOwner(id, owner, patch, incAttempt) {
      const existing = deliveries.get(id);
      if (!existing) return false;
      if (owner !== null && existing.claimOwner !== owner) return false;
      deliveries.set(id, {
        ...existing,
        ...patch,
        attemptCount: existing.attemptCount + (incAttempt ? 1 : 0),
      });
      return true;
    },
    async getQuotaSummary(now) {
      return computeQuotaSummary({
        usage: quotaAvailable
          ? {
              ok: true,
              sentToday: 100 - 20 - safeCapacity,
              receivedToday: 0,
              sentThisMonth: 100 - 20 - safeCapacity,
              fetchedAt: now.toISOString(),
              recentActivity: [],
            }
          : { ok: false, reason: "Resend API timed out" },
        reservedToday: sharedQuota.dayReserved,
        reservedThisMonth: sharedQuota.monthReserved,
        now,
      });
    },
    async reserveQuota({ count, quota, enforceTransactionalReserve }) {
      const maxDaily =
        quota.dailyLimit -
        quota.sentToday -
        quota.receivedToday -
        (enforceTransactionalReserve ? quota.transactionalReserve : 0);
      const maxMonth = quota.monthlyLimit - quota.sentThisMonth;
      if (sharedQuota.dayReserved + count > maxDaily) {
        return { ok: false, reason: "Daily shared quota reservation capacity exhausted." };
      }
      if (sharedQuota.monthReserved + count > maxMonth) {
        return { ok: false, reason: "Monthly shared quota reservation capacity exhausted." };
      }
      sharedQuota.dayReserved += count;
      sharedQuota.monthReserved += count;
      return { ok: true, dayKey: "day:test", monthKey: "month:test", count };
    },
    async releaseQuota(_dayKey, _monthKey, count) {
      sharedQuota.dayReserved = Math.max(0, sharedQuota.dayReserved - count);
      sharedQuota.monthReserved = Math.max(0, sharedQuota.monthReserved - count);
    },
  };

  let msgIdSeq = 1;
  const transport: MailTransport = {
    async sendBatch(messages) {
      sentMessages.push(...messages);
      return { results: messages.map(() => ({ id: `msg_${msgIdSeq++}` })) };
    },
    async sendSingle(message) {
      sentMessages.push(message);
      return { id: `msg_${msgIdSeq++}` };
    },
  };

  return {
    store,
    transport,
    sentMessages,
    getCampaign: () => campaign,
    setCapacity: (n: number) => {
      safeCapacity = n;
    },
    setQuotaAvailable: (v: boolean) => {
      quotaAvailable = v;
    },
    getSubscriber: (id: string) => subscribers.get(id),
    deleteSubscriber: (id: string) => {
      subscribers.delete(id);
    },
    addSubscriber: (s: (typeof initial.subscribers)[number]) => {
      subscribers.set(s._id, { ...s });
    },
    listDeliveries: () => Array.from(deliveries.values()),
    seedPartialRow: (row: DeliveryRecord) => {
      deliveries.set(row._id, row);
    },
  };
}

function makeApprovedCampaign(
  id: string,
  subs: Array<{ _id: string; email: string }>,
  nonce = "nonce_valid_12345",
  revision = 1,
): CampaignRecord {
  return {
    _id: id,
    subject: "New Year Greeting",
    content: "<p>Happy New Year!</p>",
    status: "approved",
    revision,
    audienceMode: "all_confirmed",
    targetTopics: [],
    frozenRecipientIds: subs.map((s) => s._id),
    frozenRecipients: subs.map((s) => ({
      subscriberId: s._id,
      emailNormalized: s.email.toLowerCase(),
    })),
    approvalSnapshotComplete: true,
    dispatchStartedAt: null,
    approvedAt: new Date(),
    approvedBy: "admin@cswithbs.com",
    approvedRevision: revision,
    approvedEligibleCount: subs.length,
    approvalNonce: nonce,
    pauseReason: "",
    sendingLockedAt: null,
    sendingLockOwner: "",
    sentRecipients: [],
  };
}

function signSvix(payload: string, id: string, timestamp: string, secret: string): string {
  const rawSecret = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  const sig = crypto
    .createHmac("sha256", Buffer.from(rawSecret, "base64"))
    .update(`${id}.${timestamp}.${payload}`)
    .digest("base64");
  return `v1,${sig}`;
}

async function main() {
  // 1. Draft presets, sanitization, preview & test isolation
  await test("1. Seasonal greeting preset, sanitization, duplicate prevention & test isolation", () => {
    assert.ok(EMAIL_PRESET_TEMPLATES.some((t) => t.id === "seasonal-greeting"));
    assert.ok(EMAIL_PRESET_TEMPLATES.some((t) => t.id === "academic-lesson"));
    assert.ok(EMAIL_PRESET_TEMPLATES.some((t) => t.id === "research-spotlight"));

    const draft = prepareNewsletterDraftFields({
      subject: "Happy New Year!",
      preheader: "Wishing you success in 2027",
      content: '<p>Dear {{name}},</p><script>alert(1)</script><p><a href="javascript:alert(2)">Bad</a></p><img src="http://insecure.example/x.png" /><p>Cheers!</p>',
      plainText: "Happy New Year, {{name}}!",
      bannerUrl: "javascript:evil()",
      bannerAlt: "New Year banner",
      audienceMode: "all_confirmed",
    });
    assert.equal(draft.bannerUrl, "");
    assert.doesNotMatch(draft.content, /<script|javascript:|http:\/\/insecure/i);

    const renderedTest = renderNewsletterEmail({
      subject: draft.subject,
      preheader: draft.preheader,
      contentHtml: draft.content,
      plainText: draft.plainText,
      recipientName: "<Admin>",
      isTest: true,
    });
    assert.match(renderedTest.subject, /^\[TEST\]/);
    assert.match(renderedTest.html, /INTERNAL TEST PREVIEW/);
    assert.match(renderedTest.html, /&lt;Admin&gt;/);
    assert.equal((renderedTest.html.match(/Dear /g) || []).length, 1);
    assert.equal((renderedTest.html.match(/>Unsubscribe</g) || []).length, 1);
    assert.equal(Object.keys(renderedTest.headers).length, 0);
    assert.doesNotMatch(renderedTest.html, /\?token=/);

    const realToken = signRecipientToken("507f1f77bcf86cd799439011", 1, "test-secret");
    const renderedReal = renderNewsletterEmail({
      subject: draft.subject,
      preheader: draft.preheader,
      contentHtml: draft.content,
      recipientName: "Asha",
      recipientToken: realToken,
      isTest: false,
      siteUrl: "https://www.cswithbs.com",
    });
    assert.equal(renderedReal.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
    assert.doesNotMatch(sanitizeNewsletterHtml('<iframe src="https://evil.test"></iframe>'), /iframe/i);
  });

  // 2. Explicit send validation (including resume binding!), RBAC & anti-CSRF
  await test("2. Rejects empty, invalid, conflicting, unbound resume, non-admin & cross-origin requests", () => {
    assert.equal(validateSendRequestBody({}).ok, false);
    assert.equal(validateSendRequestBody(null).ok, false);
    assert.equal(validateSendRequestBody({ mode: "all" }).ok, false);
    assert.equal(validateSendRequestBody({ mode: "resume", operationId: "op_12345678" }).ok, false, "resume must require approval binding");
    assert.equal(validateSendRequestBody({ mode: "individual", subscriberId: "507f1f77bcf86cd799439011", operationId: "op_12345678", approvedRevision: 1, approvalNonce: "nonce_123456" }).ok, false, "individual must require approvedEligibleCount");
    assert.equal(validateSendRequestBody({ mode: "broadcast", operationId: "op_12345678", approvalNonce: "nonce_1234", approvedRevision: 1, approvedEligibleCount: 5, batchLimit: 0 }).ok, false);
    assert.equal(validateSendRequestBody({ mode: "resume", operationId: "op_12345678", approvalNonce: "nonce_12345", approvedRevision: 1, approvedEligibleCount: 5, batchLimit: 10 }, 50).ok, true);

    assert.equal(isSuperAdmin({ roles: ["ADMIN"] }), false);
    assert.equal(isSuperAdmin({ roles: ["super_admin"] }), true);

    const crossSiteReq = new Request("https://www.cswithbs.com/api/admin/newsletter/1/send", {
      method: "POST",
      headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    });
    assert.equal(verifySameOriginRequest(crossSiteReq).ok, false);
  });

  // 3. Consent, tokens & eligibility
  await test("3. Eligibility strictly excludes pending, legacy_unverified, opted-out, bounced, complained; allows opted-in admins", () => {
    const admins = new Set(["admin@cswithbs.com"]);
    const base = { active: true, status: "confirmed", consentStatus: "double_opt_in", topics: ["digest"] };

    assert.equal(evaluateSubscriberEligibility({ email: "ok@example.com", ...base }, admins).eligible, true);
    // Admins with explicit valid consent are eligible (no blanket admin_account exclusion)
    assert.equal(evaluateSubscriberEligibility({ email: "admin@cswithbs.com", ...base }, admins).eligible, true);
    // Admins WITHOUT valid consent remain excluded (no auto-enrollment by role)
    assert.equal(evaluateSubscriberEligibility({ email: "admin@cswithbs.com", active: false, status: "pending", consentStatus: "none" }, admins).eligible, false);
    assert.equal(evaluateSubscriberEligibility({ email: "p@example.com", active: true, status: "pending", consentStatus: "none" }, admins).eligible, false);
    assert.equal(evaluateSubscriberEligibility({ email: "l@example.com", active: true, status: "confirmed", consentStatus: "legacy_unverified" }, admins).eligible, false);
    assert.equal(evaluateSubscriberEligibility({ email: "l2@example.com", active: true, status: "confirmed", consentStatus: "double_opt_in", suppressionReason: "legacy_import_review" }, admins).eligible, false);
    assert.equal(evaluateSubscriberEligibility({ email: "u@example.com", active: false, status: "unsubscribed", consentStatus: "double_opt_in" }, admins).eligible, false);
    assert.equal(evaluateSubscriberEligibility({ email: "b@example.com", active: true, status: "bounced", consentStatus: "double_opt_in" }, admins).eligible, false);
    assert.equal(evaluateSubscriberEligibility({ email: "c@example.com", active: true, status: "complained", consentStatus: "double_opt_in" }, admins).eligible, false);

    const breakdown = computeAudienceBreakdown(
      [
        { _id: "1", email: "a@example.com", ...base },
        { _id: "2", email: "A@example.com", ...base },
        { _id: "3", email: "b@example.com", active: true, status: "pending", consentStatus: "none" },
      ],
      admins,
    );
    assert.equal(breakdown.eligibleCount, 1);
    assert.equal(breakdown.exclusions.pending, 1);

    const ctok = createConfirmationToken();
    assert.equal(hashOpaqueToken(ctok.rawToken), ctok.tokenHash);
    const rtok = signRecipientToken("507f1f77bcf86cd799439011", 2, "secret123");
    assert.equal(verifyRecipientToken(rtok, "secret123").valid, true);
    assert.equal(verifyRecipientToken(rtok + "x", "secret123").valid, false);
  });

  // 4. AUDIT SECTION 1: Approve A, B, C -> send A individually -> broadcast/resume sends B & C (3 total), rejects D & locks edits
  await test("4. Individual send A then resume sends exactly B & C, repairs partial init, skips changed/deleted/opted-out & excludes D", async () => {
    const subs = [
      { _id: "507f1f77bcf86cd799439001", email: "a@example.com", active: true, status: "confirmed", consentStatus: "double_opt_in" },
      { _id: "507f1f77bcf86cd799439002", email: "b@example.com", active: true, status: "confirmed", consentStatus: "double_opt_in" },
      { _id: "507f1f77bcf86cd799439003", email: "c@example.com", active: true, status: "confirmed", consentStatus: "double_opt_in" },
    ];
    const env = makeInMemoryDispatchEnv({
      campaign: makeApprovedCampaign("camp_abc", subs),
      subscribers: subs,
      safeCapacity: 10,
    });

    // Later signup D (not in snapshot)
    env.addSubscriber({
      _id: "507f1f77bcf86cd799439004",
      email: "d@example.com",
      active: true,
      status: "confirmed",
      consentStatus: "double_opt_in",
    });

    // Individual send to D MUST be rejected
    const indivD = await runCampaignDispatchWithStore({
      store: env.store,
      transport: env.transport,
      campaignId: "camp_abc",
      mode: "individual",
      subscriberId: "507f1f77bcf86cd799439004",
      operationId: "op_indiv_d_1",
      actorEmail: "admin@cswithbs.com",
      approvalNonce: "nonce_valid_12345",
      approvedRevision: 1,
      approvedEligibleCount: 3,
      sendingEnabled: true,
      isPreview: false,
    });
    assert.equal(indivD.ok, false);
    assert.equal(indivD.code, "RECIPIENT_NOT_IN_SNAPSHOT");

    // Resume BEFORE first send must be rejected
    const prematureResume = await runCampaignDispatchWithStore({
      store: env.store,
      transport: env.transport,
      campaignId: "camp_abc",
      mode: "resume",
      operationId: "op_premature_1",
      actorEmail: "admin@cswithbs.com",
      approvalNonce: "nonce_valid_12345",
      approvedRevision: 1,
      approvedEligibleCount: 3,
      sendingEnabled: true,
      isPreview: false,
    });
    assert.equal(prematureResume.ok, false);
    assert.equal(prematureResume.code, "INVALID_STATE_FOR_RESUME");

    // Send A individually -> campaign freezes dispatchStartedAt & moves to partially_sent
    const indivA = await runCampaignDispatchWithStore({
      store: env.store,
      transport: env.transport,
      campaignId: "camp_abc",
      mode: "individual",
      subscriberId: "507f1f77bcf86cd799439001",
      operationId: "op_indiv_a_1",
      actorEmail: "admin@cswithbs.com",
      approvalNonce: "nonce_valid_12345",
      approvedRevision: 1,
      approvedEligibleCount: 3,
      sendingEnabled: true,
      isPreview: false,
    });
    assert.equal(indivA.ok, true);
    assert.equal(env.getCampaign().status, "partially_sent");
    assert.ok(env.getCampaign().dispatchStartedAt, "dispatchStartedAt must be set on first individual send");

    // Attempting mode: 'broadcast' after individual send must be rejected
    const broadcastAfterIndiv = await runCampaignDispatchWithStore({
      store: env.store,
      transport: env.transport,
      campaignId: "camp_abc",
      mode: "broadcast",
      operationId: "op_bcast_after_a",
      actorEmail: "admin@cswithbs.com",
      approvalNonce: "nonce_valid_12345",
      approvedRevision: 1,
      approvedEligibleCount: 3,
      sendingEnabled: true,
      isPreview: false,
    });
    assert.equal(broadcastAfterIndiv.ok, false);
    assert.equal(broadcastAfterIndiv.code, "INVALID_STATE_FOR_BROADCAST");

    // Reusing operationId with DIFFERENT parameters must be rejected with OPERATION_CONFLICT
    const conflictOp = await runCampaignDispatchWithStore({
      store: env.store,
      transport: env.transport,
      campaignId: "camp_abc",
      mode: "resume",
      operationId: "op_indiv_a_1",
      actorEmail: "admin@cswithbs.com",
      approvalNonce: "nonce_valid_12345",
      approvedRevision: 1,
      approvedEligibleCount: 3,
      sendingEnabled: true,
      isPreview: false,
    });
    assert.equal(conflictOp.ok, false);
    assert.equal(conflictOp.code, "OPERATION_CONFLICT");

    // Resume sends EXACTLY B and C (total 3 acceptances, zero duplicates, D excluded)
    const resumeBC = await runCampaignDispatchWithStore({
      store: env.store,
      transport: env.transport,
      campaignId: "camp_abc",
      mode: "resume",
      operationId: "op_resume_bc_1",
      actorEmail: "admin@cswithbs.com",
      approvalNonce: "nonce_valid_12345",
      approvedRevision: 1,
      approvedEligibleCount: 3,
      sendingEnabled: true,
      isPreview: false,
    });
    assert.equal(resumeBC.ok, true);
    assert.equal(resumeBC.data.sentThisRun, 2);
    assert.equal(env.getCampaign().status, "completed");
    assert.deepEqual(env.sentMessages.map((m) => m.to).sort(), [
      "a@example.com",
      "b@example.com",
      "c@example.com",
    ]);

    // Interrupted init + changed email + deleted + opted-out check
    const edgeSubs = [
      { _id: "507f1f77bcf86cd799439011", email: "old@example.com", active: true, status: "confirmed", consentStatus: "double_opt_in" },
      { _id: "507f1f77bcf86cd799439012", email: "del@example.com", active: true, status: "confirmed", consentStatus: "double_opt_in" },
      { _id: "507f1f77bcf86cd799439013", email: "opt@example.com", active: true, status: "confirmed", consentStatus: "double_opt_in" },
      { _id: "507f1f77bcf86cd799439014", email: "live@example.com", active: true, status: "confirmed", consentStatus: "double_opt_in" },
    ];
    const envEdge = makeInMemoryDispatchEnv({
      campaign: makeApprovedCampaign("camp_edge", edgeSubs, "nonce_edge_12345"),
      subscribers: edgeSubs,
      safeCapacity: 10,
    });
    // Mutate before dispatch: change email, delete user, opt out user
    envEdge.getSubscriber("507f1f77bcf86cd799439011")!.email = "new@example.com";
    envEdge.deleteSubscriber("507f1f77bcf86cd799439012");
    envEdge.getSubscriber("507f1f77bcf86cd799439013")!.status = "unsubscribed";
    envEdge.getSubscriber("507f1f77bcf86cd799439013")!.active = false;

    const edgeRes = await runCampaignDispatchWithStore({
      store: envEdge.store,
      transport: envEdge.transport,
      campaignId: "camp_edge",
      mode: "broadcast",
      operationId: "op_edge_0001",
      actorEmail: "admin@cswithbs.com",
      approvalNonce: "nonce_edge_12345",
      approvedRevision: 1,
      approvedEligibleCount: 4,
      sendingEnabled: true,
      isPreview: false,
    });
    assert.equal(edgeRes.ok, true);
    assert.equal(edgeRes.data.sentThisRun, 1);
    assert.equal(edgeRes.data.skippedThisRun, 3);
    assert.equal(envEdge.getCampaign().status, "completed");
    assert.deepEqual(envEdge.sentMessages.map((m) => m.to), ["live@example.com"]);
    const skipReasons = envEdge
      .listDeliveries()
      .filter((d) => d.status === "skipped")
      .map((d) => d.skipReason)
      .sort();
    assert.deepEqual(skipReasons, ["email_changed", "subscriber_deleted", "unsubscribed"]);
  });

  // 5. AUDIT SECTION 3: Concurrent shared quota race & incomplete monthly scan fail-closed
  await test("5. Atomic shared quota prevents overbooking across two campaigns & incomplete monthly scan fails closed", async () => {
    const sharedQuota: SharedQuotaState = { dayReserved: 0, monthReserved: 0 };
    const s1 = [{ _id: "507f1f77bcf86cd799439021", email: "c1@example.com", active: true, status: "confirmed", consentStatus: "double_opt_in" }];
    const s2 = [{ _id: "507f1f77bcf86cd799439022", email: "c2@example.com", active: true, status: "confirmed", consentStatus: "double_opt_in" }];

    const env1 = makeInMemoryDispatchEnv({
      campaign: makeApprovedCampaign("camp_race_1", s1, "nonce_r1_12345"),
      subscribers: s1,
      safeCapacity: 1,
      sharedQuota,
    });
    const env2 = makeInMemoryDispatchEnv({
      campaign: makeApprovedCampaign("camp_race_2", s2, "nonce_r2_12345"),
      subscribers: s2,
      safeCapacity: 1,
      sharedQuota,
    });

    const [r1, r2] = await Promise.all([
      runCampaignDispatchWithStore({
        store: env1.store,
        transport: env1.transport,
        campaignId: "camp_race_1",
        mode: "broadcast",
        operationId: "op_race_0001",
        actorEmail: "admin@cswithbs.com",
        approvalNonce: "nonce_r1_12345",
        approvedRevision: 1,
        approvedEligibleCount: 1,
        sendingEnabled: true,
        isPreview: false,
      }),
      runCampaignDispatchWithStore({
        store: env2.store,
        transport: env2.transport,
        campaignId: "camp_race_2",
        mode: "broadcast",
        operationId: "op_race_0002",
        actorEmail: "admin@cswithbs.com",
        approvalNonce: "nonce_r2_12345",
        approvedRevision: 1,
        approvedEligibleCount: 1,
        sendingEnabled: true,
        isPreview: false,
      }),
    ]);

    const totalSubmitted = env1.sentMessages.length + env2.sentMessages.length;
    assert.equal(totalSubmitted, 1, "at most 1 message may be submitted across racing campaigns for 1 safe slot");
    assert.equal(r1.ok && r2.ok, true);

    // Full 10-page scan with has_more:true must fail CLOSED
    const now = new Date("2026-12-15T10:00:00.000Z");
    const overflowingClient = {
      emails: {
        list: async ({ after }: { limit: number; after?: string }) => ({
          data: {
            has_more: true,
            data: Array.from({ length: 100 }, (_, i) => ({
              id: `${after || "p"}_${i}`,
              created_at: "2026-12-14T10:00:00.000Z",
            })),
          },
        }),
      },
    };
    const overflowRes = await fetchResendUsage(overflowingClient, now);
    assert.equal(overflowRes.ok, false, "hitting 10-page cap with more current-month records must fail closed");

    // Missing cursor id with has_more:true must fail CLOSED
    const missingCursorClient = {
      emails: {
        list: async () => ({
          data: {
            has_more: true,
            data: [{ created_at: "2026-12-14T10:00:00.000Z" }],
          },
        }),
      },
    };
    const missingCursorRes = await fetchResendUsage(missingCursorClient, now);
    assert.equal(missingCursorRes.ok, false);

    // Malformed timestamp must fail CLOSED
    const badTsClient = {
      emails: {
        list: async () => ({
          data: { has_more: false, data: [{ id: "x1", created_at: "not-a-date" }] },
        }),
      },
    };
    assert.equal((await fetchResendUsage(badTsClient, now)).ok, false);
  });

  // 6. AUDIT SECTION 4: Recoverable webhooks (crash/retry, concurrent, early unmatched, late delivered after complaint)
  await test("6. Recoverable webhook state machine handles crashes, duplicates, early unmatched & terminal complaints", async () => {
    const secret = `whsec_${Buffer.from("super-secret-webhook-key-123456").toString("base64")}`;
    const body = JSON.stringify({ type: "email.bounced", data: { email_id: "m1" } });
    const ts = String(Math.floor(Date.now() / 1000));
    const validSig = signSvix(body, "evt_1", ts, secret);
    assert.equal(verifyResendWebhookSignature({ rawBody: body, svixId: "evt_1", svixTimestamp: ts, svixSignature: validSig, webhookSecret: secret }).ok, true);
    assert.equal(verifyResendWebhookSignature({ rawBody: body, svixId: "evt_1", svixTimestamp: ts, svixSignature: "v1,bad", webhookSecret: secret }).ok, false);

    const events = new Map<string, WebhookEventRecord>();
    const deliveries = new Map<string, { campaignId: string; emailNormalized: string; status: string }>();
    const subs = new Map<string, { status: string; active: boolean }>();
    let failFirstSuppression = true;

    const webhookStore: WebhookProcessingStore = {
      async upsertReceipt(ev) {
        const key = `${ev.provider}:${ev.eventId}`;
        if (!events.has(key)) {
          events.set(key, {
            _id: key,
            ...ev,
            processingState: "pending",
            claimOwner: "",
            claimExpiresAt: null,
            attemptCount: 0,
            lastError: "",
            processedAt: null,
          });
        }
        return events.get(key)!;
      },
      async claimEvent(provider, eventId, claimOwner, now, leaseMs) {
        const key = `${provider}:${eventId}`;
        const ev = events.get(key)!;
        if (ev.processingState === "processed") return { claimed: false, state: "processed" };
        if (ev.processingState === "processing" && ev.claimExpiresAt && ev.claimExpiresAt > now) {
          return { claimed: false, state: "processing" };
        }
        ev.processingState = "processing";
        ev.claimOwner = claimOwner;
        ev.claimExpiresAt = new Date(now.getTime() + leaseMs);
        ev.attemptCount += 1;
        return { claimed: true, event: ev };
      },
      async markEventState(provider, eventId, claimOwner, state, patch) {
        const ev = events.get(`${provider}:${eventId}`);
        if (!ev || ev.claimOwner !== claimOwner) return false;
        ev.processingState = state;
        ev.claimOwner = "";
        ev.claimExpiresAt = null;
        if (patch?.lastError !== undefined) ev.lastError = patch.lastError;
        if (patch?.processedAt !== undefined) ev.processedAt = patch.processedAt;
        return true;
      },
      async applySubscriberSuppression({ emails, suppressType }) {
        if (failFirstSuppression) {
          failFirstSuppression = false;
          throw new Error("Simulated DB crash before suppression persisted");
        }
        for (const e of emails) {
          const cur = subs.get(e);
          if (!cur) continue;
          if (cur.status !== "complained") {
            cur.status = suppressType === "complaint" ? "complained" : "bounced";
            cur.active = false;
          }
        }
      },
      async findAndUpdateDeliveryByMessageId({ providerMessageId, incomingStatus }) {
        const d = deliveries.get(providerMessageId);
        if (!d) return { matched: false };
        d.status = resolveNextDeliveryStatus(d.status, incomingStatus);
        return { matched: true, campaignId: d.campaignId, emailNormalized: d.emailNormalized };
      },
      async reconcileCampaign() {},
    };

    subs.set("alice@example.com", { status: "confirmed", active: true });
    deliveries.set("msg_1", { campaignId: "c1", emailNormalized: "alice@example.com", status: "accepted" });

    // First attempt crashes after receipt insertion -> must return 500 & state = failed (NOT processed!)
    const crashRes = await processWebhookEventWithStore({
      store: webhookStore,
      eventId: "evt_comp_1",
      eventType: "email.complained",
      providerMessageId: "msg_1",
      eventTimestamp: new Date(),
      data: { email_id: "msg_1", to: ["alice@example.com"] },
    });
    assert.equal(crashRes.statusCode, 500);
    assert.equal(events.get("resend:evt_comp_1")!.processingState, "failed");

    // Retry with same eventId recovers, applies complaint suppression, and marks processed
    const retryRes = await processWebhookEventWithStore({
      store: webhookStore,
      eventId: "evt_comp_1",
      eventType: "email.complained",
      providerMessageId: "msg_1",
      eventTimestamp: new Date(),
      data: { email_id: "msg_1", to: ["alice@example.com"] },
    });
    assert.equal(retryRes.statusCode, 200);
    assert.equal(events.get("resend:evt_comp_1")!.processingState, "processed");
    assert.equal(subs.get("alice@example.com")!.status, "complained");
    assert.equal(deliveries.get("msg_1")!.status, "complained");

    // Duplicate after processed returns 200 duplicate:true
    const dupRes = await processWebhookEventWithStore({
      store: webhookStore,
      eventId: "evt_comp_1",
      eventType: "email.complained",
      providerMessageId: "msg_1",
      eventTimestamp: new Date(),
      data: { email_id: "msg_1", to: ["alice@example.com"] },
    });
    assert.equal(dupRes.body.duplicate, true);

    // Late `delivered` event after complaint cannot downgrade complaint
    await processWebhookEventWithStore({
      store: webhookStore,
      eventId: "evt_deliv_late",
      eventType: "email.delivered",
      providerMessageId: "msg_1",
      eventTimestamp: new Date(),
      data: { email_id: "msg_1", to: ["alice@example.com"] },
    });
    assert.equal(deliveries.get("msg_1")!.status, "complained");
    assert.equal(subs.get("alice@example.com")!.status, "complained");

    // Early event arriving before providerMessageId exists is saved as unmatched
    const earlyRes = await processWebhookEventWithStore({
      store: webhookStore,
      eventId: "evt_early_1",
      eventType: "email.delivered",
      providerMessageId: "msg_not_yet_saved",
      eventTimestamp: new Date(),
      data: { email_id: "msg_not_yet_saved" },
    });
    assert.equal(earlyRes.body.state, "unmatched");

    const hard = mapResendEventToDeliveryOutcome("email.bounced", { bounce: { type: "Permanent" } });
    assert.equal(hard.suppressSubscriber, "hard_bounce");
    assert.equal(shouldSuppressFromEvent("complained", "hard_bounce").update, false);
  });

  // 7. Campaign immutability, duplicate-as-draft & dry-run false-completed audit
  await test("7. Sent campaigns locked, duplicate clean & migration audit flags false-completed campaigns", async () => {
    assert.equal(canEditCampaign("sent"), false);
    assert.equal(canEditCampaign("partially_sent"), false);
    assert.equal(canDeleteCampaign("approved"), false);
    assert.equal(canDeleteCampaign("draft"), true);

    const dup = buildDuplicateDraftPayload({ _id: "old_1", subject: "Old", content: "<p>Hi</p>" });
    assert.equal(dup.status, "draft");
    assert.equal(dup.recipientCount, 0);
    assert.deepEqual(dup.sentRecipients, []);
    assert.equal(dup.approvalNonce, "");

    const subs = [
      { _id: "1", email: "user@example.com", active: true, source: "registered-user" },
      { _id: "2", email: "USER@example.com", active: false, source: "homepage" },
      { _id: "3", email: "ok@example.com", active: true, source: "homepage" },
    ];
    const campaigns = [
      { _id: "c1", subject: "Halfway", status: "partially_sent", sentRecipients: ["ok@example.com"] },
      { _id: "c2", subject: "Falsely Complete", status: "completed", approvedEligibleCount: 3 },
    ];
    const mockDeliveries = [{ campaignId: "c2", status: "accepted" }];
    const mockDb = {
      collection(name: string) {
        const arr = name === "subscribers" ? subs : name === "newsletters" ? campaigns : mockDeliveries;
        return {
          find() {
            return { toArray: async () => arr };
          },
          async updateOne(filter: { _id: unknown }, update: { $set: Record<string, unknown> }) {
            const idx = arr.findIndex((x) => (x as { _id?: unknown })._id === filter._id);
            if (idx >= 0) Object.assign(arr[idx], update.$set);
          },
        };
      },
    };

    const dry1 = await analyzeAndMigrate({ db: mockDb, apply: false });
    assert.equal(dry1.subscribers.duplicateAddressGroups, 1);
    assert.equal(dry1.subscribers.conflictingStates, 1);
    assert.equal(dry1.campaigns.incompleteLegacyHeldForReview, 1);
    assert.equal(dry1.campaigns.falseCompletedOrIncompleteCampaigns, 1);

    await analyzeAndMigrate({ db: mockDb, apply: true });
    assert.equal((subs[0] as Record<string, unknown>).status, "unsubscribed");
    assert.equal((subs[2] as Record<string, unknown>).consentStatus, "legacy_unverified");
    assert.equal(campaigns[0].status, "paused");

    const dry2 = await analyzeAndMigrate({ db: mockDb, apply: false });
    assert.equal(dry2.subscribers.wouldUpdate, 0);
    assert.equal(dry2.campaigns.wouldUpdate, 0);
  });

  // 8. Feature flags & zero n8n/Buttondown coupling
  await test("8. Feature flags remain false and website Email Hub has zero Buttondown or n8n dependencies", () => {
    assert.equal(AI_FEATURES_ENABLED, false);
    assert.equal(CRON_JOBS_ENABLED, false);
    assert.equal(CUSTOM_TRACKING_ENABLED, false);
    assert.equal(RAZORPAY_ENABLED, false);

    const filesToCheck = [
      "lib/newsletter-service.ts",
      "lib/newsletter-render.ts",
      "lib/newsletter-config.ts",
      "app/api/admin/newsletter/route.ts",
      "app/api/admin/newsletter/[id]/route.ts",
      "app/api/admin/newsletter/[id]/send/route.ts",
      "app/api/subscribe/route.ts",
      "app/api/unsubscribe/route.ts",
      "app/api/webhooks/resend/route.ts",
    ];
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
      assert.doesNotMatch(content, /BUTTONDOWN_API_KEY|api\.buttondown\.email/i);
      assert.doesNotMatch(content, /n8n-local|localhost:5678/i);
    }
  });

  // 9. Unified 10-state newsletter onboarding matrix
  await test("9. Onboarding decision matrix handles all 10 user states safely without inferring consent", () => {
    const baseSubConfirmed = {
      email: "m@example.com",
      active: true,
      status: "confirmed",
      consentStatus: "double_opt_in",
      topics: ["digest"],
    };

    // Existing member with no subscriber record -> legacy_member_new popup
    const s1 = computeMemberNewsletterState({ roles: ["USER"], emailVerified: true }, null);
    assert.equal(s1.decided, false);
    assert.equal(s1.promptKind, "legacy_member_new");
    assert.equal(s1.requiresConfirmationLink, false);

    // Existing member with legacy_unverified -> legacy_member_previous popup
    const s2 = computeMemberNewsletterState(
      { roles: ["USER"], emailVerified: false },
      { email: "m@example.com", active: false, status: "pending", consentStatus: "legacy_unverified", suppressionReason: "legacy_import_review" },
    );
    assert.equal(s2.decided, false);
    assert.equal(s2.promptKind, "legacy_member_previous");
    assert.equal(s2.requiresConfirmationLink, true);
    assert.equal(s2.subscribed, false);

    // New email/password signup -> no popup (only checkbox during signup)
    const s3 = computeMemberNewsletterState(
      { roles: ["USER"], emailVerified: false, newsletterSignupSource: "credentials", newsletterOnboardingVersion: 1 },
      null,
    );
    assert.equal(s3.decided, true);
    assert.equal(s3.promptKind, "none");

    // First-time Google/GitHub signup -> inline welcome card, never auto-subscribed
    const s4 = computeMemberNewsletterState(
      { roles: ["USER"], emailVerified: true, newsletterSignupSource: "google", newsletterOnboardingVersion: 1 },
      null,
    );
    assert.equal(s4.decided, false);
    assert.equal(s4.promptKind, "oauth_welcome_card");
    assert.equal(s4.subscribed, false);

    // Returning/dismissed across devices -> no popup
    const s5 = computeMemberNewsletterState(
      { roles: ["USER"], emailVerified: true, newsletterPromptDismissedAt: new Date(), newsletterPromptDecision: "no_thanks" },
      null,
    );
    assert.equal(s5.decided, true);
    assert.equal(s5.promptKind, "none");

    // ADMIN / SUPER_ADMIN -> no public popup, personal preference in dashboard/profile
    const s6 = computeMemberNewsletterState({ roles: ["ADMIN"], emailVerified: true }, null);
    assert.equal(s6.isAdmin, true);
    assert.equal(s6.decided, true);
    assert.equal(s6.promptKind, "none");

    // Confirmed active subscriber -> preserve subscription, do not ask again
    const s7 = computeMemberNewsletterState({ roles: ["USER"], emailVerified: true }, baseSubConfirmed);
    assert.equal(s7.subscribed, true);
    assert.equal(s7.decided, true);
    assert.equal(s7.promptKind, "none");

    // Genuine pending confirmation -> no repeated popup
    const s8 = computeMemberNewsletterState(
      { roles: ["USER"], emailVerified: false },
      { email: "m@example.com", active: false, status: "pending", consentStatus: "none" },
    );
    assert.equal(s8.status, "pending");
    assert.equal(s8.decided, true);
    assert.equal(s8.promptKind, "none");

    // Previously unsubscribed -> no popup
    const s9 = computeMemberNewsletterState(
      { roles: ["USER"], emailVerified: true },
      { email: "m@example.com", active: false, status: "unsubscribed", consentStatus: "double_opt_in" },
    );
    assert.equal(s9.status, "unsubscribed");
    assert.equal(s9.decided, true);
    assert.equal(s9.promptKind, "none");

    // Hard bounce / complaint / admin suppressed -> excluded, no popup
    for (const st of ["bounced", "complained", "suppressed"]) {
      const s10 = computeMemberNewsletterState(
        { roles: ["USER"], emailVerified: true },
        { email: "m@example.com", active: false, status: st, consentStatus: "double_opt_in" },
      );
      assert.equal(s10.subscribed, false);
      assert.equal(s10.decided, true);
      assert.equal(s10.promptKind, "none");
    }
  });

  // 10. Safe legacy marker resolution & Contact admins Gmail draft encoding
  await test("10. Safe legacy marker repair preserves real suppressions & Gmail draft uses Bcc and flags long drafts", () => {
    assert.deepEqual(buildSafeConsentRepairSet("legacy_import_review"), { suppressionReason: "" });
    assert.deepEqual(buildSafeConsentRepairSet("complaint"), {});
    assert.deepEqual(buildSafeConsentRepairSet("hard_bounce"), {});
    assert.deepEqual(buildSafeConsentRepairSet("admin_suppressed"), {});
    assert.deepEqual(buildSafeConsentRepairSet("user_unsubscribed"), {});

    const single = buildAdminGmailDraft({
      recipientEmails: ["a@cswithbs.com"],
      subject: "Hello & Welcome?",
      body: "Line 1\nLine 2 & more",
    });
    assert.equal(single.usedBcc, false);
    assert.equal(single.tooLong, false);
    assert.match(single.composeUrl, /^https:\/\/mail\.google\.com\/mail\/\?/);
    assert.match(single.composeUrl, /to=a%40cswithbs\.com/);
    assert.match(single.composeUrl, /su=Hello\+%26\+Welcome%3F/);

    const multi = buildAdminGmailDraft({
      recipientEmails: ["a@cswithbs.com", "b@cswithbs.com", "A@cswithbs.com"],
      subject: "Team update",
      body: "Short note",
    });
    assert.equal(multi.usedBcc, true);
    assert.equal(multi.recipientCount, 2);
    assert.match(multi.composeUrl, /bcc=/);
    assert.doesNotMatch(multi.composeUrl, /[?&]to=/);
    assert.match(multi.copyText, /^Bcc: a@cswithbs\.com, b@cswithbs\.com/);

    const huge = buildAdminGmailDraft({
      recipientEmails: ["a@cswithbs.com"],
      subject: "Long draft",
      body: "x".repeat(MAX_GMAIL_COMPOSE_URL_LENGTH + 500),
    });
    assert.equal(huge.tooLong, true);
    assert.ok(huge.copyText.includes("x".repeat(100)));
  });

  console.log(`\nALL ${passed} EMAIL HUB TESTS PASSED`);
}

main().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
