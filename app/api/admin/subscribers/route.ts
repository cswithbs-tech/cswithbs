import mongoose from "mongoose";
import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Subscriber from "@/models/Subscriber";
import User from "@/models/User";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { escapeRegex } from "@/lib/security";
import { isAdmin, isSuperAdmin } from "@/lib/authz";
import { isValidEmail, normalizeEmail, sanitizeTopics } from "@/lib/newsletter-config";
import { verifySameOriginRequest } from "@/lib/newsletter-security";

export const dynamic = "force-dynamic";

function parseSafeInt(raw: string | null, fallback: number, min: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.min(parsed, max);
}

function deriveExclusionLabel(sub: Record<string, unknown>): string {
  const st = String(sub.status || "").toLowerCase();
  const cs = String(sub.consentStatus || "").toLowerCase();
  const sr = String(sub.suppressionReason || "");
  if (st === "complained" || sr === "complaint") return "Spam complaint (suppressed)";
  if (st === "bounced" || sub.bounceType === "hard" || sr === "hard_bounce") {
    return "Hard bounce (suppressed)";
  }
  if (st === "unsubscribed" || sub.active === false) return "Unsubscribed";
  if (st === "suppressed" || sr === "admin_suppressed") return "Admin suppressed";
  if (cs === "legacy_unverified" || sr === "legacy_import_review") {
    return "Legacy unverified (needs review)";
  }
  if (st === "pending") return "Pending confirmation";
  if (st === "confirmed" && (cs === "double_opt_in" || cs === "explicit")) return "";
  return "Unverified consent";
}

