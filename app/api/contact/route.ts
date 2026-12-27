import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Contact from "@/models/Contact";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { getClientIp } from "@/lib/security";
import { checkSharedRateLimit } from "@/lib/rate-limit";

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const rl = await checkSharedRateLimit(`contact:${ip}`, 5, 15 * 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many messages sent. Please try again later." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
      );
    }

    const body = await req.json().catch(() => ({}));
    const firstName =
      typeof body?.firstName === "string" ? body.firstName.trim().slice(0, 80) : "";
    const lastName =
      typeof body?.lastName === "string" ? body.lastName.trim().slice(0, 80) : "";
    const email =
      typeof body?.email === "string" ? body.email.trim().toLowerCase().slice(0, 160) : "";
    const subject =
      typeof body?.subject === "string" ? body.subject.trim().slice(0, 160) : "";
    const message =
      typeof body?.message === "string" ? body.message.trim().slice(0, 3000) : "";

    if (!firstName || !lastName || !email || !subject || !message) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ error: "Invalid email address" }, { status: 400 });
    }

    await dbConnect();

    const newContact = await Contact.create({
      firstName,
      lastName,
      email,
      subject,
      message,
    });

    // Await email dispatch within try/catch so serverless execution cannot drop the promise
    try {
      const { sendContactFormEmails } = await import("@/lib/email");
      const results = await sendContactFormEmails({
        firstName,
        lastName,
        email,
        subject,
        message,
      });
      for (const result of results) {
        if (result.status === "rejected") {
          console.error("Contact Email Dispatch Error:", result.reason);
        }
      }
    } catch (mailErr) {
      console.error("Contact email service error:", mailErr);
    }

    return NextResponse.json({ message: "Message sent successfully", contact: newContact }, { status: 201 });
  } catch (error) {
    console.error("Error sending message:", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function GET(req: Request) {
    try {
        const session = await getServerSession(authOptions);
        if (!session || !((session.user as any)?.roles || []).some((r: string) => ['ADMIN', 'SUPER_ADMIN'].includes(r))) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
        }

        await dbConnect();
        const contacts = await Contact.find().sort({ createdAt: -1 }).limit(200).lean();
        return NextResponse.json(contacts);
    } catch (error) {
        return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
    }
}
