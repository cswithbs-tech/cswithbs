"use client";

import { useEffect, useState, useRef } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import {
  User,
  Crown,
  UserCog,
  Gem,
  PenTool,
  LayoutDashboard,
  LogOut,
  ChevronDown,
  Star,
} from "lucide-react";
import { Container } from "./ui/Container";
import { Button } from "./ui/Button";
import { useSession, signOut } from "next-auth/react";
import { NotificationBell } from "./NotificationBell";
import { ThemeToggle } from "./ThemeToggle";

export const Header = () => {
  const { data: session, status, update } = useSession();
  const [imgError, setImgError] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isMobileProfileOpen, setIsMobileProfileOpen] = useState(false);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [isVisible, setIsVisible] = useState(true);
  const [lastScrollY, setLastScrollY] = useState(0);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setImgError(false);
  }, [session?.user?.image]);

  const rawImage = session?.user?.image;
  const userImage = !imgError && rawImage && !rawImage.includes("placehold.co") ? rawImage : null;

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node)
      ) {
        setIsDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Background sync in case profile was updated externally (throttled to once every 5 mins)
  useEffect(() => {
    if (!session?.user) return;
    try {
      const lastSync = sessionStorage.getItem("cswithbs_profile_sync");
      if (lastSync && Date.now() - parseInt(lastSync, 10) < 5 * 60 * 1000) {
        return;
      }
      sessionStorage.setItem("cswithbs_profile_sync", String(Date.now()));
    } catch {}

    fetch("/api/user/profile/me")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.image && data.image !== session.user?.image) {
          update({ image: data.image, name: data.name });
        }
      })
      .catch(() => {});
  }, [session?.user?.email]);

  // Lock body scroll when menu is open
  useEffect(() => {
    if (isMobileMenuOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "unset";
    }
    return () => {
      document.body.style.overflow = "unset";
    };
  }, [isMobileMenuOpen]);

  const pathname = usePathname();

  // Close all menus when route changes
  useEffect(() => {
    setIsDropdownOpen(false);
    setIsMobileMenuOpen(false);
    setIsMobileProfileOpen(false);
  }, [pathname]);

  const [siteTitle, setSiteTitle] = useState("CSwithBS");

  useEffect(() => {
    fetch("/api/admin/settings")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data) return;
        const siteTitle = data.site_title?.value;
        if (siteTitle && siteTitle !== "CSWITHBS") {
          setSiteTitle(siteTitle);
        }
      })
      .catch((err) => console.error("Header site title fetch error", err));
  }, []);

  // Scroll-Aware Header Logic
  useEffect(() => {
    const controlNavbar = () => {
      if (typeof window !== "undefined") {
        const currentScrollY = window.scrollY;

        // Close dropdowns on any significant scroll
        if (Math.abs(currentScrollY - lastScrollY) > 10) {
          setIsDropdownOpen(false);
        }

        // At the very top, always show
        if (currentScrollY < 50) {
          setIsVisible(true);
        }
        // Scrolling down (require at least 10px movement to avoid jitter)
        else if (currentScrollY > lastScrollY + 10) {
          // --- TEMPORARILY DISABLED HEADER AUTO-HIDE (Future Feature) ---
          // if (!isMobileMenuOpen) {
          //   setIsVisible(false);
          // }
        }
        // Scrolling up (require at least 10px movement)
        else if (currentScrollY < lastScrollY - 10) {
          setIsVisible(true);
        }

        // Only update lastScrollY if we actually moved significantly
        if (Math.abs(currentScrollY - lastScrollY) > 10) {
          setLastScrollY(currentScrollY);
        }
      }
    };

    if (typeof window !== "undefined") {
      window.addEventListener("scroll", controlNavbar);
      return () => {
        window.removeEventListener("scroll", controlNavbar);
      };
    }
  }, [lastScrollY, isMobileMenuOpen]);

  const navLinks = [
    { label: "Home", href: "/" },
    { label: "About", href: "/about" },
    { label: "Courses", href: "/courses" },
    { label: "Research", href: "/research" },
    { label: "Blog", href: "/blog" },
    { label: "Contact", href: "/contact" },
  ];

  return (
    <header 
      className={`fixed top-0 z-50 w-full border-b border-white/10 light:border-border bg-background/85 backdrop-blur-md transition-all duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform ${
        isVisible ? "translate-y-0 opacity-100" : "-translate-y-full opacity-0 pointer-events-none"
      }`}
    >
      <Container>
        <div className="flex h-20 items-center justify-between">
          {/* Logo */}
          <Link
            href="/"
            className="z-50 relative flex items-center"
            onClick={() => setIsMobileMenuOpen(false)}
          >
            <Image src="/images/logo.svg" alt="CSWITHBS Logo" width={160} height={40} className="h-8 md:h-9 w-auto object-contain" priority />
          </Link>

          {/* Desktop Navigation */}
          <nav className="hidden md:flex items-center gap-8">
            {navLinks.map((link) => (
              <Link
                key={link.label}
                href={link.href}
                className="text-sm font-medium text-muted hover:text-foreground transition-colors uppercase tracking-wide"
              >
                {link.label}
              </Link>
            ))}
          </nav>

          {/* CTA / User Menu */}
          <div className="hidden md:flex items-center gap-3">
            <ThemeToggle />
            {status === "loading" ? (
              <div className="flex items-center gap-3 pl-4 border-l border-white/10 light:border-border">
                <div className="h-9 w-9 rounded-full bg-zinc-800/80 light:bg-[#E7DFD3] border border-white/10 light:border-border animate-pulse" />
                <div className="w-20 h-4 bg-zinc-800/80 light:bg-[#E7DFD3] rounded animate-pulse" />
              </div>
            ) : session ? (
              <div className="flex items-center gap-2">
                <NotificationBell />
                <div className="relative" ref={dropdownRef}>
                  <button
                    onClick={() => setIsDropdownOpen(!isDropdownOpen)}
                    className="flex items-center gap-3 pl-4 border-l border-white/10 light:border-border group cursor-pointer focus:outline-none"
                  >
                  <div className="h-9 w-9 rounded-full bg-zinc-800 light:bg-[#EFE8DC] border border-white/10 light:border-border overflow-hidden relative group-hover:border-accent transition-colors">
                    {userImage ? (
                      <img
                        src={userImage}
                        alt={session.user?.name || "User"}
                        className="w-full h-full object-cover"
                        onError={() => setImgError(true)}
                      />
                    ) : (
                      <div className="h-full w-full flex items-center justify-center text-xs text-white light:text-foreground font-bold uppercase bg-gradient-to-br from-zinc-800 to-zinc-900 light:from-[#EFE8DC] light:to-[#E4DAC9]">
                        {session.user?.name
                          ? session.user.name
                              .split(" ")
                              .map((n: string) => n[0])
                              .slice(0, 2)
                              .join("")
                          : "U"}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-white light:text-foreground leading-none transition-all duration-300 group-hover:text-accent group-hover:drop-shadow-[0_0_12px_rgba(var(--color-accent),1)]">
                      {session.user?.name}
                    </span>

                    {/* Minimalist Badges (Priority: Super Admin > Admin > Writer > Premium) */}
                    {(session.user as any).roles?.includes("SUPER_ADMIN") ? (
                      <Crown className="w-4 h-4 text-amber-400 drop-shadow-[0_0_5px_rgba(251,191,36,0.6)]" />
                    ) : (session.user as any).roles?.includes("ADMIN") ? (
                      <UserCog className="w-4 h-4 text-blue-400 drop-shadow-[0_0_5px_rgba(96,165,250,0.6)]" />
                    ) : (session.user as any).roles?.includes("WRITER") ? (
                      <PenTool className="w-4 h-4 text-accent drop-shadow-[0_0_5px_rgba(var(--color-accent),0.6)]" />
                    ) : (session.user as any).isPremium ? (
                      <Gem className="w-4 h-4 text-fuchsia-400 drop-shadow-[0_0_5px_rgba(232,121,249,0.6)]" />
                    ) : null}

                    <ChevronDown
                      className={`w-4 h-4 text-zinc-500 transition-transform duration-300 ${isDropdownOpen ? "rotate-180" : ""}`}
                    />
                  </div>
                </button>

                {/* Dropdown Menu (Animated) */}
                <div 
                  className={`absolute md:right-[-30px] right-0 mt-5 w-60 bg-[#050505]/95 light:bg-[#FFFDF9]/98 backdrop-blur-3xl border border-white/10 light:border-border rounded-2xl shadow-[0_20px_60px_rgba(0,0,0,0.8),0_0_30px_rgba(var(--color-accent),0.05)] light:shadow-[0_20px_50px_rgba(24,22,19,0.14)] py-2 flex flex-col z-50 overflow-hidden origin-top transition-all duration-400 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    isDropdownOpen ? "opacity-100 scale-100 translate-y-0 pointer-events-auto" : "opacity-0 scale-90 -translate-y-6 pointer-events-none"
                  }`}
                >
                  <div className="px-4 py-3 border-b border-white/5 light:border-border mb-2">
                    <p className="text-xs text-zinc-500 light:text-muted font-medium uppercase tracking-wider mb-1">
                      Signed in as
                    </p>
                    <p className="text-sm text-white light:text-foreground font-bold truncate">
                      {session.user?.email}
                    </p>
                  </div>

                  {(session.user as any).roles?.some((r: string) =>
                    ["ADMIN", "SUPER_ADMIN"].includes(r),
                  ) && (
                    <Link
                      href="/admin/dashboard"
                      onClick={() => setIsDropdownOpen(false)}
                      className="flex items-center gap-3 px-4 py-2.5 text-sm font-medium text-zinc-300 light:text-[#37332E] hover:text-white light:hover:text-foreground hover:bg-white/5 light:hover:bg-surface-elevated transition-colors"
                    >
                      <LayoutDashboard className="w-4 h-4 text-zinc-400 light:text-muted" />
                      Admin Dashboard
                    </Link>
                  )}

                  {(session.user as any).roles?.some((r: string) =>
                    ["ADMIN", "SUPER_ADMIN", "WRITER"].includes(r),
                  ) && (
                    <Link
                      href="/writers-hub/dashboard"
                      onClick={() => setIsDropdownOpen(false)}
                      className="flex items-center gap-3 px-4 py-2.5 text-sm font-medium text-zinc-300 light:text-[#37332E] hover:text-white light:hover:text-foreground hover:bg-white/5 light:hover:bg-surface-elevated transition-colors"
                    >
                      <PenTool className="w-4 h-4 text-zinc-400 light:text-muted" />
                      Writers Hub
                    </Link>
                  )}

                  <Link
                    href={`/profile/${(session.user as any).id}`}
                    onClick={() => setIsDropdownOpen(false)}
                    className="flex items-center gap-3 px-4 py-2.5 text-sm font-medium text-zinc-300 light:text-[#37332E] hover:text-white light:hover:text-foreground hover:bg-white/5 light:hover:bg-surface-elevated transition-colors"
                  >
                    <User className="w-4 h-4 text-zinc-400 light:text-muted" />
                    View Profile
                  </Link>

                  <div className="h-px bg-white/5 light:bg-border my-2 w-full"></div>

                  <button
                    onClick={() => { signOut(); setIsDropdownOpen(false); }}
                    className="flex items-center gap-3 px-4 py-2.5 text-sm font-medium text-red-400 light:text-red-600 hover:text-red-300 light:hover:text-red-700 hover:bg-red-500/10 transition-colors text-left w-full"
                  >
                    <LogOut className="w-4 h-4" />
                    Sign Out
                  </button>
                </div>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-4">
                <Link
                  href="/login"
                  className="flex items-center gap-2 text-sm font-medium text-white light:text-foreground hover:text-accent transition-colors border border-white/10 light:border-border px-4 py-2 rounded-full hover:border-accent/50 hover:bg-accent/10 light:bg-card"
                >
                  <User className="w-4 h-4" />
                  Sign In
                </Link>
              </div>
            )}
          </div>

          {/* Mobile Right Section (Theme, Bell & Menu Toggle) */}
          <div className="flex items-center gap-2 md:hidden z-50 relative">
            <ThemeToggle />
            {session && <NotificationBell />}
            <button
              className="text-white light:text-foreground p-2"
              onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
            >
              {isMobileMenuOpen ? (
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                  strokeWidth={1.5}
                  stroke="currentColor"
                  className="w-8 h-8"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M6 18L18 6M6 6l12 12"
                  />
                </svg>
              ) : (
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                  strokeWidth={1.5}
                  stroke="currentColor"
                  className="w-8 h-8"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5"
                  />
                </svg>
              )}
            </button>
          </div>
        </div>
      </Container>

      {/* Mobile Menu Overlay */}
      <div 
        onClick={(e) => {
          if (e.target === e.currentTarget) setIsMobileMenuOpen(false);
        }}
        className={`fixed inset-0 top-0 left-0 w-full h-screen bg-[#0a0a0a]/95 light:bg-[#FAF7F2]/98 backdrop-blur-3xl z-40 flex flex-col overflow-y-auto transition-all duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          isMobileMenuOpen ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
        }`}
      >
        <div className="flex flex-col h-full p-8 pt-24 max-w-sm mx-auto w-full">
          {/* Profile Section at the Top */}
          {status === "loading" ? (
            <div className="flex items-center gap-4 mb-8 p-2">
              <div className="w-12 h-12 rounded-full bg-zinc-800/80 light:bg-[#E7DFD3] border border-white/10 light:border-border animate-pulse shrink-0" />
              <div className="space-y-2 flex-1">
                <div className="w-16 h-2.5 bg-zinc-800/80 light:bg-[#E7DFD3] rounded animate-pulse" />
                <div className="w-28 h-4 bg-zinc-800/80 light:bg-[#E7DFD3] rounded animate-pulse" />
              </div>
            </div>
          ) : session ? (
            <div 
              className="w-full flex flex-col mb-12"
              style={{
                transform: isMobileMenuOpen ? "translateY(0)" : "translateY(20px)",
                opacity: isMobileMenuOpen ? 1 : 0,
                transition: "all 0.5s cubic-bezier(0.22, 1, 0.36, 1) 0.1s"
              }}
            >
              <div 
                className="flex items-center gap-4 mb-4 cursor-pointer hover:bg-white/[0.02] light:hover:bg-surface-elevated p-2 -mx-2 rounded-xl transition-colors"
                onClick={() => setIsMobileProfileOpen(!isMobileProfileOpen)}
              >
                <div className="relative w-12 h-12 rounded-full overflow-hidden border border-white/20 light:border-border shrink-0 shadow-[0_0_20px_rgba(0,255,157,0.15)] light:shadow-sm">
                  {userImage ? (
                    <img
                      src={userImage}
                      alt={session.user?.name || "User"}
                      className="w-full h-full object-cover"
                      onError={() => setImgError(true)}
                    />
                  ) : (
                    <div className="w-full h-full bg-gradient-to-br from-zinc-800 to-zinc-900 light:from-[#EFE8DC] light:to-[#E4DAC9] flex items-center justify-center text-sm font-bold text-white light:text-foreground uppercase">
                      {session.user?.name
                        ? session.user.name
                            .split(" ")
                            .map((n: string) => n[0])
                            .slice(0, 2)
                            .join("")
                        : "U"}
                    </div>
                  )}
                </div>
                <div className="flex flex-col text-left overflow-hidden flex-1">
                  <p className="text-[10px] uppercase tracking-wider text-zinc-500 light:text-muted mb-0.5 font-bold">Welcome back</p>
                  <div className="flex items-center gap-2">
                    <h4 className="text-base font-bold text-white light:text-foreground truncate">
                      {session.user?.name?.split(' ')[0]}
                    </h4>
                    {/* Mobile Minimalist Badges */}
                    {(session.user as any).roles?.includes("SUPER_ADMIN") && (
                      <Crown className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    )}
                    {(session.user as any).roles?.includes("ADMIN") &&
                      !(session.user as any).roles?.includes("SUPER_ADMIN") && (
                        <UserCog className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                      )}
                    {(session.user as any).roles?.includes("WRITER") &&
                      !(session.user as any).roles?.some((r: string) => ["SUPER_ADMIN", "ADMIN"].includes(r)) && (
                        <PenTool className="w-3.5 h-3.5 text-accent shrink-0" />
                      )}
                    {(session.user as any).isPremium && (
                      <Star className="w-3.5 h-3.5 text-yellow-400 shrink-0" />
                    )}
                  </div>
                </div>
                <ChevronDown className={`w-5 h-5 text-zinc-600 transition-transform duration-300 ${isMobileProfileOpen ? "rotate-180" : ""}`} />
              </div>

              {/* Action Links (Collapsible) */}
              <div 
                className={`flex flex-col w-full bg-white/[0.03] light:bg-card rounded-2xl border-white/10 light:border-border shadow-xl shadow-black/20 light:shadow-sm overflow-hidden transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  isMobileProfileOpen ? "max-h-[400px] p-2 border opacity-100 mb-4" : "max-h-0 p-0 border-transparent opacity-0 mb-0"
                }`}
              >
                <div className="flex flex-col gap-1">
                  {(session.user as any).roles?.some((r: string) => ["ADMIN", "SUPER_ADMIN"].includes(r)) && (
                    <Link
                      href="/admin/dashboard"
                      onClick={() => setIsMobileMenuOpen(false)}
                      className="flex items-center justify-between p-3 rounded-xl hover:bg-white/5 light:hover:bg-surface-elevated transition-colors text-zinc-300 light:text-[#37332E] hover:text-white light:hover:text-foreground group"
                    >
                      <div className="flex items-center gap-3">
                        <LayoutDashboard className="w-4 h-4 text-zinc-400 light:text-muted group-hover:text-accent transition-colors" />
                        <span className="font-medium text-sm">Admin Dashboard</span>
                      </div>
                      <ChevronDown className="w-4 h-4 -rotate-90 opacity-30 group-hover:opacity-100 group-hover:text-accent transition-all" />
                    </Link>
                  )}

                  {(session.user as any).roles?.some((r: string) => ["ADMIN", "SUPER_ADMIN", "WRITER"].includes(r)) && (
                    <Link
                      href="/writers-hub/dashboard"
                      onClick={() => setIsMobileMenuOpen(false)}
                      className="flex items-center justify-between p-3 rounded-xl hover:bg-white/5 light:hover:bg-surface-elevated transition-colors text-zinc-300 light:text-[#37332E] hover:text-white light:hover:text-foreground group"
                    >
                      <div className="flex items-center gap-3">
                        <PenTool className="w-4 h-4 text-zinc-400 light:text-muted group-hover:text-accent transition-colors" />
                        <span className="font-medium text-sm">Writer Dashboard</span>
                      </div>
                      <ChevronDown className="w-4 h-4 -rotate-90 opacity-30 group-hover:opacity-100 group-hover:text-accent transition-all" />
                    </Link>
                  )}

                  <Link
                    href={`/profile/${(session.user as any).id}`}
                    onClick={() => setIsMobileMenuOpen(false)}
                    className="flex items-center justify-between p-3 rounded-xl hover:bg-white/5 light:hover:bg-surface-elevated transition-colors text-zinc-300 light:text-[#37332E] hover:text-white light:hover:text-foreground group"
                  >
                    <div className="flex items-center gap-3">
                      <User className="w-4 h-4 text-zinc-400 light:text-muted group-hover:text-accent transition-colors" />
                      <span className="font-medium text-sm">View Profile</span>
                    </div>
                    <ChevronDown className="w-4 h-4 -rotate-90 opacity-30 group-hover:opacity-100 group-hover:text-accent transition-all" />
                  </Link>
                  
                  <div className="h-px bg-white/10 light:bg-border my-1 mx-2"></div>

                  <button
                    onClick={() => signOut()}
                    className="flex items-center justify-between p-3 rounded-xl hover:bg-red-500/10 transition-colors text-red-400 light:text-red-600 group w-full text-left"
                  >
                    <div className="flex items-center gap-3">
                      <LogOut className="w-4 h-4" />
                      <span className="font-medium text-sm">Sign Out</span>
                    </div>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div 
              className="mb-12"
              style={{
                transform: isMobileMenuOpen ? "translateY(0)" : "translateY(20px)",
                opacity: isMobileMenuOpen ? 1 : 0,
                transition: "all 0.5s cubic-bezier(0.22, 1, 0.36, 1) 0.1s"
              }}
            >
              <Link href="/login" onClick={() => setIsMobileMenuOpen(false)}>
                <Button variant="primary" className="w-full justify-center h-12 text-base font-bold bg-white text-black hover:bg-zinc-200 light:bg-accent light:text-accent-foreground light:hover:bg-accent-hover rounded-xl flex items-center gap-2">
                  <User className="w-4 h-4" />
                  Sign In / Register
                </Button>
              </Link>
            </div>
          )}

          {/* Navigation Links */}
          <nav className="flex flex-col gap-2">
            {navLinks.map((link, index) => (
              <Link
                key={link.label}
                href={link.href}
                className="group flex items-center justify-between py-4 border-b border-white/5 light:border-border last:border-0"
                onClick={() => setIsMobileMenuOpen(false)}
                style={{
                  transform: isMobileMenuOpen ? "translateY(0)" : "translateY(20px)",
                  opacity: isMobileMenuOpen ? 1 : 0,
                  transition: `all 0.5s cubic-bezier(0.22, 1, 0.36, 1) ${0.15 + index * 0.05}s`
                }}
              >
                <span className="text-xl md:text-2xl font-bold text-zinc-300 light:text-foreground group-hover:text-white light:group-hover:text-accent transition-colors font-display tracking-tight">
                  {link.label}
                </span>
                <ChevronDown className="w-5 h-5 -rotate-90 text-zinc-600 group-hover:text-accent transition-all transform group-hover:translate-x-2" />
              </Link>
            ))}
          </nav>
        </div>
      </div>
    </header>
  );
};
