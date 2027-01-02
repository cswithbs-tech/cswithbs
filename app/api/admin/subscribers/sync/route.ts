import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import User from "@/models/User";
import Subscriber from "@/models/Subscriber";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { isAdmin } from "@/lib/authz";
import { normalizeEmail } from "@/lib/newsletter-config";

export const dynamic = "force-dynamic";

async function buildReadOnlyAudit() {
  const session = await getServerSession(authOptions);
  if (!session || !isAdmin(session.user as { roles?: unknown; role?: unknown })) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  await dbConnect();

  // Read-only audit: NEVER inserts registered users as active subscribers
  const [adminUsers, nonAdminUsers, subscribers] = await Promise.all([
    User.find({ roles: { $in: ["ADMIN", "SUPER_ADMIN", "admin", "super_admin"] } }, "email").lean(),
    User.find({ roles: { $nin: ["ADMIN", "SUPER_ADMIN", "admin", "super_admin"] } }, "email").lean(),
    Subscriber.find({}, "email active status consentStatus suppressionReason source").lean(),
  ]);

  const adminEmails = new Set(
    adminUsers.map((u) => normalizeEmail((u as { email?: string }).email)).filter(Boolean),
  );
  const studentEmails = new Set(
    nonAdminUsers.map((u) => normalizeEmail((u as { email?: string }).email)).filter(Boolean),
  );

  const counts = {
    totalSubscribers: subscribers.length,
    confirmed: 0,
    pending: 0,
    legacyUnverified: 0,
    unsubscribed: 0,
    bounced: 0,
    complained: 0,
    suppressed: 0,
    adminRecordsPresent: 0,
    registeredUserOverlap: 0,
    registeredUserImports: 0,
  };

  const subscriberEmails = new Set<string>();
  for (const s of subscribers) {
    const x = s as {
      email?: string;
      active?: boolean;
      status?: string;
      consentStatus?: string;
      source?: string;
    };
    const email = normalizeEmail(x.email);
    if (!email) continue;
    subscriberEmails.add(email);

    if (adminEmails.has(email)) counts.adminRecordsPresent += 1;
    if (studentEmails.has(email)) counts.registeredUserOverlap += 1;
    if (x.source === "registered-user") counts.registeredUserImports += 1;

    const st = String(x.status || "").toLowerCase();
    const cs = String(x.consentStatus || "").toLowerCase();
    const sr = String((s as { suppressionReason?: string }).suppressionReason || "");
    if (st === "complained") counts.complained += 1;
    else if (st === "bounced") counts.bounced += 1;
    else if (st === "suppressed") counts.suppressed += 1;
    else if (st === "unsubscribed" || x.active === false) counts.unsubscribed += 1;
    else if (cs === "legacy_unverified" || sr === "legacy_import_review") counts.legacyUnverified += 1;
    else if (st === "confirmed" && (cs === "double_opt_in" || cs === "explicit")) counts.confirmed += 1;
    else counts.pending += 1;
  }

  let registeredNotInSubscribers = 0;
  for (const email of studentEmails) {
    if (!subscriberEmails.has(email)) registeredNotInSubscribers += 1;
  }

  return NextResponse.json({
    success: true,
    readOnly: true,
    addedCount: 0,
    totalRegisteredUsers: adminUsers.length + nonAdminUsers.length,
    adminCount: adminEmails.size,
    studentUsersCount: studentEmails.size,
    registeredNotInSubscribers,
    audit: counts,
    message:
      "Read-only consent audit complete. Registered accounts are never auto-subscribed without explicit opt-in consent.",
  });
}

export async function GET() {
  try {
    return await buildReadOnlyAudit();
  } catch (error) {
    console.error("Subscriber audit error:", error);
    return NextResponse.json({ error: "Failed to run subscriber audit" }, { status: 500 });
  }
}

export async function POST() {
  try {
    return await buildReadOnlyAudit();
  } catch (error) {
    console.error("Subscriber audit error:", error);
    return NextResponse.json({ error: "Failed to run subscriber audit" }, { status: 500 });
  }
}
