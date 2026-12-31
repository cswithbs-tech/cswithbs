"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { Mail, X, Loader2, CheckCircle2 } from "lucide-react";
import { Button } from "./ui/Button";

const DISMISS_KEY_PREFIX = "cswithbs_nl_prompt_v1:";

export function NewsletterOptInPrompt() {
  const { data: session, status } = useSession();
  const [visible, setVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [doneMessage, setDoneMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const userEmail = session?.user?.email?.toLowerCase().trim() || "";

  useEffect(() => {
    // Zero network/CPU overhead for guests or dismissed users
    if (status !== "authenticated" || !userEmail) return;
    try {
      if (window.localStorage.getItem(`${DISMISS_KEY_PREFIX}${userEmail}`)) {
        return;
      }
    } catch {
      return;
    }

    let active = true;
    fetch("/api/newsletter/opt-in")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        if (data.decided) {
          try {
            window.localStorage.setItem(`${DISMISS_KEY_PREFIX}${userEmail}`, "decided");
          } catch {
            // ignore storage errors
          }
          return;
        }
        setVisible(true);
      })
      .catch(() => {
        // non-fatal
      });

    return () => {
      active = false;
    };
  }, [status, userEmail]);

  const markDismissed = (val: string) => {
    try {
      if (userEmail) {
        window.localStorage.setItem(`${DISMISS_KEY_PREFIX}${userEmail}`, val);
      }
    } catch {
      // ignore storage errors
    }
    setVisible(false);
  };

  const handleSubscribe = async () => {
    setSubmitting(true);
    setErrorMessage("");
    try {
      const res = await fetch("/api/newsletter/opt-in", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "subscribe" }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data.error || "Could not subscribe right now.");
      } else {
        setDoneMessage(data.message || "Subscribed to CSwithBS updates!");
        try {
          if (userEmail) {
            window.localStorage.setItem(`${DISMISS_KEY_PREFIX}${userEmail}`, "subscribed");
          }
        } catch {
          // ignore
        }
        setTimeout(() => setVisible(false), 1800);
      }
    } catch {
      setErrorMessage("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  if (!visible) return null;

  return (
    <div
      role="dialog"
      aria-label="Optional newsletter signup"
      className="fixed bottom-4 right-4 z-50 w-[calc(100vw-2rem)] max-w-sm rounded-2xl border border-white/15 light:border-border bg-zinc-950/95 light:bg-card p-5 shadow-2xl backdrop-blur-xl"
    >
      <button
        type="button"
        onClick={() => markDismissed("dismissed")}
        aria-label="Dismiss newsletter prompt"
        className="absolute right-3 top-3 rounded-lg p-1 text-zinc-400 hover:bg-white/10 hover:text-white light:hover:text-foreground"
      >
        <X size={16} />
      </button>

      {doneMessage ? (
        <div className="flex items-center gap-2.5 text-sm text-emerald-400 light:text-emerald-600 pr-5">
          <CheckCircle2 size={18} className="shrink-0" />
          <span>{doneMessage}</span>
        </div>
      ) : (
        <div className="space-y-3 pr-4">
          <div className="flex items-center gap-2 text-white light:text-foreground">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/15 text-accent">
              <Mail size={16} />
            </div>
            <h3 className="text-sm font-semibold">Get CSwithBS Updates</h3>
          </div>

          <p className="text-xs leading-relaxed text-zinc-400 light:text-muted">
            Optional: receive study notes, course launches, and seasonal greetings by email. You can unsubscribe in one click anytime.
          </p>

          {errorMessage && (
            <p className="text-xs text-red-400 light:text-red-600">{errorMessage}</p>
          )}

          <div className="flex items-center gap-2 pt-1">
            <Button
              size="sm"
              onClick={handleSubscribe}
              disabled={submitting}
              className="flex-1"
            >
              {submitting ? (
                <Loader2 size={14} className="animate-spin mr-1.5" />
              ) : null}
              Yes, subscribe me
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => markDismissed("dismissed")}
              disabled={submitting}
            >
              No thanks
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