export async function GET(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    await dbConnect();

    const { searchParams } = new URL(request.url);
    const query = searchParams.get("q")?.trim();
    const status = searchParams.get("status");
    const source = searchParams.get("source");
    const topic = searchParams.get("topic");
    const consentFrom = searchParams.get("consentFrom");
    const consentTo = searchParams.get("consentTo");
    const sortParam = searchParams.get("sort") || "alpha_asc";
    const isExport = searchParams.get("export") === "true" || searchParams.get("all") === "true";

    const page = parseSafeInt(searchParams.get("page"), 1, 1, 10_000);
    const limit = parseSafeInt(searchParams.get("limit"), 10, 1, 100);

    const adminUsers = await User.find(
      { roles: { $in: ["ADMIN", "SUPER_ADMIN", "admin", "super_admin"] } },
      "email",
    ).lean();
    const adminEmailsList = adminUsers
      .map((u) => normalizeEmail((u as { email?: string }).email))
      .filter(Boolean);

    const andConditions: Record<string, unknown>[] = [];
    if (query) {
      andConditions.push({
        email: { $regex: escapeRegex(query.slice(0, 100)), $options: "i" },
      });
    }
    if (source && source !== "all") {
      andConditions.push({ source });
    }
    if (topic && topic !== "all") {
      andConditions.push({ topics: topic.trim().toLowerCase() });
    }

    if (consentFrom || consentTo) {
      const range: Record<string, Date> = {};
      if (consentFrom) {
        const d = new Date(consentFrom);
        if (!Number.isNaN(d.getTime())) range.$gte = d;
      }
      if (consentTo) {
        const d = new Date(consentTo);
        if (!Number.isNaN(d.getTime())) range.$lte = d;
      }
      if (Object.keys(range).length > 0) {
        andConditions.push({
          $or: [{ confirmedAt: range }, { consentRequestedAt: range }],
        });
      }
    }

    if (status && status !== "all") {
      if (status === "confirmed" || status === "active") {
        andConditions.push({
          status: "confirmed",
          active: true,
          consentStatus: { $in: ["double_opt_in", "explicit"] },
          suppressionReason: {
            $nin: ["complaint", "hard_bounce", "admin_suppressed", "legacy_import_review"],
          },
          bounceType: { $ne: "hard" },
        });
      } else if (status === "legacy_unverified") {
        andConditions.push({
          $or: [
            { consentStatus: "legacy_unverified" },
            { suppressionReason: "legacy_import_review" },
            {
              status: { $exists: false },
              active: { $ne: false },
            },
          ],
        });
      } else if (status === "unsubscribed") {
        andConditions.push({
          $or: [
            { status: "unsubscribed" },
            { status: { $exists: false }, active: false },
          ],
        });
      } else if (status === "inactive") {
        andConditions.push({
          $or: [
            { active: false },
            { status: { $in: ["unsubscribed", "bounced", "complained", "suppressed", "pending"] } },
          ],
        });
      } else if (
        ["pending", "bounced", "complained", "suppressed"].includes(status)
      ) {
        andConditions.push({ status });
      }
    }

    const filter = andConditions.length > 0 ? { $and: andConditions } : {};
    const baseFilter: Record<string, unknown> = {};

    let sortQuery: Record<string, 1 | -1> = { email: 1 };
    if (sortParam === "alpha_desc") sortQuery = { email: -1 };
    else if (sortParam === "newest") sortQuery = { createdAt: -1 };
    else if (sortParam === "oldest") sortQuery = { createdAt: 1 };

    if (isExport) {
      const exported = await Subscriber.find(filter)
        .collation({ locale: "en", strength: 2 })
        .sort(sortQuery)
        .limit(5000)
        .lean();
      return NextResponse.json(exported);
    }

    const [
      subscribers,
      filteredCount,
      totalCount,
      confirmedCount,
      pendingCount,
      unsubscribedCount,
      suppressedCount,
      legacyCount,
      totalRegisteredUsers,
    ] = await Promise.all([
      Subscriber.find(filter)
        .collation({ locale: "en", strength: 2 })
        .sort(sortQuery)
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Subscriber.countDocuments(filter),
      Subscriber.countDocuments(baseFilter),
      Subscriber.countDocuments({
        status: "confirmed",
        active: true,
        consentStatus: { $in: ["double_opt_in", "explicit"] },
        suppressionReason: {
          $nin: ["complaint", "hard_bounce", "admin_suppressed", "legacy_import_review"],
        },
        bounceType: { $ne: "hard" },
      }),
      Subscriber.countDocuments({
        status: "pending",
        consentStatus: { $ne: "legacy_unverified" },
        suppressionReason: { $ne: "legacy_import_review" },
      }),
      Subscriber.countDocuments({
        $or: [
          { status: "unsubscribed" },
          { status: { $exists: false }, active: false },
        ],
      }),
      Subscriber.countDocuments({
        status: { $in: ["bounced", "complained", "suppressed"] },
      }),
      Subscriber.countDocuments({
        $or: [
          { consentStatus: "legacy_unverified" },
          { suppressionReason: "legacy_import_review" },
          { status: { $exists: false }, active: { $ne: false } },
        ],
      }),
      User.countDocuments({}),
    ]);

    const enriched = subscribers.map((s) => {
      const row = s as Record<string, unknown>;
      return {
        ...row,
        exclusionReason: deriveExclusionLabel(row),
      };
    });

    return NextResponse.json({
      subscribers: enriched,
      pagination: {
        page,
        limit,
        total: filteredCount,
        totalPages: Math.max(1, Math.ceil(filteredCount / limit)),
      },
      stats: {
        total: totalCount,
        active: confirmedCount,
        confirmed: confirmedCount,
        pending: pendingCount,
        unsubscribed: unsubscribedCount,
        suppressed: suppressedCount,
        legacyUnverified: legacyCount,
        inactive: Math.max(0, totalCount - confirmedCount),
        registeredUsers: totalRegisteredUsers,
        adminUsers: adminEmailsList.length,
        studentUsers: Math.max(0, totalRegisteredUsers - adminEmailsList.length),
      },
    });
  } catch (error) {
    console.error("Fetch subscribers error:", error);
    return NextResponse.json({ error: "Failed to fetch subscribers" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const originCheck = verifySameOriginRequest(request);
    if (!originCheck.ok) {
      return NextResponse.json({ error: originCheck.error }, { status: 403 });
    }
    const session = await getServerSession(authOptions);
    if (!session || !isSuperAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const cleanEmail = normalizeEmail(body?.email);
    if (!isValidEmail(cleanEmail)) {
      return NextResponse.json({ error: "Invalid email address" }, { status: 400 });
    }

    await dbConnect();

    const existing = await Subscriber.findOne({ email: cleanEmail });
    if (existing) {
      // Never silently reactivate unsubscribed, bounced, complained, or suppressed records!
      return NextResponse.json(
        {
          error: `Record already exists with status '${existing.status}'. Existing opt-outs and suppressions cannot be silently reactivated.`,
          subscriber: existing,
        },
        { status: 409 },
      );
    }

    const explicitConsentConfirmed = body?.explicitConsentConfirmed === true;
    const now = new Date();
    const topics = sanitizeTopics(body?.topics);

    const newSub = await Subscriber.create({
      email: cleanEmail,
      source: String(body?.source || "admin-manual").trim().slice(0, 60),
      active: explicitConsentConfirmed,
      status: explicitConsentConfirmed ? "confirmed" : "pending",
      consentStatus: explicitConsentConfirmed ? "explicit" : "none",
      consentSource: "admin_manual",
      consentEvidence: explicitConsentConfirmed
        ? `admin_attested:${normalizeEmail(session.user?.email)}@${now.toISOString()}`
        : `admin_added_pending:${normalizeEmail(session.user?.email)}@${now.toISOString()}`,
      consentRequestedAt: now,
      confirmedAt: explicitConsentConfirmed ? now : null,
      topics: topics.length > 0 ? topics : ["digest", "courses", "announcements"],
      tokenVersion: 1,
    });

    return NextResponse.json(
      {
        message: explicitConsentConfirmed
          ? "Subscriber added with attested explicit consent."
          : "Subscriber added as pending confirmation (not eligible to receive broadcasts until confirmed).",
        subscriber: newSub,
      },
      { status: 201 },
    );
  } catch (error) {
    console.error("Create subscriber error:", error);
    return NextResponse.json({ error: "Failed to add subscriber" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const originCheck = verifySameOriginRequest(request);
    if (!originCheck.ok) {
      return NextResponse.json({ error: originCheck.error }, { status: 403 });
    }
    const session = await getServerSession(authOptions);
    if (!session || !isSuperAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const id = typeof body?.id === "string" ? body.id.trim() : "";
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Valid subscriber ID is required" }, { status: 400 });
    }

    await dbConnect();
    const existing = await Subscriber.findById(id);
    if (!existing) {
      return NextResponse.json({ error: "Subscriber not found" }, { status: 404 });
    }

    const curStatus = String(existing.status || "").toLowerCase();
    const wantsSuppress = body?.action === "suppress" || body?.active === false;
    const wantsReactivate = body?.active === true && body?.action !== "suppress";

    if (wantsReactivate) {
      // Never allow admin toggle to wipe out bounce/complaint/unsubscribed protections silently
      if (["complained", "bounced", "unsubscribed", "suppressed"].includes(curStatus)) {
        return NextResponse.json(
          {
            error: `Cannot reactivate a '${curStatus}' subscriber. Opt-outs, bounces, and complaints are preserved for compliance.`,
          },
          { status: 409 },
        );
      }
      return NextResponse.json(
        {
          error:
            "Subscribers must confirm via double opt-in link before becoming eligible.",
        },
        { status: 409 },
      );
    }

    if (wantsSuppress) {
      existing.active = false;
      if (curStatus !== "complained" && curStatus !== "bounced") {
        existing.status = "suppressed";
        existing.suppressionReason = "admin_suppressed";
      }
      existing.suppressedAt = existing.suppressedAt || new Date();
    }

    if (Array.isArray(body?.topics)) {
      existing.topics = sanitizeTopics(body.topics);
    }

    await existing.save();
    return NextResponse.json(existing);
  } catch (error) {
    console.error("Update subscriber error:", error);
    return NextResponse.json({ error: "Failed to update subscriber" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const originCheck = verifySameOriginRequest(request);
    if (!originCheck.ok) {
      return NextResponse.json({ error: originCheck.error }, { status: 403 });
    }
    const session = await getServerSession(authOptions);
    if (!session || !isSuperAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id")?.trim() || "";
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Valid subscriber ID is required" }, { status: 400 });
    }

    await dbConnect();
    const existing = await Subscriber.findById(id);
    if (!existing) {
      return NextResponse.json({ error: "Subscriber not found" }, { status: 404 });
    }

    // Preserve compliance record if bounced/complained/unsubscribed
    if (["complained", "bounced", "unsubscribed"].includes(String(existing.status || ""))) {
      return NextResponse.json(
        {
          error:
            "Opt-out, bounce, and complaint records are retained to prevent accidental re-sending.",
        },
        { status: 409 },
      );
    }

    await Subscriber.findByIdAndDelete(id);
    return NextResponse.json({ message: "Subscriber removed" });
  } catch (error) {
    console.error("Delete subscriber error:", error);
    return NextResponse.json({ error: "Failed to delete subscriber" }, { status: 500 });
  }
}
