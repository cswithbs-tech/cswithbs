"use client";

import Link from "next/link";
import { ArrowLeft, BarChart3, ExternalLink, PauseCircle } from "lucide-react";

interface TrackingDisabledViewProps {
  title: string;
  description?: string;
}

export default function TrackingDisabledView({
  title,
  description = "Built-in IP and page-view tracking is temporarily paused to keep Vercel Fluid CPU usage low. All tracking code remains intact and can be re-enabled anytime by flipping CUSTOM_TRACKING_ENABLED in lib/feature-flags.ts.",
}: TrackingDisabledViewProps) {
  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100 p-6 lg:p-10 flex items-center justify-center">
      <div className="max-w-xl w-full bg-zinc-900/50 border border-zinc-800 rounded-2xl p-8 text-center">
        <div className="w-12 h-12 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center mx-auto mb-5">
          <PauseCircle className="w-6 h-6 text-amber-400" />
        </div>

        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-zinc-800/80 border border-zinc-700 text-[11px] font-medium text-zinc-300 uppercase tracking-wider mb-4">
          <BarChart3 className="w-3 h-3 text-accent" />
          Paused to Save CPU
        </span>

        <h1 className="text-2xl font-bold text-white tracking-tight mb-3">
          {title}
        </h1>
        <p className="text-sm text-zinc-400 leading-relaxed mb-7">
          {description}
        </p>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 mb-6">
          <a
            href="https://vercel.com/cs-with-bs/cswithbs/analytics"
            target="_blank"
            rel="noopener noreferrer"
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-white text-black text-sm font-semibold hover:bg-zinc-200 transition-colors"
          >
            <span>Vercel Analytics</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <a
            href="https://analytics.google.com/analytics/web/#/a422003628p571656116/reports/intelligenthome"
            target="_blank"
            rel="noopener noreferrer"
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-zinc-800 border border-zinc-700 text-zinc-100 text-sm font-semibold hover:bg-zinc-700 transition-colors"
          >
            <span>Google Analytics</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>

        <Link
          href="/admin/dashboard"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-white transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to Dashboard</span>
        </Link>
      </div>
    </div>
  );
}
