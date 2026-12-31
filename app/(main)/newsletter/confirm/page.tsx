"use client";

import { useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Container } from "@/app/components/ui/Container";
import { Button } from "@/app/components/ui/Button";
import { CheckCircle2, AlertCircle, Loader2, MailCheck, ArrowLeft } from "lucide-react";

function ConfirmContent() {
  const searchParams = useSearchParams();
  const token = searchParams.get("token")?.trim() || "";
  const [status, setStatus] = useState<"idle" | "loading" | "success" | "error">("idle");
  const [message, setMessage] = useState("");

  const handleConfirm = async () => {
    if (!token) return;
    setStatus("loading");
    setMessage("");
    try {
      const res = await fetch("/api/subscribe/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = await res.json();
      if (res.ok) {
        setStatus("success");
        setMessage(data.message || "Your subscription is confirmed!");
      } else {
        setStatus("error");
        setMessage(data.error || "Confirmation failed. The link may be expired.");
      }
    } catch {
      setStatus("error");
      setMessage("A network error occurred. Please try again.");
    }
  };

  return (
    <div className="min-h-[70vh] flex items-center justify-center py-20 px-4">
      <Container className="max-w-md w-full">
        <div className="bg-zinc-900/60 light:bg-card border border-white/10 light:border-border rounded-2xl p-8 backdrop-blur-xl shadow-2xl light:shadow-lg text-center relative overflow-hidden">
          <div className="absolute top-0 left-1/2 -translate-x-1/2 w-48 h-1 bg-gradient-to-r from-transparent via-cyan-500 to-transparent" />

          {status === "success" ? (
            <div className="space-y-6">
              <div className="w-16 h-16 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 light:text-emerald-600 flex items-center justify-center mx-auto">
                <CheckCircle2 size={32} />
              </div>
              <div className="space-y-2">
                <h1 className="text-2xl font-serif font-bold text-white light:text-foreground">
                  Subscription Confirmed
                </h1>
                <p className="text-sm text-zinc-400 light:text-muted leading-relaxed">
                  {message}
                </p>
              </div>
              <Link href="/courses">
                <Button className="w-full">Explore Courses</Button>
              </Link>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="w-16 h-16 rounded-full bg-cyan-500/10 border border-cyan-500/20 text-cyan-400 light:text-cyan-600 flex items-center justify-center mx-auto">
                <MailCheck size={30} />
              </div>
              <div className="space-y-2">
                <h1 className="text-2xl font-serif font-bold text-white light:text-foreground">
                  Confirm Newsletter Subscription
                </h1>
                <p className="text-sm text-zinc-400 light:text-muted leading-relaxed">
                  {token
                    ? "Click the button below to confirm your email address and start receiving CSwithBS newsletters."
                    : "No confirmation token was found in this link. Please open the complete link from your inbox or subscribe again."}
                </p>
              </div>

              {status === "error" && (
                <div className="flex items-center gap-2 p-3 bg-red-500/10 border border-red-500/20 rounded-lg text-xs text-red-400 light:text-red-600 text-left">
                  <AlertCircle size={16} className="shrink-0" />
                  <span>{message}</span>
                </div>
              )}

              {token ? (
                <Button
                  type="button"
                  onClick={handleConfirm}
                  disabled={status === "loading"}
                  className="w-full py-3 rounded-xl font-medium"
                >
                  {status === "loading" ? (
                    <span className="flex items-center justify-center gap-2">
                      <Loader2 size={16} className="animate-spin" /> Confirming...
                    </span>
                  ) : (
                    "Confirm My Subscription"
                  )}
                </Button>
              ) : (
                <Link href="/">
                  <Button variant="outline" className="w-full">
                    <ArrowLeft size={16} className="mr-2" /> Return to Homepage
                  </Button>
                </Link>
              )}
            </div>
          )}
        </div>
      </Container>
    </div>
  );
}

export default function NewsletterConfirmPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-[70vh] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-cyan-500 animate-spin" />
        </div>
      }
    >
      <ConfirmContent />
    </Suspense>
  );
}
