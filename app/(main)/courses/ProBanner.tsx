"use client";

import { useRouter } from "next/navigation";
import { useToast } from "@/app/context/ToastContext";
import { Lock, Sparkles } from "lucide-react";

interface ProBannerProps {
  paymentsEnabled?: boolean;
}

export function ProBanner({ paymentsEnabled = false }: ProBannerProps) {
  const router = useRouter();
  const { showToast } = useToast();

  const handleUpgradeClick = async () => {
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
      // Fallback to coming-soon notice
    }
    showToast("PRO is coming soon! Stay tuned.", "info");
  };

  return (
    <section className="mb-28 relative overflow-hidden rounded-3xl border border-amber-500/20 light:border-amber-600/25 bg-gradient-to-br from-[#1a1200] via-[#0d0d0d] to-[#0d0d0d] light:from-[#FEF7E6] light:via-[#FFFDF9] light:to-[#FAF3E3] p-8 md:p-12 light:shadow-sm">
      {/* Glow */}
      <div className="absolute -top-20 -left-20 w-64 h-64 bg-amber-500/10 rounded-full blur-[80px]" />
      <div className="absolute left-0 top-0 bottom-0 w-[3px] bg-gradient-to-b from-amber-400 to-amber-600 rounded-l-3xl" />

      <div className="relative flex flex-col md:flex-row items-center justify-between gap-8">
        <div className="flex items-center gap-6">
          <div className="w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center shrink-0">
            {paymentsEnabled ? (
              <Sparkles className="w-7 h-7 text-amber-500 light:text-amber-600" />
            ) : (
              <Lock className="w-7 h-7 text-amber-500 light:text-amber-600" />
            )}
          </div>
          <div>
            {!paymentsEnabled && (
              <div className="text-xs font-bold uppercase tracking-widest text-amber-500/70 light:text-amber-700 mb-1">
                Coming Soon
              </div>
            )}
            <h3 className="text-2xl font-black text-white light:text-foreground font-display mb-1">
              Unlock CSwithBS{" "}
              <span className="text-amber-500 light:text-amber-600">PRO</span>
            </h3>
            <p className="text-sm text-zinc-400 light:text-muted max-w-md leading-relaxed">
              Get unrestricted access to all premium exam solutions, advanced
              tutorials, and exclusive research insights.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleUpgradeClick}
          className={`shrink-0 px-8 py-3.5 text-amber-400 light:text-white light:bg-amber-600 light:border-amber-600 light:hover:bg-amber-700 font-bold rounded-full transition-colors text-sm cursor-pointer ${
            paymentsEnabled
              ? "bg-amber-500/15 border border-amber-500/30 hover:bg-amber-500/25"
              : "bg-amber-500/10 text-amber-500 border border-amber-500/20 hover:bg-amber-500/20"
          }`}
        >
          Upgrade to PRO
        </button>
      </div>
    </section>
  );
}
