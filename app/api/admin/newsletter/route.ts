import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Newsletter from "@/models/Newsletter";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { isSuperAdmin } from "@/lib/authz";
import {
  isNewsletterSendingEnabled,
  isPreviewDeployment,
} from "@/lib/newsletter-config";
import { verifySameOriginRequest } from "@/lib/newsletter-security";
import { createNewsletterDraft } from "@/lib/newsletter-service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isSuperAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    await dbConnect();

    const { searchParams } = new URL(req.url);
    const includeOverview = searchParams.get("overview") === "true";

    const newsletters = await Newsletter.find()
      .sort({ updatedAt: -1, createdAt: -1 })
      .limit(200)
      .lean();

    if (!includeOverview) {
      return NextResponse.json(newsletters);
    }

    const pausedCampaigns = newsletters.filter(
      (n) => String((n as { status?: string }).status || "") === "paused",
    );

    return NextResponse.json({
      newsletters,
      sendingEnabled: isNewsletterSendingEnabled(),
      isPreview: isPreviewDeployment(),
      pausedCount: pausedCampaigns.length,
    });
  } catch (error) {
    console.error("Failed to fetch newsletters:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}

export async function POST(req: Request) {
  try {
    const originCheck = verifySameOriginRequest(req);
    if (!originCheck.ok) {
      return NextResponse.json({ error: originCheck.error }, { status: 403 });
    }

    const session = await getServerSession(authOptions);
    if (!session || !isSuperAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    await dbConnect();

    const result = await createNewsletterDraft({
      subject: String(body.subject || ""),
      preheader: typeof body.preheader === "string" ? body.preheader : "",
      content: typeof body.content === "string" ? body.content : "",
      plainText: typeof body.plainText === "string" ? body.plainText : "",
      templateId: typeof body.templateId === "string" ? body.templateId : "",
      bannerUrl: typeof body.bannerUrl === "string" ? body.bannerUrl : "",
      bannerAlt: typeof body.bannerAlt === "string" ? body.bannerAlt : "",
      audienceMode:
        body.audienceMode === "topic_segment" ? "topic_segment" : "all_confirmed",
      targetTopics: Array.isArray(body.targetTopics) ? body.targetTopics : [],
    });

    if (!result.ok) {
      return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
    }

    return NextResponse.json(result.data.newsletter, { status: 201 });
  } catch (error) {
    console.error("Failed to create newsletter:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}
