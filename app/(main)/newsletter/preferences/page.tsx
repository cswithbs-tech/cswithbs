"use client";

import { useState, useEffect, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Container } from "@/app/components/ui/Container";
import { Button } from "@/app/components/ui/Button";
import {
  CheckCircle2,
  AlertCircle,
  Loader2,
  SlidersHorizontal,
  ArrowLeft,
  MailX,
} from "lucide-react";

interface TopicOption {
  key: string;
  label: string;
  description: string;
}

function PreferencesContent() {
  const searchParams = useSearchParams();
  const token = searchParams.get("token")?.trim() || "";

  const [loading, setLoading] = useState(Boolean(token));
  const [saving, setSaving] = useState(false);
  const [subStatus, setSubStatus] = useState<string>("");
  const [subscribed, setSubscribed] = useState(false);
  const [topics, setTopics] = useState<string[]>([]);
  const [availableTopics, setAvailableTopics] = useState<TopicOption[]>([]);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (!token) return;
    let active = true;
    (async () => {
      try {
        const res = await fetch(
          `/api/newsletter/preferences?token=${encodeURIComponent(token)}`,
        );
        const data = await res.json();
        if (!active) return;
        if (!res.ok) {
          setFeedback({ type: "error", text: data.error || "Invalid preferences link." });
        } else {
          setSubStatus(data.status || "");
          setSubscribed(Boolean(data.subscribed));
          setTopics(Array.isArray(data.topics) ? data.topics : []);
          setAvailableTopics(Array.isArray(data.availableTopics) ? data.availableTopics : []);
        }
      } catch {
        if (active) setFeedback({ type: "error", text: "Unable to load preferences." });
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [token]);

  const toggleTopic = (key: string) => {
    setTopics((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const handleSaveTopics = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/newsletter/preferences", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, action: "update_topics", topics }),
      });
      const data = await res.json();
      if (res.ok) {
        setFeedback({ type: "success", text: data.message || "Preferences updated." });
      } else {
        setFeedback({ type: "error", text: data.error || "Could not save preferences." });
      }
    } catch {
      setFeedback({ type: "error", text: "Network error while saving preferences." });
    } finally {
      setSaving(false);
    }
  };

  const handleUnsubscribeAll = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/newsletter/preferences", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, action: "unsubscribe" }),
      });
      const data = await res.json();
      if (res.ok) {
        setSubscribed(false);
        setSubStatus(data.status || "unsubscribed");
        setFeedback({
          type: "success",
          text: data.message || "You are now globally unsubscribed.",
        });
      } else {
        setFeedback({ type: "error", text: data.error || "Could not unsubscribe." });
      }
    } catch {
      setFeedback({ type: "error", text: "Network error while unsubscribing." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-[70vh] flex items-center justify-center py-20 px-4">
      <Container className="max-w-lg w-full">
        <div className="bg-zinc-900/60 light:bg-card border border-white/10 light:border-border rounded-2xl p-8 backdrop-blur-xl shadow-2xl light:shadow-lg relative overflow-hidden">
          <div className="absolute top-0 left-1/2 -translate-x-1/2 w-56 h-1 bg-gradient-to-r from-transparent via-amber-500 to-transparent" />

          <div className="text-center space-y-2 mb-6">
            <div className="w-14 h-14 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-400 light:text-amber-600 flex items-center justify-center mx-auto">
              <SlidersHorizontal size={26} />
            </div>
            <h1 className="text-2xl font-serif font-bold text-white light:text-foreground">
              Newsletter Preferences
            </h1>
            <p className="text-sm text-zinc-400 light:text-muted">
              Choose the CSwithBS updates you want to receive, or unsubscribe from all newsletters at once.
            </p>
          </div>

          {!token ? (
            <div className="space-y-4 text-center">
              <p className="text-sm text-zinc-400 light:text-muted">
                Please open this page using the personal Preferences link from the footer of any CSwithBS newsletter email.
              </p>
              <Link href="/unsubscribe">
                <Button variant="outline" className="w-full">
                  Go to Unsubscribe Page
                </Button>
              </Link>
            </div>
          ) : loading ? (
            <div className="py-10 flex justify-center">
              <Loader2 className="w-7 h-7 text-amber-500 animate-spin" />
            </div>
          ) : (
            <div className="space-y-5">
              {feedback && (
                <div
                  className={`flex items-start gap-2 p-3 rounded-lg text-xs border ${
                    feedback.type === "success"
                      ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-400 light:text-emerald-700"
                      : "bg-red-500/10 border-red-500/20 text-red-400 light:text-red-700"
                  }`}
                >
                  {feedback.type === "success" ? (
                    <CheckCircle2 size={16} className="shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle size={16} className="shrink-0 mt-0.5" />
                  )}
                  <span>{feedback.text}</span>
                </div>
              )}

              <div className="flex items-center justify-between px-3 py-2 rounded-lg bg-white/5 light:bg-muted/30 border border-white/10 light:border-border text-xs">
                <span className="text-zinc-400 light:text-muted">Current Status</span>
                <span
                  className={`font-semibold uppercase tracking-wide ${
                    subscribed
                      ? "text-emerald-400 light:text-emerald-600"
                      : "text-amber-400 light:text-amber-600"
                  }`}
                >
                  {subStatus || (subscribed ? "confirmed" : "unsubscribed")}
                </span>
              </div>

              {availableTopics.length > 0 && subscribed && (
                <div className="space-y-2.5">
                  <p className="text-xs font-mono uppercase tracking-wider text-zinc-400 light:text-muted">
                    Topics
                  </p>
                  {availableTopics.map((topic) => {
                    const checked = topics.includes(topic.key);
                    return (
                      <label
                        key={topic.key}
                        className="flex items-start gap-3 p-3 rounded-xl border border-white/10 light:border-border hover:border-amber-500/40 cursor-pointer transition-colors bg-black/30 light:bg-background"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleTopic(topic.key)}
                          className="mt-1 accent-amber-500"
                        />
                        <div>
                          <p className="text-sm font-medium text-white light:text-foreground">
                            {topic.label}
                          </p>
                          <p className="text-xs text-zinc-400 light:text-muted">
                            {topic.description}
                          </p>
                        </div>
                      </label>
                    );
                  })}

                  <Button
                    type="button"
                    onClick={handleSaveTopics}
                    disabled={saving}
                    className="w-full"
                  >
                    {saving ? (
                      <span className="flex items-center justify-center gap-2">
                        <Loader2 size={16} className="animate-spin" /> Saving...
                      </span>
                    ) : (
                      "Save Topic Preferences"
                    )}
                  </Button>
                </div>
              )}

              {subscribed && (
                <div className="pt-3 border-t border-white/10 light:border-border">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleUnsubscribeAll}
                    disabled={saving}
                    className="w-full border-red-500/30 text-red-400 hover:bg-red-500/10"
                  >
                    <MailX size={16} className="mr-2" /> Unsubscribe From All Newsletters
                  </Button>
                </div>
              )}

              <Link href="/" className="block text-center text-xs text-zinc-400 light:text-muted hover:text-amber-400 pt-2">
                <ArrowLeft size={12} className="inline mr-1" /> Return to CSwithBS
              </Link>
            </div>
          )}
        </div>
      </Container>
    </div>
  );
}

export default function NewsletterPreferencesPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-[70vh] flex items-center justify-center">
          <Loader2 className="w-8 h-8 text-amber-500 animate-spin" />
        </div>
      }
    >
      <PreferencesContent />
    </Suspense>
  );
}
