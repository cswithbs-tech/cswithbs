import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";

const ADMIN_ONLY_PREFIXES = [
  "/admin/dashboard",
  "/admin/users",
  "/admin/user-data",
  "/admin/analytics",
  "/admin/settings",
  "/admin/payments",
  "/admin/messages",
  "/admin/subscribers",
  "/admin/newsletter",
  "/admin/live-traffic",
  "/admin/announcements",
  "/admin/posters",
  "/admin/gallery",
  "/admin/comments",
];

// Social link-preview & search bots allowed so previews/SEO keep working
const ALLOWED_BOT_PATTERN =
  /googlebot|bingbot|facebookexternalhit|whatsapp|twitterbot|linkedinbot|slackbot|discordbot|telegrambot|applebot|duckduckbot/i;

const BLOCKED_SCRAPER_PATTERN =
  /gptbot|claudebot|anthropic|bytespider|amazonbot|scrapy|python-requests|puppeteer|playwright|headless/i;

export async function proxy(req: NextRequest) {
  const pathname = req.nextUrl.pathname;
  const userAgent = req.headers.get("user-agent") || "";

  // Never block Razorpay webhooks with UA rules
  if (!pathname.startsWith("/api/payments/razorpay/webhook")) {
    if (
      BLOCKED_SCRAPER_PATTERN.test(userAgent) &&
      !ALLOWED_BOT_PATTERN.test(userAgent)
    ) {
      return new NextResponse(
        "Access Denied: Automated scrapers are prohibited on this site.",
        { status: 403 },
      );
    }
  }

  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-pathname", pathname);

  const isAuthPage =
    pathname.startsWith("/login") || pathname.startsWith("/signup");
  const isAdminPage = pathname === "/admin" || pathname.startsWith("/admin/");
  const isWritersHubPage =
    pathname === "/writers-hub" || pathname.startsWith("/writers-hub/");
  const isUnauthorizedPage = pathname.startsWith("/admin/unauthorized");

  if (isAuthPage || isAdminPage || isWritersHubPage) {
    const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
    const isAuth = Boolean(token && !token.invalidated && token.id);

    if (isAuthPage) {
      if (isAuth) {
        return NextResponse.redirect(new URL("/", req.url));
      }
      return NextResponse.next({ request: { headers: requestHeaders } });
    }

    const roles: string[] = [];
    if (Array.isArray(token?.roles)) {
      for (const r of token.roles) {
        roles.push(String(r).toUpperCase());
      }
    }
    if (typeof token?.role === "string") {
      const legacy = token.role.toUpperCase();
      if (!roles.includes(legacy)) roles.push(legacy);
    }

    if (isAdminPage && !isUnauthorizedPage) {
      if (pathname === "/admin/login") {
        return NextResponse.next({ request: { headers: requestHeaders } });
      }

      if (!isAuth) {
        return NextResponse.redirect(
          new URL(`/admin/login?callbackUrl=${encodeURIComponent(pathname)}`, req.url),
        );
      }

      const hasStaffAccess = roles.some((r) =>
        ["ADMIN", "SUPER_ADMIN", "WRITER"].includes(r),
      );
      if (!hasStaffAccess) {
        return NextResponse.redirect(new URL("/admin/unauthorized", req.url));
      }

      const isAdminOrSuper = roles.some((r) =>
        ["ADMIN", "SUPER_ADMIN"].includes(r),
      );
      if (
        ADMIN_ONLY_PREFIXES.some((prefix) => pathname.startsWith(prefix)) &&
        !isAdminOrSuper
      ) {
        return NextResponse.redirect(new URL("/admin/unauthorized", req.url));
      }
    }

    if (isWritersHubPage) {
      if (pathname === "/writers-hub/login") {
        return NextResponse.next({ request: { headers: requestHeaders } });
      }

      if (!isAuth) {
        return NextResponse.redirect(
          new URL(
            `/writers-hub/login?callbackUrl=${encodeURIComponent(pathname)}`,
            req.url,
          ),
        );
      }

      const hasStaffAccess = roles.some((r) =>
        ["ADMIN", "SUPER_ADMIN", "WRITER"].includes(r),
      );
      if (!hasStaffAccess) {
        return NextResponse.redirect(new URL("/admin/unauthorized", req.url));
      }
    }
  }

  return NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
}

// Exclude static assets, SEO files, auth endpoints, and image optimizer to cut edge CPU
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|api/auth(?:/|$)|api/payments/razorpay/webhook|robots.txt|sitemap.xml|feed.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|css|js|woff|woff2|ttf|otf)$).*)",
  ],
};
