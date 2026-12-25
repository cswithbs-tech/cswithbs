"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  Check,
  Sparkles,
  Lock,
  Copy,
  MessageCircle,
  ExternalLink,
  Upload,
  Clock,
  CheckCircle2,
  XCircle,
  Loader2,
  ShieldCheck,
  ArrowRight,
  LogIn,
  QrCode,
  CreditCard,
  Smartphone,
  Building2,
  Wallet,
  ChevronDown,
  Infinity as InfinityIcon,
  Zap,
  Headphones,
  Minus,
} from "lucide-react";
import {
  buildWhatsappPaymentUrl,
  getPaymentReferenceCode,
  hasActiveProAccess,
  parseProAmountForUpi,
  type ProPaymentConfig,
} from "@/lib/pro-settings";
import { useToast } from "@/app/context/ToastContext";
import { UpiQrModal } from "./UpiQrModal";

type PaymentMethodKey = "upi" | "whatsapp" | "razorpay";

interface UserPaymentRequest {
  _id: string;
  method: string;
  amountLabel: string;
  utrNumber: string;
  screenshotUrl: string;
  note: string;
  status: "pending" | "approved" | "rejected";
  adminNote: string;
  createdAt: string | null;
  reviewedAt: string | null;
}

interface SessionUser {
  id?: string;
  name?: string | null;
  email?: string | null;
  isPremium?: boolean;
  premiumExpiryDate?: string | null;
  roles?: string[];
}

interface RazorpayHandlerResponse {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill?: {
    name?: string;
    email?: string;
  };
  handler: (response: RazorpayHandlerResponse) => void;
  modal?: {
    ondismiss?: () => void;
  };
}

interface RazorpayInstance {
  open: () => void;
  on: (
    event: string,
    callback: (resp: { error?: { description?: string } }) => void,
  ) => void;
}

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => RazorpayInstance;
  }
}

function loadRazorpayCheckoutScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === "undefined") return resolve(false);
    if (window.Razorpay) return resolve(true);
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]',
    );
    if (existing) {
      existing.addEventListener("load", () => resolve(true));
      existing.addEventListener("error", () => resolve(false));
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

const FREE_FEATURES = [
  { label: "All free course lessons & tutorials", included: true },
  { label: "Technical blog posts & study guides", included: true },
  { label: "Personal account & reading access", included: true },
  { label: "Premium downloadable PDFs & revision packs", included: false },
  { label: "Future PRO exam solutions & problem sets", included: false },
];

const PRO_FEATURES = [
  "Permanent lifetime access — zero renewals",
  "All Premium PDFs, exam Q&As & revision packs",
  "Future PRO notes, guides & problem sets included",
  "Direct academic & payment support",
  "Instant access tied to your CSwithBS account",
];

const FAQS = [
  {
    q: "Is this really a one-time payment?",
    a: "Yes. You pay once and keep Lifetime PRO on your account permanently. There are no monthly subscriptions, auto-renewals, or expiry dates.",
  },
  {
    q: "What happens right after I pay?",
    a: "With Razorpay Checkout, your payment is verified automatically and PRO unlocks on your account within seconds. For manual UPI or WhatsApp submissions, we verify and activate your account as soon as we confirm the UTR.",
  },
  {
    q: "Which payment methods can I use?",
    a: "You can pay securely using any enabled option shown in checkout — including UPI (GPay, PhonePe, Paytm), Debit/Credit Cards, NetBanking, or Wallets.",
  },
  {
    q: "Can I get help if a payment fails or needs review?",
    a: "Of course. If your transaction is debited but PRO is not active immediately, reach out via our contact page or WhatsApp with your registered email and payment ID.",
  },
];

export function PricingClient({
  config,
  razorpayConfigured = false,
}: {
  config: ProPaymentConfig;
  razorpayConfigured?: boolean;
}) {
  const router = useRouter();
  const { data: session, status, update } = useSession();
  const { showToast } = useToast();
  const user = session?.user as SessionUser | undefined;
  const checkoutRef = useRef<HTMLDivElement | null>(null);

  const isLoggedIn = status === "authenticated" && Boolean(user);
  const [upgradedNow, setUpgradedNow] = useState(false);
  const isAlreadyPro =
    upgradedNow ||
    hasActiveProAccess({
      isPremium: user?.isPremium,
      roles: user?.roles,
      premiumExpiryDate: user?.premiumExpiryDate,
    });

  const whatsappUrl = buildWhatsappPaymentUrl(config, user?.email, user?.name);

  const canShowRazorpay =
    config.razorpayEnabled && (razorpayConfigured || Boolean(config.razorpayUrl));
  const isRazorpayOnly =
    canShowRazorpay &&
    !config.upiEnabled &&
    !(config.whatsappEnabled && whatsappUrl);
  const isUpiOnly =
    config.upiEnabled &&
    !canShowRazorpay &&
    !(config.whatsappEnabled && whatsappUrl);
  const showLowerCheckout = !isAlreadyPro && !isRazorpayOnly && !isUpiOnly;

  const availableMethods: Array<{
    key: PaymentMethodKey;
    label: string;
    badge: string;
    icon: React.ReactNode;
  }> = [];

  if (canShowRazorpay) {
    availableMethods.push({
      key: "razorpay",
      label: "Razorpay",
      badge: razorpayConfigured ? "Instant" : "Cards / UPI",
      icon: <CreditCard className="w-4 h-4" />,
    });
  }
  if (config.upiEnabled) {
    availableMethods.push({
      key: "upi",
      label: "UPI QR",
      badge: "₹0 Fee",
      icon: <QrCode className="w-4 h-4" />,
    });
  }
  if (config.whatsappEnabled && whatsappUrl) {
    availableMethods.push({
      key: "whatsapp",
      label: "WhatsApp",
      badge: "₹0 Fee",
      icon: <MessageCircle className="w-4 h-4" />,
    });
  }

  const [selectedMethod, setSelectedMethod] = useState<PaymentMethodKey>(
    availableMethods[0]?.key || "razorpay",
  );
  const activeMethod: PaymentMethodKey | null = availableMethods.some(
    (m) => m.key === selectedMethod,
  )
    ? selectedMethod
    : (availableMethods[0]?.key ?? null);

  const [copiedUpi, setCopiedUpi] = useState(false);
  const [utrNumber, setUtrNumber] = useState("");
  const [note, setNote] = useState("");
  const [screenshotFile, setScreenshotFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [launchingRazorpay, setLaunchingRazorpay] = useState(false);
  const [latestRequest, setLatestRequest] = useState<UserPaymentRequest | null>(
    null,
  );
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [upiModalOpen, setUpiModalOpen] = useState(false);

  const numericAmount = parseProAmountForUpi(config.priceLabel);
  const referenceCode = getPaymentReferenceCode(user?.id);
  const upiDeepLink =
    config.upiId && numericAmount
      ? `upi://pay?pa=${encodeURIComponent(config.upiId)}&pn=${encodeURIComponent("CSwithBS")}&am=${encodeURIComponent(numericAmount)}&cu=INR&tn=${encodeURIComponent(referenceCode)}`
      : null;

  useEffect(() => {
    if (!isLoggedIn || isAlreadyPro) return;
    let cancelled = false;

    const load = async () => {
      try {
        const res = await fetch("/api/payments/request");
        if (!res.ok || cancelled) return;
        const data = await res.json();
        const first = Array.isArray(data.requests) ? data.requests[0] : null;
        if (!cancelled) {
          setLatestRequest(first || null);
        }
      } catch {
        // Non-blocking
      } finally {
        if (!cancelled) {
          setLoadingStatus(false);
        }
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [isLoggedIn, isAlreadyPro]);

  const handleCopyUpi = async () => {
    if (!config.upiId) return;
    try {
      await navigator.clipboard.writeText(config.upiId);
      setCopiedUpi(true);
      showToast("UPI ID copied!", "success");
      setTimeout(() => setCopiedUpi(false), 2000);
    } catch {
      showToast("Could not copy UPI ID", "error");
    }
  };

  const scrollToCheckout = () => {
    checkoutRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const handleRazorpayCheckout = async () => {
    if (!isLoggedIn) {
      router.push("/login?callbackUrl=/pricing");
      return;
    }
    if (latestRequest?.status === "pending") {
      showToast("Your previous payment is currently under review. Please wait for verification.", "info");
      return;
    }

    setLaunchingRazorpay(true);
    try {
      const loaded = await loadRazorpayCheckoutScript();
      if (!loaded || !window.Razorpay) {
        throw new Error(
          "Could not load Razorpay Checkout. Please check your connection.",
        );
      }

      const orderRes = await fetch("/api/payments/razorpay/order", {
        method: "POST",
      });
      const orderData = await orderRes.json();
      if (!orderRes.ok) {
        throw new Error(orderData.error || "Could not start payment.");
      }

      // Omit `theme` so Razorpay renders its original/default blue checkout design.
      const rzp = new window.Razorpay({
        key: orderData.keyId,
        amount: orderData.amount,
        currency: orderData.currency || "INR",
        name: "CSwithBS",
        description: `Lifetime PRO Membership (${config.priceLabel})`,
        order_id: orderData.orderId,
        prefill: {
          name: user?.name || "",
          email: user?.email || "",
        },
        handler: async (response) => {
          try {
            const verifyRes = await fetch("/api/payments/razorpay/verify", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(response),
            });
            const verifyData = await verifyRes.json();
            if (!verifyRes.ok) {
              throw new Error(
                verifyData.error || "Payment verification failed.",
              );
            }
            setUpgradedNow(true);
            showToast(
              verifyData.message || "Welcome to CSwithBS Lifetime PRO!",
              "success",
            );
            await update();
            router.refresh();
          } catch (verifyErr) {
            showToast(
              verifyErr instanceof Error
                ? verifyErr.message
                : "Could not verify payment. Please contact support.",
              "error",
            );
          } finally {
            setLaunchingRazorpay(false);
          }
        },
        modal: {
          ondismiss: () => {
            setLaunchingRazorpay(false);
          },
        },
      });

      rzp.on("payment.failed", (resp) => {
        showToast(
          resp?.error?.description || "Payment failed or was cancelled.",
          "error",
        );
        setLaunchingRazorpay(false);
      });

      rzp.open();
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : "Failed to open checkout",
        "error",
      );
      setLaunchingRazorpay(false);
    }
  };

  const handlePrimaryProAction = () => {
    if (isAlreadyPro) {
      router.push("/courses");
      return;
    }
    if (!isLoggedIn) {
      router.push("/login?callbackUrl=/pricing");
      return;
    }
    if (latestRequest?.status === "pending") {
      showToast("Your previous payment is currently under review. Please wait for verification.", "info");
      return;
    }
    if (isRazorpayOnly) {
      if (razorpayConfigured) {
        handleRazorpayCheckout();
      } else if (config.razorpayUrl) {
        window.open(config.razorpayUrl, "_blank", "noopener,noreferrer");
      }
      return;
    }
    if (isUpiOnly) {
      setUpiModalOpen(true);
      return;
    }
    scrollToCheckout();
  };

  const handleSubmitProof = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedUtr = utrNumber.replace(/\s+/g, "").toUpperCase();
    if (!/^[A-Z0-9]{10,22}$/.test(cleanedUtr) || (cleanedUtr.match(/\d/g) || []).length < 6) {
      showToast("Please enter a valid 10–22 character UTR / Transaction ID.", "error");
      return;
    }

    setSubmitting(true);
    try {
      const fd = new FormData();
      fd.append("utrNumber", cleanedUtr);
      fd.append("note", note.trim());
      if (screenshotFile) {
        fd.append("screenshot", screenshotFile);
      }

      const res = await fetch("/api/payments/request", {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to submit payment proof");
      }

      setLatestRequest(data.request);
      setUtrNumber("");
      setNote("");
      setScreenshotFile(null);
      setUpiModalOpen(false);
      showToast(data.message || "Payment proof submitted!", "success");
    } catch (error) {
      showToast(
        error instanceof Error
          ? error.message
          : "Failed to submit payment proof",
        "error",
      );
    } finally {
      setSubmitting(false);
    }
  };

  // Coming Soon State when Admin disables payments
  if (!config.paymentsEnabled) {
    return (
      <div className="max-w-2xl mx-auto text-center py-20 px-6 rounded-3xl border border-white/10 light:border-border bg-white/[0.02] light:bg-card light:shadow-sm">
        <div className="w-16 h-16 rounded-2xl bg-amber-500/10 border border-amber-500/25 flex items-center justify-center mx-auto mb-6">
          <Lock className="w-8 h-8 text-amber-400 light:text-amber-600" />
        </div>
        <span className="inline-block px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-widest bg-amber-500/10 text-amber-400 light:text-amber-700 border border-amber-500/25 mb-4">
          Coming Soon
        </span>
        <h1 className="text-3xl md:text-4xl font-black text-white light:text-foreground font-display mb-4">
          CSwithBS PRO is Coming Soon
        </h1>
        <p className="text-sm md:text-base text-zinc-400 light:text-muted leading-relaxed max-w-md mx-auto mb-8">
          We are finalizing our lifetime student membership. Stay tuned — all
          current free lessons remain completely open while we prepare PRO.
        </p>
        <Link
          href="/courses"
          className="inline-flex items-center gap-2 px-7 py-3 rounded-full bg-accent text-black light:text-accent-foreground font-bold text-sm hover:opacity-90 transition-all"
        >
          Browse Courses <ArrowRight className="w-4 h-4" />
        </Link>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto space-y-14 sm:space-y-16">
      {/* 1. Editorial Hero */}
      <div className="relative text-center max-w-3xl mx-auto pt-2">
        <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full border border-accent/25 bg-accent/10 text-accent text-[11px] font-bold uppercase tracking-[0.14em] mb-5">
          <Sparkles className="w-3.5 h-3.5" />
          Lifetime Student Access
        </div>
        <h1 className="text-4xl sm:text-5xl md:text-[54px] font-black text-white light:text-foreground font-display tracking-tight leading-[1.08] mb-4">
          Simple pricing,{" "}
          <span className="text-accent">lifetime access.</span>
        </h1>
        <p className="text-base sm:text-lg text-zinc-400 light:text-muted leading-relaxed max-w-xl mx-auto">
          Start free with our open lessons. Upgrade once to unlock every
          premium PDF, exam solution, and future revision pack forever.
        </p>

        {/* Subtle Hero Reassurance Pills */}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs font-medium text-zinc-400 light:text-[#5B534A]">
          <span className="inline-flex items-center gap-1.5">
            <InfinityIcon className="w-3.5 h-3.5 text-accent" />
            No renewals or expiry
          </span>
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 light:text-emerald-700" />
            One-time payment
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Zap className="w-3.5 h-3.5 text-amber-400 light:text-amber-700" />
            Instant account linking
          </span>
        </div>
      </div>

      {/* Top Status Banner when lower checkout box is hidden */}
      {!showLowerCheckout && isAlreadyPro && (
        <div className="rounded-2xl border border-emerald-500/35 bg-emerald-500/10 light:bg-emerald-50 p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-400 light:text-emerald-700 shrink-0" />
            <div className="text-xs sm:text-sm text-zinc-200 light:text-[#2A2622]">
              <span className="font-bold text-white light:text-foreground">
                Lifetime PRO is Active.
              </span>{" "}
              All premium notes and downloadable PDFs are unlocked permanently.
            </div>
          </div>
          <Link
            href="/courses"
            className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-400 light:text-emerald-700 hover:underline shrink-0"
          >
            Explore Courses <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      )}

      {!showLowerCheckout && !loadingStatus && latestRequest?.status === "pending" && (
        <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 light:bg-[#FEF7E6] p-4 flex items-start gap-3">
          <Clock className="w-5 h-5 text-amber-400 light:text-amber-700 shrink-0 mt-0.5" />
          <div className="text-xs text-zinc-300 light:text-[#4A433B] leading-relaxed">
            <div className="font-bold text-white light:text-foreground mb-0.5">
              Payment Pending Verification
            </div>
            UTR <span className="font-mono font-bold">{latestRequest.utrNumber}</span>{" "}
            ({latestRequest.amountLabel}) is under review. You&apos;ll receive an in-app
            notification as soon as it&apos;s approved.
          </div>
        </div>
      )}

      {!showLowerCheckout && !loadingStatus && latestRequest?.status === "rejected" && (
        <div className="rounded-2xl border border-rose-500/35 bg-rose-500/10 light:bg-rose-50 p-4 flex items-start gap-3">
          <XCircle className="w-5 h-5 text-rose-400 light:text-rose-700 shrink-0 mt-0.5" />
          <div className="text-xs text-zinc-300 light:text-[#4A433B] leading-relaxed">
            <div className="font-bold text-white light:text-foreground mb-0.5">
              Previous Submission Needs Attention
            </div>
            UTR <span className="font-mono font-bold">{latestRequest.utrNumber}</span>{" "}
            could not be verified
            {latestRequest.adminNote ? `: ${latestRequest.adminNote}` : "."} You can try
            again below.
          </div>
        </div>
      )}

      {/* 2. Free vs. Lifetime PRO Plan Comparison */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5 lg:gap-6 items-stretch">
        {/* Free Tier */}
        <div className="rounded-3xl border border-white/10 light:border-border bg-white/[0.02] light:bg-card p-7 sm:p-8 flex flex-col justify-between transition-colors">
          <div>
            <div className="flex items-center justify-between gap-2 mb-5">
              <span className="text-sm font-bold text-white light:text-foreground">
                Free
              </span>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold border border-white/10 light:border-border text-zinc-400 light:text-muted">
                Open Access
              </span>
            </div>

            <div className="flex items-baseline gap-2 mb-2">
              <span className="text-4xl sm:text-5xl font-black text-white light:text-foreground font-display tracking-tight">
                ₹0
              </span>
              <span className="text-sm text-zinc-500 light:text-muted">
                forever
              </span>
            </div>
            <p className="text-sm text-zinc-400 light:text-muted mb-7">
              Everything you need to read and learn at your own pace.
            </p>

            <div className="h-px bg-white/10 light:bg-border mb-6" />

            <div className="text-[11px] font-bold uppercase tracking-widest text-zinc-500 light:text-muted mb-4">
              What&apos;s included
            </div>
            <ul className="space-y-3.5 mb-8">
              {FREE_FEATURES.map((item) => (
                <li
                  key={item.label}
                  className={`flex items-start gap-3 text-sm ${
                    item.included
                      ? "text-zinc-200 light:text-[#2A2622]"
                      : "text-zinc-500 light:text-[#9A9186]"
                  }`}
                >
                  {item.included ? (
                    <span className="w-5 h-5 rounded-full bg-white/8 light:bg-surface-elevated border border-white/10 light:border-border text-zinc-300 light:text-foreground flex items-center justify-center shrink-0 mt-0.5">
                      <Check className="w-3 h-3" />
                    </span>
                  ) : (
                    <span className="w-5 h-5 rounded-full bg-transparent border border-white/10 light:border-border/70 text-zinc-600 light:text-[#B3AA9E] flex items-center justify-center shrink-0 mt-0.5">
                      <Minus className="w-3 h-3" />
                    </span>
                  )}
                  <span className={item.included ? "" : "opacity-70"}>
                    {item.label}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <Link
            href="/courses"
            className="w-full py-3 px-5 rounded-xl border border-white/15 light:border-border bg-transparent hover:bg-white/[0.06] light:hover:bg-surface-elevated text-white light:text-foreground text-sm font-semibold text-center transition-all"
          >
            Continue for Free
          </Link>
        </div>

        {/* Lifetime PRO Tier (Highlighted) */}
        <div className="relative rounded-3xl border-2 border-accent/60 light:border-accent/55 bg-gradient-to-b from-[#17120e] via-[#100e0c] to-[#0c0c0c] light:from-[#FBF4EC] light:via-[#FFFDF9] light:to-[#FFFDF9] p-7 sm:p-8 flex flex-col justify-between shadow-2xl shadow-accent/10 light:shadow-lg light:shadow-accent/10">
          {/* Subtle top badge */}
          <div className="absolute -top-3.5 right-6 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-accent text-black light:text-accent-foreground text-[11px] font-black uppercase tracking-wider shadow-md">
            <Sparkles className="w-3 h-3" />
            Best Value
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-5">
              <span className="text-sm font-bold text-white light:text-foreground">
                Lifetime PRO
              </span>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-accent/15 text-accent border border-accent/30">
                One-time
              </span>
            </div>

            <div className="flex items-baseline gap-3 mb-2">
              <span className="text-4xl sm:text-5xl font-black text-white light:text-foreground font-display tracking-tight">
                {config.priceLabel}
              </span>
              {config.originalPriceLabel && (
                <span className="text-lg text-zinc-500 light:text-muted line-through">
                  {config.originalPriceLabel}
                </span>
              )}
              <span className="text-sm text-zinc-400 light:text-muted">
                once
              </span>
            </div>
            <p className="text-sm text-accent/95 font-medium mb-7">
              {config.billingNote}
            </p>

            <div className="h-px bg-white/10 light:bg-border mb-6" />

            <div className="text-[11px] font-bold uppercase tracking-widest text-accent mb-4">
              Everything in Free, plus
            </div>
            <ul className="space-y-3.5 mb-8">
              {PRO_FEATURES.map((benefit) => (
                <li
                  key={benefit}
                  className="flex items-start gap-3 text-sm text-zinc-100 light:text-[#1F1C18] font-medium"
                >
                  <span className="w-5 h-5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-400 light:text-emerald-700 flex items-center justify-center shrink-0 mt-0.5">
                    <Check className="w-3 h-3" />
                  </span>
                  <span>{benefit}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-2.5">
            <button
              type="button"
              onClick={handlePrimaryProAction}
              disabled={launchingRazorpay}
              className={`w-full py-3.5 px-6 rounded-xl font-bold text-sm hover:opacity-90 active:scale-[0.99] disabled:opacity-60 transition-all shadow-lg flex items-center justify-center gap-2 cursor-pointer ${
                isRazorpayOnly && !isAlreadyPro && isLoggedIn
                  ? "bg-[#2563EB] hover:bg-[#1D4ED8] text-white shadow-blue-600/20"
                  : "bg-accent text-black light:text-accent-foreground shadow-accent/20"
              }`}
            >
              {isAlreadyPro ? (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>PRO Active — Browse Courses</span>
                </>
              ) : launchingRazorpay ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Opening Razorpay...</span>
                </>
              ) : !isLoggedIn ? (
                <>
                  <LogIn className="w-4 h-4" />
                  <span>Sign In to Unlock PRO</span>
                </>
              ) : isRazorpayOnly ? (
                <>
                  <Lock className="w-4 h-4" />
                  <span>Pay {config.priceLabel} with Razorpay</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              ) : isUpiOnly ? (
                <>
                  <QrCode className="w-4 h-4" />
                  <span>Pay {config.priceLabel} via UPI QR</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              ) : (
                <>
                  <span>Get Lifetime PRO — {config.priceLabel}</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
            {isRazorpayOnly && !isAlreadyPro && (
              <p className="text-[11px] text-center text-zinc-500 light:text-muted">
                Secured by Razorpay · UPI, Cards, NetBanking &amp; Wallets
              </p>
            )}
            {isUpiOnly && !isAlreadyPro && (
              <p className="text-[11px] text-center text-zinc-500 light:text-muted">
                ₹0 gateway fee · Amount-locked UPI QR · Server-verified UTR
              </p>
            )}
          </div>
        </div>
      </div>

      {/* 3. Integrated Checkout Section (shown only for UPI QR, WhatsApp, or multi-method setups) */}
      {showLowerCheckout && (
      <div
        ref={checkoutRef}
        className="rounded-3xl border border-white/10 light:border-border bg-[#0b0b0b] light:bg-card overflow-hidden shadow-xl light:shadow-md"
      >
        {/* Checkout Header Strip */}
        <div className="px-6 sm:px-8 py-5 border-b border-white/10 light:border-border bg-white/[0.02] light:bg-surface-elevated/60 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-white light:text-foreground">
              {isAlreadyPro ? "Membership Status" : "Complete Checkout"}
            </h2>
            <p className="text-xs text-zinc-400 light:text-muted mt-0.5">
              {isAlreadyPro
                ? "Your Lifetime PRO access is active on this account"
                : "Fast, secure one-time upgrade linked directly to your account"}
            </p>
          </div>

          {!isAlreadyPro && (
            <div className="flex items-center gap-3">
              {isLoggedIn && user?.email ? (
                <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-lg border border-white/10 light:border-border bg-black/30 light:bg-card text-xs">
                  <span className="text-zinc-500 light:text-muted">Account</span>
                  <span className="font-mono font-semibold text-white light:text-foreground">
                    {user.email}
                  </span>
                </div>
              ) : null}
              <div className="px-3.5 py-1.5 rounded-xl border border-accent/25 bg-accent/10 text-right">
                <span className="text-[10px] font-bold uppercase tracking-wider text-accent block leading-none mb-0.5">
                  Total
                </span>
                <span className="text-base font-black text-white light:text-foreground leading-none">
                  {config.priceLabel}
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="p-6 sm:p-8">
          {isAlreadyPro ? (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-6 py-2">
              <div className="flex items-center gap-4 text-center sm:text-left flex-col sm:flex-row">
                <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 light:text-emerald-700 flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div>
                  <div className="text-base font-bold text-white light:text-foreground">
                    Lifetime PRO is Active
                  </div>
                  <p className="text-sm text-zinc-400 light:text-muted mt-0.5">
                    Thank you for supporting CSwithBS. All premium notes and
                    downloadable PDFs are unlocked permanently.
                  </p>
                </div>
              </div>
              <Link
                href="/courses"
                className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-accent text-black light:text-accent-foreground font-bold text-sm hover:opacity-90 transition-all shrink-0"
              >
                Explore Courses <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Mobile/Guest Account Banner */}
              {isLoggedIn && user?.email ? (
                <div className="sm:hidden flex items-center justify-between gap-2 px-4 py-2.5 rounded-xl border border-white/10 light:border-border bg-white/[0.03] light:bg-surface-elevated text-xs">
                  <span className="text-zinc-400 light:text-muted">Account:</span>
                  <span className="font-mono font-semibold text-white light:text-foreground truncate">
                    {user.email}
                  </span>
                </div>
              ) : (
                status !== "loading" && (
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 rounded-2xl border border-accent/25 bg-accent/10">
                    <div>
                      <div className="text-xs font-bold text-white light:text-foreground">
                        Sign in to link PRO to your account
                      </div>
                      <div className="text-[11px] text-zinc-400 light:text-muted">
                        Required before starting payment so access attaches immediately.
                      </div>
                    </div>
                    <Link
                      href="/login?callbackUrl=/pricing"
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-accent text-black light:text-accent-foreground text-xs font-bold shrink-0 hover:opacity-90 transition-all"
                    >
                      <LogIn className="w-3.5 h-3.5" />
                      Sign In
                    </Link>
                  </div>
                )
              )}

              {/* Payment Status Banners */}
              {loadingStatus && (
                <div className="rounded-xl border border-white/10 light:border-border bg-white/[0.02] light:bg-surface-elevated px-4 py-3 flex items-center gap-2.5 text-xs text-zinc-400 light:text-muted">
                  <Loader2 className="w-4 h-4 animate-spin text-accent" />
                  Checking your payment status...
                </div>
              )}

              {!loadingStatus && latestRequest?.status === "pending" && (
                <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 light:bg-[#FEF7E6] p-4 flex items-start gap-3">
                  <Clock className="w-5 h-5 text-amber-400 light:text-amber-700 shrink-0 mt-0.5" />
                  <div className="text-xs text-zinc-300 light:text-[#4A433B] leading-relaxed">
                    <div className="font-bold text-white light:text-foreground mb-0.5">
                      Payment Pending Verification
                    </div>
                    UTR{" "}
                    <span className="font-mono font-bold">
                      {latestRequest.utrNumber}
                    </span>{" "}
                    ({latestRequest.amountLabel}) is under review. You&apos;ll
                    receive an in-app notification as soon as it&apos;s approved.
                  </div>
                </div>
              )}

              {!loadingStatus && latestRequest?.status === "rejected" && (
                <div className="rounded-2xl border border-rose-500/35 bg-rose-500/10 light:bg-rose-50 p-4 flex items-start gap-3">
                  <XCircle className="w-5 h-5 text-rose-400 light:text-rose-700 shrink-0 mt-0.5" />
                  <div className="text-xs text-zinc-300 light:text-[#4A433B] leading-relaxed">
                    <div className="font-bold text-white light:text-foreground mb-0.5">
                      Previous Submission Needs Attention
                    </div>
                    UTR{" "}
                    <span className="font-mono font-bold">
                      {latestRequest.utrNumber}
                    </span>{" "}
                    could not be verified
                    {latestRequest.adminNote
                      ? `: ${latestRequest.adminNote}`
                      : "."}{" "}
                    Please resubmit or try another payment option below.
                  </div>
                </div>
              )}

              {/* Method Switcher (only shown if 2+ methods are enabled) */}
              {availableMethods.length > 1 && (
                <div
                  className={`grid gap-2 p-1.5 rounded-2xl border border-white/10 light:border-border bg-black/50 light:bg-surface-elevated ${
                    availableMethods.length === 2
                      ? "grid-cols-2"
                      : "grid-cols-3"
                  }`}
                >
                  {availableMethods.map((method) => {
                    const isActive = activeMethod === method.key;
                    return (
                      <button
                        key={method.key}
                        type="button"
                        onClick={() => setSelectedMethod(method.key)}
                        className={`flex flex-col sm:flex-row items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                          isActive
                            ? "bg-white/10 light:bg-card text-white light:text-foreground shadow-sm border border-white/15 light:border-border"
                            : "text-zinc-400 light:text-muted hover:text-white light:hover:text-foreground border border-transparent"
                        }`}
                      >
                        <span className={isActive ? "text-accent" : ""}>
                          {method.icon}
                        </span>
                        <span>{method.label}</span>
                        <span className="hidden md:inline-block text-[10px] font-medium px-1.5 py-0.5 rounded bg-white/5 light:bg-surface-elevated text-zinc-400 light:text-muted">
                          {method.badge}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {!activeMethod && (
                <div className="text-center py-8 text-sm text-zinc-400 light:text-muted">
                  No payment methods are currently enabled. Please check back soon.
                </div>
              )}

              {/* RAZORPAY PANEL — Official Blue Button & Native Default Popup */}
              {activeMethod === "razorpay" && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
                  <div className="lg:col-span-7 space-y-4">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-widest text-blue-400 light:text-blue-700">
                        <ShieldCheck className="w-4 h-4" />
                        Secured by Razorpay
                      </span>
                      {razorpayConfigured && (
                        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-400 light:text-emerald-700 border border-emerald-500/25">
                          Instant Activation
                        </span>
                      )}
                    </div>

                    <p className="text-sm text-zinc-300 light:text-[#37332E] leading-relaxed">
                      Pay{" "}
                      <strong className="text-white light:text-foreground">
                        {config.priceLabel}
                      </strong>{" "}
                      using UPI QR, Cards, NetBanking, or Wallets.{" "}
                      {razorpayConfigured
                        ? "Razorpay's secure checkout opens right here as a single popup and unlocks Lifetime PRO immediately after verification."
                        : "Enter your registered email during checkout so your account can be activated smoothly."}
                    </p>

                    <div className="flex flex-wrap items-center gap-2">
                      {[
                        {
                          label: "UPI",
                          icon: <Smartphone className="w-3.5 h-3.5" />,
                        },
                        {
                          label: "Cards",
                          icon: <CreditCard className="w-3.5 h-3.5" />,
                        },
                        {
                          label: "NetBanking",
                          icon: <Building2 className="w-3.5 h-3.5" />,
                        },
                        {
                          label: "Wallets",
                          icon: <Wallet className="w-3.5 h-3.5" />,
                        },
                      ].map((chip) => (
                        <span
                          key={chip.label}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/10 light:border-border bg-white/[0.03] light:bg-surface-elevated text-zinc-300 light:text-foreground text-xs font-medium"
                        >
                          <span className="text-blue-400 light:text-blue-600">
                            {chip.icon}
                          </span>
                          {chip.label}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="lg:col-span-5 flex flex-col gap-2.5">
                    {razorpayConfigured ? (
                      <button
                        type="button"
                        onClick={handleRazorpayCheckout}
                        disabled={launchingRazorpay || !isLoggedIn || latestRequest?.status === "pending"}
                        className="w-full py-3.5 px-6 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-bold text-sm active:scale-[0.99] disabled:opacity-50 transition-all shadow-lg shadow-blue-600/20 flex items-center justify-center gap-2.5 cursor-pointer"
                      >
                        {launchingRazorpay ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Opening Razorpay...</span>
                          </>
                        ) : (
                          <>
                            <Lock className="w-4 h-4" />
                            <span>Pay {config.priceLabel} with Razorpay</span>
                            <ArrowRight className="w-4 h-4" />
                          </>
                        )}
                      </button>
                    ) : isLoggedIn && latestRequest?.status !== "pending" ? (
                      <a
                        href={config.razorpayUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full py-3.5 px-6 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-bold text-sm active:scale-[0.99] transition-all shadow-lg shadow-blue-600/20 flex items-center justify-center gap-2.5"
                      >
                        <Lock className="w-4 h-4" />
                        <span>Pay {config.priceLabel} with Razorpay</span>
                        <ExternalLink className="w-3.5 h-3.5 opacity-80" />
                      </a>
                    ) : (
                      <Link
                        href={isLoggedIn ? "/pricing" : "/login?callbackUrl=/pricing"}
                        className={`w-full py-3.5 px-6 rounded-xl font-bold text-sm transition-all flex items-center justify-center gap-2.5 ${
                          isLoggedIn
                            ? "bg-zinc-800 text-zinc-400 pointer-events-none"
                            : "bg-accent text-black light:text-accent-foreground hover:opacity-90"
                        }`}
                      >
                        <LogIn className="w-4 h-4" />
                        <span>
                          {isLoggedIn
                            ? "Payment Under Review"
                            : "Sign In to Pay with Razorpay"}
                        </span>
                      </Link>
                    )}
                    <p className="text-[11px] text-center text-zinc-500 light:text-muted">
                      256-bit encrypted · Opens Razorpay&apos;s official checkout
                    </p>
                  </div>
                </div>
              )}

              {/* UPI QR + UTR PROOF PANEL */}
              {activeMethod === "upi" && latestRequest?.status !== "pending" && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                  {/* Framed QR Card */}
                  <div className="lg:col-span-5 rounded-2xl border border-white/10 light:border-border bg-black/40 light:bg-surface-elevated p-5 flex flex-col items-center text-center">
                    <span className="text-[10px] font-bold uppercase tracking-widest text-emerald-400 light:text-emerald-700 mb-3">
                      Step 1 · Scan &amp; Pay {config.priceLabel}
                    </span>

                    <div className="rounded-2xl bg-white p-2.5 border border-zinc-200 shadow-sm mb-3.5">
                      {config.upiQrUrl ? (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={config.upiQrUrl}
                          alt="UPI QR Code"
                          className="w-40 h-40 object-contain rounded-lg"
                        />
                      ) : (
                        <div className="w-40 h-40 rounded-lg border border-dashed border-zinc-300 flex items-center justify-center text-xs text-zinc-500 p-4">
                          QR code not uploaded yet
                        </div>
                      )}
                    </div>

                    <p className="text-xs text-zinc-400 light:text-muted mb-3">
                      Zero gateway fee via GPay, PhonePe, Paytm, or BHIM
                    </p>

                    {config.upiId ? (
                      <div className="w-full space-y-2">
                        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-white/10 light:border-border bg-white/5 light:bg-card">
                          <span className="font-mono text-xs text-white light:text-foreground truncate">
                            {config.upiId}
                          </span>
                          <button
                            type="button"
                            onClick={handleCopyUpi}
                            className="inline-flex items-center gap-1 text-[11px] font-bold text-accent hover:opacity-80 shrink-0 cursor-pointer"
                            title="Copy UPI ID"
                          >
                            {copiedUpi ? (
                              <>
                                <Check className="w-3.5 h-3.5" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                Copy
                              </>
                            )}
                          </button>
                        </div>

                        {upiDeepLink && (
                          <a
                            href={upiDeepLink}
                            className="sm:hidden w-full py-2.5 px-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400 light:text-emerald-700 text-xs font-bold flex items-center justify-center gap-1.5"
                          >
                            <Smartphone className="w-3.5 h-3.5" />
                            Open UPI App to Pay {config.priceLabel}
                          </a>
                        )}
                      </div>
                    ) : (
                      <p className="text-xs text-zinc-500 light:text-muted italic">
                        Add UPI ID in Admin → PRO Payments → Settings.
                      </p>
                    )}
                  </div>

                  {/* UTR Submission Form */}
                  <form
                    onSubmit={handleSubmitProof}
                    className="lg:col-span-7 space-y-4"
                  >
                    <div className="text-[10px] font-bold uppercase tracking-widest text-accent">
                      Step 2 · Submit Transaction Proof
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-zinc-300 light:text-foreground mb-1.5">
                        UTR / Transaction ID *
                      </label>
                      <input
                        type="text"
                        required
                        disabled={!isLoggedIn || submitting}
                        value={utrNumber}
                        onChange={(e) => setUtrNumber(e.target.value)}
                        placeholder="e.g. 432198765432"
                        className="w-full rounded-xl border border-white/10 light:border-border bg-black/50 light:bg-background px-4 py-2.5 text-sm text-white light:text-foreground placeholder:text-zinc-500 light:placeholder:text-muted font-mono focus:outline-none focus:border-accent disabled:opacity-50"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-zinc-300 light:text-foreground mb-1.5">
                          Screenshot (Optional)
                        </label>
                        <label
                          className={`flex items-center justify-center gap-2 rounded-xl border border-dashed border-white/15 light:border-border bg-black/30 light:bg-background px-4 py-2.5 text-xs text-zinc-300 light:text-muted transition-colors ${
                            !isLoggedIn || submitting
                              ? "opacity-50 cursor-not-allowed"
                              : "cursor-pointer hover:border-accent"
                          }`}
                        >
                          <Upload className="w-3.5 h-3.5 text-accent shrink-0" />
                          <span className="truncate">
                            {screenshotFile
                              ? screenshotFile.name
                              : "Upload (max 4MB)"}
                          </span>
                          <input
                            type="file"
                            accept="image/*"
                            disabled={!isLoggedIn || submitting}
                            onChange={(e) =>
                              setScreenshotFile(e.target.files?.[0] || null)
                            }
                            className="hidden"
                          />
                        </label>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-zinc-300 light:text-foreground mb-1.5">
                          Note (Optional)
                        </label>
                        <input
                          type="text"
                          disabled={!isLoggedIn || submitting}
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                          placeholder="Payer name / remarks"
                          className="w-full rounded-xl border border-white/10 light:border-border bg-black/50 light:bg-background px-4 py-2.5 text-sm text-white light:text-foreground placeholder:text-zinc-500 light:placeholder:text-muted focus:outline-none focus:border-accent disabled:opacity-50"
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={!isLoggedIn || submitting}
                      className="w-full py-3.5 rounded-xl bg-accent text-black light:text-accent-foreground font-bold text-sm hover:opacity-90 disabled:opacity-50 transition-all flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {submitting ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Submitting Proof...
                        </>
                      ) : (
                        <>Submit Payment Proof for Verification</>
                      )}
                    </button>
                  </form>
                </div>
              )}

              {/* WHATSAPP PANEL */}
              {activeMethod === "whatsapp" && whatsappUrl && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
                  <ol className="lg:col-span-7 space-y-3.5">
                    {[
                      {
                        step: "1",
                        title: "Open pre-filled WhatsApp chat",
                        desc: "Your name, plan, and registered email are included automatically.",
                      },
                      {
                        step: "2",
                        title: `Complete ${config.priceLabel} via any UPI app`,
                        desc: "Pay using the official QR code or UPI ID shared in our reply.",
                      },
                      {
                        step: "3",
                        title: "Share screenshot to activate PRO",
                        desc: "We manually verify and upgrade your account permanently.",
                      },
                    ].map((item) => (
                      <li key={item.step} className="flex items-start gap-3.5">
                        <span className="w-6 h-6 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 light:text-emerald-700 text-xs font-black flex items-center justify-center shrink-0 mt-0.5">
                          {item.step}
                        </span>
                        <div>
                          <div className="text-sm font-semibold text-white light:text-foreground">
                            {item.title}
                          </div>
                          <div className="text-xs text-zinc-400 light:text-muted mt-0.5">
                            {item.desc}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ol>

                  <div className="lg:col-span-5">
                    <a
                      href={whatsappUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full py-3.5 px-6 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm transition-all shadow-lg shadow-emerald-900/20 flex items-center justify-center gap-2.5"
                    >
                      <MessageCircle className="w-4 h-4" />
                      <span>Continue on WhatsApp</span>
                      <ExternalLink className="w-3.5 h-3.5 opacity-80" />
                    </a>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      )}

      {/* 4. Compact Trust Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {[
          {
            icon: <InfinityIcon className="w-4 h-4 text-accent" />,
            title: "Lifetime Ownership",
            desc: "Pay once and keep every future PRO revision pack automatically.",
          },
          {
            icon: (
              <ShieldCheck className="w-4 h-4 text-emerald-400 light:text-emerald-700" />
            ),
            title: "Server-Verified Safety",
            desc: "Amount is locked on our server and verified before unlocking.",
          },
          {
            icon: (
              <Headphones className="w-4 h-4 text-blue-400 light:text-blue-600" />
            ),
            title: "Direct Student Support",
            desc: "Questions about notes or payments? Reach us directly anytime.",
          },
        ].map((item) => (
          <div
            key={item.title}
            className="rounded-2xl border border-white/10 light:border-border bg-white/[0.02] light:bg-card p-5 flex items-start gap-3.5"
          >
            <div className="w-9 h-9 rounded-xl border border-white/10 light:border-border bg-white/[0.03] light:bg-surface-elevated flex items-center justify-center shrink-0">
              {item.icon}
            </div>
            <div>
              <div className="text-sm font-bold text-white light:text-foreground">
                {item.title}
              </div>
              <p className="text-xs text-zinc-400 light:text-muted mt-0.5 leading-relaxed">
                {item.desc}
              </p>
            </div>
          </div>
        ))}
      </div>

      {/* 5. Concise FAQ Accordion */}
      <div className="max-w-3xl mx-auto">
        <div className="text-center mb-7">
          <h2 className="text-2xl sm:text-3xl font-black text-white light:text-foreground font-display tracking-tight">
            Frequently asked questions
          </h2>
          <p className="text-sm text-zinc-400 light:text-muted mt-1.5">
            Quick answers before you upgrade.
          </p>
        </div>

        <div className="divide-y divide-white/10 light:divide-border rounded-3xl border border-white/10 light:border-border bg-white/[0.02] light:bg-card overflow-hidden">
          {FAQS.map((faq, idx) => {
            const isOpen = openFaq === idx;
            return (
              <div key={faq.q}>
                <button
                  type="button"
                  onClick={() => setOpenFaq(isOpen ? null : idx)}
                  className="w-full px-6 py-4.5 flex items-center justify-between gap-4 text-left hover:bg-white/[0.02] light:hover:bg-surface-elevated/60 transition-colors cursor-pointer"
                  aria-expanded={isOpen}
                >
                  <span className="text-sm font-semibold text-white light:text-foreground">
                    {faq.q}
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-zinc-400 light:text-muted shrink-0 transition-transform duration-200 ${
                      isOpen ? "rotate-180 text-accent" : ""
                    }`}
                  />
                </button>
                {isOpen && (
                  <div className="px-6 pb-5 text-sm text-zinc-400 light:text-muted leading-relaxed">
                    {faq.a}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Single-Popup UPI QR Checkout Modal */}
      {config.upiEnabled && !isAlreadyPro && (
        <UpiQrModal
          open={upiModalOpen}
          onClose={() => setUpiModalOpen(false)}
          priceLabel={config.priceLabel}
          upiId={config.upiId}
          fallbackQrUrl={config.upiQrUrl}
          upiDeepLink={upiDeepLink}
          userEmail={user?.email || ""}
          referenceCode={referenceCode}
          utrNumber={utrNumber}
          setUtrNumber={setUtrNumber}
          note={note}
          setNote={setNote}
          screenshotFile={screenshotFile}
          setScreenshotFile={setScreenshotFile}
          submitting={submitting}
          onSubmit={handleSubmitProof}
        />
      )}
    </div>
  );
}
