import assert from "node:assert/strict";
import mongoose from "mongoose";
import Newsletter from "../models/Newsletter";
import NewsletterDelivery from "../models/NewsletterDelivery";
import NewsletterOperation from "../models/NewsletterOperation";
import NewsletterQuotaBucket from "../models/NewsletterQuotaBucket";
import EmailWebhookEvent from "../models/EmailWebhookEvent";
import Subscriber from "../models/Subscriber";
import Post from "../models/Post";
import Note from "../models/Note";
import { createConfirmationToken } from "../lib/newsletter-tokens";
import { requestNewsletterConfirmation } from "../lib/newsletter-confirmation";
import User from "../models/User";
import {
  approveNewsletterCampaign,
  createMongooseDispatchStore,
  createNewsletterDraft,
  getNewsletterQuotaSummary,
  reconcileAcceptedReservations,
  reconcileUnmatchedWebhooksForMessage,
  runCampaignDispatchWithStore,
  sendNewsletterTest,
  updateNewsletterDraft,
} from "../lib/newsletter-service";
import { type MailMessage, type MailTransport } from "../lib/newsletter-dispatch";
import {
  processWebhookEventWithStore,
  type WebhookEventRecord,
  type WebhookProcessingStore,
} from "../lib/newsletter-webhooks";

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

