"use client";

import { useState, useEffect } from "react";
import Image from "next/image";
import Link from "next/link";
import { X, ArrowRight } from "lucide-react";
import { useSession } from "next-auth/react";
import { motion, AnimatePresence } from "framer-motion";

export function WelcomeModal() {
  const { status } = useSession();
  const [poster, setPoster] = useState<any>(null);
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    const emitPosterState = (state: "checking" | "open" | "closed") => {
      if (typeof window === "undefined") return;
      (window as unknown as { __cswithbsPosterState?: string }).__cswithbsPosterState = state;
      window.dispatchEvent(new CustomEvent("cswithbs:poster-state", { detail: state }));
    };

    if (status === "loading") {
      emitPosterState("checking");
      return;
    }

    emitPosterState("checking");
    let cancelled = false;

    const checkAndFetchPoster = async () => {
      try {
        const res = await fetch("/api/posters/active");
        if (!res.ok) {
          if (!cancelled) emitPosterState("closed");
          return;
        }

        const activePoster = await res.json();
        if (!activePoster) {
          if (!cancelled) emitPosterState("closed");
          return;
        }

        if (activePoster.targetAudience === "GUESTS" && status === "authenticated") {
          if (!cancelled) emitPosterState("closed");
          return;
        }
        if (activePoster.targetAudience === "LOGGED_IN" && status === "unauthenticated") {
          if (!cancelled) emitPosterState("closed");
          return;
        }

        const storageKey = `seen_poster_${activePoster._id}`;
        const lastSeen = localStorage.getItem(storageKey);
        
        if (lastSeen) {
          const lastSeenDate = new Date(parseInt(lastSeen));
          const now = new Date();
          const hoursSinceSeen = (now.getTime() - lastSeenDate.getTime()) / (1000 * 60 * 60);
          if (hoursSinceSeen < 24) {
            if (!cancelled) emitPosterState("closed");
            return;
          }
        }

        if (!cancelled) {
          setPoster(activePoster);
          setIsOpen(true);
          emitPosterState("open");
        }
      } catch (error) {
        console.error("Failed to fetch active poster:", error);
        if (!cancelled) emitPosterState("closed");
      }
    };

    const timer = setTimeout(() => {
      checkAndFetchPoster();
    }, 1500);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [status]);

  const handleClose = () => {
    setIsOpen(false);
    if (poster) {
      localStorage.setItem(`seen_poster_${poster._id}`, Date.now().toString());
    }
    if (typeof window !== "undefined") {
      (window as unknown as { __cswithbsPosterState?: string }).__cswithbsPosterState = "closed";
      window.dispatchEvent(new CustomEvent("cswithbs:poster-state", { detail: "closed" }));
    }
  };

  const handleActionClick = () => {
    handleClose();
  };

  if (!isOpen || !poster) return null;

  const isImageOnly = poster.title === "Untitled Flyer";

  // Framer Motion Variants
  const containerVariants: any = {
    hidden: { opacity: 0, scale: 0.95, y: 20 },
    visible: { 
      opacity: 1, 
      scale: 1, 
      y: 0,
      transition: { type: "spring", damping: 25, stiffness: 300, staggerChildren: 0.1, delayChildren: 0.2 }
    },
    exit: { opacity: 0, scale: 0.95, y: 20 }
  };

  const itemVariants: any = {
    hidden: { opacity: 0, y: 20 },
    visible: { opacity: 1, y: 0, transition: { duration: 0.5, ease: "easeOut" } }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6">
          {/* Backdrop with Deep Blur */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={handleClose}
            className="absolute inset-0 bg-black/70 light:bg-[#FAF7F2]/70 backdrop-blur-md"
          />

          <motion.div
            variants={containerVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className={`relative w-full ${isImageOnly ? 'max-w-3xl' : 'max-w-[950px]'} bg-gradient-to-br from-[#17132a] via-[#100e1c] to-[#0e0c16] light:from-[#FFFDF9] light:via-[#FAF7F2] light:to-[#F3EDE3] border border-white/[0.08] light:border-border rounded-2xl sm:rounded-[2rem] overflow-hidden shadow-[0_30px_80px_rgba(0,0,0,0.7)] light:shadow-[0_24px_70px_rgba(24,22,19,0.18)] flex flex-col ${!isImageOnly && 'md:flex-row'} max-h-[90vh]`}
          >
            {/* Ambient Background Glow — layered for depth */}
            <div className="absolute -inset-24 bg-accent/10 opacity-100 blur-3xl transition-opacity duration-700 pointer-events-none" />
            <div className="absolute -top-20 -left-20 w-[350px] h-[350px] rounded-full bg-purple-700/10 blur-[120px] pointer-events-none" />
            <div className="absolute -bottom-20 -right-20 w-[280px] h-[280px] rounded-full bg-indigo-600/8 blur-[100px] pointer-events-none" />

            {/* Close Button */}
            <button
              onClick={handleClose}
              aria-label="Close announcement"
              className="absolute top-2.5 right-2.5 sm:top-4 sm:right-4 z-[50] p-1.5 sm:p-2 bg-black/50 light:bg-white/85 hover:bg-black/80 light:hover:bg-white backdrop-blur-md rounded-full text-zinc-400 light:text-muted hover:text-white light:hover:text-foreground transition-all border border-white/10 light:border-border shadow-sm"
            >
              <X className="w-4 h-4 sm:w-5 sm:h-5" />
            </button>

            {/* Image Section */}
            <div className={`relative shrink-0 overflow-hidden bg-black light:bg-surface-elevated ${
              isImageOnly 
                ? 'w-full flex items-center justify-center' 
                : 'w-full aspect-[4/3] md:aspect-auto md:w-[45%]'
            }`}>
               {isImageOnly ? (
                 poster.link ? (
                   <Link href={poster.link} onClick={handleActionClick} className="w-full block">
                     {/* eslint-disable-next-line @next/next/no-img-element */}
                     <img
                       src={poster.imageUrl}
                       alt="Poster Flyer"
                       className="block w-full h-auto max-h-[85vh] object-contain"
                     />
                   </Link>
                 ) : (
                   /* eslint-disable-next-line @next/next/no-img-element */
                   <img
                     src={poster.imageUrl}
                     alt="Poster Flyer"
                     className="block w-full h-auto max-h-[85vh] object-contain"
                   />
                 )
               ) : (
                 <div className="absolute inset-0 w-full h-full">
                   <Image src={poster.imageUrl} alt={poster.title} fill priority className="object-cover" />
                 </div>
               )}
               {/* Mobile Gradient Overlay */}
               {!isImageOnly && (
                   <div className="md:hidden absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-[#100e1c] via-[#100e1c]/80 light:from-[#FAF7F2] light:via-[#FAF7F2]/80 to-transparent pointer-events-none z-10" />
               )}
            </div>

            {/* Content Section */}
            {!isImageOnly && (
              <div className="p-6 md:p-12 w-full md:w-[55%] flex flex-col justify-center items-start text-left overflow-y-auto z-20 bg-gradient-to-br from-[#17132a] via-[#100e1c] to-[#0e0c16] light:from-[#FFFDF9] light:via-[#FAF7F2] light:to-[#F3EDE3] relative -mt-6 md:mt-0 rounded-t-[2rem] md:rounded-t-none">
                {/* Layered light flairs for editorial depth */}
                <div className="absolute top-0 right-0 w-72 h-72 bg-accent/12 rounded-full blur-[90px] pointer-events-none" />
                <div className="absolute bottom-0 left-0 w-56 h-56 bg-purple-700/10 rounded-full blur-[80px] pointer-events-none" />
                <div className="absolute top-1/2 left-0 w-32 h-32 bg-indigo-500/5 rounded-full blur-[50px] pointer-events-none" />
                {/* Static ethereal orb — no drifting animation */}
                <div className="absolute top-1/3 right-1/4 w-44 h-44 rounded-full bg-accent/5 blur-[70px] pointer-events-none" />
                {/* Corner geometric bracket ornament */}
                <div className="absolute top-8 right-8 pointer-events-none" aria-hidden="true">
                  <div className="relative w-8 h-8" style={{ opacity: 0.35 }}>
                    <div className="absolute top-0 right-0 w-full h-px bg-gradient-to-l from-accent to-transparent" />
                    <div className="absolute top-0 right-0 w-px h-full bg-gradient-to-b from-accent to-transparent" />
                    <div className="absolute top-2 right-2 w-3/4 h-px bg-gradient-to-l from-accent/60 to-transparent" />
                    <div className="absolute top-2 right-2 w-px h-3/4 bg-gradient-to-b from-accent/60 to-transparent" />
                  </div>
                </div>

                <motion.div variants={itemVariants} className="w-full relative">
                  <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-accent/10 border border-accent/20 shadow-[0_0_20px_rgba(var(--color-accent),0.2)]">
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-accent opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-accent"></span>
                    </span>
                    <span className="text-[10px] font-bold tracking-widest text-accent uppercase mt-0.5">Announcement</span>
                  </div>

                  {/* Accent rule */}
                  <div className="flex items-center gap-3 my-5">
                    <div className="h-px w-14 bg-gradient-to-r from-accent/80 to-transparent" />
                    <div className="h-px w-5 bg-gradient-to-r from-accent/30 to-transparent" />
                  </div>

                  <h2 className="text-[1.35rem] md:text-[2rem] font-black font-display uppercase tracking-tight leading-[1.1] md:leading-[1.08]">
                    <span className="bg-clip-text text-transparent bg-gradient-to-r from-white via-white to-zinc-300 light:from-[#181613] light:via-[#181613] light:to-[#4A433B]">
                      {poster.title.split(" ").slice(0, -1).join(" ") || poster.title}
                    </span>
                    {poster.title.split(" ").length > 1 && (
                      <>
                        {" "}
                        <span className="bg-clip-text text-transparent bg-gradient-to-r from-accent to-white/80 light:to-accent-hover [filter:drop-shadow(0_0_20px_rgba(var(--color-accent),0.5))] light:[filter:none]">
                          {poster.title.split(" ").slice(-1)[0]}
                        </span>
                      </>
                    )}
                  </h2>
                </motion.div>
                
                {poster.description && (
                  <motion.div variants={itemVariants} className="w-full mt-4">
                    <div className="pl-4 border-l-2 border-accent/40 relative">
                      <div className="absolute -left-px top-0 bottom-0 w-px bg-accent/20 blur-[3px]" />
                      <p className="text-[0.85rem] md:text-[0.95rem] text-zinc-300 md:text-zinc-200 light:text-[#37332E] leading-[1.6] md:leading-[1.8] tracking-wide font-normal">
                        {poster.description}
                      </p>
                    </div>
                  </motion.div>
                )}

                {poster.link && (
                  <motion.div variants={itemVariants} className="w-full mt-6 md:mt-8">
                    <Link
                      href={poster.link}
                      onClick={handleActionClick}
                      className="group relative w-full sm:w-auto inline-flex items-center justify-center gap-3 bg-white text-black light:bg-accent light:text-accent-foreground light:hover:bg-accent-hover font-bold py-3 px-6 md:py-3.5 md:px-8 rounded-full transition-all duration-500 hover:scale-[1.03] hover:shadow-[0_0_40px_rgba(255,255,255,0.28),0_0_80px_rgba(var(--color-accent),0.15)] light:hover:shadow-lg overflow-hidden"
                    >
                      <span className="absolute inset-0 w-full h-full bg-gradient-to-r from-transparent via-white/25 to-transparent -translate-x-full group-hover:translate-x-full transition-transform duration-700" />
                      <span className="relative z-10 text-sm uppercase tracking-widest">{poster.linkText || "Learn More"}</span>
                      <ArrowRight className="w-4 h-4 relative z-10 transform group-hover:translate-x-1.5 transition-transform duration-300" />
                    </Link>
                  </motion.div>
                )}
              </div>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
