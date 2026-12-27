import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import Subscriber from "@/models/Subscriber";
import { escapeRegex, getClientIp } from "@/lib/security";
import { checkSharedRateLimit } from "@/lib/rate-limit";

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const rl = await checkSharedRateLimit(`unsubscribe:${ip}`, 10, 15 * 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
      );
    }

    const body = await req.json().catch(() => ({}));
    const rawEmail = typeof body?.email === "string" ? body.email : "";
    const cleanEmail = rawEmail.trim().toLowerCase();

    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return NextResponse.json(
        { error: "Please provide a valid email address" },
        { status: 400 },
      );
    }

    await dbConnect();

    const subscriber = await Subscriber.findOne({
      email: { $regex: `^${escapeRegex(cleanEmail)}$`, $options: "i" },
    });

    if (subscriber) {
      subscriber.active = false;
      await subscriber.save();
    }

    // Return identical response whether subscribed or not (prevents account enumeration & DB pollution)
    return NextResponse.json({
      success: true,
      message: "If that email was subscribed, it has been unsubscribed from the CSwithBS newsletter.",
    });
  } catch (error) {
    console.error("Unsubscribe error:", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
