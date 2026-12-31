import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { isSuperAdmin } from "@/lib/authz";
import { renderNewsletterEmail } from "@/lib/newsletter-render";

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isSuperAdmin(session.user as { roles?: unknown; role?: unknown })) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));

    const rendered = renderNewsletterEmail({
      subject: String(body?.subject || "").trim() || "Your Subject Line",
      preheader: typeof body?.preheader === "string" ? body.preheader : "",
      contentHtml:
        typeof body?.content === "string" && body.content.trim()
          ? body.content
          : "<p style='color: #6b7280; font-style: italic;'>Your newsletter body content will appear here...</p>",
      plainText: typeof body?.plainText === "string" ? body.plainText : "",
      bannerUrl: typeof body?.bannerUrl === "string" ? body.bannerUrl : "",
      bannerAlt: typeof body?.bannerAlt === "string" ? body.bannerAlt : "",
      recipientName: session.user?.name || "Student",
      isTest: true,
    });

    return NextResponse.json({
      subject: rendered.subject,
      preheader: rendered.preheader,
      html: rendered.html,
      text: rendered.text,
    });
  } catch (error) {
    console.error("Preview generation error:", error);
    return NextResponse.json(
      { error: "Failed to generate preview" },
      { status: 500 },
    );
  }
}
