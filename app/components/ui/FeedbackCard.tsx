"use client";

import { useState, useEffect } from "react";
import { useSession } from "next-auth/react";
import { motion, AnimatePresence } from "framer-motion";
import { X, MessageSquare, AlertTriangle, Info, Star, ExternalLink } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

interface ActiveToastItem {
  _id: string;
  title: string;
  message: string;
  icon: string;
  targetAudience?: string;
  linkText?: string;
  linkUrl?: string;
}

export function FeedbackCard() {
  const { status } = useSession();
  const [toasts, setToasts] = useState<ActiveToastItem[]>([]);
  const pathname = usePathname();

  useEffect(() => {
    if (status === "loading") return;
    let cancelled = false;

    const loadActiveToasts = async () => {
      try {
        const res = await fetch("/api/toasts/active");
        if (!res.ok || cancelled) return;
        let activeToasts: ActiveToastItem[] = await res.json();
        const isGuest = status !== "authenticated";

        activeToasts = activeToasts.filter((t) => {
          if (t.targetAudience === "GUESTS" && !isGuest) return false;
          if (t.targetAudience === "LOGGED_IN" && isGuest) return false;
          return !localStorage.getItem(`cswithbs_toast_dismissed_${t._id}`);
        });

        if (!cancelled) {
          setToasts(activeToasts);
        }
      } catch (error) {
        console.error("Failed to fetch toasts", error);
      }
    };

    loadActiveToasts();
    return () => {
      cancelled = true;
    };
  }, [status]);

  const handleDismiss = (id: string) => {
    setToasts(prev => prev.filter(t => t._id !== id));
    localStorage.setItem(`cswithbs_toast_dismissed_${id}`, "true");
  };

  const renderIcon = (iconStr: string) => {
    switch (iconStr) {
      case "message": return <MessageSquare className="w-4 h-4 text-accent" />;
      case "alert": return <AlertTriangle className="w-4 h-4 text-amber-400 light:text-amber-600" />;
      case "star": return <Star className="w-4 h-4 text-yellow-400 light:text-amber-600" />;
      default: return <Info className="w-4 h-4 text-blue-400 light:text-blue-600" />;
    }
  };

  // Don't show anything on admin routes
  if (pathname?.startsWith("/admin")) return null;

  return (
    <div className="fixed bottom-6 right-6 z-50 flex flex-col gap-4 w-full max-w-[340px] md:max-w-[380px] pointer-events-none">
      <AnimatePresence>
        {toasts.map((toast) => (
          <motion.div
            key={toast._id}
            initial={{ opacity: 0, y: 50, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.95, filter: "blur(4px)" }}
            transition={{ duration: 0.4, ease: [0.23, 1, 0.32, 1] }}
            className="relative bg-[#0a0a0a] light:bg-card border border-white/10 light:border-border rounded-2xl p-5 shadow-2xl shadow-black/80 light:shadow-[0_18px_45px_rgba(24,22,19,0.16)] overflow-hidden group pointer-events-auto"
          >
            {/* Ambient Background Glow */}
            <div className="absolute -inset-24 bg-accent/5 opacity-0 group-hover:opacity-100 blur-3xl transition-opacity duration-700 pointer-events-none" />

            {/* Header */}
            <div className="flex items-start justify-between mb-2 relative z-10">
              <h4 className="text-white light:text-foreground font-bold flex items-center gap-2">
                {renderIcon(toast.icon)}
                {toast.title}
              </h4>
              <button
                onClick={() => handleDismiss(toast._id)}
                className="text-zinc-500 light:text-muted hover:text-white light:hover:text-foreground transition-colors p-1 bg-white/5 light:bg-surface-elevated rounded-md hover:bg-white/10 -mt-1 -mr-1"
                aria-label="Dismiss"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Content */}
            <div className="relative z-10 mb-4">
              <p className="text-sm text-zinc-400 light:text-muted leading-relaxed">
                {toast.message}
              </p>
            </div>

            {/* Action */}
            {toast.linkText && toast.linkUrl && (
              <div className="relative z-10">
                <Link
                  href={toast.linkUrl}
                  onClick={() => handleDismiss(toast._id)} 
                  className="w-full flex items-center justify-center gap-2 bg-white/5 light:bg-surface-elevated hover:bg-white/10 light:hover:bg-border/50 border border-white/10 light:border-border text-white light:text-foreground text-sm font-medium py-2.5 rounded-xl transition-all hover:border-white/20"
                >
                  {toast.linkText}
                  <ExternalLink className="w-3.5 h-3.5 text-zinc-500 light:text-muted" />
                </Link>
              </div>
            )}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
