"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { useToast } from "@/app/context/ToastContext";
import { hasActiveProAccess } from "@/lib/pro-settings";
import { Download, Lock, FileText, Link as LinkIcon, Loader2 } from "lucide-react";

interface ResourceLinkProps {
  resource: {
    title: string;
    type: string;
    url: string;
    isPremium: boolean;
  };
  accentColor: string;
  chapterId?: string;
  resourceIndex?: number;
}

function isSafeHref(url: string): boolean {
  if (!url) return false;
  if (url.startsWith("/") && !url.startsWith("//")) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export const ResourceLink = ({
  resource,
  accentColor,
  chapterId,
  resourceIndex,
}: ResourceLinkProps) => {
  const { showToast } = useToast();
  const { data: session, status } = useSession();
  const router = useRouter();
  const [unlocking, setUnlocking] = useState(false);

  const sessionUser = session?.user as
    | { isPremium?: boolean; roles?: string[]; premiumExpiryDate?: string | null }
    | undefined;
  const canAccessPremium =
    status === "authenticated" && hasActiveProAccess(sessionUser);

  const handleClick = async (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!resource.isPremium) {
      if (!isSafeHref(resource.url)) {
        e.preventDefault();
        showToast("Resource link is invalid.", "error");
      }
      return;
    }

    e.preventDefault();

    // Paying PRO users & staff unlock directly via server-verified endpoint
    if (canAccessPremium && chapterId && resourceIndex !== undefined) {
      setUnlocking(true);
      try {
        const res = await fetch(
          `/api/courses/chapter-resources?chapterId=${encodeURIComponent(chapterId)}&index=${resourceIndex}`,
        );
        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.url && isSafeHref(data.url)) {
          window.open(data.url, "_blank", "noopener,noreferrer");
          return;
        }
        showToast(data?.error || "Could not unlock resource.", "error");
      } catch {
        showToast("Could not unlock resource. Please try again.", "error");
      } finally {
        setUnlocking(false);
      }
      return;
    }

    // Free or guest user: route to /pricing when payments enabled, else show coming-soon notice
    try {
      const res = await fetch("/api/payments/config");
      if (res.ok) {
        const cfg = await res.json();
        if (cfg.paymentsEnabled) {
          router.push("/pricing");
          return;
        }
      }
    } catch {
      // Fallback to coming-soon toast
    }
    showToast("This is a Premium resource. Premium features are coming soon!", "info");
  };

  const safeDirectHref = !resource.isPremium && isSafeHref(resource.url) ? resource.url : "#";

  return (
    <a
      href={safeDirectHref}
      target={resource.isPremium ? "_self" : "_blank"}
      rel="noopener noreferrer"
      onClick={handleClick}
      className="group/res flex items-center justify-between p-3 bg-white/[0.02] light:bg-background border border-white/5 light:border-border rounded-xl hover:bg-white/[0.05] light:hover:bg-surface-elevated hover:border-white/15 light:hover:border-accent/40 transition-all"
    >
      <div className="flex items-center gap-3">
        <div
          className="p-2 rounded-lg transition-transform group-hover/res:scale-110 border"
          style={
            resource.isPremium && !canAccessPremium
              ? {
                  backgroundColor: "rgba(251, 191, 36, 0.1)",
                  borderColor: "rgba(251, 191, 36, 0.2)",
                  color: "#fbbf24",
                }
              : {
                  backgroundColor: `${accentColor}10`,
                  borderColor: `${accentColor}20`,
                  color: accentColor,
                }
          }
        >
          {unlocking ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : resource.isPremium && !canAccessPremium ? (
            <Lock className="w-4 h-4" />
          ) : resource.type === "PDF" || resource.type === "Document" ? (
            <FileText className="w-4 h-4" />
          ) : (
            <LinkIcon className="w-4 h-4" />
          )}
        </div>
        <div>
          <div className="text-sm font-bold text-white light:text-foreground group-hover/res:text-accent transition-colors flex items-center gap-2">
            {resource.title}
            {resource.isPremium && (
              <span className="text-[9px] bg-amber-500/20 text-amber-400 light:text-amber-700 px-1.5 py-0.5 rounded border border-amber-500/30 uppercase font-bold tracking-wider">
                Premium
              </span>
            )}
          </div>
          <div className="text-[10px] text-zinc-500 light:text-muted font-mono mt-0.5">
            {resource.type}
          </div>
        </div>
      </div>
      {(!resource.isPremium || canAccessPremium) && (
        <Download className="w-4 h-4 text-zinc-600 light:text-muted opacity-0 group-hover/res:opacity-100 transition-all" />
      )}
    </a>
  );
};
