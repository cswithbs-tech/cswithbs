"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import { Home, BookOpen, Newspaper, FlaskConical, ArrowLeft } from "lucide-react";

export function NotFoundExperience() {
  return (
    <section className="relative min-h-[calc(100vh-5rem)] bg-background text-foreground flex items-center justify-center overflow-hidden pt-28 pb-20 px-4">
      {/* Subtle architectural background grid */}
      <div
        className="absolute inset-0 pointer-events-none opacity-[0.04] light:opacity-[0.06]"
        style={{
          backgroundImage:
            "linear-gradient(to right, currentColor 1px, transparent 1px), linear-gradient(to bottom, currentColor 1px, transparent 1px)",
          backgroundSize: "48px 48px",
        }}
      />

      {/* Soft ambient accent glow */}
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[520px] h-[520px] rounded-full bg-accent/15 light:bg-accent/10 blur-[120px] pointer-events-none" />

      <div className="relative z-10 max-w-2xl w-full mx-auto text-center flex flex-col items-center">
        {/* Animated CS Graph / Orbital 404 Illustration */}
        <motion.div
          initial={{ opacity: 0, scale: 0.94, y: 12 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ duration: 0.5, ease: "easeOut" }}
          className="relative w-full max-w-[360px] h-[220px] mb-6 flex items-center justify-center select-none"
          aria-hidden="true"
        >
          {/* Floating code token badges */}
          <motion.div
            animate={{ y: [-4, 5, -4] }}
            transition={{ duration: 4.2, repeat: Infinity, ease: "easeInOut" }}
            className="absolute top-3 left-4 sm:left-6 px-2.5 py-1 rounded-lg border border-white/10 light:border-border bg-white/[0.04] light:bg-card shadow-sm backdrop-blur-md text-[11px] font-mono text-zinc-400 light:text-muted"
          >
            ptr = <span className="text-accent font-semibold">nullptr</span>
          </motion.div>

          <motion.div
            animate={{ y: [5, -5, 5] }}
            transition={{ duration: 4.8, repeat: Infinity, ease: "easeInOut" }}
            className="absolute bottom-4 right-4 sm:right-6 px-2.5 py-1 rounded-lg border border-white/10 light:border-border bg-white/[0.04] light:bg-card shadow-sm backdrop-blur-md text-[11px] font-mono text-zinc-400 light:text-muted"
          >
            status: <span className="text-accent font-semibold">404</span>
          </motion.div>

          {/* Animated SVG Knowledge Graph & Disconnected Edge */}
          <svg
            viewBox="0 0 360 220"
            className="w-full h-full overflow-visible"
            fill="none"
          >
            {/* Outer slowly rotating orbital ring */}
            <motion.circle
              cx="180"
              cy="110"
              r="86"
              stroke="var(--accent)"
              strokeOpacity="0.24"
              strokeWidth="1.25"
              strokeDasharray="6 8"
              animate={{ rotate: 360 }}
              transition={{ duration: 36, repeat: Infinity, ease: "linear" }}
              style={{ transformOrigin: "180px 110px" }}
            />

            {/* Inner counter-rotating ring */}
            <motion.circle
              cx="180"
              cy="110"
              r="60"
              stroke="var(--accent)"
              strokeOpacity="0.35"
              strokeWidth="1"
              strokeDasharray="3 10"
              animate={{ rotate: -360 }}
              transition={{ duration: 24, repeat: Infinity, ease: "linear" }}
              style={{ transformOrigin: "180px 110px" }}
            />

            {/* Connected graph edges */}
            <path
              d="M 88 136 L 138 78 L 180 110"
              stroke="var(--accent)"
              strokeOpacity="0.45"
              strokeWidth="1.75"
              strokeLinecap="round"
            />
            <path
              d="M 222 110 L 272 84"
              stroke="var(--accent)"
              strokeOpacity="0.45"
              strokeWidth="1.75"
              strokeLinecap="round"
            />

            {/* Broken / searching edge pulse between center nodes */}
            <motion.line
              x1="184"
              y1="110"
              x2="218"
              y2="110"
              stroke="var(--accent)"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray="4 5"
              animate={{ strokeDashoffset: [0, -18], opacity: [0.35, 1, 0.35] }}
              transition={{ duration: 1.8, repeat: Infinity, ease: "linear" }}
            />

            {/* Subtle spark in the disconnected gap */}
            <motion.circle
              cx="201"
              cy="110"
              r="3.5"
              fill="var(--accent)"
              animate={{ scale: [0.6, 1.35, 0.6], opacity: [0.4, 1, 0.4] }}
              transition={{ duration: 1.6, repeat: Infinity, ease: "easeInOut" }}
            />

            {/* Graph nodes */}
            <circle
              cx="88"
              cy="136"
              r="8"
              fill="var(--card-bg)"
              stroke="var(--accent)"
              strokeWidth="2"
            />
            <circle
              cx="138"
              cy="78"
              r="9"
              fill="var(--card-bg)"
              stroke="var(--accent)"
              strokeWidth="2"
            />
            <motion.circle
              cx="180"
              cy="110"
              r="11"
              fill="var(--accent)"
              fillOpacity="0.16"
              stroke="var(--accent)"
              strokeWidth="2.5"
              animate={{ scale: [1, 1.08, 1] }}
              transition={{ duration: 2.4, repeat: Infinity, ease: "easeInOut" }}
              style={{ transformOrigin: "180px 110px" }}
            />
            <circle
              cx="222"
              cy="110"
              r="11"
              fill="var(--card-bg)"
              stroke="var(--accent)"
              strokeWidth="2.5"
            />
            <circle
              cx="272"
              cy="84"
              r="8"
              fill="var(--card-bg)"
              stroke="var(--accent)"
              strokeWidth="2"
            />

            {/* Crisp large 404 watermark typography centered cleanly */}
            <text
              x="180"
              y="186"
              textAnchor="middle"
              className="font-display font-black tracking-tighter"
              style={{
                fontSize: "52px",
                fill: "var(--foreground)",
                opacity: 0.14,
              }}
            >
              404
            </text>
          </svg>
        </motion.div>

        {/* Eyebrow Badge */}
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.1 }}
          className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full border border-accent/30 bg-accent/10 text-accent text-xs font-mono font-bold uppercase tracking-widest mb-5"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse" />
          Error 404 · Route Not Found
        </motion.div>

        {/* Main Heading */}
        <motion.h1
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.16 }}
          className="text-3xl sm:text-4xl md:text-5xl font-black font-display tracking-tight text-white light:text-foreground mb-4"
        >
          This node isn&apos;t in our graph.
        </motion.h1>

        {/* Supporting Copy */}
        <motion.p
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.22 }}
          className="text-sm sm:text-base text-zinc-400 light:text-muted max-w-lg leading-relaxed mb-9"
        >
          The page, lesson, or article you are looking for might have been moved,
          renamed, or no longer exists. Jump back to one of the main hubs below.
        </motion.p>

        {/* Primary CTA + Quick Links */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.28 }}
          className="flex flex-wrap items-center justify-center gap-3"
        >
          <Link
            href="/"
            className="inline-flex items-center gap-2 px-6 py-3 rounded-full bg-accent text-black light:text-accent-foreground font-bold text-sm hover:opacity-90 active:scale-95 transition-all shadow-lg shadow-accent/15"
          >
            <Home className="w-4 h-4" />
            Back to Home
          </Link>

          <Link
            href="/courses"
            className="inline-flex items-center gap-2 px-5 py-3 rounded-full border border-white/15 light:border-border bg-white/[0.04] light:bg-card text-white light:text-foreground font-semibold text-sm hover:border-accent/40 hover:bg-white/[0.08] light:hover:bg-surface-elevated transition-all"
          >
            <BookOpen className="w-4 h-4 text-accent" />
            Courses
          </Link>

          <Link
            href="/blog"
            className="inline-flex items-center gap-2 px-5 py-3 rounded-full border border-white/15 light:border-border bg-white/[0.04] light:bg-card text-white light:text-foreground font-semibold text-sm hover:border-accent/40 hover:bg-white/[0.08] light:hover:bg-surface-elevated transition-all"
          >
            <Newspaper className="w-4 h-4 text-accent" />
            Blog
          </Link>

          <Link
            href="/research"
            className="inline-flex items-center gap-2 px-5 py-3 rounded-full border border-white/15 light:border-border bg-white/[0.04] light:bg-card text-white light:text-foreground font-semibold text-sm hover:border-accent/40 hover:bg-white/[0.08] light:hover:bg-surface-elevated transition-all"
          >
            <FlaskConical className="w-4 h-4 text-accent" />
            Research
          </Link>
        </motion.div>

        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.5, delay: 0.36 }}
          className="mt-8"
        >
          <Link
            href="/contact"
            className="inline-flex items-center gap-1.5 text-xs font-mono text-zinc-500 light:text-muted hover:text-accent transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Think this link is broken? Let us know
          </Link>
        </motion.div>
      </div>
    </section>
  );
}
