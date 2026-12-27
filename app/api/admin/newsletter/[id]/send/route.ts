import crypto from "node:crypto";
import mongoose from "mongoose";
import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Newsletter from "@/models/Newsletter";
import Subscriber from "@/models/Subscriber";
import User from "@/models/User";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import {
  resend,
  SENDER_NEWSLETTER,
  wrapInEmailTemplate,
} from "@/lib/email";
import { escapeRegex } from "@/lib/security";

const LOCK_TTL_MS = 10 * 60 * 1000;
const BASIC_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await getServerSession(authOptions);
    const userRoles = (session?.user as any)?.roles || [];
    const hasSuperAdminRole = Array.isArray(userRoles)
      ? userRoles.some((r: string) => String(r).toUpperCase() === "SUPER_ADMIN")
      : String(userRoles).toUpperCase() === "SUPER_ADMIN";

    // Only Super Admin can blast emails
    if (!session || !hasSuperAdminRole) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json(
        { error: "Invalid newsletter ID" },
        { status: 400 },
      );
    }

    let body: any = {};
    try {
      body = await req.json();
    } catch {
      // Empty body is okay for direct blast
    }

    const testEmail = typeof body?.testEmail === "string" ? body.testEmail.trim() : "";
    const sendToAllAdmins = Boolean(body?.sendToAllAdmins);
    const individualEmail =
      typeof body?.individualEmail === "string" ? body.individualEmail.trim() : "";

    await dbConnect();

    const newsletter = await Newsletter.findById(id);
    if (!newsletter) {
      return NextResponse.json(
        { error: "Newsletter not found" },
        { status: 404 },
      );
    }

    // ==================================================================
    // MODE A-1: SEND TO INDIVIDUAL SUBSCRIBER
    // ==================================================================
    if (individualEmail) {
      if (!BASIC_EMAIL_REGEX.test(individualEmail)) {
        return NextResponse.json(
          { error: "Invalid recipient email address." },
          { status: 400 },
        );
      }

      if (!resend) {
        return NextResponse.json(
          { error: "Email service is not configured." },
          { status: 500 }
        );
      }

      // Check if user exists in database to personalize their name
      const matchedUser = await User.findOne({
        email: { $regex: `^${escapeRegex(individualEmail)}$`, $options: "i" },
      }).select("name").lean();
      const recipientName = (matchedUser as any)?.name || "";

      const individualHtml = wrapInEmailTemplate({
        title: newsletter.subject,
        recipientName,
        contentHtml: newsletter.content,
        unsubscribeEmail: individualEmail,
        showUnsubscribe: true,
        isNewsletter: true,
      });

      const { data, error } = await resend.emails.send({
        from: SENDER_NEWSLETTER,
        to: individualEmail,
        subject: newsletter.subject,
        html: individualHtml,
      });

      if (error) {
        console.error("Failed to send individual newsletter email:", error);
        return NextResponse.json(
          { error: "Failed to deliver email to the specified recipient." },
          { status: 500 }
        );
      }

      // Atomically add to sentRecipients so this individual doesn't get duplicate during broadcasts
      const cleanEmail = individualEmail.toLowerCase();
      const updated = await Newsletter.findByIdAndUpdate(
        id,
        { $addToSet: { sentRecipients: cleanEmail } },
        { new: true },
      )
        .select("sentRecipients")
        .lean();

      if (updated) {
        const dedupedCount = new Set(
          ((updated as any).sentRecipients || []).map((e: string) =>
            String(e).toLowerCase()
          )
        ).size;
        await Newsletter.findByIdAndUpdate(id, {
          $set: { recipientCount: dedupedCount },
        });
      }

      return NextResponse.json({
        success: true,
        isIndividual: true,
        recipient: individualEmail,
        message: `Email successfully delivered to ${individualEmail}!`,
        id: data?.id,
      });
    }

    // ==================================================================
    // MODE A: SEND TEST EMAIL (SINGLE EMAIL OR ALL ADMIN TEAM MEMBERS)
    // ==================================================================
    if (sendToAllAdmins || testEmail) {
      if (!resend) {
        return NextResponse.json(
          { error: "Email service is not configured." },
          { status: 500 }
        );
      }

      // Case 1: Send to all Admin & Super Admin accounts
      if (sendToAllAdmins) {
        const adminUsers = await User.find(
          { roles: { $in: ["ADMIN", "SUPER_ADMIN"] } },
          "name email"
        ).lean();

        const validAdmins = adminUsers.filter(
          (u: any) => typeof u.email === "string" && BASIC_EMAIL_REGEX.test(u.email.trim())
        );

        if (validAdmins.length === 0) {
          return NextResponse.json(
            { error: "No admin team accounts found in the database." },
            { status: 404 }
          );
        }

        const batchPayload = validAdmins.map((admin: any) => {
          const testHtml = wrapInEmailTemplate({
            title: newsletter.subject,
            recipientName: admin.name || "Learner",
            contentHtml: newsletter.content,
            unsubscribeEmail: admin.email,
            showUnsubscribe: true,
            isNewsletter: true,
          });

          return {
            from: SENDER_NEWSLETTER,
            to: admin.email,
            subject: newsletter.subject,
            html: testHtml,
          };
        });

        const { data, error } = await resend.batch.send(batchPayload);

        if (error) {
          console.error("Failed to dispatch test preview to admin team:", error);
          return NextResponse.json(
            { error: "Failed to dispatch test preview to admin team." },
            { status: 500 }
          );
        }

        const adminEmailsList = validAdmins.map((a: any) => a.email);
        return NextResponse.json({
          success: true,
          isTest: true,
          toAdmins: true,
          recipientCount: validAdmins.length,
          recipients: adminEmailsList,
          message: `Test email successfully sent to all ${validAdmins.length} admin team members (${adminEmailsList.join(", ")})!`,
          id: data?.data?.[0]?.id,
        });
      }

      if (!BASIC_EMAIL_REGEX.test(testEmail)) {
        return NextResponse.json(
          { error: "Invalid test email address." },
          { status: 400 }
        );
      }

      // Case 2: Send to single test email
      const testHtml = wrapInEmailTemplate({
        title: newsletter.subject,
        recipientName: (session?.user as any)?.name || "Learner",
        contentHtml: newsletter.content,
        unsubscribeEmail: testEmail,
        showUnsubscribe: true,
        isNewsletter: true,
      });

      const { data, error } = await resend.emails.send({
        from: SENDER_NEWSLETTER,
        to: testEmail,
        subject: newsletter.subject,
        html: testHtml,
      });

      if (error) {
        console.error("Failed to send test newsletter email:", error);
        return NextResponse.json(
          { error: "Failed to send test email." },
          { status: 500 }
        );
      }

      return NextResponse.json({
        success: true,
        isTest: true,
        message: `Test email successfully sent to ${testEmail}!`,
        id: data?.id,
      });
    }

    const BUTTONDOWN_API_KEY = process.env.BUTTONDOWN_API_KEY;
    if (!resend && !BUTTONDOWN_API_KEY) {
      return NextResponse.json(
        { error: "No email provider configured." },
        { status: 500 }
      );
    }

    // Atomic concurrency lock (preserves Newsletter.status enum while preventing double-click/parallel blasts)
    const newsletterObjectId = new mongoose.Types.ObjectId(id);
    const lockAcquiredAt = new Date();
    const staleCutoff = new Date(lockAcquiredAt.getTime() - LOCK_TTL_MS);

    const locked = await Newsletter.collection.findOneAndUpdate(
      {
        _id: newsletterObjectId,
        $or: [
          { sendingLockedAt: { $exists: false } },
          { sendingLockedAt: null },
          { sendingLockedAt: { $lt: staleCutoff } },
        ],
      },
      { $set: { sendingLockedAt: lockAcquiredAt } },
      { returnDocument: "after" }
    );

    if (!locked) {
      return NextResponse.json(
        { error: "This newsletter broadcast is already in progress. Please wait and try again." },
        { status: 409 }
      );
    }

    try {
      // Re-read authoritative state while holding the lock
      const freshNewsletter = await Newsletter.findById(id);
      if (!freshNewsletter) {
        return NextResponse.json(
          { error: "Newsletter not found" },
          { status: 404 }
        );
      }

      // ==================================================================
      // MODE B: BROADCAST VIA RESEND WITH RECIPIENT TRACKING & BATCHING
      // ==================================================================
      if (resend) {
        // 1. Fetch all admin emails to guarantee they are never included in broadcasts
        const adminUsers = await User.find(
          { roles: { $in: ["ADMIN", "SUPER_ADMIN"] } },
          "email"
        ).lean();
        const adminEmails = adminUsers
          .map((u: any) => String(u.email || "").toLowerCase().trim())
          .filter(Boolean);

        // 2. Fetch all active subscribers excluding any admin emails
        const allSubscribers = await Subscriber.find({
          active: { $ne: false },
          email: { $nin: adminEmails },
        }).select("email").lean();

        if (!allSubscribers || allSubscribers.length === 0) {
          return NextResponse.json(
            { error: "No active subscribers found in the database to receive this newsletter." },
            { status: 400 }
          );
        }

        // 3. Filter out subscribers who ALREADY received this newsletter
        const deliveredSet = new Set<string>(
          (freshNewsletter.sentRecipients || []).map((e: string) =>
            String(e).toLowerCase()
          )
        );
        const pendingSubscribers = allSubscribers.filter(
          (sub: any) => !deliveredSet.has(String(sub.email).toLowerCase())
        );

        if (pendingSubscribers.length === 0) {
          await Newsletter.findByIdAndUpdate(id, {
            $set: {
              status: "sent",
              recipientCount: deliveredSet.size,
            },
          });
          return NextResponse.json({
            success: true,
            alreadyCompleted: true,
            recipientCount: deliveredSet.size,
            message: `All ${allSubscribers.length} subscribers have already received this campaign!`,
          });
        }

        // 4. Determine how many to send in this run (optional batchLimit)
        const requestedBatchLimit =
          typeof body?.batchLimit === "number" && Number.isFinite(body.batchLimit) && body.batchLimit > 0
            ? Math.floor(body.batchLimit)
            : 0;
        const targets = requestedBatchLimit > 0
          ? pendingSubscribers.slice(0, requestedBatchLimit)
          : pendingSubscribers;

        // 5. Map registered user names for personal greetings
        const targetEmails = targets.map((s: any) => String(s.email).toLowerCase());
        const registeredUsers = await User.find({
          email: { $in: targetEmails },
        })
          .select("email name")
          .lean();
        const nameMap = new Map<string, string>();
        for (const u of registeredUsers) {
          if (u.email && u.name) {
            nameMap.set(u.email.toLowerCase(), u.name);
          }
        }

        // 6. Send in chunks of up to 100 (Resend batch API limit)
        const CHUNK_SIZE = 100;
        let sentThisRun = 0;
        let quotaErrorOccurred = false;

        for (let i = 0; i < targets.length; i += CHUNK_SIZE) {
          const chunk = targets.slice(i, i + CHUNK_SIZE);
          const batchPayload = chunk.map((sub: any) => {
            const recipientName = nameMap.get(String(sub.email).toLowerCase()) || "";
            return {
              from: SENDER_NEWSLETTER,
              to: sub.email,
              subject: freshNewsletter.subject,
              html: wrapInEmailTemplate({
                title: freshNewsletter.subject,
                recipientName,
                contentHtml: freshNewsletter.content,
                unsubscribeEmail: sub.email,
                showUnsubscribe: true,
                isNewsletter: true,
              }),
            };
          });

          try {
            const batchDigest = crypto
              .createHash("sha256")
              .update(
                chunk
                  .map((sub: any) => String(sub.email).toLowerCase().trim())
                  .sort()
                  .join(","),
              )
              .digest("hex")
              .slice(0, 32);
            const idempotencyKey = `newsletter:${id}:${batchDigest}`;

            const { data, error } = await resend.batch.send(batchPayload, {
              idempotencyKey,
            });
            if (error) {
              console.error(`Resend batch send error at chunk starting ${i}:`, error);
              quotaErrorOccurred = true;
              break;
            }

            // Record only emails confirmed accepted by the provider
            const batchResults = Array.isArray(data?.data) ? data.data : null;
            const acceptedEmails: string[] = batchResults
              ? chunk
                  .filter((_sub: any, idx: number) => Boolean(batchResults[idx]?.id))
                  .map((sub: any) => String(sub.email).toLowerCase())
              : chunk.map((sub: any) => String(sub.email).toLowerCase());

            if (acceptedEmails.length === 0) {
              console.error(`Resend batch chunk ${i} returned zero accepted recipients.`);
              quotaErrorOccurred = true;
              break;
            }

            for (const clean of acceptedEmails) {
              deliveredSet.add(clean);
            }
            sentThisRun += acceptedEmails.length;

            await Newsletter.findByIdAndUpdate(id, {
              $addToSet: { sentRecipients: { $each: acceptedEmails } },
              $set: { recipientCount: deliveredSet.size },
            });
          } catch (err) {
            console.error(`Unexpected error during batch chunk ${i}:`, err);
            quotaErrorOccurred = true;
            break;
          }
        }

        // 7. Recompute remaining active subscribers accurately (ignoring inactive/admin emails in sentRecipients)
        const remainingCount = allSubscribers.filter(
          (sub: any) => !deliveredSet.has(String(sub.email).toLowerCase())
        ).length;

        let nextStatus = freshNewsletter.status;
        if (remainingCount === 0) {
          nextStatus = "sent";
        } else if (deliveredSet.size > 0) {
          nextStatus = "partially_sent";
        }

        const updatePayload: Record<string, unknown> = {
          recipientCount: deliveredSet.size,
          status: nextStatus,
        };
        if (sentThisRun > 0) {
          updatePayload.sentAt = new Date();
        }
        await Newsletter.findByIdAndUpdate(id, { $set: updatePayload });

        // If nothing could be sent due to quota/provider error
        if (quotaErrorOccurred && sentThisRun === 0) {
          return NextResponse.json(
            {
              error: `Sending paused due to an email provider error or quota limit. You can resume sending to the remaining ${remainingCount} subscribers later.`,
              isQuotaError: true,
              status: nextStatus,
              sentThisRun: 0,
              deliveredCount: deliveredSet.size,
              remainingCount,
            },
            { status: 429 }
          );
        }

        // If partially sent due to quota/provider error
        if (quotaErrorOccurred && sentThisRun > 0) {
          return NextResponse.json({
            success: true,
            partial: true,
            sentThisRun,
            deliveredCount: deliveredSet.size,
            totalTarget: allSubscribers.length,
            remainingCount,
            status: nextStatus,
            message: `Sent to ${sentThisRun} subscribers! Sending paused due to provider limit or error. ${remainingCount} subscribers remaining.`,
          });
        }

        return NextResponse.json({
          success: true,
          sentThisRun,
          deliveredCount: deliveredSet.size,
          totalTarget: allSubscribers.length,
          remainingCount,
          status: nextStatus,
          message:
            remainingCount > 0
              ? `Batch of ${sentThisRun} sent successfully! ${remainingCount} subscribers remaining for the next run.`
              : `Newsletter successfully delivered to all ${deliveredSet.size} subscribers!`,
        });
      }

      // ==================================================================
      // MODE C: FALLBACK VIA BUTTONDOWN (If Resend is not configured)
      // ==================================================================
      if (freshNewsletter.status === "sent") {
        return NextResponse.json(
          { error: "Newsletter has already been sent." },
          { status: 400 }
        );
      }

      const response = await fetch("https://api.buttondown.email/v1/emails", {
        method: "POST",
        headers: {
          Authorization: `Token ${BUTTONDOWN_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          subject: freshNewsletter.subject,
          body: freshNewsletter.content,
          status: "sent",
        }),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => null);
        console.error("Buttondown Send Error:", errorData);
        return NextResponse.json(
          { error: "Failed to send via Buttondown" },
          { status: 502 },
        );
      }

      const data = await response.json();
      await Newsletter.findByIdAndUpdate(id, {
        $set: {
          status: "sent",
          sentAt: new Date(),
          providerId: data.id,
        },
      });

      return NextResponse.json({ success: true, providerId: data.id, provider: "buttondown" });
    } finally {
      await Newsletter.collection
        .updateOne(
          { _id: newsletterObjectId, sendingLockedAt: lockAcquiredAt },
          { $unset: { sendingLockedAt: "" } }
        )
        .catch((unlockErr) =>
          console.error("Failed to release newsletter send lock:", unlockErr)
        );
    }
  } catch (error) {
    console.error("Send Newsletter Error:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}
