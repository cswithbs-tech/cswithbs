import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  EMAIL_PRESET_TEMPLATES,
} from "../lib/emailPresets";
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
import { computeQuotaSummary } from "../lib/newsletter-quota";
import {
  type MailMessage,
  type MailTransport,
  resolveNextDeliveryStatus,
} from "../lib/newsletter-dispatch";
import {
  mapResendEventToDeliveryOutcome,
  shouldSuppressFromEvent,
  verifyResendWebhookSignature,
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
import { analyzeAndMigrate } from "../scripts/migrate-email-hub.mjs";

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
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
}) {
  let campaign: CampaignRecord = {
    ...initial.campaign,
    frozenRecipientIds: [...initial.campaign.frozenRecipientIds],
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

  const sentMessages: MailMessage[] = [];

  const store: DispatchStore = {
    async getCampaign(id) {
      return campaign._id === id
        ? {
            ...campaign,
            frozenRecipientIds: [...campaign.frozenRecipientIds],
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
    async updateCampaign(campaignId, patch, addSentEmails) {
      if (campaign._id !== campaignId) return;
      campaign = { ...campaign, ...(patch as Partial<CampaignRecord>) };
      if (addSentEmails?.length) {
        campaign.sentRecipients = Array.from(
          new Set([...campaign.sentRecipients, ...addSentEmails]),
        );
      }
    },
    async ensureDeliveryRows(campaignId, rows) {
      for (const r of rows) {
        const exists = Array.from(deliveries.values()).some(
          (d) =>
            d.campaignId === campaignId &&
            (d.subscriberId === r.subscriberId || d.emailNormalized === r.emailNormalized),
        );
        if (exists) continue;
        const id = `del_${deliverySeq++}`;
        deliveries.set(id, {
          _id: id,
          campaignId,
          subscriberId: r.subscriberId,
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
    async listDeliveries(campaignId) {
      return Array.from(deliveries.values())
        .filter((d) => d.campaignId === campaignId)
        .map((d) => ({ ...d }));
    },
    async updateDelivery(id, patch, incAttempt) {
      const existing = deliveries.get(id);
      if (!existing) return;
      deliveries.set(id, {
        ...existing,
        ...patch,
        attemptCount: existing.attemptCount + (incAttempt ? 1 : 0),
      });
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
        reservedToday: 0,
        reservedThisMonth: 0,
        now,
      });
    },
  };

  let msgIdSeq = 1;
  const transport: MailTransport = {
    async sendBatch(messages) {
      sentMessages.push(...messages);
      return {
        results: messages.map(() => ({ id: `msg_${msgIdSeq++}` })),
      };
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
    addSubscriber: (s: (typeof initial.subscribers)[number]) => {
      subscribers.set(s._id, { ...s });
    },
    listDeliveries: () => Array.from(deliveries.values()),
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
  // 1. Draft creation, presets, sanitization, preview & test isolation
  await test("1. Seasonal greeting preset, sanitization, duplicate prevention & test isolation", () => {
    const seasonal = EMAIL_PRESET_TEMPLATES.find((t) => t.id === "seasonal-greeting");
    assert.ok(seasonal, "seasonal-greeting preset must exist");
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

    assert.equal(draft.bannerUrl, "", "non-HTTPS banner URL must be rejected");
    assert.doesNotMatch(draft.content, /<script/i);
    assert.doesNotMatch(draft.content, /javascript:/i);
    assert.doesNotMatch(draft.content, /http:\/\/insecure/i);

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
    assert.match(renderedTest.html, /&lt;Admin&gt;/, "personalization must be escaped");
    assert.equal((renderedTest.html.match(/Dear /g) || []).length, 1, "no duplicate greeting");
    assert.equal((renderedTest.html.match(/>Unsubscribe</g) || []).length, 1, "single footer unsubscribe link");
    assert.equal(Object.keys(renderedTest.headers).length, 0, "test sends must not include one-click unsub headers");
    assert.doesNotMatch(renderedTest.html, /\?token=/, "test preview links must never carry real unsubscribe token");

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
    assert.match(renderedReal.headers["List-Unsubscribe"], /^<https:\/\/www\.cswithbs\.com\/api\/unsubscribe\?token=/);
    assert.doesNotMatch(renderedReal.html, /INTERNAL TEST PREVIEW/);
    assert.doesNotMatch(sanitizeNewsletterHtml('<iframe src="https://evil.test"></iframe>'), /iframe/i);
  });

  // 2. Explicit send requests, RBAC, anti-CSRF, stale approvals, idempotency
  await test("2. Rejects empty, malformed, conflicting, raw email, non-admin, cross-origin & invalid limits", () => {
    assert.equal(validateSendRequestBody({}).ok, false);
    assert.equal(validateSendRequestBody(null).ok, false);
    assert.equal(validateSendRequestBody({ mode: "all" }).ok, false);
    assert.equal(validateSendRequestBody({ mode: "individual", individualEmail: "x@y.com", operationId: "op_12345678" }).ok, false);
    assert.equal(validateSendRequestBody({ mode: "broadcast", testEmail: "a@b.com", operationId: "op_12345678", approvalNonce: "nonce_1234", approvedRevision: 1, approvedEligibleCount: 5 }).ok, false);
    assert.equal(validateSendRequestBody({ mode: "broadcast", operationId: "op_12345678", approvalNonce: "nonce_1234", approvedRevision: 1, approvedEligibleCount: 5, batchLimit: 0 }).ok, false);
    assert.equal(validateSendRequestBody({ mode: "broadcast", operationId: "op_12345678", approvalNonce: "nonce_1234", approvedRevision: 1, approvedEligibleCount: 5, batchLimit: -3 }).ok, false);
    assert.equal(validateSendRequestBody({ mode: "broadcast", operationId: "op_12345678", approvalNonce: "nonce_1234", approvedRevision: 1, approvedEligibleCount: 5, batchLimit: 2.5 }).ok, false);
    assert.equal(validateSendRequestBody({ mode: "broadcast", operationId: "op_12345678", approvalNonce: "nonce_1234", approvedRevision: 1, approvedEligibleCount: 5, batchLimit: 999 }, 50).ok, false);
    assert.equal(validateSendRequestBody({ mode: "broadcast", operationId: "op_12345678", approvalNonce: "nonce_1234", approvedRevision: 1, approvedEligibleCount: 5, batchLimit: 10 }, 50).ok, true);

    assert.equal(isSuperAdmin({ roles: ["ADMIN"] }), false);
    assert.equal(isSuperAdmin({ roles: ["USER"] }), false);
    assert.equal(isSuperAdmin({ roles: ["super_admin"] }), true);

    const crossSiteReq = new Request("https://www.cswithbs.com/api/admin/newsletter/1/send", {
      method: "POST",
      headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    });
    assert.equal(verifySameOriginRequest(crossSiteReq).ok, false);

    const sameSiteReq = new Request("https://www.cswithbs.com/api/admin/newsletter/1/send", {
      method: "POST",
      headers: { origin: "https://www.cswithbs.com", "sec-fetch-site": "same-origin" },
    });
    assert.equal(verifySameOriginRequest(sameSiteReq).ok, true);
  });

  // 3. Consent, tokens, and eligibility checks
  await test("3. Eligibility strictly excludes pending, legacy_unverified, opted-out, bounced, complained, admins & mismatched topics", () => {
    const admins = new Set(["admin@cswithbs.com"]);
    const base = { active: true, status: "confirmed", consentStatus: "double_opt_in", topics: ["digest"] };

    assert.equal(evaluateSubscriberEligibility({ email: "ok@example.com", ...base }, admins).eligible, true);
    assert.equal(evaluateSubscriberEligibility({ email: "admin@cswithbs.com", ...base }, admins).eligible, false);
    assert.equal(evaluateSubscriberEligibility({ email: "p@example.com", active: true, status: "pending", consentStatus: "none" }, admins).eligible, false);
    assert.equal(evaluateSubscriberEligibility({ email: "l@example.com", active: true, status: "confirmed", consentStatus: "legacy_unverified" }, admins).eligible, false);
    assert.equal(evaluateSubscriberEligibility({ email: "u@example.com", active: false, status: "unsubscribed", consentStatus: "double_opt_in" }, admins).eligible, false);
    assert.equal(evaluateSubscriberEligibility({ email: "b@example.com", active: true, status: "bounced", consentStatus: "double_opt_in" }, admins).eligible, false);
    assert.equal(evaluateSubscriberEligibility({ email: "c@example.com", active: true, status: "complained", consentStatus: "double_opt_in" }, admins).eligible, false);
    assert.equal(evaluateSubscriberEligibility({ email: "t@example.com", ...base }, admins, { audienceMode: "topic_segment", targetTopics: ["research"] }).eligible, false);

    const breakdown = computeAudienceBreakdown(
      [
        { _id: "1", email: "a@example.com", ...base },
        { _id: "2", email: "A@example.com", ...base },
        { _id: "3", email: "b@example.com", active: true, status: "pending", consentStatus: "none" },
      ],
      admins,
    );
    assert.equal(breakdown.eligibleCount, 1, "normalized duplicate email counted once");
    assert.equal(breakdown.exclusions.pending, 1);

    const ctok = createConfirmationToken();
    assert.equal(hashOpaqueToken(ctok.rawToken), ctok.tokenHash);
    assert.ok(ctok.expiresAt.getTime() > Date.now());

    const rtok = signRecipientToken("507f1f77bcf86cd799439011", 2, "secret123");
    assert.equal(verifyRecipientToken(rtok, "secret123").valid, true);
    assert.equal(verifyRecipientToken(rtok + "x", "secret123").valid, false);
    assert.equal(verifyRecipientToken(rtok, "wrong").valid, false);
    assert.doesNotMatch(rtok, /@/, "opaque token must never contain raw email");
  });

  // 4. End-to-end 5 eligible, cap 2, pause, unsub 1, new signup, resume => 4 accepted, 1 skipped, 0 dupes, no new signup
  await test("4. Approve 5, capacity 2, send 2, unsub 1 + new signup, resume => 4 accepted, 1 skipped, 0 dupes", async () => {
    const subs = [1, 2, 3, 4, 5].map((n) => ({
      _id: `507f1f77bcf86cd79943900${n}`,
      email: `student${n}@example.com`,
      active: true,
      status: "confirmed",
      consentStatus: "double_opt_in",
      topics: ["digest"],
    }));

    const env = makeInMemoryDispatchEnv({
      campaign: {
        _id: "camp_1",
        subject: "New Year Greeting",
        content: "<p>Happy New Year!</p>",
        status: "approved",
        revision: 1,
        audienceMode: "all_confirmed",
        targetTopics: [],
        frozenRecipientIds: subs.map((s) => s._id),
        approvedAt: new Date(),
        approvedBy: "admin@cswithbs.com",
        approvedRevision: 1,
        approvedEligibleCount: 5,
        approvalNonce: "nonce_valid_12345",
        pauseReason: "",
        sendingLockedAt: null,
        sendingLockOwner: "",
        sentRecipients: [],
      },
      subscribers: subs,
      safeCapacity: 2,
    });

    // Reject stale approval nonce first
    const stale = await runCampaignDispatchWithStore({
      store: env.store,
      transport: env.transport,
      campaignId: "camp_1",
      mode: "broadcast",
      operationId: "op_stale_0001",
      actorEmail: "admin@cswithbs.com",
      approvalNonce: "wrong_nonce",
      approvedRevision: 1,
      approvedEligibleCount: 5,
      sendingEnabled: true,
      isPreview: false,
    });
    assert.equal(stale.ok, false);
    assert.equal(env.sentMessages.length, 0);

    // Send first batch (capped by capacity = 2)
    const run1 = await runCampaignDispatchWithStore({
      store: env.store,
      transport: env.transport,
      campaignId: "camp_1",
      mode: "broadcast",
      operationId: "op_batch_0001",
      actorEmail: "admin@cswithbs.com",
      approvalNonce: "nonce_valid_12345",
      approvedRevision: 1,
      approvedEligibleCount: 5,
      batchLimit: 5, // tries to send 5, server caps at capacity=2
      sendingEnabled: true,
      isPreview: false,
    });
    assert.equal(run1.ok, true);
    assert.equal(run1.data.sentThisRun, 2);
    assert.equal(run1.data.remainingCount, 3);
    assert.equal(env.getCampaign().status, "paused");

    // Repeated click with same operationId returns idempotent replay (0 extra emails)
    const replay = await runCampaignDispatchWithStore({
      store: env.store,
      transport: env.transport,
      campaignId: "camp_1",
      mode: "broadcast",
      operationId: "op_batch_0001",
      actorEmail: "admin@cswithbs.com",
      approvalNonce: "nonce_valid_12345",
      approvedRevision: 1,
      approvedEligibleCount: 5,
      sendingEnabled: true,
      isPreview: false,
    });
    assert.equal(replay.ok, true);
    assert.equal(replay.data.idempotentReplay, true);
    assert.equal(env.sentMessages.length, 2);

    // Unsubscribe 1 remaining recipient (student4) and add brand-new confirmed signup (student6)
    const sub4 = env.getSubscriber("507f1f77bcf86cd799439004")!;
    sub4.status = "unsubscribed";
    sub4.active = false;
    env.addSubscriber({
      _id: "507f1f77bcf86cd799439006",
      email: "student6@example.com",
      active: true,
      status: "confirmed",
      consentStatus: "double_opt_in",
      topics: ["digest"],
    });

    // Restore capacity & resume
    env.setCapacity(10);
    const run2 = await runCampaignDispatchWithStore({
      store: env.store,
      transport: env.transport,
      campaignId: "camp_1",
      mode: "resume",
      operationId: "op_resume_0002",
      actorEmail: "admin@cswithbs.com",
      sendingEnabled: true,
      isPreview: false,
    });
    assert.equal(run2.ok, true);
    assert.equal(run2.data.sentThisRun, 2);
    assert.equal(run2.data.skippedThisRun, 1);
    assert.equal(env.getCampaign().status, "completed");

    const deliveredTo = env.sentMessages.map((m) => m.to).sort();
    assert.deepEqual(deliveredTo, [
      "student1@example.com",
      "student2@example.com",
      "student3@example.com",
      "student5@example.com",
    ]);
    assert.equal(new Set(deliveredTo).size, 4, "zero duplicates");
    assert.equal(deliveredTo.includes("student4@example.com"), false, "unsubscribed skipped");
    assert.equal(deliveredTo.includes("student6@example.com"), false, "new signup excluded from frozen audience");
  });

  // 5. Missing quota, preview block, kill switch, timeout => unknown, partial response
  await test("5. Fails closed on missing quota, preview/kill-switch, timeout & partial batch response", async () => {
    const subs = [
      { _id: "507f1f77bcf86cd799439011", email: "p1@example.com", active: true, status: "confirmed", consentStatus: "double_opt_in" },
      { _id: "507f1f77bcf86cd799439012", email: "p2@example.com", active: true, status: "confirmed", consentStatus: "double_opt_in" },
    ];
    const baseCamp: CampaignRecord = {
      _id: "camp_fail",
      subject: "Test",
      content: "<p>Hi</p>",
      status: "approved",
      revision: 1,
      audienceMode: "all_confirmed",
      targetTopics: [],
      frozenRecipientIds: subs.map((s) => s._id),
      approvedAt: new Date(),
      approvedBy: "admin@cswithbs.com",
      approvedRevision: 1,
      approvedEligibleCount: 2,
      approvalNonce: "nonce_fail_12345",
      pauseReason: "",
      sendingLockedAt: null,
      sendingLockOwner: "",
      sentRecipients: [],
    };

    const env = makeInMemoryDispatchEnv({ campaign: baseCamp, subscribers: subs, quotaAvailable: false });

    // Kill switch & preview blocks
    const disabledRes = await runCampaignDispatchWithStore({
      store: env.store,
      transport: env.transport,
      campaignId: "camp_fail",
      mode: "broadcast",
      operationId: "op_disabled_1",
      actorEmail: "admin@cswithbs.com",
      approvalNonce: "nonce_fail_12345",
      approvedRevision: 1,
      approvedEligibleCount: 2,
      sendingEnabled: false,
      isPreview: false,
    });
    assert.equal(disabledRes.ok, false);
    assert.equal(disabledRes.code, "SENDING_DISABLED");

    const previewRes = await runCampaignDispatchWithStore({
      store: env.store,
      transport: env.transport,
      campaignId: "camp_fail",
      mode: "broadcast",
      operationId: "op_preview_1",
      actorEmail: "admin@cswithbs.com",
      approvalNonce: "nonce_fail_12345",
      approvedRevision: 1,
      approvedEligibleCount: 2,
      sendingEnabled: true,
      isPreview: true,
    });
    assert.equal(previewRes.ok, false);
    assert.equal(previewRes.code, "PREVIEW_BLOCKED");

    // Missing quota pauses safely
    const quotaFail = await runCampaignDispatchWithStore({
      store: env.store,
      transport: env.transport,
      campaignId: "camp_fail",
      mode: "broadcast",
      operationId: "op_quota_0001",
      actorEmail: "admin@cswithbs.com",
      approvalNonce: "nonce_fail_12345",
      approvedRevision: 1,
      approvedEligibleCount: 2,
      sendingEnabled: true,
      isPreview: false,
    });
    assert.equal(quotaFail.ok, false);
    assert.equal(quotaFail.code, "QUOTA_UNAVAILABLE");
    assert.equal(env.getCampaign().status, "paused");

    // Partial response marks item 1 accepted, item 2 unknown (never blind-retried!)
    env.setQuotaAvailable(true);
    const partialTransport: MailTransport = {
      async sendBatch() {
        return { results: [{ id: "msg_ok_1" }, {}] };
      },
      async sendSingle() {
        return { id: "unused" };
      },
    };
    const partialRes = await runCampaignDispatchWithStore({
      store: env.store,
      transport: partialTransport,
      campaignId: "camp_fail",
      mode: "resume",
      operationId: "op_partial_001",
      actorEmail: "admin@cswithbs.com",
      sendingEnabled: true,
      isPreview: false,
    });
    assert.equal(partialRes.ok, true);
    assert.equal(partialRes.data.sentThisRun, 1);
    assert.equal(partialRes.data.unknownThisRun, 1);
    assert.equal(env.getCampaign().status, "paused");

    // Resuming again must NOT blind-retry the unknown row
    const afterUnknown = await runCampaignDispatchWithStore({
      store: env.store,
      transport: env.transport,
      campaignId: "camp_fail",
      mode: "resume",
      operationId: "op_after_unk1",
      actorEmail: "admin@cswithbs.com",
      sendingEnabled: true,
      isPreview: false,
    });
    assert.equal(afterUnknown.ok, true);
    assert.equal(afterUnknown.data.sentThisRun, 0);
    assert.equal(env.getCampaign().status, "paused");

    // Concurrent lock check
    const envLock = makeInMemoryDispatchEnv({ campaign: { ...baseCamp, _id: "camp_lock" }, subscribers: subs });
    assert.equal(await envLock.store.acquireCampaignLock("camp_lock", "worker_a", new Date(), 60_000), true);
    assert.equal(await envLock.store.acquireCampaignLock("camp_lock", "worker_b", new Date(), 60_000), false);
    await envLock.store.releaseCampaignLock("camp_lock", "worker_b"); // wrong owner cannot release!
    assert.equal(await envLock.store.acquireCampaignLock("camp_lock", "worker_c", new Date(), 60_000), false);
    await envLock.store.releaseCampaignLock("camp_lock", "worker_a");
    assert.equal(await envLock.store.acquireCampaignLock("camp_lock", "worker_c", new Date(), 60_000), true);
  });

  // 6. Webhook signature verification & monotonic out-of-order protection
  await test("6. Rejects forged webhooks & protects complaint/hard-bounce suppressions from late events", () => {
    const secret = `whsec_${Buffer.from("super-secret-webhook-key-123456").toString("base64")}`;
    const body = JSON.stringify({ type: "email.bounced", data: { email_id: "m1" } });
    const ts = String(Math.floor(Date.now() / 1000));
    const validSig = signSvix(body, "evt_1", ts, secret);

    assert.equal(
      verifyResendWebhookSignature({
        rawBody: body,
        svixId: "evt_1",
        svixTimestamp: ts,
        svixSignature: validSig,
        webhookSecret: secret,
      }).ok,
      true,
    );
    assert.equal(
      verifyResendWebhookSignature({
        rawBody: body,
        svixId: "evt_1",
        svixTimestamp: ts,
        svixSignature: "v1,Zm9yZ2Vk",
        webhookSecret: secret,
      }).ok,
      false,
    );
    assert.equal(
      verifyResendWebhookSignature({
        rawBody: body,
        svixId: "evt_1",
        svixTimestamp: String(Math.floor(Date.now() / 1000) - 9999),
        svixSignature: validSig,
        webhookSecret: secret,
      }).ok,
      false,
    );

    // Out-of-order monotonic checks
    assert.equal(resolveNextDeliveryStatus("delivered", "accepted"), "delivered");
    assert.equal(resolveNextDeliveryStatus("complained", "delivered"), "complained");
    assert.equal(resolveNextDeliveryStatus("bounced", "delivered"), "bounced");
    assert.equal(resolveNextDeliveryStatus("bounced", "complained"), "complained");

    const hard = mapResendEventToDeliveryOutcome("email.bounced", { bounce: { type: "Permanent" } });
    assert.equal(hard.suppressSubscriber, "hard_bounce");
    const soft = mapResendEventToDeliveryOutcome("email.bounced", { bounce: { type: "Transient" } });
    assert.equal(soft.suppressSubscriber, null);
    assert.equal(shouldSuppressFromEvent("complained", "hard_bounce").update, false);
  });

  // 7. Campaign immutability, duplicate-as-draft & idempotent migration dry-run
  await test("7. Sent campaigns locked, duplicate is clean, migration preserves suppression & is idempotent", async () => {
    assert.equal(canEditCampaign("sent"), false);
    assert.equal(canEditCampaign("partially_sent"), false);
    assert.equal(canEditCampaign("sending"), false);
    assert.equal(canDeleteCampaign("sent"), false);
    assert.equal(canDeleteCampaign("approved"), false);
    assert.equal(canDeleteCampaign("draft"), true);

    const dup = buildDuplicateDraftPayload({
      _id: "old_1",
      subject: "Old Campaign",
      content: "<p>Hello</p>",
      preheader: "Pre",
    });
    assert.equal(dup.status, "draft");
    assert.equal(dup.recipientCount, 0);
    assert.deepEqual(dup.sentRecipients, []);
    assert.deepEqual(dup.frozenRecipientIds, []);
    assert.equal(dup.approvalNonce, "");

    // Mock Mongo collections for analyzeAndMigrate dry-run -> apply -> second dry-run
    const subs = [
      { _id: "1", email: "user@example.com", active: true, source: "registered-user" },
      { _id: "2", email: "USER@example.com", active: false, source: "homepage" },
      { _id: "3", email: "ok@example.com", active: true, source: "homepage" },
    ];
    const campaigns = [
      { _id: "c1", subject: "Halfway", status: "partially_sent", sentRecipients: ["ok@example.com"] },
    ];
    const mockDb = {
      collection(name: string) {
        const arr = name === "subscribers" ? subs : campaigns;
        return {
          find() {
            return { toArray: async () => arr };
          },
          async updateOne(filter: { _id: string }, update: { $set: Record<string, unknown> }) {
            const idx = arr.findIndex((x) => x._id === filter._id);
            if (idx >= 0) Object.assign(arr[idx], update.$set);
          },
        };
      },
    };

    const dry1 = await analyzeAndMigrate({ db: mockDb, apply: false });
    assert.equal(dry1.subscribers.duplicateAddressGroups, 1);
    assert.equal(dry1.subscribers.conflictingStates, 1);
    assert.equal(dry1.campaigns.incompleteLegacyHeldForReview, 1);
    assert.equal(dry1.subscribers.updated, 0);

    await analyzeAndMigrate({ db: mockDb, apply: true });
    assert.equal((subs[0] as Record<string, unknown>).status, "unsubscribed", "most restrictive state preserved across duplicates");
    assert.equal((subs[2] as Record<string, unknown>).consentStatus, "legacy_unverified", "never fabricates verified consent");
    assert.equal(campaigns[0].status, "paused", "incomplete legacy campaign held for review");

    const dry2 = await analyzeAndMigrate({ db: mockDb, apply: false });
    assert.equal(dry2.subscribers.wouldUpdate, 0, "second migration dry-run must be idempotent");
    assert.equal(dry2.campaigns.wouldUpdate, 0, "second campaign dry-run must be idempotent");
  });

  // 8. Feature flags & zero n8n coupling
  await test("8. Existing feature flags stay false and website Email Hub has zero n8n dependencies", () => {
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
      assert.doesNotMatch(
        content,
        /BUTTONDOWN_API_KEY|api\.buttondown\.email/i,
        `${rel} must not call Buttondown`,
      );
      assert.doesNotMatch(
        content,
        /n8n-local|localhost:5678/i,
        `${rel} must not depend on local n8n`,
      );
    }
  });

  console.log(`\nALL ${passed} EMAIL HUB TESTS PASSED`);
}

main().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
