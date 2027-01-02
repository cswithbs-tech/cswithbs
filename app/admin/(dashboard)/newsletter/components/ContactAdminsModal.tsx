"use client";

import { useEffect, useState } from "react";
import { X, Loader2, ExternalLink, Copy, Mail, ShieldCheck, AlertTriangle } from "lucide-react";
import { Button } from "@/app/components/ui/Button";
import { useToast } from "@/app/context/ToastContext";

type DirectoryEntry = {
  id: string;
  name: string;
  email: string;
  role: string;
};

type ContactAdminsModalProps = {
  open: boolean;
  onClose: () => void;
};

export function ContactAdminsModal({ open, onClose }: ContactAdminsModalProps) {
  const { showToast } = useToast();
  const [directory, setDirectory] = useState<DirectoryEntry[]>([]);
  const [loadingDir, setLoadingDir] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [composeUrl, setComposeUrl] = useState("");
  const [fallbackCopyText, setFallbackCopyText] = useState("");
  const [tooLongWarning, setTooLongWarning] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setError("");
      setStatusMessage("");
      setComposeUrl("");
      setFallbackCopyText("");
      setTooLongWarning(false);
      setLoadingDir(true);
    });
    fetch("/api/admin/newsletter/contact-admins")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active) return;
        if (data && Array.isArray(data.directory)) {
          setDirectory(data.directory);
        } else {
          setError("Could not load verified admin directory.");
        }
      })
      .catch(() => {
        if (active) setError("Network error loading admin directory.");
      })
      .finally(() => {
        if (active) setLoadingDir(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  if (!open) return null;

  const toggleRecipient = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleOpenGmailDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setStatusMessage("");
    setTooLongWarning(false);

    if (selectedIds.length === 0) {
      setError("Select at least one verified admin recipient.");
      return;
    }
    if (!subject.trim() || !message.trim()) {
      setError("Enter both a subject and a plain-text message.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/admin/newsletter/contact-admins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipientIds: selectedIds,
          subject: subject.trim(),
          message: message.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not prepare Gmail draft.");
        return;
      }

      setFallbackCopyText(String(data.copyText || ""));
      if (data.tooLong) {
        setComposeUrl("");
        setTooLongWarning(true);
        setStatusMessage(
          "This draft is too long for a browser URL. Use Copy details below to paste into Gmail.",
        );
        return;
      }

      const rawUrl = String(data.composeUrl || "");
      const safeUrl = rawUrl.startsWith("https://mail.google.com/mail/?") ? rawUrl : "";
      if (!safeUrl) {
        setError("Generated Gmail draft link was invalid.");
        return;
      }

      setComposeUrl(safeUrl);
      // Note: window.open(..., "_blank", "noopener,noreferrer") always returns null in browsers;
      // do not infer popup blocking from its return value. Provide a direct link + Copy details fallback.
      window.open(safeUrl, "_blank", "noopener,noreferrer");
      setStatusMessage(
        data.usedBcc
          ? "Gmail draft prepared with recipients placed in Bcc for privacy. If a new tab did not open, use the link below or Copy details. Nothing is sent automatically."
          : "Gmail draft prepared. If a new tab did not open, use the link below or Copy details. Nothing is sent automatically.",
      );
    } catch {
      setError("Network error preparing Gmail draft.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyDetails = async () => {
    const selectedEmails = directory
      .filter((d) => selectedIds.includes(d.id))
      .map((d) => d.email);
    const header =
      selectedEmails.length > 1
        ? `Bcc: ${selectedEmails.join(", ")}`
        : `To: ${selectedEmails[0] || ""}`;
    const text = fallbackCopyText || `${header}\nSubject: ${subject.trim()}\n\n${message.trim()}`;
    try {
      await navigator.clipboard.writeText(text);
      showToast("Draft details copied to clipboard.", "success");
    } catch {
      showToast("Could not copy automatically. Please select and copy the text manually.", "error");
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="contact-admins-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
    >
      <div className="relative w-full max-w-lg rounded-2xl border border-white/10 bg-zinc-950 p-6 shadow-2xl">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close contact admins dialog"
          className="absolute right-4 top-4 rounded-lg p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
        >
          <X size={18} />
        </button>

        <div className="mb-4 pr-8">
          <h2 id="contact-admins-title" className="text-lg font-semibold text-white flex items-center gap-2">
            <Mail size={18} className="text-accent" />
            Contact admins
          </h2>
          <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
            Prepares a private Gmail draft in your browser. Your Gmail account determines the sender address — nothing is auto-sent, tracked, or counted against Resend quota.
          </p>
        </div>

        <form onSubmit={handleOpenGmailDraft} className="space-y-4">
          <div className="space-y-2">
            <label className="text-xs font-medium text-zinc-300 flex items-center gap-1.5">
              <ShieldCheck size={14} className="text-emerald-400" />
              Verified ADMIN / SUPER_ADMIN recipients
            </label>
            {loadingDir ? (
              <div className="flex items-center gap-2 text-xs text-zinc-400 py-2">
                <Loader2 size={14} className="animate-spin" /> Loading directory…
              </div>
            ) : directory.length === 0 ? (
              <p className="text-xs text-zinc-500">No verified admin recipients found.</p>
            ) : (
              <div className="max-h-40 overflow-y-auto space-y-1.5 rounded-lg border border-white/10 bg-zinc-900/50 p-2">
                {directory.map((entry) => {
                  const checked = selectedIds.includes(entry.id);
                  return (
                    <label
                      key={entry.id}
                      className={`flex items-center justify-between gap-2 rounded-md px-2.5 py-2 text-xs cursor-pointer transition-colors ${
                        checked ? "bg-accent/15 text-white" : "text-zinc-300 hover:bg-white/5"
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleRecipient(entry.id)}
                          className="rounded border-white/20 accent-accent"
                        />
                        <span className="truncate font-medium">{entry.name}</span>
                        <span className="truncate text-zinc-400">({entry.email})</span>
                      </span>
                      <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold">
                        {entry.role}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
            {selectedIds.length > 1 && (
              <p className="text-[11px] text-zinc-400">
                Multiple recipients will be placed in Bcc to protect privacy.
              </p>
            )}
          </div>

          <div className="space-y-1">
            <label htmlFor="ca-subject" className="text-xs font-medium text-zinc-300">
              Subject
            </label>
            <input
              id="ca-subject"
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              maxLength={200}
              placeholder="Internal CSwithBS update"
              className="w-full rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 text-sm text-white focus:border-accent/60 focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="ca-message" className="text-xs font-medium text-zinc-300">
              Plain-text message
            </label>
            <textarea
              id="ca-message"
              rows={5}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={10000}
              placeholder="Write your message here…"
              className="w-full rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 text-sm text-white focus:border-accent/60 focus:outline-none"
            />
          </div>

          {error && (
            <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
              {error}
            </p>
          )}

          {tooLongWarning && (
            <div className="flex items-start gap-2 text-xs text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
              <AlertTriangle size={15} className="shrink-0 mt-0.5" />
              <span>{statusMessage}</span>
            </div>
          )}

          {!tooLongWarning && statusMessage && (
            <div className="space-y-2 text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-2">
              <p>{statusMessage}</p>
              {composeUrl && (
                <a
                  href={composeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold underline hover:text-emerald-200"
                >
                  Open prepared Gmail compose link <ExternalLink size={12} />
                </a>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <Button type="button" variant="outline" size="sm" onClick={handleCopyDetails}>
              <Copy size={14} className="mr-1.5" /> Copy details
            </Button>
            <Button type="submit" size="sm" disabled={submitting || loadingDir}>
              {submitting ? (
                <Loader2 size={14} className="animate-spin mr-1.5" />
              ) : (
                <ExternalLink size={14} className="mr-1.5" />
              )}
              Open Gmail draft
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