async function main() {
  const dbName = `cswithbs_email_hub_test_${Date.now()}`;
  const mongoUri = `mongodb://127.0.0.1:27017/${dbName}`;

  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
  try {
    await Promise.all([
      Newsletter.init(),
      NewsletterDelivery.init(),
      NewsletterOperation.init(),
      NewsletterQuotaBucket.init(),
      EmailWebhookEvent.init(),
      Subscriber.init(),
      User.init(),
    ]);

    const admin = await User.create({
      name: "Test Admin",
      email: "admin-test@cswithbs.com",
      roles: ["SUPER_ADMIN"],
      emailVerified: true,
    });
    assert.ok(admin._id);

    // -------------------------------------------------------------------------
    // TEST 1: Reapproval generation isolation (A+B fail quota -> reapprove B+C -> A re-opts in -> ONLY B & C sent!)
    // -------------------------------------------------------------------------
    await test("Mongo: approval generation strictly restricts dispatch to B & C even after A re-opts in", async () => {
      const subA = await Subscriber.create({
        email: "alice-gen@example.com",
        active: true,
        status: "confirmed",
        consentStatus: "double_opt_in",
        topics: ["digest"],
      });
      const subB = await Subscriber.create({
        email: "bob-gen@example.com",
        active: true,
        status: "confirmed",
        consentStatus: "double_opt_in",
        topics: ["digest"],
      });
      const subC = await Subscriber.create({
        email: "carol-gen@example.com",
        active: true,
        status: "confirmed",
        consentStatus: "double_opt_in",
        topics: ["courses"],
      });

      const draftRes = await createNewsletterDraft({
        subject: "Generation Isolation Test",
        content: "<p>Hello!</p>",
        audienceMode: "topic_segment",
        targetTopics: ["digest"],
      });
      assert.equal(draftRes.ok, true);
      const campId = String(draftRes.data.newsletter._id);

      // Approve gen 1 for A & B
      const app1 = await approveNewsletterCampaign({
        id: campId,
        expectedRevision: 1,
        actorEmail: "admin-test@cswithbs.com",
        audienceMode: "topic_segment",
        targetTopics: ["digest"],
      });
      assert.equal(app1.ok, true);
      const gen1 = String(app1.data.newsletter.approvalNonce);
      assert.equal(app1.data.newsletter.approvedEligibleCount, 2);

      const sentMsgs: MailMessage[] = [];
      let msgSeq = 1;
      const fakeTransport: MailTransport = {
        async sendBatch(messages) {
          sentMsgs.push(...messages);
          return { results: messages.map(() => ({ id: `mongo_msg_${msgSeq++}` })) };
        },
        async sendSingle(message) {
          sentMsgs.push(message);
          return { id: `mongo_msg_${msgSeq++}` };
        },
      };

      // Dispatch fails quota lookup AFTER seeding A & B rows under gen 1
      const failQuotaStore = createMongooseDispatchStore(async () => ({
        ok: false,
        reason: "Simulated quota outage",
      }));
      const failRun = await runCampaignDispatchWithStore({
        store: failQuotaStore,
        transport: fakeTransport,
        campaignId: campId,
        mode: "broadcast",
        operationId: "op_gen1_fail_quota",
        actorEmail: "admin-test@cswithbs.com",
        approvalNonce: gen1,
        approvedRevision: 1,
        approvedEligibleCount: 2,
        sendingEnabled: true,
        isPreview: false,
      });
      assert.equal(failRun.ok, false);
      assert.equal(failRun.code, "QUOTA_UNAVAILABLE");

      // Move A out of topic, move C into topic, reapprove as gen 2 (B & C ONLY!)
      await Subscriber.updateOne({ _id: subA._id }, { $set: { topics: ["seasonal"] } });
      await Subscriber.updateOne({ _id: subC._id }, { $set: { topics: ["digest"] } });

      const app2 = await approveNewsletterCampaign({
        id: campId,
        expectedRevision: 1,
        actorEmail: "admin-test@cswithbs.com",
        audienceMode: "topic_segment",
        targetTopics: ["digest"],
      });
      assert.equal(app2.ok, true);
      const gen2 = String(app2.data.newsletter.approvalNonce);
      assert.notEqual(gen2, gen1, "every approval must generate a fresh nonce");
      assert.equal(app2.data.newsletter.approvedEligibleCount, 2);

      // Now let A opt back into `digest` BEFORE dispatch!
      await Subscriber.updateOne({ _id: subA._id }, { $set: { topics: ["digest"] } });

      const goodQuotaStore = createMongooseDispatchStore(async (now) => ({
        ok: true,
        sentToday: 0,
        receivedToday: 0,
        sentThisMonth: 0,
        fetchedAt: now.toISOString(),
        recentActivity: [],
      }));

      // Note: campaign was paused after quota failure, so resume under gen 2
      const sendRun = await runCampaignDispatchWithStore({
        store: goodQuotaStore,
        transport: fakeTransport,
        campaignId: campId,
        mode: "broadcast",
        operationId: "op_gen2_send_bc",
        actorEmail: "admin-test@cswithbs.com",
        approvalNonce: gen2,
        approvedRevision: 1,
        approvedEligibleCount: 2,
        sendingEnabled: true,
        isPreview: false,
      });
      assert.equal(sendRun.ok, true);
      assert.equal(sendRun.data.sentThisRun, 2);
      assert.deepEqual(
        sentMsgs.map((m) => m.to).sort(),
        ["bob-gen@example.com", "carol-gen@example.com"],
        "ONLY B & C may be submitted — A was not in gen 2 approval!",
      );

      // Check B is still in NewsletterDelivery under gen 2 and A was NEVER sent
      const bRow = await NewsletterDelivery.findOne({ subscriberId: subB._id }).lean();
      assert.equal((bRow as { approvalGeneration?: string } | null)?.approvalGeneration, gen2);
    });

    // -------------------------------------------------------------------------
    // TEST 2: Blocked quota lookup + concurrent edit/reapproval rejected while live lock held
    // -------------------------------------------------------------------------
    await test("Mongo: concurrent edit and reapproval are blocked during a live dispatch lock", async () => {
      const sub = await Subscriber.create({
        email: "lock-sub@example.com",
        active: true,
        status: "confirmed",
        consentStatus: "double_opt_in",
      });
      const draftRes = await createNewsletterDraft({
        subject: "Lock Race Test",
        content: "<p>Hi</p>",
      });
      if (!draftRes.ok) throw new Error(draftRes.error);
      const campId = String(draftRes.data.newsletter._id);
      const fakeQuota = async (now: Date) => ({
        ok: true as const,
        sentToday: 0,
        receivedToday: 0,
        sentThisMonth: 0,
        fetchedAt: now.toISOString(),
        recentActivity: [],
      });

      const appRes = await approveNewsletterCampaign({
        id: campId,
        expectedRevision: 1,
        actorEmail: "admin-test@cswithbs.com",
        quotaFetcher: fakeQuota,
      });
      if (!appRes.ok) throw new Error(appRes.error);
      const nonce = String(appRes.data.newsletter.approvalNonce);

      let releaseQuotaBarrier!: () => void;
      const quotaBarrier = new Promise<void>((resolve) => {
        releaseQuotaBarrier = resolve;
      });
      let enteredQuota!: () => void;
      const enteredQuotaPromise = new Promise<void>((resolve) => {
        enteredQuota = resolve;
      });

      const store = createMongooseDispatchStore(async (now) => {
        enteredQuota();
        await quotaBarrier;
        return fakeQuota(now);
      });

      const fakeTransport: MailTransport = {
        async sendBatch(messages) {
          return { results: messages.map(() => ({ id: "lock_msg_1" })) };
        },
        async sendSingle() {
          return { id: "lock_msg_1" };
        },
      };

      const expectedCount = Number(appRes.data.newsletter.approvedEligibleCount);
      const dispatchPromise = runCampaignDispatchWithStore({
        store,
        transport: fakeTransport,
        campaignId: campId,
        mode: "broadcast",
        operationId: "op_lock_race_1",
        actorEmail: "admin-test@cswithbs.com",
        approvalNonce: nonce,
        approvedRevision: 1,
        approvedEligibleCount: expectedCount,
        sendingEnabled: true,
        isPreview: false,
      });

      try {
        await Promise.race([
          enteredQuotaPromise,
          dispatchPromise.then((r) => {
            throw new Error(`Dispatch exited before quota barrier: ${JSON.stringify(r)}`);
          }),
        ]);

        const editDuringLock = await updateNewsletterDraft({
          id: campId,
          expectedRevision: 1,
          patch: { subject: "Tampered Subject" },
        });
        assert.equal(editDuringLock.ok, false, "edit during live dispatch claim must fail");

        const reapproveDuringLock = await approveNewsletterCampaign({
          id: campId,
          expectedRevision: 1,
          actorEmail: "admin-test@cswithbs.com",
          quotaFetcher: fakeQuota,
        });
        assert.equal(reapproveDuringLock.ok, false, "reapproval during live dispatch claim must fail");
      } finally {
        releaseQuotaBarrier();
      }
      const finalRes = await dispatchPromise;
      assert.equal(finalRes.ok, true);
      assert.ok(sub._id);
    });

    // -------------------------------------------------------------------------
    // TEST 3: Lag-safe quota (1 safe slot + stale provider usage after Campaign 1 -> Campaign 2 makes 0 calls)
    // -------------------------------------------------------------------------
    await test("Mongo: stale provider usage after Campaign 1 keeps slot charged so Campaign 2 makes 0 provider calls", async () => {
      await Promise.all([
        NewsletterQuotaBucket.deleteMany({}),
        Subscriber.deleteMany({}),
      ]);
      const s1 = await Subscriber.create({
        email: "lag1@example.com",
        active: true,
        status: "confirmed",
        consentStatus: "double_opt_in",
      });
      const d1 = await createNewsletterDraft({ subject: "Lag 1", content: "<p>1</p>" });
      const d2 = await createNewsletterDraft({ subject: "Lag 2", content: "<p>2</p>" });
      if (!d1.ok || !d2.ok) throw new Error("Failed to create drafts");
      const a1 = await approveNewsletterCampaign({ id: String(d1.data.newsletter._id), expectedRevision: 1, actorEmail: "admin-test@cswithbs.com" });
      const a2 = await approveNewsletterCampaign({ id: String(d2.data.newsletter._id), expectedRevision: 1, actorEmail: "admin-test@cswithbs.com" });
      if (!a1.ok || !a2.ok) throw new Error("Failed to approve drafts");

      // Provider ALWAYS reports stale sentToday: 79 (so with dailyLimit=100, reserve=20 -> 1 safe slot!)
      const staleQuotaFetcher = async (now: Date) => ({
        ok: true as const,
        sentToday: 79,
        receivedToday: 0,
        sentThisMonth: 79,
        fetchedAt: now.toISOString(),
        recentActivity: [],
      });

      const store1 = createMongooseDispatchStore(staleQuotaFetcher);
      const store2 = createMongooseDispatchStore(staleQuotaFetcher);

      const calls1: MailMessage[] = [];
      const calls2: MailMessage[] = [];
      const t1: MailTransport = {
        async sendBatch(m) { calls1.push(...m); return { results: m.map(() => ({ id: "lag_m1" })) }; },
        async sendSingle(m) { calls1.push(m); return { id: "lag_m1" }; },
      };
      const t2: MailTransport = {
        async sendBatch(m) { calls2.push(...m); return { results: m.map(() => ({ id: "lag_m2" })) }; },
        async sendSingle(m) { calls2.push(m); return { id: "lag_m2" }; },
      };

      const r1 = await runCampaignDispatchWithStore({
        store: store1,
        transport: t1,
        campaignId: String(d1.data.newsletter._id),
        mode: "broadcast",
        operationId: "op_lag_c1_001",
        actorEmail: "admin-test@cswithbs.com",
        approvalNonce: String(a1.data.newsletter.approvalNonce),
        approvedRevision: 1,
        approvedEligibleCount: 1,
        sendingEnabled: true,
        isPreview: false,
      });
      assert.equal(r1.ok, true);
      assert.equal(calls1.length, 1);

      const r2 = await runCampaignDispatchWithStore({
        store: store2,
        transport: t2,
        campaignId: String(d2.data.newsletter._id),
        mode: "broadcast",
        operationId: "op_lag_c2_001",
        actorEmail: "admin-test@cswithbs.com",
        approvalNonce: String(a2.data.newsletter.approvalNonce),
        approvedRevision: 1,
        approvedEligibleCount: 1,
        sendingEnabled: true,
        isPreview: false,
      });
      assert.equal(r2.ok, true);
      assert.equal(calls2.length, 0, "Campaign 2 must make ZERO provider calls while accepted slot is held!");

      // Duplicate test send with same operationId sends only once & respects transactional reserve
      const testCalls: MailMessage[] = [];
      const testTransport: MailTransport = {
        async sendBatch(m) { testCalls.push(...m); return { results: m.map(() => ({ id: "tm1" })) }; },
        async sendSingle(m) { testCalls.push(m); return { id: "tm1" }; },
      };
      const testBlocked = await sendNewsletterTest({
        campaignId: String(d1.data.newsletter._id),
        operationId: "op_test_blocked_reserve",
        actorEmail: "admin-test@cswithbs.com",
        recipientEmails: ["admin-test@cswithbs.com"],
        toAllAdmins: false,
        transport: testTransport,
        quotaFetcher: staleQuotaFetcher,
      });
      assert.equal(testBlocked.ok, false);
      assert.equal(testBlocked.code, "QUOTA_EXHAUSTED", "test sends must respect transactional reserve & held accepted quota");
      assert.equal(testCalls.length, 0);
      assert.ok(s1._id);
    });

    // -------------------------------------------------------------------------
    // TEST 4: Webhook unmatched race barrier + exhausted conflicts remain recoverable
    // -------------------------------------------------------------------------
    await test("Webhook race barrier rechecks after committing unmatched & exhausted conflicts stay unmatched", async () => {
      const events = new Map<string, WebhookEventRecord>();
      let rowExists = false;
      let findCallCount = 0;
      const store: WebhookProcessingStore = {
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
          const ev = events.get(`${provider}:${eventId}`)!;
          if (ev.processingState === "processed") return { claimed: false, state: "processed" };
          ev.processingState = "processing";
          ev.claimOwner = claimOwner;
          ev.claimExpiresAt = new Date(now.getTime() + leaseMs);
          ev.attemptCount += 1;
          return { claimed: true, event: ev };
        },
        async markEventState(provider, eventId, claimOwner, state) {
          const ev = events.get(`${provider}:${eventId}`);
          if (!ev || ev.claimOwner !== claimOwner) return false;
          ev.processingState = state;
          ev.claimOwner = "";
          ev.claimExpiresAt = null;
          // Simulate dispatcher saving providerMessageId right AFTER first lookup,
          // and right as webhook commits `unmatched`!
          if (state === "unmatched") {
            rowExists = true;
          }
          return true;
        },
        async applySubscriberSuppression() {},
        async findAndUpdateDeliveryByMessageId() {
          findCallCount += 1;
          if (!rowExists) return { matched: false };
          return { matched: true, campaignId: "c_race", emailNormalized: "race@example.com" };
        },
        async reconcileCampaign() {},
      };

      const res = await processWebhookEventWithStore({
        store,
        eventId: "evt_race_barrier_1",
        eventType: "email.delivered",
        providerMessageId: "msg_race_1",
        eventTimestamp: new Date(),
        data: { email_id: "msg_race_1" },
      });
      assert.equal(findCallCount, 2, "must recheck after persisting unmatched");
      assert.equal(res.body.recoveredRace, true);
      assert.equal(events.get("resend:evt_race_barrier_1")!.processingState, "processed");

      // Test exhausted conditional write conflicts in reconcileUnmatchedWebhooksForMessage:
      // Use a fake delivery ID that doesn't exist so all attempts fail to update -> event MUST stay unmatched!
      await EmailWebhookEvent.create({
        provider: "resend",
        eventId: "evt_conflict_unmatched",
        eventType: "email.delivered",
        providerMessageId: "msg_conflict_missing",
        processingState: "unmatched",
        mappedOutcome: "delivered",
      });
      await reconcileUnmatchedWebhooksForMessage(
        "msg_conflict_missing",
        new mongoose.Types.ObjectId().toString(),
        "nobody@example.com",
      );
      const stillUnmatched = await EmailWebhookEvent.findOne({ eventId: "evt_conflict_unmatched" }).lean();
      assert.equal(
        (stillUnmatched as { processingState?: string } | null)?.processingState,
        "unmatched",
        "event must stay unmatched when delivery row cannot be updated",
      );
    });

    // -------------------------------------------------------------------------
    // TEST 5: Exact provider-ID quota reconciliation (zero double-counting!)
    // Limit=100, reserve=20, 30 accepted -> 50 before, 50 partial, 50 caught up, 45 with 5 unrelated!
    // -------------------------------------------------------------------------
    await test("Mongo: exact provider-ID reconciliation keeps capacity at 50 -> 50 -> 50 -> 45, plus missing-ID test holds unknown", async () => {
      await Promise.all([
        NewsletterQuotaBucket.deleteMany({}),
        NewsletterOperation.deleteMany({}),
        Subscriber.deleteMany({}),
      ]);

      const now = new Date("2026-12-31T10:00:00.000Z");
      const dayKey = "day:2026-12-31";
      const monthKey = "month:2026-12";
      const thirtyIds = Array.from({ length: 30 }, (_, i) => `pid_exact_${i + 1}`);

      await NewsletterQuotaBucket.insertMany([
        { key: dayKey, reservedCount: 30 },
        { key: monthKey, reservedCount: 30 },
      ]);
      const campDoc = await Newsletter.create({ subject: "Quota Exact Test", content: "<p>Hi</p>" });
      await NewsletterOperation.create({
        campaignId: campDoc._id,
        operationId: "op_exact_30",
        mode: "broadcast",
        reservedCount: 30,
        acceptedProviderIds: thirtyIds,
        reservationDayKey: dayKey,
        reservationMonthKey: monthKey,
        reservationDateKey: "2026-12-31",
        reservationState: "accepted_held",
        status: "completed",
      });

      // 1. Before Resend lists any of the 30 IDs -> safeCapacity = 100 - 20 - 30 = 50
      const qBefore = await getNewsletterQuotaSummary({
        now,
        quotaFetcher: async (ts) => ({
          ok: true,
          sentToday: 0,
          receivedToday: 0,
          sentThisMonth: 0,
          sentTodayIds: [],
          sentThisMonthIds: [],
          fetchedAt: ts.toISOString(),
          recentActivity: [],
        }),
      });
      assert.equal(qBefore.safeCapacity, 50);
      assert.equal(qBefore.reservedToday, 30);

      // 2. Partial overlap: 10 of 30 IDs appear -> safeCapacity STILL 50 (10 provider + 20 held)
      const qPartial = await getNewsletterQuotaSummary({
        now,
        quotaFetcher: async (ts) => ({
          ok: true,
          sentToday: 10,
          receivedToday: 0,
          sentThisMonth: 10,
          sentTodayIds: thirtyIds.slice(0, 10),
          sentThisMonthIds: thirtyIds.slice(0, 10),
          fetchedAt: ts.toISOString(),
          recentActivity: [],
        }),
      });
      assert.equal(qPartial.safeCapacity, 50);
      assert.equal(qPartial.reservedToday, 20);
      assert.equal(qPartial.reservedThisMonth, 20);

      // 3. Full catch-up + concurrent double reconciliation -> safeCapacity STILL 50 (30 provider + 0 held)
      const fullFetcher = async (ts: Date) => ({
        ok: true as const,
        sentToday: 30,
        receivedToday: 0,
        sentThisMonth: 30,
        sentTodayIds: thirtyIds,
        sentThisMonthIds: thirtyIds,
        fetchedAt: ts.toISOString(),
        recentActivity: [],
      });
      const [qFullA, qFullB] = await Promise.all([
        getNewsletterQuotaSummary({ now, quotaFetcher: fullFetcher }),
        getNewsletterQuotaSummary({ now, quotaFetcher: fullFetcher }),
      ]);
      assert.equal(qFullA.safeCapacity, 50);
      assert.equal(qFullB.safeCapacity, 50);
      assert.equal(qFullA.reservedToday, 0);
      assert.equal(qFullA.reservedThisMonth, 0);

      // Re-running reconcile must be a complete no-op
      const noop = await reconcileAcceptedReservations(
        { sentTodayIds: thirtyIds, sentThisMonthIds: thirtyIds },
        now,
      );
      assert.equal(noop.settledDayCount, 0);
      assert.equal(noop.settledMonthCount, 0);

      // 4. Five unrelated site emails also appear -> safeCapacity = 100 - 20 - 35 = 45
      const qUnrelated = await getNewsletterQuotaSummary({
        now,
        quotaFetcher: async (ts) => ({
          ok: true,
          sentToday: 35,
          receivedToday: 0,
          sentThisMonth: 35,
          sentTodayIds: [...thirtyIds, "u1", "u2", "u3", "u4", "u5"],
          sentThisMonthIds: [...thirtyIds, "u1", "u2", "u3", "u4", "u5"],
          fetchedAt: ts.toISOString(),
          recentActivity: [],
        }),
      });
      assert.equal(qUnrelated.safeCapacity, 45);

      // 5. Test send returning missing ID (no explicit error) MUST hold as unknown_held
      const missingIdTransport: MailTransport = {
        async sendBatch() { return { results: [{}] }; },
        async sendSingle() { return {}; },
      };
      const testUnk = await sendNewsletterTest({
        campaignId: String(campDoc._id),
        operationId: "op_test_missing_id",
        actorEmail: "admin-test@cswithbs.com",
        recipientEmails: ["admin-test@cswithbs.com"],
        toAllAdmins: false,
        transport: missingIdTransport,
        now,
        quotaFetcher: async (ts) => ({
          ok: true,
          sentToday: 35,
          receivedToday: 0,
          sentThisMonth: 35,
          sentTodayIds: [...thirtyIds, "u1", "u2", "u3", "u4", "u5"],
          sentThisMonthIds: [...thirtyIds, "u1", "u2", "u3", "u4", "u5"],
          fetchedAt: ts.toISOString(),
          recentActivity: [],
        }),
      });
      assert.equal(testUnk.ok, false);
      assert.equal(testUnk.code, "OUTCOME_UNKNOWN");
      const unkOp = await NewsletterOperation.findOne({ operationId: "op_test_missing_id" }).lean();
      assert.equal((unkOp as { reservationState?: string } | null)?.reservationState, "unknown_held");
      const bucketAfterTest = await NewsletterQuotaBucket.findOne({ key: dayKey }).lean();
      assert.equal((bucketAfterTest as { reservedCount?: number } | null)?.reservedCount, 1);
    });

    // -------------------------------------------------------------------------
    // TEST 6: Mixed-result batch (A, B accepted + 1 missing) & mixed test send
    // through REAL dispatch/test persistence + older empty regression report
    // + crash recovery + UTC day/month rollover!
    // -------------------------------------------------------------------------
    await test("Mongo: mixed batch & mixed test keep capacity at 77 (never 75), recover interrupted settlement & survive rollover", async () => {
      await Promise.all([
        NewsletterQuotaBucket.deleteMany({}),
        NewsletterOperation.deleteMany({}),
        Subscriber.deleteMany({}),
      ]);

      const now = new Date("2026-12-30T10:00:00.000Z");
      const subs = await Subscriber.insertMany([
        { email: "mix1@example.com", active: true, status: "confirmed", consentStatus: "double_opt_in" },
        { email: "mix2@example.com", active: true, status: "confirmed", consentStatus: "double_opt_in" },
        { email: "mix3@example.com", active: true, status: "confirmed", consentStatus: "double_opt_in" },
      ]);

      const draft = await createNewsletterDraft({
        subject: "Mixed Batch Test",
        content: "<p>Hello!</p>",
      });
      if (!draft.ok) throw new Error(draft.error);
      const campId = String(draft.data.newsletter._id);

      const app = await approveNewsletterCampaign({
        id: campId,
        expectedRevision: 1,
        actorEmail: "admin-test@cswithbs.com",
        quotaFetcher: async (ts) => ({
          ok: true,
          sentToday: 0,
          receivedToday: 0,
          sentThisMonth: 0,
          sentTodayIds: [],
          sentThisMonthIds: [],
          fetchedAt: ts.toISOString(),
          recentActivity: [],
        }),
      });
      if (!app.ok) throw new Error(app.error);

      // Batch of 3 returns IDs A and B + 1 missing result
      const mixedTransport: MailTransport = {
        async sendBatch() {
          return { results: [{ id: "mix_id_A" }, { id: "mix_id_B" }, {}] };
        },
        async sendSingle() {
          return {};
        },
      };

      const store = createMongooseDispatchStore(async (ts) => ({
        ok: true,
        sentToday: 0,
        receivedToday: 0,
        sentThisMonth: 0,
        sentTodayIds: [],
        sentThisMonthIds: [],
        fetchedAt: ts.toISOString(),
        recentActivity: [],
      }));

      const dispatchRes = await runCampaignDispatchWithStore({
        store,
        transport: mixedTransport,
        campaignId: campId,
        mode: "broadcast",
        operationId: "op_mixed_batch_1",
        actorEmail: "admin-test@cswithbs.com",
        approvalNonce: String(app.data.newsletter.approvalNonce),
        approvedRevision: 1,
        approvedEligibleCount: 3,
        sendingEnabled: true,
        isPreview: false,
        now,
      });
      assert.equal(dispatchRes.ok, true);
      assert.equal(dispatchRes.data.sentThisRun, 2);
      assert.equal(dispatchRes.data.unknownThisRun, 1);

      // Before provider catch-up: safeCapacity = 100 - 20 - 3 = 77
      const qBefore = await getNewsletterQuotaSummary({
        now,
        quotaFetcher: async (ts) => ({
          ok: true,
          sentToday: 0,
          receivedToday: 0,
          sentThisMonth: 0,
          sentTodayIds: [],
          sentThisMonthIds: [],
          fetchedAt: ts.toISOString(),
          recentActivity: [],
        }),
      });
      assert.equal(qBefore.safeCapacity, 77);
      assert.equal(qBefore.reservedToday, 3);

      // When A and B appear in provider usage: safeCapacity MUST STAY 77 (NOT 75!) with 1 unresolved hold
      const qAfterAB = await getNewsletterQuotaSummary({
        now,
        quotaFetcher: async (ts) => ({
          ok: true,
          sentToday: 2,
          receivedToday: 0,
          sentThisMonth: 2,
          sentTodayIds: ["mix_id_A", "mix_id_B"],
          sentThisMonthIds: ["mix_id_A", "mix_id_B"],
          fetchedAt: ts.toISOString(),
          recentActivity: [],
        }),
      });
      assert.equal(qAfterAB.safeCapacity, 77);
      assert.equal(qAfterAB.reservedToday, 1);
      assert.equal(qAfterAB.reservedThisMonth, 1);

      const mixOp = await NewsletterOperation.findOne({ operationId: "op_mixed_batch_1" }).lean();
      assert.equal((mixOp as { reservationState?: string } | null)?.reservationState, "unknown_held");

      // Older EMPTY usage report arrives AFTER A & B settled -> safeCapacity must NEVER rise above 77!
      const qRegressed = await getNewsletterQuotaSummary({
        now,
        quotaFetcher: async (ts) => ({
          ok: true,
          sentToday: 0,
          receivedToday: 0,
          sentThisMonth: 0,
          sentTodayIds: [],
          sentThisMonthIds: [],
          fetchedAt: ts.toISOString(),
          recentActivity: [],
        }),
      });
      assert.equal(qRegressed.safeCapacity, 77);
      assert.equal(qRegressed.sentToday, 2);

      // Mixed INTERNAL TEST send: 2 admins -> 1 ID accepted + 1 missing
      await User.create({
        name: "Second Admin",
        email: "admin2-test@cswithbs.com",
        roles: ["ADMIN"],
        emailVerified: true,
      });
      const mixedTestTransport: MailTransport = {
        async sendBatch() {
          return { results: [{ id: "mix_test_id_1" }, {}] };
        },
        async sendSingle() {
          return {};
        },
      };
      const testRes = await sendNewsletterTest({
        campaignId: campId,
        operationId: "op_mixed_test_1",
        actorEmail: "admin-test@cswithbs.com",
        recipientEmails: [],
        toAllAdmins: true,
        transport: mixedTestTransport,
        now,
        quotaFetcher: async (ts) => ({
          ok: true,
          sentToday: 2,
          receivedToday: 0,
          sentThisMonth: 2,
          sentTodayIds: ["mix_id_A", "mix_id_B"],
          sentThisMonthIds: ["mix_id_A", "mix_id_B"],
          fetchedAt: ts.toISOString(),
          recentActivity: [],
        }),
      });
      assert.equal(testRes.ok, false);
      assert.equal(testRes.code, "OUTCOME_UNKNOWN");

      // Once mix_test_id_1 appears: 3 sent + 2 unknown holds = 5 used -> safeCapacity = 75
      const qAfterTestCatchup = await getNewsletterQuotaSummary({
        now,
        quotaFetcher: async (ts) => ({
          ok: true,
          sentToday: 3,
          receivedToday: 0,
          sentThisMonth: 3,
          sentTodayIds: ["mix_id_A", "mix_id_B", "mix_test_id_1"],
          sentThisMonthIds: ["mix_id_A", "mix_id_B", "mix_test_id_1"],
          fetchedAt: ts.toISOString(),
          recentActivity: [],
        }),
      });
      assert.equal(qAfterTestCatchup.safeCapacity, 75);
      assert.equal(qAfterTestCatchup.reservedToday, 2);

      // Simulate interrupted settlement crash: reconcile ID recorded but bucket decrement never applied
      const mixedTestOp = await NewsletterOperation.findOne({ operationId: "op_mixed_test_1" }).select("_id").lean();
      const mixedTestSettleKey = `${String((mixedTestOp as { _id: unknown })._id)}:mix_test_id_1`;
      await NewsletterQuotaBucket.updateOne(
        { key: "day:2026-12-30" },
        { $set: { reservedCount: 3 }, $pull: { appliedSettlementIds: mixedTestSettleKey } },
      );
      await NewsletterOperation.updateOne(
        { operationId: "op_mixed_test_1" },
        { $set: { bucketSettledDayCount: 0, bucketSettledDayIds: [] } },
      );
      const recovered = await reconcileAcceptedReservations(
        {
          sentToday: 3,
          sentThisMonth: 3,
          sentTodayIds: ["mix_id_A", "mix_id_B", "mix_test_id_1"],
          sentThisMonthIds: ["mix_id_A", "mix_id_B", "mix_test_id_1"],
        },
        now,
      );
      assert.equal(recovered.settledDayCount, 1);
      const afterRecoverBucket = await NewsletterQuotaBucket.findOne({ key: "day:2026-12-30" }).lean();
      assert.equal((afterRecoverBucket as { reservedCount?: number } | null)?.reservedCount, 2);

      // UTC day rollover (Dec 31 within same month Dec): Dec 30 holds stay isolated on Dec 30
      const nextDay = new Date("2026-12-31T01:00:00.000Z");
      const qNextDay = await getNewsletterQuotaSummary({
        now: nextDay,
        quotaFetcher: async (ts) => ({
          ok: true,
          sentToday: 0,
          receivedToday: 0,
          sentThisMonth: 3,
          sentTodayIds: [],
          sentThisMonthIds: ["mix_id_A", "mix_id_B", "mix_test_id_1"],
          fetchedAt: ts.toISOString(),
          recentActivity: [],
        }),
      });
      assert.equal(qNextDay.reservedToday, 0);
      assert.equal(qNextDay.reservedThisMonth, 2);

      // UTC month rollover (Jan 1, 2027): fresh month bucket starts cleanly at 0
      const nextMonth = new Date("2027-01-01T01:00:00.000Z");
      const qNextMonth = await getNewsletterQuotaSummary({
        now: nextMonth,
        quotaFetcher: async (ts) => ({
          ok: true,
          sentToday: 0,
          receivedToday: 0,
          sentThisMonth: 0,
          sentTodayIds: [],
          sentThisMonthIds: [],
          fetchedAt: ts.toISOString(),
          recentActivity: [],
        }),
      });
      assert.equal(qNextMonth.reservedToday, 0);
      assert.equal(qNextMonth.reservedThisMonth, 0);
      assert.equal(qNextMonth.safeCapacity, 80);
      assert.equal(subs.length, 3);
    });

    // -------------------------------------------------------------------------
    // TEST 7: Heavy concurrent reconciliation interleaving (5 parallel readers!)
    // Guarantees zero lost decrements, zero double decrements, and consistent capacity.
    // -------------------------------------------------------------------------
    await test("Mongo: 5 concurrent quota summaries agree with zero lost or double decrements", async () => {
      await Promise.all([
        NewsletterQuotaBucket.deleteMany({}),
        NewsletterOperation.deleteMany({}),
      ]);

      const now = new Date("2026-12-31T12:00:00.000Z");
      const dayKey = "day:2026-12-31";
      const monthKey = "month:2026-12";
      const ids = Array.from({ length: 24 }, (_, i) => `pid_race_${i + 1}`);

      await NewsletterQuotaBucket.insertMany([
        { key: dayKey, reservedCount: 24 },
        { key: monthKey, reservedCount: 24 },
      ]);
      const campDoc = await Newsletter.create({ subject: "Concurrent Race Test", content: "<p>Hi</p>" });
      await NewsletterOperation.create({
        campaignId: campDoc._id,
        operationId: "op_race_24",
        mode: "broadcast",
        reservedCount: 24,
        acceptedProviderIds: ids,
        reservationDayKey: dayKey,
        reservationMonthKey: monthKey,
        reservationDateKey: "2026-12-31",
        reservationState: "accepted_held",
        status: "completed",
      });

      const fetcher = async (ts: Date) => ({
        ok: true as const,
        sentToday: 24,
        receivedToday: 0,
        sentThisMonth: 24,
        sentTodayIds: ids,
        sentThisMonthIds: ids,
        fetchedAt: ts.toISOString(),
        recentActivity: [],
      });

      const results = await Promise.all(
        Array.from({ length: 5 }, () => getNewsletterQuotaSummary({ now, quotaFetcher: fetcher })),
      );
      for (const r of results) {
        assert.equal(r.reservedToday, 0, "all 5 concurrent readers must see 0 reservedToday");
        assert.equal(r.reservedThisMonth, 0, "all 5 concurrent readers must see 0 reservedThisMonth");
        assert.equal(r.safeCapacity, 56, "100 - 20 - 24 = 56");
      }

      const opAfter = await NewsletterOperation.findOne({ operationId: "op_race_24" }).lean();
      assert.equal((opAfter as { reservationState?: string } | null)?.reservationState, "released");
      assert.equal((opAfter as { bucketSettledDayCount?: number } | null)?.bucketSettledDayCount, 24);
      assert.equal((opAfter as { bucketSettledMonthCount?: number } | null)?.bucketSettledMonthCount, 24);

      const dayBucket = await NewsletterQuotaBucket.findOne({ key: dayKey }).lean();
      const monthBucket = await NewsletterQuotaBucket.findOne({ key: monthKey }).lean();
      assert.equal((dayBucket as { reservedCount?: number } | null)?.reservedCount, 0);
      assert.equal((monthBucket as { reservedCount?: number } | null)?.reservedCount, 0);
    });

    // -------------------------------------------------------------------------
    // TEST 8: Counter writes (views/likes) with timestamps:false preserve updatedAt,
    // while real editorial edits DO advance updatedAt!
    // -------------------------------------------------------------------------
    await test("Mongo: view and like increments preserve editorial updatedAt while edits advance it", async () => {
      const fixedDate = new Date("2025-06-01T00:00:00.000Z");
      const postAuthorId = new mongoose.Types.ObjectId();
      const subjectId = new mongoose.Types.ObjectId();

      const post = await Post.create({
        title: "Timestamp Test Post",
        slug: `ts-test-post-${Date.now()}`,
        content: "<p>Original body</p>",
        excerpt: "Original excerpt",
        category: new mongoose.Types.ObjectId(),
        image: "/images/placeholder.png",
        readTime: "1 min read",
        author: postAuthorId,
        status: "published",
        views: 10,
        likes: 2,
      });
      await Post.collection.updateOne(
        { _id: post._id },
        { $set: { createdAt: fixedDate, updatedAt: fixedDate } },
      );

      // View increment with timestamps: false
      await Post.findOneAndUpdate(
        { _id: post._id },
        { $inc: { views: 1 } },
        { returnDocument: "after", timestamps: false },
      );
      // Like increment with timestamps: false
      await Post.findByIdAndUpdate(
        post._id,
        { $inc: { likes: 1 } },
        { returnDocument: "after", timestamps: false },
      );

      const postAfterCounters = (await Post.findById(post._id).select("views likes updatedAt").lean()) as {
        views: number;
        likes: number;
        updatedAt: Date;
      };
      assert.equal(postAfterCounters.views, 11);
      assert.equal(postAfterCounters.likes, 3);
      assert.equal(postAfterCounters.updatedAt.toISOString(), fixedDate.toISOString());

      // Editorial edit MUST advance updatedAt
      const editedPost = (await Post.findByIdAndUpdate(
        post._id,
        { $set: { title: "Timestamp Test Post (Edited)" } },
        { returnDocument: "after" },
      )
        .select("updatedAt")
        .lean()) as { updatedAt: Date };
      assert.ok(editedPost.updatedAt.getTime() > fixedDate.getTime());

      // Note view increment with timestamps: false
      const note = await Note.create({
        title: "Timestamp Test Note",
        slug: `ts-test-note-${Date.now()}`,
        excerpt: "Lesson excerpt",
        content: "<p>Lesson content</p>",
        readTime: "1 min read",
        subject: subjectId,
        author: postAuthorId,
        status: "published",
        views: 5,
      });
      await Note.collection.updateOne(
        { _id: note._id },
        { $set: { createdAt: fixedDate, updatedAt: fixedDate } },
      );
      await Note.findOneAndUpdate(
        { _id: note._id },
        { $inc: { views: 1 } },
        { returnDocument: "after", timestamps: false },
      );
      const noteAfterView = (await Note.findById(note._id).select("views updatedAt").lean()) as {
        views: number;
        updatedAt: Date;
      };
      assert.equal(noteAfterView.views, 6);
      assert.equal(noteAfterView.updatedAt.toISOString(), fixedDate.toISOString());

      await Post.deleteOne({ _id: post._id });
      await Note.deleteOne({ _id: note._id });
    });

    // -------------------------------------------------------------------------
    // TEST 9: Real POST /api/subscribe/confirm route handler against Mongoose 9!
    // Covers valid, duplicate, expired, obsolete after resend, legacy repair,
    // unsubscribed, suppressed, and guarded renewal.
    // -------------------------------------------------------------------------
    // The fake confirmation transport is still subject to runtime delivery flags.
    const priorConfirmFlag = process.env.NEWSLETTER_CONFIRM_EMAIL_ENABLED;
    const priorDeployment = process.env.VERCEL_ENV;
    try {
      process.env.NEWSLETTER_CONFIRM_EMAIL_ENABLED = "true";
      delete process.env.VERCEL_ENV;
      await test("Mongo: POST /api/subscribe/confirm works end-to-end with Mongoose 9 updatePipeline", async () => {
        process.env.MONGODB_URI = mongoUri;
        const { POST: confirmPost } = await import("../app/api/subscribe/confirm/route");
        await Subscriber.deleteMany({});
        const callConfirm = async (token: string, ipSuffix: number) => {
          const req = new Request("http://127.0.0.1:3000/api/subscribe/confirm", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-forwarded-for": `10.20.30.${ipSuffix}`,
            },
            body: JSON.stringify({ token }),
          });
          const res = await confirmPost(req);
          return { status: res.status, body: (await res.json()) as Record<string, unknown> };
        };

        // 1. Valid pending token -> 200, confirmed + double_opt_in, token cleared
        const tok1 = createConfirmationToken();
        await Subscriber.create({
          email: "confirm-ok@example.com",
          active: false,
          status: "pending",
          consentStatus: "none",
          confirmTokenHash: tok1.tokenHash,
          confirmTokenExpiresAt: tok1.expiresAt,
        });
        const r1 = await callConfirm(tok1.rawToken, 1);
        assert.equal(r1.status, 200);
        const okSub = (await Subscriber.findOne({ email: "confirm-ok@example.com" }).select("+confirmTokenHash").lean()) as {
          status: string;
          active: boolean;
          consentStatus: string;
          confirmTokenHash: string | null;
        };
        assert.equal(okSub.status, "confirmed");
        assert.equal(okSub.active, true);
        assert.equal(okSub.consentStatus, "double_opt_in");
        assert.equal(okSub.confirmTokenHash, null);

        // 2. Duplicate reuse -> 400
        const rDup = await callConfirm(tok1.rawToken, 2);
        assert.equal(rDup.status, 400);

        // 3. Expired token -> 400
        const tokExp = createConfirmationToken();
        await Subscriber.create({
          email: "confirm-exp@example.com",
          active: false,
          status: "pending",
          consentStatus: "none",
          confirmTokenHash: tokExp.tokenHash,
          confirmTokenExpiresAt: new Date(Date.now() - 60_000),
        });
        const rExp = await callConfirm(tokExp.rawToken, 3);
        assert.equal(rExp.status, 400);

        // 4. Obsolete token after resend -> 400, new token -> 200
        const tokOld = createConfirmationToken();
        await Subscriber.create({
          email: "confirm-resend@example.com",
          active: false,
          status: "pending",
          consentStatus: "none",
          confirmTokenHash: tokOld.tokenHash,
          confirmTokenExpiresAt: tokOld.expiresAt,
        });
        let sentNewRaw = "";
        await requestNewsletterConfirmation({
          email: "confirm-resend@example.com",
          source: "test",
          consentSource: "test",
          evidenceTag: "resend_test",
          transport: {
            async sendConfirmation({ text }) {
              const m = text.match(/token=([A-Za-z0-9\-_]+)/);
              if (m) sentNewRaw = decodeURIComponent(m[1]);
              return { ok: true };
            },
          },
        });
        assert.ok(sentNewRaw);
        const rOld = await callConfirm(tokOld.rawToken, 4);
        assert.equal(rOld.status, 400);
        const rNew = await callConfirm(sentNewRaw, 5);
        assert.equal(rNew.status, 200);

        // 5. Legacy review repair -> 200 and clears ONLY legacy_import_review
        const tokLeg = createConfirmationToken();
        await Subscriber.create({
          email: "confirm-legacy@example.com",
          active: false,
          status: "pending",
          consentStatus: "legacy_unverified",
          suppressionReason: "legacy_import_review",
          confirmTokenHash: tokLeg.tokenHash,
          confirmTokenExpiresAt: tokLeg.expiresAt,
        });
        const rLeg = await callConfirm(tokLeg.rawToken, 6);
        assert.equal(rLeg.status, 200);
        const legSub = (await Subscriber.findOne({ email: "confirm-legacy@example.com" }).lean()) as {
          status: string;
          suppressionReason: string;
        };
        assert.equal(legSub.status, "confirmed");
        assert.equal(legSub.suppressionReason, "");

        // 6. Unsubscribed record with stale token -> 400, remains unsubscribed
        const tokUnsub = createConfirmationToken();
        await Subscriber.create({
          email: "confirm-unsub@example.com",
          active: false,
          status: "unsubscribed",
          consentStatus: "double_opt_in",
          suppressionReason: "user_unsubscribed",
          confirmTokenHash: tokUnsub.tokenHash,
          confirmTokenExpiresAt: tokUnsub.expiresAt,
        });
        const rUnsub = await callConfirm(tokUnsub.rawToken, 7);
        assert.equal(rUnsub.status, 400);
        const unsubAfter = (await Subscriber.findOne({ email: "confirm-unsub@example.com" }).lean()) as { status: string };
        assert.equal(unsubAfter.status, "unsubscribed");

        // 7. Suppressed (complaint) record -> 400, suppression preserved
        const tokComp = createConfirmationToken();
        await Subscriber.create({
          email: "confirm-comp@example.com",
          active: false,
          status: "complained",
          consentStatus: "double_opt_in",
          suppressionReason: "complaint",
          confirmTokenHash: tokComp.tokenHash,
          confirmTokenExpiresAt: tokComp.expiresAt,
        });
        const rComp = await callConfirm(tokComp.rawToken, 8);
        assert.equal(rComp.status, 400);
        const compAfter = (await Subscriber.findOne({ email: "confirm-comp@example.com" }).lean()) as {
          status: string;
          suppressionReason: string;
        };
        assert.equal(compAfter.status, "complained");
        assert.equal(compAfter.suppressionReason, "complaint");

        // 8. Guarded renewal never overwrites unsubscribed record when resubscribe flag is false
        const renewBlocked = await requestNewsletterConfirmation({
          email: "confirm-unsub@example.com",
          source: "homepage",
          consentSource: "homepage",
          evidenceTag: "web_form",
          allowResubscribeFromUnsubscribed: false,
          transport: null,
        });
        assert.equal(renewBlocked.requested, false);
        assert.equal(renewBlocked.reason, "unsubscribed_requires_explicit");
      });

      await test("Mongo: legacy confirmed records require a fresh link and active subscribers stay unchanged", async () => {
        const email = "confirmed-legacy@example.com";
        await Subscriber.create({
          email, status: "confirmed", active: true, consentStatus: "explicit",
          suppressionReason: "legacy_import_review", topics: ["research"],
        });
        let token = "";
        const input = {
          email, source: "test", consentSource: "test", evidenceTag: "fresh",
          transport: {
            async sendConfirmation({ text }: { text: string }) {
              token = text.match(/token=([A-Za-z0-9_-]+)/)?.[1] ?? "";
              return { ok: true };
            },
          },
        };
        const requested = await requestNewsletterConfirmation(input);
        assert.equal(requested.sent, true);
        assert.ok(token);
        const waiting = await Subscriber.findOne({ email });
        assert.equal(waiting.status, "pending");
        assert.equal(waiting.active, false);
        assert.equal(waiting.suppressionReason, "legacy_import_review");
        const { POST } = await import("../app/api/subscribe/confirm/route");
        const res = await POST(new Request("http://localhost/api/subscribe/confirm", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        }));
        assert.equal(res.status, 200);
        const confirmed = await Subscriber.findOne({ email });
        assert.equal(confirmed.suppressionReason, "");
        assert.deepEqual([...confirmed.topics], ["research"]);
        assert.equal((await requestNewsletterConfirmation(input)).reason, "already_confirmed");
      });

      await test("Mongo: overlapping requests dispatch once and stale resubscribe requests stop", async () => {
        const email = "simultaneous@example.com";
        let sends = 0;
        const input = {
          email, source: "test", consentSource: "test", evidenceTag: "simultaneous",
          transport: { async sendConfirmation() { sends++; return { ok: true }; } },
        };
        await Subscriber.create({ email, active: false, status: "pending" });
        const results = await Promise.all(Array.from({ length: 4 }, () => requestNewsletterConfirmation(input)));
        assert.equal(sends, 1);
        assert.equal(results.filter((x) => x.sent).length, 1);
        assert.equal((await requestNewsletterConfirmation(input)).reason, "recent_request");
        const current = await Subscriber.findOne({ email });
        const newer = new Date(current.updatedAt.getTime() + 1000);
        await Subscriber.collection.updateOne({ email }, { $set: {
          status: "unsubscribed", active: false, updatedAt: newer, unsubscribedAt: newer,
          confirmTokenHash: null, confirmTokenExpiresAt: null,
        } });
        const stale = await requestNewsletterConfirmation({
          ...input, allowResubscribeFromUnsubscribed: true, expectedUpdatedAt: current.updatedAt,
        });
        assert.equal(stale.reason, "state_changed");
        assert.equal(sends, 1);
        assert.equal((await Subscriber.findOne({ email })).status, "unsubscribed");
      });

    } finally {
      if (priorConfirmFlag === undefined) delete process.env.NEWSLETTER_CONFIRM_EMAIL_ENABLED;
      else process.env.NEWSLETTER_CONFIRM_EMAIL_ENABLED = priorConfirmFlag;
      if (priorDeployment === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = priorDeployment;
    }

    // -------------------------------------------------------------------------
    // TEST 10: Legacy quota reconciliation upgrade compatibility (EXACT fixture)
    // Prior schema op with A settled (numeric=1, no settledIds, no appliedKeys) +
    // 1 independent hold (bucket balance=2) -> reconciling A & B leaves 1!
    // Plus ambiguous legacy op preserves hold and surfaces warning.
    // -------------------------------------------------------------------------
    await test("Mongo: legacy upgrade reconciliation avoids double-decrementing A and preserves ambiguous holds", async () => {
      await Promise.all([
        NewsletterQuotaBucket.deleteMany({}),
        NewsletterOperation.deleteMany({}),
      ]);

      const now = new Date("2026-12-31T14:00:00.000Z");
      const dayKey = "day:2026-12-31";
      const monthKey = "month:2026-12";

      await NewsletterQuotaBucket.insertMany([
        { key: dayKey, reservedCount: 2 },
        { key: monthKey, reservedCount: 2 },
      ]);
      const campDoc = await Newsletter.create({ subject: "Legacy Quota Upgrade", content: "<p>Hi</p>" });

      // Independent unrelated hold (1 unit)
      await NewsletterOperation.create({
        campaignId: campDoc._id,
        operationId: "op_unrelated_hold",
        mode: "broadcast",
        reservedCount: 1,
        acceptedProviderIds: ["indep_1"],
        reservationDayKey: dayKey,
        reservationMonthKey: monthKey,
        reservationDateKey: "2026-12-31",
        reservationState: "accepted_held",
        status: "completed",
      });

      // Exact legacy schema op: A already reconciled & settled numerically (1), NO settled IDs arrays!
      await NewsletterOperation.collection.insertOne({
        campaignId: campDoc._id,
        operationId: "op_legacy_ab",
        mode: "broadcast",
        reservedCount: 2,
        acceptedProviderIds: ["legacy_A", "legacy_B"],
        reconciledDayProviderIds: ["legacy_A"],
        reconciledMonthProviderIds: ["legacy_A"],
        bucketSettledDayCount: 1,
        bucketSettledMonthCount: 1,
        reservationDayKey: dayKey,
        reservationMonthKey: monthKey,
        reservationDateKey: "2026-12-31",
        reservationState: "accepted_held",
        status: "completed",
      });

      // Concurrent summaries catch up A & B -> B decrements once, A is backfilled WITHOUT decrement!
      const fetcher = async (ts: Date) => ({
        ok: true as const,
        sentToday: 2,
        receivedToday: 0,
        sentThisMonth: 2,
        sentTodayIds: ["legacy_A", "legacy_B"],
        sentThisMonthIds: ["legacy_A", "legacy_B"],
        fetchedAt: ts.toISOString(),
        recentActivity: [],
      });
      const [qA, qB] = await Promise.all([
        getNewsletterQuotaSummary({ now, quotaFetcher: fetcher }),
        getNewsletterQuotaSummary({ now, quotaFetcher: fetcher }),
      ]);
      assert.equal(qA.reservedToday, 1, "both buckets must retain the 1 independent hold");
      assert.equal(qB.reservedToday, 1);
      assert.equal(qA.reservedThisMonth, 1);
      assert.equal(qB.reservedThisMonth, 1);

      const dayBucket = (await NewsletterQuotaBucket.findOne({ key: dayKey }).lean()) as { reservedCount: number };
      const monthBucket = (await NewsletterQuotaBucket.findOne({ key: monthKey }).lean()) as { reservedCount: number };
      assert.equal(dayBucket.reservedCount, 1);
      assert.equal(monthBucket.reservedCount, 1);

      // Replay must be a complete no-op
      const replay = await reconcileAcceptedReservations(
        { sentTodayIds: ["legacy_A", "legacy_B"], sentThisMonthIds: ["legacy_A", "legacy_B"] },
        now,
      );
      assert.equal(replay.settledDayCount, 0);
      assert.equal(replay.settledMonthCount, 0);

      // Ambiguous legacy op: 2 reconciled IDs but numeric settled count is 1 -> preserve hold & warn!
      await NewsletterQuotaBucket.updateOne({ key: dayKey }, { $set: { reservedCount: 2 } });
      await NewsletterQuotaBucket.updateOne({ key: monthKey }, { $set: { reservedCount: 2 } });
      await NewsletterOperation.collection.insertOne({
        campaignId: campDoc._id,
        operationId: "op_legacy_ambiguous",
        mode: "broadcast",
        reservedCount: 2,
        acceptedProviderIds: ["amb_A", "amb_B"],
        reconciledDayProviderIds: ["amb_A", "amb_B"],
        reconciledMonthProviderIds: ["amb_A", "amb_B"],
        bucketSettledDayCount: 1,
        bucketSettledMonthCount: 1,
        reservationDayKey: dayKey,
        reservationMonthKey: monthKey,
        reservationDateKey: "2026-12-31",
        reservationState: "accepted_held",
        status: "completed",
      });
      const ambRes = await reconcileAcceptedReservations(
        { sentTodayIds: ["amb_A", "amb_B"], sentThisMonthIds: ["amb_A", "amb_B"] },
        now,
      );
      assert.ok(ambRes.legacyWarnings >= 2, "must surface ambiguity warning for day & month");
      assert.equal(ambRes.settledDayCount, 0);
      assert.equal(ambRes.settledMonthCount, 0);
      const dayAfterAmb = (await NewsletterQuotaBucket.findOne({ key: dayKey }).lean()) as { reservedCount: number };
      assert.equal(dayAfterAmb.reservedCount, 2, "ambiguous hold must remain preserved");
      const ambOp = (await NewsletterOperation.findOne({ operationId: "op_legacy_ambiguous" }).lean()) as {
        reservationState: string;
      };
      assert.equal(ambOp.reservationState, "accepted_held", "ambiguous op must NOT release");
    });

    console.log(`\nALL ${passed} DISPOSABLE MONGO EMAIL HUB TESTS PASSED`);
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error("MONGO TEST FAILED:", err);
  process.exit(1);
});
