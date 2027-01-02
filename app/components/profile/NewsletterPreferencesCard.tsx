"use client";

import { useEffect, useState } from "react";
import { Mail, Loader2, CheckCircle2, AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "../ui/Button";
import { useToast } from "@/app/context/ToastContext";

type TopicDef = {
  key: string;
  label: string;
  description: string;
};

type MemberState = {
  authenticated: boolean;
  subscribed: boolean;
  status: string;
  exclusionReason: string | null;
  requiresConfirmationLink: boolean;
  isAdmin: boolean;
  emailVerified: boolean;
  topics: string[];
  availableTopics: TopicDef[];
};

const STATUS_BADGES: Record<string, { label: string; cls: string }> = {
  confirmed: {
    label: "Subscribed",
    cls: "bg-emerald-500/15 text-emerald-400 light:text-emerald-700 border-emerald-500/30",
  },
  pending: {
    label: "Pending confirmation",
    cls: "bg-cyan-500/15 text-cyan-400 light:text-cyan-700 border-cyan-500/30",
  },
  legacy_unverified: {
    label: "Confirmation needed",
    cls: "bg-amber-500/15 text-amber-400 light:text-amber-700 border-amber-500/30",
  },
  unsubscribed: {
    label: "Unsubscribed",
    cls: "bg-zinc-700/40 text-zinc-300 light:text-muted border-zinc-600/40 light:border-border",
  },
  bounced: {
    label: "Suppressed (bounced)",
    cls: "bg-red-500/15 text-red-400 light:text-red-700 border-red-500/30",
  },
  complained: {
    label: "Suppressed (complaint)",
    cls: "bg-red-500/15 text-red-400 light:text-red-700 border-red-500/30",
  },
  suppressed: {
    label: "Suppressed",
    cls: "bg-orange-500/15 text-orange-400 light:text-orange-700 border-orange-500/30",
  },
  none: {
    label: "Not subscribed",
    cls: "bg-zinc-800 light:bg-surface-elevated text-zinc-400 light:text-muted border-white/10 light:border-border",
  },
};

export function NewsletterPreferencesCard() {
  const { showToast } = useToast();
  const [state, setState] = useState<MemberState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [selectedTopics, setSelectedTopics] = useState<string[]>([]);

  const loadState = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/newsletter/opt-in");
      if (!res.ok) return;
      const data = (await res.json()) as MemberState;
      setState(data);
      setSelectedTopics(Array.isArray(data.topics) ? data.topics : []);
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      void loadState();
    });
    return () => {
      active = false;
    };
  }, []);

  const toggleTopic = (key: string) => {
    setSelectedTopics((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const runAction = async (
    payload: Record<string, unknown>,
    successFallback: string,
  ) => {
    setBusy(true);
    try {
      const res = await fetch("/api/newsletter/opt-in", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Could not update newsletter preferences.", "error");
      } else {
        showToast(data.message || successFallback, "success");
        await loadState();
      }
    } catch {
      showToast("Network error updating newsletter preferences.", "error");
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="pt-8 border-t border-white/5 light:border-border">
        <div className="flex items-center gap-2 text-sm text-zinc-400 light:text-muted">
          <Loader2 size={15} className="animate-spin" /> Loading newsletter preferences…
        </div>
      </div>
    );
  }

  if (!state || !state.authenticated) return null;

  const isHardSuppressed = ["bounced", "complained", "suppressed"].includes(state.status);
  const badge =
    state.subscribed && !state.exclusionReason
      ? STATUS_BADGES.confirmed
      : STATUS_BADGES[state.status] || STATUS_BADGES.none;

  return (
    <div className="pt-8 border-t border-white/5 light:border-border space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-bold text-white light:text-foreground flex items-center gap-2">
            <Mail size={18} className="text-accent" />
            Newsletter Preferences
          </h3>
          <p className="text-sm text-zinc-400 light:text-muted mt-1">
            {state.isAdmin
              ? "Personal subscription for your own verified address. Separate from admin test emails."
              : "Choose whether you receive study notes, course updates, research updates and occasional greetings."}
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${badge.cls}`}
        >
          {state.subscribed && !state.exclusionReason ? (
            <CheckCircle2 size={13} />
          ) : isHardSuppressed ? (
            <AlertTriangle size={13} />
          ) : null}
          {badge.label}
        </span>
      </div>

      {isHardSuppressed && (
        <div className="rounded-lg border border-red-500/25 bg-red-500/10 p-4 text-xs text-red-300 light:text-red-700 leading-relaxed">
          This email address is currently excluded due to a previous bounce, complaint, or administrative suppression and cannot be automatically reactivated.
        </div>
      )}

      {!isHardSuppressed && state.status === "pending" && (
        <div className="rounded-lg border border-cyan-500/25 bg-cyan-500/10 p-4 text-xs text-cyan-200 light:text-cyan-800 leading-relaxed">
          Your confirmation link is pending. Check your inbox and click the link to activate your subscription.
        </div>
      )}

      {!isHardSuppressed && state.status === "legacy_unverified" && (
        <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 p-4 text-xs text-amber-200 light:text-amber-800 leading-relaxed">
          Your previous subscription needs fresh confirmation before we send any newsletters.
        </div>
      )}

      {/* Topics */}
      {!isHardSuppressed && (state.subscribed || state.status === "pending") && (
        <div className="space-y-2.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400 light:text-muted">
            Topics
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {state.availableTopics.map((topic) => {
              const checked = selectedTopics.includes(topic.key);
              return (
                <label
                  key={topic.key}
                  className={`flex items-start gap-2.5 rounded-lg border p-3 cursor-pointer transition-colors ${
                    checked
                      ? "border-accent/40 bg-accent/10"
                      : "border-white/10 light:border-border bg-white/5 light:bg-background hover:bg-white/10 light:hover:bg-surface-elevated"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleTopic(topic.key)}
                    className="mt-0.5 rounded border-white/20 accent-accent"
                  />
                  <span>
                    <span className="block text-xs font-semibold text-white light:text-foreground">
                      {topic.label}
                    </span>
                    <span className="block text-[11px] text-zinc-400 light:text-muted mt-0.5">
                      {topic.description}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      )}

      {/* Actions */}
      {!isHardSuppressed && (
        <div className="flex flex-wrap items-center gap-3 pt-1">
          {state.subscribed ? (
            <>
              <Button
                variant="primary"
                size="sm"
                disabled={busy}
                onClick={() =>
                  runAction(
                    { action: "update_topics", topics: selectedTopics },
                    "Topic preferences saved.",
                  )
                }
              >
                {busy ? <Loader2 size={14} className="animate-spin mr-1.5" /> : null}
                Save Topic Preferences
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  runAction(
                    { action: "unsubscribe" },
                    "You have been unsubscribed.",
                  )
                }
              >
                Unsubscribe
              </Button>
            </>
          ) : state.status === "pending" ? (
            <>
              <Button
                variant="primary"
                size="sm"
                disabled={busy}
                onClick={() =>
                  runAction(
                    { action: "resend_confirmation", topics: selectedTopics },
                    "Confirmation link resent.",
                  )
                }
              >
                <RefreshCw size={14} className="mr-1.5" />
                Resend confirmation link
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  runAction(
                    { action: "unsubscribe" },
                    "Subscription request cancelled.",
                  )
                }
              >
                Cancel request
              </Button>
            </>
          ) : state.status === "unsubscribed" ? (
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={() =>
                runAction(
                  { action: "send_confirmation", resubscribe: true, topics: selectedTopics },
                  "Confirmation link sent to resubscribe.",
                )
              }
            >
              Resubscribe (send confirmation link)
            </Button>
          ) : state.requiresConfirmationLink ? (
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={() =>
                runAction(
                  { action: "send_confirmation", topics: selectedTopics },
                  "Confirmation link sent!",
                )
              }
            >
              Send confirmation link
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={() =>
                runAction(
                  { action: "subscribe", topics: selectedTopics },
                  "Subscribed to CSwithBS updates!",
                )
              }
            >
              {state.status === "legacy_unverified" ? "Yes, keep me subscribed" : "Subscribe"}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
