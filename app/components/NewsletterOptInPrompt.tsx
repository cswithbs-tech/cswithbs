"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { Mail, X, Loader2, CheckCircle2 } from "lucide-react";
import { Button } from "./ui/Button";

type PromptKind =
  | "none"
  | "legacy_member_previous"
  | "legacy_member_new"
  | "oauth_welcome_card";

type PromptPayload = {
  authenticated: boolean;
  decided: boolean;
  promptKind: PromptKind;
  requiresConfirmationLink: boolean;
};

// Never store email addresses in localStorage keys; use opaque user ID only.
const LEGACY_DISMISS_PREFIX = "cswithbs_nl_prompt_v1:";
const DISMISS_UID_PREFIX = "cswithbs_nl_prompt_uid:";

function shouldSkipPath(pathname: string | null): boolean {
  if (!pathname) return false;
  return (
    pathname.startsWith("/login") ||
    pathname.startsWith("/signup") ||
    pathname.startsWith("/admin") ||
    pathname.startsWith("/writers-hub") ||
    pathname.startsWith("/payment") ||
    pathname.startsWith("/pricing") ||
    pathname.startsWith("/unsubscribe") ||
    pathname.startsWith("/newsletter/confirm") ||
    pathname.startsWith("/newsletter/preferences") ||
    pathname.startsWith("/profile")
  );
}

