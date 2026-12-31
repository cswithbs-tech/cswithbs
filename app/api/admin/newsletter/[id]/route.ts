import mongoose from "mongoose";
import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Newsletter from "@/models/Newsletter";
import NewsletterDelivery from "@/models/NewsletterDelivery";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { isSuperAdmin } from "@/lib/authz";
import { verifySameOriginRequest } from "@/lib/newsletter-security";
import {
  buildDuplicateDraftPayload,
  canDeleteCampaign,
} from "@/lib/newsletter-drafts";
import {
  approveNewsletterCampaign,
  updateNewsletterDraft,
} from "@/lib/newsletter-service";
import { computeDeliverySummaryFromStatuses } from "@/lib/newsletter-dispatch";
import { normalizeEmail } from "@/lib/newsletter-config";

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

    const { searchParams } = new URL(req.url);
    const includeLogs = searchParams.get("logs") === "true";
    const statusFilter = searchParams.get("status")?.trim() || "";
    const page = Math.max(1, Number.parseInt(searchParams.get("page") || "1", 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(searchParams.get("limit") || "25", 10) || 25));

    const newsletter = await Newsletter.findById(id).lean();
    if (!newsletter) {
      return NextResponse.json({ error: "Newsletter not found" }, { status: 404 });
    }

    if (!includeLogs) {
      return NextResponse.json(newsletter);
    }

    const objId = new mongoose.Types.ObjectId(id);
    const logFilter: Record<string, unknown> = { campaignId: objId };
    if (statusFilter && statusFilter !== "all") {
      logFilter.status = statusFilter;
    }

    const [logs, totalLogs, allStatuses] = await Promise.all([
      NewsletterDelivery.find(logFilter)
        .sort({ batchIndex: 1, updatedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      NewsletterDelivery.countDocuments(logFilter),
      NewsletterDelivery.find({ campaignId: objId }, "status").lean(),
    ]);

    const deliverySummary =
      allStatuses.length > 0
        ? computeDeliverySummaryFromStatuses(allStatuses as Array<{ status: string }>)
        : (newsletter as { deliverySummary?: Record<string, number> }).deliverySummary || {
            accepted: 0,
            delivered: 0,
            bounced: 0,
            complained: 0,
            failed: 0,
            unknown: 0,
            skipped: 0,
            remaining: 0,
          };

    return NextResponse.json({
      newsletter,
      deliverySummary,
      logs,
      pagination: {
        page,
        limit,
        total: totalLogs,
        totalPages: Math.max(1, Math.ceil(totalLogs / limit)),
      },
    });
  } catch (error) {
    console.error("Fetch newsletter error:", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const originCheck = verifySameOriginRequest(req);
    if (!originCheck.ok) {
      return NextResponse.json({ error: originCheck.error }, { status: 403 });
    }

    const session = await getServerSession(authOptions);
    if (!session || !isSuperAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid newsletter ID" }, { status: 400 });
    }

    const rawBody = await req.json().catch(() => null);
    if (!rawBody || typeof rawBody !== "object") {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    await dbConnect();
    const action = typeof rawBody.action === "string" ? rawBody.action.trim() : "edit";

    // Explicit Duplicate as new draft (safe on sent, partially_sent, paused, archived, or draft)
    if (action === "duplicate") {
      const source = await Newsletter.findById(id).lean();
      if (!source) {
        return NextResponse.json({ error: "Newsletter not found" }, { status: 404 });
      }
      const dupPayload = buildDuplicateDraftPayload(source as Record<string, unknown>);
      const created = await Newsletter.create(dupPayload);
      return NextResponse.json(created, { status: 201 });
    }

    // Explicit Pause
    if (action === "pause") {
      const reason =
        typeof rawBody.pauseReason === "string" && rawBody.pauseReason.trim()
          ? rawBody.pauseReason.trim().slice(0, 240)
          : "Manually paused by owner.";
      const updated = await Newsletter.findOneAndUpdate(
        {
          _id: new mongoose.Types.ObjectId(id),
          status: { $in: ["approved", "sending", "partially_sent", "paused"] },
        },
        { $set: { status: "paused", pauseReason: reason } },
        { returnDocument: "after" },
      ).lean();
      if (!updated) {
        return NextResponse.json(
          { error: "Only approved, sending, or partially sent campaigns can be paused." },
          { status: 409 },
        );
      }
      return NextResponse.json(updated);
    }

    // Explicit Archive
    if (action === "archive") {
      const updated = await Newsletter.findOneAndUpdate(
        {
          _id: new mongoose.Types.ObjectId(id),
          status: { $nin: ["sending"] },
        },
        { $set: { status: "archived", archivedAt: new Date() } },
        { returnDocument: "after" },
      ).lean();
      if (!updated) {
        return NextResponse.json(
          { error: "Cannot archive a campaign while sending is in progress." },
          { status: 409 },
        );
      }
      return NextResponse.json(updated);
    }

    // Explicit Approve (freezes eligible recipient IDs & records approval nonce)
    if (action === "approve") {
      const expectedRevision = Number(rawBody.expectedRevision);
      if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
        return NextResponse.json(
          { error: "expectedRevision must be a positive integer to approve." },
          { status: 400 },
        );
      }
      const approveRes = await approveNewsletterCampaign({
        id,
        expectedRevision,
        actorEmail: normalizeEmail(session.user?.email),
        audienceMode:
          rawBody.audienceMode === "topic_segment"
            ? "topic_segment"
            : rawBody.audienceMode === "all_confirmed"
              ? "all_confirmed"
              : undefined,
        targetTopics: Array.isArray(rawBody.targetTopics)
          ? rawBody.targetTopics
          : undefined,
      });
      if (!approveRes.ok) {
        return NextResponse.json(
          { error: approveRes.error, code: approveRes.code, ...(approveRes.details || {}) },
          { status: approveRes.status },
        );
      }
      return NextResponse.json(approveRes.data.newsletter);
    }

    // Default: Edit draft with optimistic concurrency & approval invalidation
    const expectedRevision =
      rawBody.expectedRevision !== undefined
        ? Number(rawBody.expectedRevision)
        : undefined;
    if (
      expectedRevision !== undefined &&
      (!Number.isInteger(expectedRevision) || expectedRevision < 1)
    ) {
      return NextResponse.json(
        { error: "expectedRevision must be a positive integer." },
        { status: 400 },
      );
    }

    const editRes = await updateNewsletterDraft({
      id,
      expectedRevision,
      patch: {
        ...(rawBody.subject !== undefined ? { subject: String(rawBody.subject) } : {}),
        ...(rawBody.preheader !== undefined ? { preheader: String(rawBody.preheader) } : {}),
        ...(rawBody.content !== undefined ? { content: String(rawBody.content) } : {}),
        ...(rawBody.plainText !== undefined ? { plainText: String(rawBody.plainText) } : {}),
        ...(rawBody.templateId !== undefined ? { templateId: String(rawBody.templateId) } : {}),
        ...(rawBody.bannerUrl !== undefined ? { bannerUrl: String(rawBody.bannerUrl) } : {}),
        ...(rawBody.bannerAlt !== undefined ? { bannerAlt: String(rawBody.bannerAlt) } : {}),
        ...(rawBody.audienceMode === "topic_segment" || rawBody.audienceMode === "all_confirmed"
          ? { audienceMode: rawBody.audienceMode }
          : {}),
        ...(Array.isArray(rawBody.targetTopics) ? { targetTopics: rawBody.targetTopics } : {}),
      },
    });

    if (!editRes.ok) {
      return NextResponse.json(
        { error: editRes.error, code: editRes.code, ...(editRes.details || {}) },
        { status: editRes.status },
      );
    }

    return NextResponse.json(editRes.data.newsletter);
  } catch (error) {
    console.error("Update newsletter error:", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const originCheck = verifySameOriginRequest(req);
    if (!originCheck.ok) {
      return NextResponse.json({ error: originCheck.error }, { status: 403 });
    }

    const session = await getServerSession(authOptions);
    if (!session || !isSuperAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid newsletter ID" }, { status: 400 });
    }

    await dbConnect();
    const existing = await Newsletter.findById(id).select("status sentRecipients").lean();
    if (!existing) {
      return NextResponse.json({ error: "Newsletter not found" }, { status: 404 });
    }

    const status = String((existing as { status?: string }).status || "");
    const sentCount = Array.isArray((existing as { sentRecipients?: string[] }).sentRecipients)
      ? (existing as { sentRecipients: string[] }).sentRecipients.length
      : 0;

    if (!canDeleteCampaign(status) || sentCount > 0) {
      return NextResponse.json(
        {
          error:
            "Only unsent draft campaigns can be deleted. Historical, approved, paused, or partially sent campaigns are preserved for auditability (use Archive instead).",
        },
        { status: 409 },
      );
    }

    const hasDeliveries = await NewsletterDelivery.exists({
      campaignId: new mongoose.Types.ObjectId(id),
    });
    if (hasDeliveries) {
      return NextResponse.json(
        { error: "Campaign has delivery ledger history and cannot be deleted. Use Archive instead." },
        { status: 409 },
      );
    }

    await Newsletter.findByIdAndDelete(id);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Delete newsletter error:", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
