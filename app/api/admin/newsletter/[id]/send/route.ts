import mongoose from "mongoose";
import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { isSuperAdmin } from "@/lib/authz";
import {
  getNewsletterQuotaConfig,
  normalizeEmail,
} from "@/lib/newsletter-config";
import {
  validateSendRequestBody,
  verifySameOriginRequest,
} from "@/lib/newsletter-security";
import {
  createMongooseDispatchStore,
  createResendMailTransport,
  runCampaignDispatchWithStore,
  sendNewsletterTest,
} from "@/lib/newsletter-service";

export const dynamic = "force-dynamic";

export async function POST(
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

    // Reject missing, empty, malformed, ambiguous, or conflicting bodies before ANY DB/provider call
    const rawBody = await req.json().catch(() => null);
    const config = getNewsletterQuotaConfig();
    const parsed = validateSendRequestBody(rawBody, config.maxBatchSize);
    if (!parsed.ok) {
      return NextResponse.json(
        { error: parsed.error, code: "INVALID_SEND_REQUEST" },
        { status: 400 },
      );
    }

    await dbConnect();
    const actorEmail = normalizeEmail(session.user?.email);
    const reqData = parsed.data;

    if (reqData.mode === "test") {
      const testRes = await sendNewsletterTest({
        campaignId: id,
        operationId: reqData.operationId,
        actorEmail,
        recipientEmails: reqData.recipientEmails,
        toAllAdmins: reqData.toAllAdmins,
      });
      if (!testRes.ok) {
        return NextResponse.json(
          { error: testRes.error, code: testRes.code },
          { status: testRes.status },
        );
      }
      return NextResponse.json({ success: true, ...testRes.data });
    }

    // Broadcast, resume, or individual — strictly via Resend (NO Buttondown fallback)
    const dispatchRes = await runCampaignDispatchWithStore({
      store: createMongooseDispatchStore(),
      transport: createResendMailTransport(),
      campaignId: id,
      mode: reqData.mode,
      operationId: reqData.operationId,
      actorEmail,
      ...(reqData.mode === "individual"
        ? {
            subscriberId: reqData.subscriberId,
            approvedRevision: reqData.approvedRevision,
            approvalNonce: reqData.approvalNonce,
            approvedEligibleCount: reqData.approvedEligibleCount,
          }
        : {}),
      ...(reqData.mode === "broadcast" || reqData.mode === "resume"
        ? {
            approvalNonce: reqData.approvalNonce,
            approvedRevision: reqData.approvedRevision,
            approvedEligibleCount: reqData.approvedEligibleCount,
            batchLimit: reqData.batchLimit,
          }
        : {}),
    });

    if (!dispatchRes.ok) {
      return NextResponse.json(
        {
          error: dispatchRes.error,
          code: dispatchRes.code,
          ...(dispatchRes.details || {}),
        },
        { status: dispatchRes.status },
      );
    }

    return NextResponse.json({ success: true, ...dispatchRes.data });
  } catch (error) {
    console.error("Send Newsletter Error:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}
