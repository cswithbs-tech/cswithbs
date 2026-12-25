"use client";

import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  X,
  Copy,
  Check,
  Smartphone,
  ShieldCheck,
  Upload,
  Loader2,
  ArrowRight,
  ArrowLeft,
  Lock,
} from "lucide-react";
import { useToast } from "@/app/context/ToastContext";

interface UpiQrModalProps {
  open: boolean;
  onClose: () => void;
  priceLabel: string;
  upiId: string;
  fallbackQrUrl: string;
  upiDeepLink: string | null;
  userEmail: string;
  referenceCode: string;
  utrNumber: string;
  setUtrNumber: (val: string) => void;
  note: string;
  setNote: (val: string) => void;
  screenshotFile: File | null;
  setScreenshotFile: (file: File | null) => void;
  submitting: boolean;
  onSubmit: (e: React.FormEvent) => Promise<void>;
}

export function UpiQrModal({
  open,
  onClose,
  priceLabel,
  upiId,
  fallbackQrUrl,
  upiDeepLink,
  userEmail,
  referenceCode,
  utrNumber,
  setUtrNumber,
  note,
  setNote,
  screenshotFile,
  setScreenshotFile,
  submitting,
  onSubmit,
}: UpiQrModalProps) {
  const { showToast } = useToast();
  const [step, setStep] = useState<"scan" | "verify">("scan");
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [copiedRef, setCopiedRef] = useState(false);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        setStep("scan");
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, submitting, onClose]);

  const handleClose = () => {
    if (submitting) return;
    setStep("scan");
    onClose();
  };

  if (!open) return null;

  const handleCopyUpi = async () => {
    if (!upiId) return;
    try {
      await navigator.clipboard.writeText(upiId);
      setCopiedUpi(true);
      showToast("UPI ID copied!", "success");
      setTimeout(() => setCopiedUpi(false), 2000);
    } catch {
      showToast("Could not copy UPI ID", "error");
    }
  };

  const handleCopyRef = async () => {
    if (!referenceCode) return;
    try {
      await navigator.clipboard.writeText(referenceCode);
      setCopiedRef(true);
      showToast("Reference ID copied!", "success");
      setTimeout(() => setCopiedRef(false), 2000);
    } catch {
      showToast("Could not copy Reference ID", "error");
    }
  };

  const cleanedUtr = utrNumber.replace(/\s+/g, "").toUpperCase();
  const utrLooksValid =
    /^[A-Z0-9]{10,22}$/.test(cleanedUtr) &&
    (cleanedUtr.match(/\d/g) || []).length >= 6;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-in fade-in duration-150"
      onClick={handleClose}
      role="dialog"
      aria-modal="true"
      aria-label="UPI QR Checkout"
    >
      <div
        className="relative w-full max-w-2xl rounded-2xl overflow-hidden border border-white/10 light:border-border bg-[#0d0d0d] light:bg-card shadow-2xl grid grid-cols-1 md:grid-cols-12"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Close button */}
        <button
          type="button"
          onClick={handleClose}
          disabled={submitting}
          aria-label="Close checkout"
          className="absolute top-3.5 right-3.5 z-10 w-8 h-8 rounded-full flex items-center justify-center text-zinc-400 hover:text-white light:hover:text-foreground hover:bg-white/10 light:hover:bg-surface-elevated transition-colors disabled:opacity-40 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>

        {/* LEFT: Summary Column (Razorpay-style clean sidebar) */}
        <div className="md:col-span-5 bg-[#121620] text-white p-6 flex flex-col justify-between gap-6">
          <div className="space-y-5">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-white/10 border border-white/15 flex items-center justify-center font-black text-sm tracking-tight">
                C
              </div>
              <div>
                <div className="text-sm font-bold leading-tight">CSwithBS</div>
                <div className="text-[11px] text-zinc-300">
                  Lifetime PRO Pass
                </div>
              </div>
            </div>

            <div className="rounded-xl bg-white/8 border border-white/10 p-4">
              <div className="text-[11px] uppercase tracking-wider text-zinc-300 mb-1">
                Amount Locked
              </div>
              <div className="text-3xl font-black tracking-tight">
                {priceLabel}
              </div>
              <div className="text-[11px] text-emerald-300 mt-1 font-medium">
                One-time · ₹0 gateway fee
              </div>
            </div>

            <div className="space-y-2 text-xs text-zinc-300">
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">Account</span>
                <span className="font-mono text-[11px] text-white truncate max-w-[155px]">
                  {userEmail}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">Ref ID</span>
                <button
                  type="button"
                  onClick={handleCopyRef}
                  className="inline-flex items-center gap-1.5 font-mono text-[11px] text-amber-300 hover:text-amber-200 font-semibold transition-colors cursor-pointer"
                  title="Copy Reference ID"
                >
                  <span>{referenceCode}</span>
                  {copiedRef ? (
                    <Check className="w-3 h-3 text-emerald-400" />
                  ) : (
                    <Copy className="w-3 h-3 opacity-80" />
                  )}
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-start gap-2 text-[11px] text-zinc-300/90 pt-4 border-t border-white/10">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>
              Amount-locked QR. Every UTR is verified on our server before PRO
              unlocks.
            </span>
          </div>
        </div>

        {/* RIGHT: Interactive QR / Proof Column */}
        <div className="md:col-span-7 p-6 bg-[#0d0d0d] light:bg-[#FFFDF9] flex flex-col justify-between min-h-[390px]">
          {/* Step Tabs */}
          <div className="flex items-center gap-2 pr-8 mb-5">
            <button
              type="button"
              onClick={() => setStep("scan")}
              className={`px-3 py-1 rounded-full text-[11px] font-bold transition-colors cursor-pointer ${
                step === "scan"
                  ? "bg-emerald-500/15 text-emerald-400 light:text-emerald-700 border border-emerald-500/30"
                  : "text-zinc-500 light:text-muted hover:text-white light:hover:text-foreground border border-transparent"
              }`}
            >
              1. Scan &amp; Pay
            </button>
            <button
              type="button"
              onClick={() => setStep("verify")}
              className={`px-3 py-1 rounded-full text-[11px] font-bold transition-colors cursor-pointer ${
                step === "verify"
                  ? "bg-accent/15 text-accent border border-accent/30"
                  : "text-zinc-500 light:text-muted hover:text-white light:hover:text-foreground border border-transparent"
              }`}
            >
              2. Enter UTR
            </button>
          </div>

          {step === "scan" ? (
            <div className="flex flex-col items-center text-center flex-1 justify-between gap-4">
              <div className="space-y-3 w-full flex flex-col items-center">
                <div className="rounded-2xl bg-white p-3 border border-zinc-200 shadow-sm">
                  {upiDeepLink ? (
                    <QRCodeSVG
                      value={upiDeepLink}
                      size={168}
                      level="M"
                      includeMargin={false}
                      bgColor="#FFFFFF"
                      fgColor="#111827"
                    />
                  ) : fallbackQrUrl ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={fallbackQrUrl}
                      alt="UPI QR Code"
                      className="w-[168px] h-[168px] object-contain rounded-lg"
                    />
                  ) : (
                    <div className="w-[168px] h-[168px] flex items-center justify-center text-xs text-zinc-500 p-4 border border-dashed border-zinc-300 rounded-lg">
                      UPI ID not configured yet
                    </div>
                  )}
                </div>

                <p className="text-xs text-zinc-400 light:text-muted max-w-xs">
                  Scan using GPay, PhonePe, Paytm, or BHIM to pay{" "}
                  <strong className="text-white light:text-foreground">
                    {priceLabel}
                  </strong>
                  .
                </p>

                {upiId && (
                  <div className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-white/10 light:border-border bg-white/[0.04] light:bg-surface-elevated">
                    <span className="font-mono text-xs text-white light:text-foreground truncate">
                      {upiId}
                    </span>
                    <button
                      type="button"
                      onClick={handleCopyUpi}
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-accent hover:opacity-80 shrink-0 cursor-pointer"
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
                )}

                {upiDeepLink && (
                  <a
                    href={upiDeepLink}
                    className="sm:hidden w-full py-2.5 px-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400 light:text-emerald-700 text-xs font-bold flex items-center justify-center gap-1.5"
                  >
                    <Smartphone className="w-3.5 h-3.5" />
                    Open UPI App ({priceLabel})
                  </a>
                )}
              </div>

              <button
                type="button"
                onClick={() => setStep("verify")}
                className="w-full py-3 px-5 rounded-xl bg-accent text-black light:text-accent-foreground font-bold text-sm hover:opacity-90 active:scale-[0.99] transition-all flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>I&apos;ve Paid — Enter UTR</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <form
              onSubmit={async (e) => {
                await onSubmit(e);
              }}
              className="flex flex-col flex-1 justify-between gap-4"
            >
              <div className="space-y-3.5">
                <div>
                  <label className="block text-xs font-semibold text-zinc-300 light:text-foreground mb-1.5">
                    UTR / Transaction ID *
                  </label>
                  <input
                    type="text"
                    required
                    disabled={submitting}
                    value={utrNumber}
                    onChange={(e) => setUtrNumber(e.target.value)}
                    placeholder="e.g. 432198765432"
                    className="w-full rounded-xl border border-white/10 light:border-border bg-black/50 light:bg-background px-4 py-2.5 text-sm text-white light:text-foreground placeholder:text-zinc-500 light:placeholder:text-muted font-mono focus:outline-none focus:border-accent disabled:opacity-50"
                  />
                  <p
                    className={`text-[11px] mt-1 ${
                      cleanedUtr.length === 0
                        ? "text-zinc-500 light:text-muted"
                        : utrLooksValid
                          ? "text-emerald-400 light:text-emerald-700"
                          : "text-amber-400 light:text-amber-700"
                    }`}
                  >
                    {cleanedUtr.length === 0
                      ? "10–22 letter/digit UPI reference ID from your payment app."
                      : utrLooksValid
                        ? "Format looks good."
                        : "Enter 10–22 alphanumeric characters (at least 6 digits)."}
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-300 light:text-foreground mb-1.5">
                    Screenshot (Optional)
                  </label>
                  <label
                    className={`flex items-center justify-center gap-2 rounded-xl border border-dashed border-white/15 light:border-border bg-black/30 light:bg-background px-4 py-2.5 text-xs text-zinc-300 light:text-muted transition-colors ${
                      submitting
                        ? "opacity-50 cursor-not-allowed"
                        : "cursor-pointer hover:border-accent"
                    }`}
                  >
                    <Upload className="w-3.5 h-3.5 text-accent shrink-0" />
                    <span className="truncate">
                      {screenshotFile
                        ? screenshotFile.name
                        : "Upload payment screenshot (max 4MB)"}
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      disabled={submitting}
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
                    disabled={submitting}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Payer name / remarks"
                    className="w-full rounded-xl border border-white/10 light:border-border bg-black/50 light:bg-background px-4 py-2.5 text-sm text-white light:text-foreground placeholder:text-zinc-500 light:placeholder:text-muted focus:outline-none focus:border-accent disabled:opacity-50"
                  />
                </div>
              </div>

              <div className="space-y-2 pt-2">
                <button
                  type="submit"
                  disabled={submitting || !utrLooksValid}
                  className="w-full py-3 rounded-xl bg-accent text-black light:text-accent-foreground font-bold text-sm hover:opacity-90 disabled:opacity-50 transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Submitting Proof...</span>
                    </>
                  ) : (
                    <>
                      <Lock className="w-4 h-4" />
                      <span>Submit Proof for Verification</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setStep("scan")}
                  disabled={submitting}
                  className="w-full py-2 text-xs font-semibold text-zinc-400 light:text-muted hover:text-white light:hover:text-foreground flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Back to QR Code
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
