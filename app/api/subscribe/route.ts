import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import Subscriber from '@/models/Subscriber';
import { getClientIp } from '@/lib/security';
import { checkSharedRateLimit } from '@/lib/rate-limit';

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const rl = await checkSharedRateLimit(`subscribe:${ip}`, 10, 15 * 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many subscription requests. Please try again later." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
      );
    }

    const { email, source } = await req.json();

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email || !emailRegex.test(email.trim())) {
      return NextResponse.json({ error: "Please enter a valid email address" }, { status: 400 });
    }

    const cleanEmail = email.trim().toLowerCase();

    await dbConnect();

    // Check if already subscribed
    const existing = await Subscriber.findOne({ email: cleanEmail });
    if (existing) {
      if (!existing.active) {
        existing.active = true;
        await existing.save();
        return NextResponse.json({ message: "Welcome back! Your subscription is reactivated.", success: true }, { status: 200 });
      }
      return NextResponse.json({ message: "You are already subscribed to our newsletter!", success: true }, { status: 200 });
    }

    await Subscriber.create({ 
      email: cleanEmail,
      source: source || 'homepage',
      active: true,
    });

    // ----------------------------------------------------------------------
    // AUTOMATED WELCOME EMAIL (Disabled: manual campaigns handled via Admin)
    // ----------------------------------------------------------------------
    // Automated emails disabled to preserve sending quota for manual broadcasts.

    // ----------------------------------------------------------------------
    // HYBRID SYNC: Push to Buttondown (External Provider if configured)
    // ----------------------------------------------------------------------
    const BUTTONDOWN_API_KEY = process.env.BUTTONDOWN_API_KEY;
    if (BUTTONDOWN_API_KEY) {
      try {
        const buttondownRes = await fetch("https://api.buttondown.email/v1/subscribers", {
          method: "POST",
          headers: {
            "Authorization": `Token ${BUTTONDOWN_API_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ email: cleanEmail }),
        });

        if (!buttondownRes.ok) {
           const bdError = await buttondownRes.json();
           console.error("Buttondown Sync Failed:", bdError);
        }
      } catch (bdErr) {
        console.error("Buttondown Network Error:", bdErr);
      }
    }

    return NextResponse.json({ message: "Successfully subscribed to CSwithBS updates!", success: true }, { status: 201 });
  } catch (error) {
    console.error("Subscription error:", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