export function NewsletterOptInPrompt() {
  const { data: session, status } = useSession();
  const pathname = usePathname();
  const [promptData, setPromptData] = useState<PromptPayload | null>(null);
  const [posterState, setPosterState] = useState<"checking" | "open" | "closed">("checking");
  const [submitting, setSubmitting] = useState(false);
  const [doneMessage, setDoneMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const dialogRef = useRef<HTMLDivElement>(null);
  const presentedSentRef = useRef<string>("");
  const fetchedForUserRef = useRef<string>("");

  const userId = (session?.user as { id?: string } | undefined)?.id || "";
  const userEmail = session?.user?.email?.toLowerCase().trim() || "";
  const skipPage = shouldSkipPath(pathname);

  // Coordinate with WelcomeModal (waits until poster check & 1500ms delayed fetch resolve)
  useEffect(() => {
    if (typeof window === "undefined") return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      const initial = (window as unknown as { __cswithbsPosterState?: string }).__cswithbsPosterState;
      if (initial === "open" || initial === "closed" || initial === "checking") {
        setPosterState(initial);
      }
    });
    const onState = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail === "open" || detail === "closed" || detail === "checking") {
        setPosterState(detail);
      }
    };
    window.addEventListener("cswithbs:poster-state", onState);
    return () => {
      active = false;
      window.removeEventListener("cswithbs:poster-state", onState);
    };
  }, []);

  // Fetch prompt status once per signed-in user session
  useEffect(() => {
    if (status !== "authenticated" || !userId) {
      fetchedForUserRef.current = "";
      presentedSentRef.current = "";
      let active = true;
      queueMicrotask(() => {
        if (!active) return;
        setPromptData(null);
        setDoneMessage("");
        setErrorMessage("");
      });
      return () => {
        active = false;
      };
    }

    if (skipPage) return;
    if (fetchedForUserRef.current === userId) return;

    // Respect prior dismissals without storing new email addresses in localStorage
    try {
      if (window.localStorage.getItem(`${DISMISS_UID_PREFIX}${userId}`)) {
        return;
      }
      if (userEmail && window.localStorage.getItem(`${LEGACY_DISMISS_PREFIX}${userEmail}`)) {
        return;
      }
    } catch {
      // continue to server-side authority
    }

    fetchedForUserRef.current = userId;
    let active = true;

    fetch("/api/newsletter/opt-in")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: PromptPayload | null) => {
        if (!active || !data) return;
        if (data.decided || data.promptKind === "none") {
          try {
            window.localStorage.setItem(`${DISMISS_UID_PREFIX}${userId}`, "decided");
          } catch {
            // ignore
          }
          setPromptData(null);
          return;
        }
        setPromptData(data);
      })
      .catch(() => {
        // non-fatal
      });

    return () => {
      active = false;
    };
  }, [status, userId, userEmail, skipPage]);

  const visible = Boolean(
    status === "authenticated" &&
      userId &&
      promptData &&
      !promptData.decided &&
      promptData.promptKind !== "none" &&
      !skipPage &&
      posterState === "closed",
  );

  // Persist presentation AFTER the popup actually appears
  useEffect(() => {
    if (!visible || !userId || presentedSentRef.current === userId) return;
    presentedSentRef.current = userId;
    fetch("/api/newsletter/opt-in", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "mark_presented" }),
    }).catch(() => {});
  }, [visible, userId]);

  const handleDismiss = useCallback(
    async (action: "dismiss" | "no_thanks") => {
      setPromptData(null);
      if (userId) {
        try {
          window.localStorage.setItem(`${DISMISS_UID_PREFIX}${userId}`, "dismissed");
        } catch {
          // ignore
        }
      }
      try {
        await fetch("/api/newsletter/opt-in", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        });
      } catch {
        // non-fatal
      }
    },
    [userId],
  );

  // Focus dialog & support Escape key dismissal
  useEffect(() => {
    if (!visible) return;
    dialogRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        void handleDismiss("dismiss");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, submitting, handleDismiss]);

  const handlePrimaryAction = async () => {
    if (!promptData) return;
    setSubmitting(true);
    setErrorMessage("");
    try {
      const action = promptData.requiresConfirmationLink
        ? "send_confirmation"
        : "subscribe";
      const res = await fetch("/api/newsletter/opt-in", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data.error || "Could not update your preference right now.");
      } else {
        setDoneMessage(
          data.message ||
            (promptData.requiresConfirmationLink
              ? "Confirmation link sent! Check your inbox to finish subscribing."
              : "Subscribed to CSwithBS updates!"),
        );
        if (userId) {
          try {
            window.localStorage.setItem(`${DISMISS_UID_PREFIX}${userId}`, "decided");
          } catch {
            // ignore
          }
        }
        setTimeout(() => {
          setPromptData(null);
        }, 2400);
      }
    } catch {
      setErrorMessage("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  if (!visible || !promptData) return null;

  const isPreviousSubscriber = promptData.promptKind === "legacy_member_previous";
  const isOAuthWelcome = promptData.promptKind === "oauth_welcome_card";

  const title = isPreviousSubscriber
    ? "Still want to hear from CSwithBS?"
    : "Get CSwithBS updates?";
  const description = isPreviousSubscriber
    ? "Confirm your choice to receive study notes, new courses, research updates and occasional greetings. You can change your preferences anytime."
    : promptData.requiresConfirmationLink
      ? "We’ll send a one-click confirmation link to your email address so you can receive study notes, new courses, research updates and occasional greetings."
      : "Optional: receive study notes, new courses, research updates and occasional greetings by email. You can change your preferences anytime.";

  const primaryLabel = promptData.requiresConfirmationLink
    ? "Send confirmation link"
    : isPreviousSubscriber
      ? "Yes, keep me subscribed"
      : "Subscribe";

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="false"
      aria-labelledby="nl-optin-title"
      className="fixed bottom-4 right-4 z-50 w-[calc(100vw-2rem)] max-w-sm rounded-2xl border border-white/15 light:border-border bg-zinc-950/95 light:bg-card p-5 shadow-2xl backdrop-blur-xl focus:outline-none focus:ring-2 focus:ring-accent/50"
    >
      <button
        type="button"
        onClick={() => handleDismiss("dismiss")}
        aria-label="Close newsletter prompt"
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
            <div>
              {isOAuthWelcome && (
                <p className="text-[10px] font-semibold uppercase tracking-wider text-accent">
                  Welcome to CSwithBS
                </p>
              )}
              <h3 id="nl-optin-title" className="text-sm font-semibold">
                {title}
              </h3>
            </div>
          </div>

          <p className="text-xs leading-relaxed text-zinc-400 light:text-muted">
            {description}
          </p>

          {errorMessage && (
            <p className="text-xs text-red-400 light:text-red-600">{errorMessage}</p>
          )}

          <div className="flex items-center gap-2 pt-1">
            <Button
              size="sm"
              onClick={handlePrimaryAction}
              disabled={submitting}
              className="flex-1"
            >
              {submitting ? (
                <Loader2 size={14} className="animate-spin mr-1.5" />
              ) : null}
              {primaryLabel}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => handleDismiss("no_thanks")}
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
