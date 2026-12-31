"use client";

import { useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Container } from "@/app/components/ui/Container";
import { Button } from "@/app/components/ui/Button";
import { CheckCircle2, AlertCircle, Loader2, MailX, ArrowLeft, SlidersHorizontal } from "lucide-react";

function UnsubscribeContent() {
  const searchParams = useSearchParams();
  const token = searchParams.get("token")?.trim() || "";
  const initialEmail = searchParams.get("email")?.trim() || "";

  const [email, setEmail] = useState(token ? "" : initialEmail);
  const [status, setStatus] = useState<"idle" | "loading" | "success" | "error">("idle");
  const [message, setMessage] = useState("");

  const handleTokenUnsubscribe = async () => {
    setStatus("loading");
    setMessage("");
    try {
      const res = await fetch("/api/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = await res.json();
      if (res.ok) {
        setStatus("success");
        setMessage(data.message || "You have been unsubscribed.");
      } else {
        setStatus("error");
        setMessage(data.error || "Failed to unsubscribe. Please try again.");
      }
    } catch {
      setStatus("error");
      setMessage("A network error occurred. Please try again.");
    }
  };

  const handleEmailUnsubscribe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) return;

    setStatus("loading");
    setMessage("");
    try {
      const res = await fetch("/api/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (res.ok) {
        setStatus("success");
        setMessage(data.message || "If that email was subscribed, it has been unsubscribed.");
      } else {
        setStatus("error");
        setMessage(data.error || data.message || "Failed to unsubscribe. Please try again.");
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
          <div className="absolute top-0 left-1/2 -translate-x-1/2 w-48 h-1 bg-gradient-to-r from-transparent via-amber-500 to-transparent" />

          {status === "success" ? (
            <div className="space-y-6 animate-fade-in">
              <div className="w-16 h-16 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 light:text-emerald-600 flex items-center justify-center mx-auto">
                <CheckCircle2 size={32} />
              </div>
              <div className="space-y-2">
                <h1 className="text-2xl font-serif font-bold text-white light:text-foreground">Unsubscribed</h1>
                <p className="text-sm text-zinc-400 light:text-muted leading-relaxed">
                  {message || "You have been removed from CSwithBS newsletter updates."}
                </p>
              </div>
              <div className="pt-4 flex flex-col gap-3">
                <Link href="/">
                  <Button variant="outline" className="w-full">
                    <ArrowLeft size={16} className="mr-2" /> Return to Homepage
                  </Button>
                </Link>
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="w-16 h-16 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-400 light:text-amber-600 flex items-center justify-center mx-auto">
                <MailX size={30} />
              </div>

              <div className="space-y-2">
                <h1 className="text-2xl font-serif font-bold text-white light:text-foreground">
                  Unsubscribe from Newsletter
                </h1>
                <p className="text-sm text-zinc-400 light:text-muted leading-relaxed">
                  {token
                    ? "Click below to confirm global unsubscription from CSwithBS newsletter broadcasts. Opening this page alone does not change your status."
                    : "Enter your email address below to unsubscribe from CSwithBS newsletter updates."}
                </p>
              </div>

              {status === "error" && (
                <div className="flex items-center gap-2 p-3 bg-red-500/10 border border-red-500/20 rounded-lg text-xs text-red-400 light:text-red-600 text-left">
                  <AlertCircle size={16} className="shrink-0" />
                  <span>{message}</span>
                </div>
              )}

              {token ? (
                <div className="space-y-3">
                  <Button
                    type="button"
                    onClick={handleTokenUnsubscribe}
                    disabled={status === "loading"}
                    className="w-full bg-red-600 hover:bg-red-500 text-white font-medium py-3 rounded-xl transition-all"
                  >
                    {status === "loading" ? (
                      <span className="flex items-center justify-center gap-2">
                        <Loader2 size={16} className="animate-spin" /> Unsubscribing...
                      </span>
                    ) : (
                      "Confirm Unsubscribe"
                    )}
                  </Button>
                  <Link
                    href={`/newsletter/preferences?token=${encodeURIComponent(token)}`}
                    className="inline-flex items-center justify-center gap-2 w-full text-xs text-zinc-300 light:text-muted hover:text-amber-400 transition-colors py-2"
                  >
                    <SlidersHorizontal size={14} /> Manage topic preferences instead
                  </Link>
                </div>
              ) : (
                <form onSubmit={handleEmailUnsubscribe} className="space-y-4 text-left">
                  <div>
                    <label htmlFor="email" className="block text-xs font-mono text-zinc-400 light:text-muted uppercase tracking-wider mb-2">
                      Email Address
                    </label>
                    <input
                      id="email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="your@email.com"
                      className="w-full bg-black/50 light:bg-background border border-white/10 light:border-border rounded-xl px-4 py-3 text-sm text-white light:text-foreground focus:outline-none focus:border-amber-500 transition-colors"
                    />
                  </div>

                  <Button
                    type="submit"
                    disabled={status === "loading" || !email}
                    className="w-full bg-red-600 hover:bg-red-500 text-white font-medium py-3 rounded-xl transition-all"
                  >
                    {status === "loading" ? (
                      <span className="flex items-center justify-center gap-2">
                        <Loader2 size={16} className="animate-spin" /> Unsubscribing...
                      </span>
                    ) : (
                      "Confirm Unsubscribe"
                    )}
                  </Button>
                </form>
              )}

              <p className="text-xs text-zinc-500 light:text-muted">
                Changed your mind?{" "}
                <Link href="/" className="text-amber-400 light:text-amber-600 hover:underline">
                  Return to CSwithBS
                </Link>
              </p>
            </div>
          )}
        </div>
      </Container>
    </div>
  );
}

export default function UnsubscribePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-[70vh] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-amber-500 animate-spin" />
        </div>
      }
    >
      <UnsubscribeContent />
    </Suspense>
  );
}
