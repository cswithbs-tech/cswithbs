import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import dbConnect from "@/lib/db";
import User from "@/models/User";
import { isSuperAdmin } from "@/lib/authz";
import { normalizeEmail } from "@/lib/newsletter-config";
import { verifySameOriginRequest } from "@/lib/newsletter-security";
import { buildAdminGmailDraft, type AdminDirectoryEntry } from "@/lib/admin-gmail-draft";

export const dynamic = "force-dynamic";

async function getVerifiedAdminDirectory(): Promise<AdminDirectoryEntry[]> {
  const admins = await User.find({
    roles: { $in: ["ADMIN", "SUPER_ADMIN", "admin", "super_admin"] },
    emailVerified: true,
  })
    .select("_id name email roles emailVerified")
    .lean();

  const seen = new Set<string>();
  const out: AdminDirectoryEntry[] = [];
  for (const raw of admins) {
    const u = raw as {
      _id: unknown;
      name?: string;
      email?: string;
      roles?: string[];
      emailVerified?: boolean;
    };
    const email = normalizeEmail(u.email);
    if (!email || seen.has(email)) continue;
    seen.add(email);
    const roles = Array.isArray(u.roles) ? u.roles.map((r) => String(r).toUpperCase()) : [];
    out.push({
      id: String(u._id),
      name: String(u.name || email.split("@")[0]),
      email,
      role: roles.includes("SUPER_ADMIN") ? "SUPER_ADMIN" : "ADMIN",
      emailVerified: true,
    });
  }
  return out;
}

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isSuperAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    await dbConnect();
    const directory = await getVerifiedAdminDirectory();
    return NextResponse.json({ directory });
  } catch {
    return NextResponse.json({ error: "Failed to load admin directory." }, { status: 500 });
  }
}

/**
 * Validates directory membership & builds a Gmail compose draft link on the server.
 * Zero side effects on newsletter consent, campaigns, test history, or Resend quota.
 * Never logs message bodies, recipient addresses, or tokens.
 */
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

    const body = await req.json().catch(() => ({}));
    const requestedIds = Array.isArray(body?.recipientIds)
      ? body.recipientIds.map((id: unknown) => String(id || "").trim()).filter(Boolean)
      : [];
    const subject = typeof body?.subject === "string" ? body.subject.trim() : "";
    const message = typeof body?.message === "string" ? body.message.trim() : "";

    if (requestedIds.length === 0) {
      return NextResponse.json(
        { error: "Select at least one verified admin recipient." },
        { status: 400 },
      );
    }
    if (!subject) {
      return NextResponse.json({ error: "Subject is required." }, { status: 400 });
    }
    if (!message) {
      return NextResponse.json({ error: "Message body is required." }, { status: 400 });
    }

    await dbConnect();
    const directory = await getVerifiedAdminDirectory();
    const allowedById = new Map(directory.map((a) => [a.id, a]));

    const recipientEmails: string[] = [];
    for (const id of requestedIds) {
      const entry = allowedById.get(id);
      if (!entry) {
        return NextResponse.json(
          { error: "Only current verified ADMIN or SUPER_ADMIN directory members are allowed." },
          { status: 400 },
        );
      }
      recipientEmails.push(entry.email);
    }

    const draft = buildAdminGmailDraft({
      recipientEmails,
      subject,
      body: message,
    });

    return NextResponse.json({
      success: true,
      ...draft,
    });
  } catch {
    return NextResponse.json({ error: "Failed to prepare Gmail draft." }, { status: 500 });
  }
}
