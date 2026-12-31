const RESTRICTIVE_RANK: Record<string, number> = {
  complained: 5,
  bounced: 4,
  suppressed: 3,
  unsubscribed: 2,
  pending: 1,
  confirmed: 0,
};

function mostRestrictiveStatus(a: string, b: string): string {
  const ra = RESTRICTIVE_RANK[a] ?? 1;
  const rb = RESTRICTIVE_RANK[b] ?? 1;
  return ra >= rb ? a : b;
}

export interface MigrationCollectionLike {
  find(filter: Record<string, unknown>): {
    toArray(): Promise<Array<Record<string, unknown>>>;
  };
  updateOne(
    filter: { _id: unknown },
    update: { $set: Record<string, unknown> },
  ): Promise<unknown>;
}

export interface MigrationDbLike {
  collection(name: string): MigrationCollectionLike;
}

/**
 * Pure, additive, idempotent Email Hub migration analyzer/runner.
 *
 * - Runs in dry-run mode unless `apply: true` is explicitly passed.
 * - Never deletes records, never prints email addresses, never fabricates consent.
 * - Preserves the most restrictive suppression state across duplicate addresses.
 * - Holds incomplete legacy campaigns without frozen audiences as `paused`.
 */
export async function analyzeAndMigrate({
  db,
  apply = false,
}: {
  db: MigrationDbLike;
  apply?: boolean;
}) {
  const subCol = db.collection("subscribers");
  const nlCol = db.collection("newsletters");
  const delCol = db.collection("newsletterdeliveries");

  const subscribers = await subCol.find({}).toArray();
  const newsletters = await nlCol.find({}).toArray();
  const deliveries = await delCol.find({}).toArray();
  const deliveryCountByCampaign = new Map<string, number>();
  for (const d of deliveries) {
    const cid = String(d.campaignId || "");
    if (!cid) continue;
    deliveryCountByCampaign.set(cid, (deliveryCountByCampaign.get(cid) || 0) + 1);
  }

  const byNormalized = new Map<string, Array<Record<string, unknown>>>();
  const report = {
    mode: apply ? "apply" : "dry-run",
    subscribers: {
      totalScanned: subscribers.length,
      duplicateAddressGroups: 0,
      conflictingStates: 0,
      unknownConsent: 0,
      registeredUserImports: 0,
      oldOptOuts: 0,
      alreadyMigrated: 0,
      wouldUpdate: 0,
      updated: 0,
    },
    campaigns: {
      totalScanned: newsletters.length,
      legacySentRecipientsPresent: 0,
      incompleteLegacyHeldForReview: 0,
      falseCompletedOrIncompleteCampaigns: 0,
      alreadyMigrated: 0,
      wouldUpdate: 0,
      updated: 0,
    },
  };

  for (const s of subscribers) {
    const emailNorm = String(s.email || "").trim().toLowerCase();
    if (!emailNorm) continue;
    const list = byNormalized.get(emailNorm) || [];
    list.push(s);
    byNormalized.set(emailNorm, list);
  }

  for (const [, group] of byNormalized.entries()) {
    if (group.length > 1) {
      report.subscribers.duplicateAddressGroups += 1;
      const activeVals = new Set(group.map((g) => Boolean(g.active)));
      const statusVals = new Set(group.map((g) => String(g.status || "")));
      if (activeVals.size > 1 || statusVals.size > 1) {
        report.subscribers.conflictingStates += 1;
      }
    }

    let groupStatus = "pending";
    let sawOptOut = false;
    let sawLegacyUnknown = false;
    let sawRegisteredImport = false;

    for (const s of group) {
      if (s.source === "registered-user") sawRegisteredImport = true;
      const hasExplicitStatus = typeof s.status === "string" && s.status.length > 0;
      const isActiveFalse = s.active === false;

      if (isActiveFalse) {
        sawOptOut = true;
        groupStatus = mostRestrictiveStatus(
          groupStatus,
          String(s.status || "unsubscribed"),
        );
      } else if (hasExplicitStatus) {
        groupStatus = mostRestrictiveStatus(groupStatus, String(s.status));
      } else if (s.active === true && !s.consentStatus) {
        sawLegacyUnknown = true;
        groupStatus = mostRestrictiveStatus(groupStatus, "pending");
      }
    }

    if (sawRegisteredImport) report.subscribers.registeredUserImports += 1;
    if (sawOptOut) report.subscribers.oldOptOuts += 1;
    if (sawLegacyUnknown) report.subscribers.unknownConsent += 1;

    for (const s of group) {
      const hasConsentField =
        typeof s.consentStatus === "string" && s.consentStatus.length > 0;
      const hasStatusField = typeof s.status === "string" && s.status.length > 0;

      if (hasConsentField && hasStatusField && String(s.status) === groupStatus) {
        report.subscribers.alreadyMigrated += 1;
        continue;
      }

      const patch: Record<string, unknown> = {};
      if (!hasStatusField) {
        if (s.active === false) {
          patch.status = mostRestrictiveStatus("unsubscribed", groupStatus);
          patch.suppressionReason = s.suppressionReason || "legacy_opt_out";
          patch.active = false;
        } else if (RESTRICTIVE_RANK[groupStatus] >= RESTRICTIVE_RANK.unsubscribed) {
          patch.status = groupStatus;
          patch.active = false;
          patch.consentStatus = "legacy_unverified";
          patch.suppressionReason =
            s.suppressionReason || "legacy_conflict_preserved";
        } else {
          patch.status = "pending";
          patch.active = false;
          patch.consentStatus = "legacy_unverified";
          patch.suppressionReason = "legacy_import_review";
        }
      } else if (mostRestrictiveStatus(String(s.status), groupStatus) !== String(s.status)) {
        patch.status = groupStatus;
        patch.active = false;
        if (groupStatus === "unsubscribed" || groupStatus === "suppressed") {
          patch.suppressionReason =
            s.suppressionReason || "legacy_conflict_preserved";
        }
      }

      if (!hasConsentField && !patch.consentStatus) {
        patch.consentStatus =
          s.status === "confirmed" && s.confirmedAt
            ? "explicit"
            : "legacy_unverified";
      }

      if (!s.tokenVersion) patch.tokenVersion = 1;
      if (!Array.isArray(s.topics) || s.topics.length === 0) {
        patch.topics = ["digest", "courses", "announcements"];
      }

      if (Object.keys(patch).length > 0) {
        report.subscribers.wouldUpdate += 1;
        if (apply) {
          await subCol.updateOne({ _id: s._id }, { $set: patch });
          report.subscribers.updated += 1;
        }
      } else {
        report.subscribers.alreadyMigrated += 1;
      }
    }
  }

  for (const n of newsletters) {
    const hasLegacySent =
      Array.isArray(n.sentRecipients) && n.sentRecipients.length > 0;
    if (hasLegacySent) report.campaigns.legacySentRecipientsPresent += 1;

    const status = String(n.status || "draft");
    const isIncompleteLegacy =
      status === "partially_sent" || status === "sending" || status === "scheduled";

    const approvedCount = Number(n.approvedEligibleCount || 0);
    const actualDeliveries = deliveryCountByCampaign.get(String(n._id || "")) || 0;
    const isFalseComplete =
      (status === "completed" || status === "sent") &&
      approvedCount > 0 &&
      actualDeliveries < approvedCount;
    if (isFalseComplete) {
      report.campaigns.falseCompletedOrIncompleteCampaigns += 1;
    }

    const patch: Record<string, unknown> = {};
    if (typeof n.revision !== "number") patch.revision = 1;
    if (typeof n.preheader !== "string") patch.preheader = "";
    if (typeof n.plainText !== "string") patch.plainText = "";
    if (typeof n.bannerUrl !== "string") patch.bannerUrl = "";
    if (typeof n.bannerAlt !== "string") patch.bannerAlt = "";
    if (!n.audienceMode) patch.audienceMode = "all_confirmed";
    if (!Array.isArray(n.targetTopics)) patch.targetTopics = [];

    if (isIncompleteLegacy && !n.approvalNonce) {
      report.campaigns.incompleteLegacyHeldForReview += 1;
      patch.status = "paused";
      patch.pauseReason =
        "Held for review after Email Hub migration (incomplete legacy campaign without frozen audience).";
    }

    if (Object.keys(patch).length > 0) {
      report.campaigns.wouldUpdate += 1;
      if (apply) {
        await nlCol.updateOne({ _id: n._id }, { $set: patch });
        report.campaigns.updated += 1;
      }
    } else {
      report.campaigns.alreadyMigrated += 1;
    }
  }

  return report;
}
