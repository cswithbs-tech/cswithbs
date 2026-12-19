import { headers } from "next/headers";
import { getSiteSettings } from "@/lib/settings";
import MaintenancePage from "@/app/maintenance/page";
import AnnouncementBar from "./AnnouncementBar";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";

export default async function MaintenanceGate({
  children,
}: {
  children: React.ReactNode;
}) {
  const config = await getSiteSettings();
  const isMaintenance = Boolean(config.maintenance_mode);
  const showAnnouncement = Boolean(config.announcement_active);
  const announcementMessage = (config.announcement_message as string) || "";

  // If maintenance mode is NOT active (normal state), return immediately.
  // This avoids calling dynamic headers() or getServerSession(), unlocking Vercel Edge caching.
  if (!isMaintenance) {
    return (
      <>
        {showAnnouncement && <AnnouncementBar message={announcementMessage} />}
        {children}
      </>
    );
  }

  // ONLY when maintenance mode is active:
  // Check Current Path
  const headersList = await headers();
  const pathname = headersList.get("x-pathname") || "";

  // 1. Get User Session and evaluate roles
  const session = await getServerSession(authOptions);
  const roles = (session?.user as any)?.roles || [];
  
  const isSuperAdminOrAdmin = Array.isArray(roles) 
    ? roles.some((r: string) => ["ADMIN", "SUPER_ADMIN"].includes(r.toUpperCase()))
    : ["ADMIN", "SUPER_ADMIN"].includes((roles as string).toUpperCase());

  // 2. Admins completely bypass maintenance mode.
  // They can browse the live site, Writer's Hub, etc., to verify everything works before turning maintenance off.
  if (isSuperAdminOrAdmin) {
    return (
      <>
        {showAnnouncement && <AnnouncementBar message={announcementMessage} />}
        {children}
      </>
    );
  }

  // 3. For standard users and writers, check if the route is a core system route.
  // Note: We intentionally DO NOT allow "/login" here to prevent public signups/logins during maintenance.
  // Only the secret "/admin" (which redirects to /admin/login) and essential "/api" routes remain open.
  const isInternal =
    pathname.startsWith("/admin") ||
    pathname.startsWith("/api");

  // 4. Block access to the public site and Writer's Hub for non-admins if maintenance is active
  if (!isInternal) {
    return <MaintenancePage />;
  }

  return (
    <>
      {showAnnouncement && <AnnouncementBar message={announcementMessage} />}
      {children}
    </>
  );
}
