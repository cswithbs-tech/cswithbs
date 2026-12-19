"use client";

import Link from "next/link";
import { PenTool } from "lucide-react";

export function JoinCommunityCard() {
  return (
    <Link
      href="/contact?subject=writer_access"
      className="relative group overflow-hidden rounded-2xl border border-white/5 light:border-border bg-zinc-900/50 light:bg-card hover:bg-zinc-900 light:hover:bg-surface-elevated transition-colors p-1 cursor-pointer block light:shadow-sm"
    >
      <div className="absolute inset-0 bg-gradient-to-r from-purple-500/10 via-transparent to-blue-500/10 group-hover:opacity-100 opacity-50 transition-opacity" />

      <div className="relative flex items-center justify-between px-5 py-4">
        <div className="flex items-center gap-4">
          <div className="w-10 h-10 rounded-full bg-gradient-to-tr from-purple-500/20 to-blue-500/20 flex items-center justify-center border border-white/5 light:border-border group-hover:scale-105 transition-transform">
            <PenTool
              size={16}
              className="text-white/80 light:text-foreground group-hover:text-white light:group-hover:text-accent transition-colors"
            />
          </div>
          <div className="flex flex-col">
            <h4 className="text-sm font-bold text-white light:text-foreground leading-none mb-1 group-hover:text-transparent group-hover:bg-clip-text group-hover:bg-gradient-to-r group-hover:from-purple-400 group-hover:to-blue-400 light:group-hover:from-purple-700 light:group-hover:to-blue-700 transition-all">
              Write for us
            </h4>
            <p className="text-[10px] text-zinc-500 light:text-muted font-medium tracking-wide uppercase group-hover:text-zinc-400 light:group-hover:text-foreground">
              Join 500+ Authors
            </p>
          </div>
        </div>

        <div className="w-8 h-8 rounded-full border border-white/5 light:border-border flex items-center justify-center text-white light:text-foreground group-hover:bg-white group-hover:text-black light:group-hover:bg-accent light:group-hover:text-accent-foreground transition-all">
          <span className="-ml-0.5 mt-0.5 text-lg leading-none">↗</span>
        </div>
      </div>
    </Link>
  );
}
