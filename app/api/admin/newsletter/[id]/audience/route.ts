import mongoose from "mongoose";
import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Newsletter from "@/models/Newsletter";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { isSuperAdmin } from "@/lib/authz";
import {
  getNewsletterQuotaConfig,
  isNewsletterSendingEnabled,
  isPreviewDeployment,
  sanitizeTopics,
} from "@/lib/newsletter-config";
import {
  getCampaignAudienceBreakdown,
  getNewsletterQuotaSummary,
} from "@/lib/newsletter-service";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isSuperAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid newsletter ID" }, { status: 400 });
    }

    await dbConnect();
    const campaign = await Newsletter.findById(id).lean();
    if (!campaign) {
      return NextResponse.json({ error: "Newsletter not found" }, { status: 404 });
    }

    const c = campaign as Record<string, unknown>;
    const { searchParams } = new URL(req.url);
    const modeParam = searchParams.get("audienceMode");
    const audienceMode =
      modeParam === "topic_segment"
        ? "topic_segment"
        : modeParam === "all_confirmed"
          ? "all_confirmed"
          : c.audienceMode === "topic_segment"
            ? "topic_segment"
            : "all_confirmed";
    const topicsParam = searchParams.get("topics");
    const targetTopics = topicsParam
      ? sanitizeTopics(topicsParam.split(","))
      : Array.isArray(c.targetTopics)
        ? (c.targetTopics as string[])
        : [];

    const [audience, quota] = await Promise.all([
      getCampaignAudienceBreakdown({
        audienceMode,
        targetTopics,
        sentRecipients: Array.isArray(c.sentRecipients)
          ? (c.sentRecipients as string[])
          : [],
      }),
      getNewsletterQuotaSummary(),
    ]);

    const config = getNewsletterQuotaConfig();
    const safePerBatch = Math.max(1, Math.min(config.maxBatchSize, quota.safeCapacity || config.maxBatchSize));
    const estimatedBatches =
      audience.eligibleCount === 0
        ? 0
        : Math.ceil(audience.eligibleCount / safePerBatch);

    return NextResponse.json({
      campaignId: String(c._id),
      revision: Number(c.revision || 1),
      status: String(c.status || "draft"),
      audienceMode,
      targetTopics,
      totalRecords: audience.totalRecords,
      eligibleCount: audience.eligibleCount,
      exclusions: audience.exclusions,
      estimatedBatches,
      maxBatchSize: config.maxBatchSize,
      approvedAt: c.approvedAt || null,
      approvedBy: c.approvedBy || "",
      approvedRevision: c.approvedRevision ?? null,
      approvedEligibleCount: Number(c.approvedEligibleCount || 0),
      approvalNonce: String(c.approvalNonce || ""),
      quota,
      sendingEnabled: isNewsletterSendingEnabled(),
      isPreview: isPreviewDeployment(),
    });
  } catch (error) {
    console.error("Audience review error:", error);
    return NextResponse.json({ error: "Failed to review audience" }, { status: 500 });
  }
}
