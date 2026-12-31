import assert from "node:assert/strict";
import mongoose from "mongoose";
import Newsletter from "../models/Newsletter";
import NewsletterDelivery from "../models/NewsletterDelivery";
import NewsletterOperation from "../models/NewsletterOperation";
import NewsletterQuotaBucket from "../models/NewsletterQuotaBucket";
import EmailWebhookEvent from "../models/EmailWebhookEvent";
import Subscriber from "../models/Subscriber";
import User from "../models/User";
import {
  approveNewsletterCampaign,
  createMongooseDispatchStore,
  createNewsletterDraft,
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
