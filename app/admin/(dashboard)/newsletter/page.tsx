"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Button } from "@/app/components/ui/Button";
import { EmailEditor } from "./components/EmailEditor/EmailEditor";
import { ContactAdminsModal } from "./components/ContactAdminsModal";
import { useToast } from "@/app/context/ToastContext";
import { ConfirmDialog } from "@/app/components/ui/ConfirmDialog";
import { EMAIL_PRESET_TEMPLATES, type EmailPresetTemplate } from "@/lib/emailPresets";
import { NEWSLETTER_TOPICS } from "@/lib/newsletter-config";
import {
  Loader2,
  Plus,
  Send,
  Save,
  ArrowLeft,
  Trash2,
  Eye,
  Mail,
  Smartphone,
  Monitor,
  X,
  Users,
  Sparkles,
  Copy,
  Archive,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Code,
  FileText,
  AlertTriangle,
  Lock,
  CheckCircle2,
  ListChecks,
} from "lucide-react";

type DeliverySummary = {
  accepted: number;
  delivered: number;
  bounced: number;
  complained: number;
  failed: number;
  unknown: number;
  skipped: number;
  remaining: number;
};

type Newsletter = {
  _id: string;
  subject: string;
  preheader?: string;
  content: string;
  plainText?: string;
  templateId?: string;
  bannerUrl?: string;
  bannerAlt?: string;
  status:
    | "draft"
    | "approved"
    | "sending"
    | "paused"
    | "partially_sent"
    | "sent"
    | "completed"
    | "archived"
    | "scheduled";
  revision?: number;
  audienceMode?: "all_confirmed" | "topic_segment";
  targetTopics?: string[];
  approvedAt?: string | null;
  approvedBy?: string;
  approvedRevision?: number | null;
  approvedEligibleCount?: number;
  approvalNonce?: string;
  dispatchStartedAt?: string | null;
  pauseReason?: string;
  sentAt?: string;
  recipientCount?: number;
  sentRecipients?: string[];
  deliverySummary?: DeliverySummary;
  createdAt: string;
  updatedAt?: string;
};

type QuotaData = {
  available: boolean;
  unavailableReason?: string;
  dailyLimit: number;
  monthlyLimit: number;
  transactionalReserve: number;
  maxBatchSize: number;
  sentToday: number;
  receivedToday: number;
  sentThisMonth: number;
  reservedToday: number;
  remainingDaily: number;
  remainingMonthly: number;
  safeCapacity: number;
  percentDailyUsed: number;
  resetTime: string;
  hoursUntilReset: number;
  sendingEnabled: boolean;
  isPreview: boolean;
  adminTeam?: Array<{ name: string; email: string; role: string }>;
};

type AudienceReview = {
  campaignId: string;
  revision: number;
  status: string;
  audienceMode: "all_confirmed" | "topic_segment";
  targetTopics: string[];
  totalRecords: number;
  eligibleCount: number;
  exclusions: Record<string, number>;
  estimatedBatches: number;
  maxBatchSize: number;
  approvedAt: string | null;
  approvedBy: string;
  approvedRevision: number | null;
  approvedEligibleCount: number;
  approvalNonce: string;
  quota: QuotaData;
  sendingEnabled: boolean;
  isPreview: boolean;
};

type DeliveryLogRow = {
  _id: string;
  emailNormalized: string;
  batchIndex: number;
  status: string;
  skipReason?: string;
  lastError?: string;
  providerMessageId?: string;
  attemptCount?: number;
  updatedAt?: string;
};

type SubscriberStats = {
  confirmed: number;
  pending: number;
  unsubscribed: number;
  suppressed: number;
  legacyUnverified: number;
  total: number;
};

const LOCKED_STATUSES = new Set([
  "sending",
  "partially_sent",
  "sent",
  "completed",
  "archived",
]);

function makeOperationId(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 16)
      : Math.random().toString(36).slice(2, 18);
  return `${prefix}_${Date.now()}_${rand}`;
}

function getStatusBadgeClass(status: string): string {
  switch (status) {
    case "completed":
    case "sent":
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
    case "approved":
      return "bg-cyan-500/15 text-cyan-300 border-cyan-500/30";
    case "sending":
      return "bg-blue-500/15 text-blue-300 border-blue-500/30";
    case "partially_sent":
      return "bg-indigo-500/15 text-indigo-300 border-indigo-500/30";
    case "paused":
      return "bg-amber-500/15 text-amber-300 border-amber-500/30";
    case "archived":
      return "bg-zinc-700/40 text-zinc-400 border-zinc-600/40";
    default:
      return "bg-zinc-800 text-zinc-300 border-white/10";
  }
}

export default function NewsletterPage() {
  const { showToast } = useToast();
  const [view, setView] = useState<"list" | "compose">("list");
  const [newsletters, setNewsletters] = useState<Newsletter[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [sendingEnabled, setSendingEnabled] = useState(false);
  const [isPreviewEnv, setIsPreviewEnv] = useState(false);

  const [subStats, setSubStats] = useState<SubscriberStats>({
    confirmed: 0,
    pending: 0,
    unsubscribed: 0,
    suppressed: 0,
    legacyUnverified: 0,
    total: 0,
  });
  const [quota, setQuota] = useState<QuotaData | null>(null);
  const [loadingQuota, setLoadingQuota] = useState(false);

  // Composer State
  const [draftId, setDraftId] = useState<string | null>(null);
  const [currentCampaign, setCurrentCampaign] = useState<Newsletter | null>(null);
  const [revision, setRevision] = useState<number>(1);
  const [subject, setSubject] = useState("");
  const [preheader, setPreheader] = useState("");
  const [content, setContent] = useState("");
  const [plainText, setPlainText] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [bannerUrl, setBannerUrl] = useState("");
  const [bannerAlt, setBannerAlt] = useState("");
  const [audienceMode, setAudienceMode] = useState<"all_confirmed" | "topic_segment">("all_confirmed");
  const [targetTopics, setTargetTopics] = useState<string[]>([]);
  const [editorMode, setEditorMode] = useState<"visual" | "html">("visual");
  const [isDirty, setIsDirty] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "conflict" | "error">("idle");
  const [saveError, setSaveError] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [isWorking, setIsWorking] = useState(false);

  // Modals
  const [showTemplateModal, setShowTemplateModal] = useState(false);
  const [showContactAdminsModal, setShowContactAdminsModal] = useState(false);
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [previewTab, setPreviewTab] = useState<"html" | "text">("html");
  const [previewDevice, setPreviewDevice] = useState<"desktop" | "mobile">("desktop");
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewText, setPreviewText] = useState("");
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [selectedTestAdmin, setSelectedTestAdmin] = useState("");
  const [isSendingTest, setIsSendingTest] = useState(false);

  const [showAudienceModal, setShowAudienceModal] = useState(false);
  const [audienceReview, setAudienceReview] = useState<AudienceReview | null>(null);
  const [loadingAudience, setLoadingAudience] = useState(false);
  const [batchLimitInput, setBatchLimitInput] = useState<number>(20);
  const [confirmFinalChecked, setConfirmFinalChecked] = useState(false);

  const [showLogsModal, setShowLogsModal] = useState(false);
  const [logsCampaign, setLogsCampaign] = useState<Newsletter | null>(null);
  const [logsSummary, setLogsSummary] = useState<DeliverySummary | null>(null);
  const [logsRows, setLogsRows] = useState<DeliveryLogRow[]>([]);
  const [logsStatusFilter, setLogsStatusFilter] = useState("all");
  const [logsPage, setLogsPage] = useState(1);
  const [logsTotalPages, setLogsTotalPages] = useState(1);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const isLocked = currentCampaign
    ? LOCKED_STATUSES.has(currentCampaign.status) || Boolean(currentCampaign.dispatchStartedAt)
    : false;
  const pendingOperationRef = useRef<{ key: string; id: string } | null>(null);

  const getStableOperationId = (actionKey: string, prefix: string): string => {
    if (pendingOperationRef.current?.key === actionKey) {
      return pendingOperationRef.current.id;
    }
    const nextId = makeOperationId(prefix);
    pendingOperationRef.current = { key: actionKey, id: nextId };
    return nextId;
  };

  const clearStableOperationId = (actionKey: string) => {
    if (pendingOperationRef.current?.key === actionKey) {
      pendingOperationRef.current = null;
    }
  };

  const pausedCampaigns = useMemo(
    () => newsletters.filter((n) => n.status === "paused"),
    [newsletters],
  );

  // Unsaved-change browser guard
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (view === "compose" && isDirty && !isLocked) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [view, isDirty, isLocked]);

  const fetchNewsletters = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch("/api/admin/newsletter?overview=true");
      if (!res.ok) throw new Error("Failed to load campaigns");
      const data = await res.json();
      setNewsletters(Array.isArray(data.newsletters) ? data.newsletters : []);
      setSendingEnabled(Boolean(data.sendingEnabled));
      setIsPreviewEnv(Boolean(data.isPreview));
    } catch {
      showToast("Failed to load newsletters", "error");
    } finally {
      setIsLoading(false);
    }
  }, [showToast]);

  const fetchSubStats = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/subscribers?page=1&limit=1");
      if (!res.ok) return;
      const data = await res.json();
      if (data?.stats) {
        setSubStats({
          confirmed: Number(data.stats.confirmed ?? data.stats.active ?? 0),
          pending: Number(data.stats.pending ?? 0),
          unsubscribed: Number(data.stats.unsubscribed ?? 0),
          suppressed: Number(data.stats.suppressed ?? 0),
          legacyUnverified: Number(data.stats.legacyUnverified ?? 0),
          total: Number(data.stats.total ?? 0),
        });
      }
    } catch {
      // non-fatal overview stat
    }
  }, []);

  const fetchQuota = useCallback(async () => {
    setLoadingQuota(true);
    try {
      const res = await fetch("/api/admin/newsletter/quota");
      const data = await res.json();
      if (res.ok) {
        setQuota(data);
        setSendingEnabled(Boolean(data.sendingEnabled));
        setIsPreviewEnv(Boolean(data.isPreview));
        if (!selectedTestAdmin && Array.isArray(data.adminTeam) && data.adminTeam[0]?.email) {
          setSelectedTestAdmin(data.adminTeam[0].email);
        }
        if (typeof data.maxBatchSize === "number" && data.maxBatchSize > 0) {
          setBatchLimitInput((prev) =>
            Math.min(prev, data.safeCapacity > 0 ? data.safeCapacity : data.maxBatchSize, data.maxBatchSize) || 1,
          );
        }
      }
    } catch {
      // fail closed visually
      setQuota(null);
    } finally {
      setLoadingQuota(false);
    }
  }, [selectedTestAdmin]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      void fetchNewsletters();
      void fetchSubStats();
      void fetchQuota();
    });
    return () => {
      active = false;
    };
  }, [fetchNewsletters, fetchSubStats, fetchQuota]);

  const resetComposer = () => {
    setDraftId(null);
    setCurrentCampaign(null);
    setRevision(1);
    setSubject("");
    setPreheader("");
    setContent("");
    setPlainText("");
    setTemplateId("");
    setBannerUrl("");
    setBannerAlt("");
    setAudienceMode("all_confirmed");
    setTargetTopics([]);
    setEditorMode("visual");
    setIsDirty(false);
    setSaveStatus("idle");
    setSaveError("");
  };

  const openCampaign = async (n: Newsletter) => {
    setDraftId(n._id);
    setCurrentCampaign(n);
    setRevision(Number(n.revision || 1));
    setSubject(n.subject || "");
    setPreheader(n.preheader || "");
    setContent(n.content || "");
    setPlainText(n.plainText || "");
    setTemplateId(n.templateId || "");
    setBannerUrl(n.bannerUrl || "");
    setBannerAlt(n.bannerAlt || "");
    setAudienceMode(n.audienceMode === "topic_segment" ? "topic_segment" : "all_confirmed");
    setTargetTopics(Array.isArray(n.targetTopics) ? n.targetTopics : []);
    setIsDirty(false);
    setSaveStatus("saved");
    setSaveError("");
    setView("compose");

    // Re-fetch authoritative revision from server
    try {
      const res = await fetch(`/api/admin/newsletter/${n._id}`);
      if (res.ok) {
        const fresh: Newsletter = await res.json();
        setCurrentCampaign(fresh);
        setRevision(Number(fresh.revision || 1));
        setSubject(fresh.subject || "");
        setPreheader(fresh.preheader || "");
        setContent(fresh.content || "");
        setPlainText(fresh.plainText || "");
        setBannerUrl(fresh.bannerUrl || "");
        setBannerAlt(fresh.bannerAlt || "");
        setAudienceMode(fresh.audienceMode === "topic_segment" ? "topic_segment" : "all_confirmed");
        setTargetTopics(Array.isArray(fresh.targetTopics) ? fresh.targetTopics : []);
      }
    } catch {
      // keep loaded row
    }
  };

  const applyTemplate = (tpl: EmailPresetTemplate) => {
    setTemplateId(tpl.id);
    setSubject(tpl.defaultSubject);
    setContent(tpl.content);
    setIsDirty(true);
    setShowTemplateModal(false);
    setView("compose");
    showToast(`Applied "${tpl.title}" template`, "success");
  };

  const handleSaveDraft = async (): Promise<Newsletter | null> => {
    if (!subject.trim()) {
      showToast("Please enter a subject line before saving.", "error");
      return null;
    }
    setIsSaving(true);
    setSaveStatus("saving");
    setSaveError("");
    try {
      const payload = {
        subject: subject.trim(),
        preheader: preheader.trim(),
        content,
        plainText,
        templateId,
        bannerUrl: bannerUrl.trim(),
        bannerAlt: bannerAlt.trim(),
        audienceMode,
        targetTopics: audienceMode === "topic_segment" ? targetTopics : [],
      };

      const res = draftId
        ? await fetch(`/api/admin/newsletter/${draftId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "edit", expectedRevision: revision, ...payload }),
          })
        : await fetch("/api/admin/newsletter", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });

      const data = await res.json();
      if (!res.ok) {
        setSaveStatus(res.status === 409 ? "conflict" : "error");
        setSaveError(data.error || "Failed to save draft.");
        showToast(data.error || "Failed to save draft.", "error");
        return null;
      }

      const saved = data as Newsletter;
      setDraftId(saved._id);
      setCurrentCampaign(saved);
      setRevision(Number(saved.revision || 1));
      setIsDirty(false);
      setSaveStatus("saved");
      showToast(`Draft saved (rev ${saved.revision || 1})`, "success");
      fetchNewsletters();
      return saved;
    } catch {
      setSaveStatus("error");
      setSaveError("Network error while saving draft. Your edits are preserved here.");
      showToast("Network error while saving draft.", "error");
      return null;
    } finally {
      setIsSaving(false);
    }
  };

  const handleOpenPreview = async () => {
    setShowPreviewModal(true);
    setLoadingPreview(true);
    try {
      const res = await fetch("/api/admin/newsletter/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject,
          preheader,
          content,
          plainText,
          bannerUrl,
          bannerAlt,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Failed to generate preview", "error");
      } else {
        setPreviewHtml(data.html || "");
        setPreviewText(data.text || "");
      }
    } catch {
      showToast("Failed to load preview", "error");
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleSendTest = async (toAllAdmins: boolean) => {
    let targetCampaignId = draftId;
    if (!targetCampaignId || isDirty) {
      const saved = await handleSaveDraft();
      if (!saved) return;
      targetCampaignId = saved._id;
    }
    if (!toAllAdmins && !selectedTestAdmin) {
      showToast("Select a verified internal team recipient.", "error");
      return;
    }

    const actionKey = `test:${targetCampaignId}:${toAllAdmins ? "all" : selectedTestAdmin}`;
    const operationId = getStableOperationId(actionKey, "test");
    setIsSendingTest(true);
    try {
      const res = await fetch(`/api/admin/newsletter/${targetCampaignId}/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "test",
          operationId,
          toAllAdmins,
          ...(toAllAdmins ? {} : { recipientEmails: [selectedTestAdmin] }),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status < 500 && res.status !== 409) {
          clearStableOperationId(actionKey);
        }
        showToast(data.error || "Failed to send test email.", "error");
      } else {
        clearStableOperationId(actionKey);
        showToast(data.message || "Internal test sent (campaign progress unchanged).", "success");
        fetchQuota();
      }
    } catch {
      showToast("Network error sending test email. Retrying will reuse the same safe operation ID.", "error");
    } finally {
      setIsSendingTest(false);
    }
  };

  const handleOpenAudienceReview = async () => {
    let idToCheck = draftId;
    if (!isLocked && (!idToCheck || isDirty)) {
      const saved = await handleSaveDraft();
      if (!saved) return;
      idToCheck = saved._id;
    }
    if (!idToCheck) return;

    setShowAudienceModal(true);
    setConfirmFinalChecked(false);
    setLoadingAudience(true);
    try {
      const qs = new URLSearchParams({ audienceMode });
      if (audienceMode === "topic_segment" && targetTopics.length > 0) {
        qs.set("topics", targetTopics.join(","));
      }
      const res = await fetch(`/api/admin/newsletter/${idToCheck}/audience?${qs.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Failed to load audience review.", "error");
        setAudienceReview(null);
      } else {
        setAudienceReview(data);
        const cap = Math.max(
          1,
          Math.min(
            data.maxBatchSize || 50,
            data.quota?.safeCapacity > 0 ? data.quota.safeCapacity : 1,
            data.eligibleCount || 1,
          ),
        );
        setBatchLimitInput(cap);
      }
    } catch {
      showToast("Network error loading audience review.", "error");
    } finally {
      setLoadingAudience(false);
    }
  };

  const handleApproveCampaign = async () => {
    if (!draftId || !audienceReview) return;
    setIsWorking(true);
    try {
      const res = await fetch(`/api/admin/newsletter/${draftId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          expectedRevision: revision,
          audienceMode,
          targetTopics: audienceMode === "topic_segment" ? targetTopics : [],
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Approval failed.", "error");
        return;
      }
      setCurrentCampaign(data);
      showToast("Campaign approved and recipient list frozen.", "success");
      await handleOpenAudienceReview();
      fetchNewsletters();
    } catch {
      showToast("Network error approving campaign.", "error");
    } finally {
      setIsWorking(false);
    }
  };

  const handleDispatchBatch = async (mode: "broadcast" | "resume", campaignObj?: Newsletter) => {
    const target = campaignObj || currentCampaign;
    const targetId = target?._id || draftId;
    if (!targetId) return;

    const approvedRevision =
      mode === "broadcast" && audienceReview
        ? audienceReview.approvedRevision
        : target?.approvedRevision ?? null;
    const approvalNonce =
      mode === "broadcast" && audienceReview
        ? audienceReview.approvalNonce
        : target?.approvalNonce || "";
    const approvedEligibleCount =
      mode === "broadcast" && audienceReview
        ? audienceReview.approvedEligibleCount
        : target?.approvedEligibleCount ?? 0;

    if (!approvalNonce || !approvedRevision || !approvedEligibleCount) {
      showToast("Missing approval snapshot. Open audience review and approve first.", "error");
      return;
    }

    const effectiveBatchLimit = Math.max(
      1,
      Math.min(
        batchLimitInput,
        (mode === "broadcast" ? audienceReview?.maxBatchSize : quota?.maxBatchSize) || 50,
      ),
    );
    const actionKey = `${mode}:${targetId}:${approvedRevision}:${approvalNonce}:${effectiveBatchLimit}`;
    const operationId = getStableOperationId(actionKey, mode === "broadcast" ? "bcast" : "resume");

    setIsWorking(true);
    try {
      const body = {
        mode,
        operationId,
        approvalNonce,
        approvedRevision,
        approvedEligibleCount,
        batchLimit: effectiveBatchLimit,
      };

      const res = await fetch(`/api/admin/newsletter/${targetId}/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        // Keep stable operationId on 409/5xx/network retryable failures so retry is idempotent
        if (res.status < 500 && res.status !== 409) {
          clearStableOperationId(actionKey);
        }
        showToast(data.error || "Batch dispatch paused/blocked.", "error");
      } else {
        clearStableOperationId(actionKey);
        showToast(
          `Sent: ${data.sentThisRun ?? 0}, Skipped: ${data.skippedThisRun ?? 0}, Remaining: ${data.remainingCount ?? 0}`,
          data.unknownThisRun > 0 ? "error" : "success",
        );
        setShowAudienceModal(false);
      }
      await Promise.all([fetchNewsletters(), fetchQuota()]);
    } catch {
      // Intentionally preserve pendingOperationRef so clicking retry reuses the exact same operationId!
      showToast("Network error during batch dispatch. Retrying will reuse the same safe operation ID.", "error");
    } finally {
      setIsWorking(false);
    }
  };

  const handleCampaignAction = async (id: string, action: "duplicate" | "archive" | "pause") => {
    setIsWorking(true);
    try {
      const res = await fetch(`/api/admin/newsletter/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || `Failed to ${action} campaign.`, "error");
        return;
      }
      showToast(
        action === "duplicate"
          ? "Duplicated as a new clean draft."
          : action === "archive"
            ? "Campaign archived."
            : "Campaign paused.",
        "success",
      );
      await fetchNewsletters();
      if (action === "duplicate") {
        await openCampaign(data);
      } else if (draftId === id) {
        setCurrentCampaign(data);
      }
    } catch {
      showToast(`Network error performing ${action}.`, "error");
    } finally {
      setIsWorking(false);
    }
  };

  const handleDeleteDraft = async () => {
    if (!confirmDeleteId) return;
    try {
      const res = await fetch(`/api/admin/newsletter/${confirmDeleteId}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Cannot delete campaign.", "error");
      } else {
        showToast("Draft deleted.", "success");
        fetchNewsletters();
      }
    } catch {
      showToast("Error deleting draft.", "error");
    } finally {
      setConfirmDeleteId(null);
    }
  };

  const fetchLogs = useCallback(async (campaignId: string, pageNum: number, statusVal: string) => {
    setLoadingLogs(true);
    try {
      const qs = new URLSearchParams({
        logs: "true",
        page: String(pageNum),
        limit: "25",
        status: statusVal,
      });
      const res = await fetch(`/api/admin/newsletter/${campaignId}?${qs.toString()}`);
      const data = await res.json();
      if (res.ok) {
        setLogsCampaign(data.newsletter);
        setLogsSummary(data.deliverySummary);
        setLogsRows(Array.isArray(data.logs) ? data.logs : []);
        setLogsTotalPages(data.pagination?.totalPages || 1);
      } else {
        showToast(data.error || "Failed to load delivery logs.", "error");
      }
    } catch {
      showToast("Network error loading delivery logs.", "error");
    } finally {
      setLoadingLogs(false);
    }
  }, [showToast]);

  const openLogsModal = (n: Newsletter) => {
    setLogsCampaign(n);
    setLogsStatusFilter("all");
    setLogsPage(1);
    setShowLogsModal(true);
    fetchLogs(n._id, 1, "all");
  };

  const toggleTopicSelection = (key: string) => {
    setTargetTopics((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
    setIsDirty(true);
  };

  return (
    <div className="space-y-6 pb-16">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <div className="flex items-center gap-2.5">
            {view === "compose" && (
              <button
                onClick={() => {
                  if (isDirty && !isLocked && !window.confirm("Leave without saving unsaved changes?")) {
                    return;
                  }
                  setView("list");
                  resetComposer();
                }}
                className="p-2 rounded-lg border border-white/10 hover:bg-white/5 text-zinc-300"
                title="Back to campaigns"
              >
                <ArrowLeft size={16} />
              </button>
            )}
            <h1 className="text-2xl font-serif font-bold text-white flex items-center gap-2">
              <Mail className="text-accent" size={24} />
              Email Hub
            </h1>
          </div>
          <p className="text-xs text-zinc-400 mt-1">
            Manual CSwithBS newsletter composer, consent-checked audience review, and resumable batch dispatch.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              fetchNewsletters();
              fetchSubStats();
              fetchQuota();
            }}
          >
            <RefreshCw size={14} className={loadingQuota ? "animate-spin mr-1.5" : "mr-1.5"} />
            Refresh
          </Button>
          {view === "list" && (
            <>
              <Button variant="outline" size="sm" onClick={() => setShowContactAdminsModal(true)}>
                <Mail size={14} className="mr-1.5" /> Contact admins
              </Button>
              <Button variant="outline" size="sm" onClick={() => setShowTemplateModal(true)}>
                <Sparkles size={14} className="mr-1.5" /> Templates
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  resetComposer();
                  setView("compose");
                }}
              >
                <Plus size={14} className="mr-1.5" /> Create newsletter
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Kill-switch / Preview Deployment Banner */}
      {(isPreviewEnv || !sendingEnabled) && (
        <div className="flex items-start gap-3 p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-200 text-xs">
          <ShieldAlert size={18} className="shrink-0 mt-0.5 text-amber-400" />
          <div>
            <p className="font-semibold text-amber-100">
              {isPreviewEnv
                ? "Preview Deployment — Live bulk sending is hard-blocked"
                : "Live bulk sending is currently disabled (Kill Switch Active)"}
            </p>
            <p className="text-amber-200/80 mt-0.5">
              You can draft, edit, preview, review eligible audiences, and run internal checks safely. To enable real campaign broadcasts on production, set <code className="bg-black/40 px-1 rounded">NEWSLETTER_SENDING_ENABLED=true</code> after completing the rollout checklist.
            </p>
          </div>
        </div>
      )}

      {/* Paused Work Alert */}
      {view === "list" && pausedCampaigns.length > 0 && (
        <div className="flex items-start justify-between gap-3 p-4 rounded-xl border border-orange-500/30 bg-orange-500/10 text-orange-200 text-xs">
          <div className="flex items-start gap-2.5">
            <AlertTriangle size={18} className="shrink-0 mt-0.5 text-orange-400" />
            <div>
              <p className="font-semibold">
                {pausedCampaigns.length} paused campaign{pausedCampaigns.length > 1 ? "s" : ""} need attention
              </p>
              <p className="text-orange-200/80 mt-0.5">
                {pausedCampaigns[0].subject} — {pausedCampaigns[0].pauseReason || "Paused before completion."}
              </p>
            </div>
          </div>
          <Button size="sm" variant="outline" onClick={() => openLogsModal(pausedCampaigns[0])}>
            Inspect logs
          </Button>
        </div>
      )}

      {/* Overview Cards */}
      {view === "list" && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="p-4 rounded-xl bg-zinc-900/70 border border-white/10">
              <p className="text-[11px] uppercase tracking-wider text-zinc-400">Eligible Confirmed</p>
              <p className="text-2xl font-bold text-emerald-400 mt-1">{subStats.confirmed}</p>
              <p className="text-[11px] text-zinc-500 mt-0.5">Double opt-in / explicit</p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/70 border border-white/10">
              <p className="text-[11px] uppercase tracking-wider text-zinc-400">Pending Confirm</p>
              <p className="text-2xl font-bold text-amber-400 mt-1">{subStats.pending}</p>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                +{subStats.legacyUnverified} legacy unverified
              </p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/70 border border-white/10">
              <p className="text-[11px] uppercase tracking-wider text-zinc-400">Unsubscribed</p>
              <p className="text-2xl font-bold text-zinc-200 mt-1">{subStats.unsubscribed}</p>
              <p className="text-[11px] text-zinc-500 mt-0.5">Global opt-outs</p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/70 border border-white/10">
              <p className="text-[11px] uppercase tracking-wider text-zinc-400">Suppressed</p>
              <p className="text-2xl font-bold text-red-400 mt-1">{subStats.suppressed}</p>
              <p className="text-[11px] text-zinc-500 mt-0.5">Bounces / complaints</p>
            </div>
            <div className="p-4 rounded-xl bg-zinc-900/70 border border-white/10 col-span-2 lg:col-span-1">
              <p className="text-[11px] uppercase tracking-wider text-zinc-400">Safe Capacity</p>
              {quota && quota.available ? (
                <>
                  <p className="text-2xl font-bold text-cyan-400 mt-1">{quota.safeCapacity}</p>
                  <p className="text-[11px] text-zinc-500 mt-0.5">
                    Reserve {quota.transactionalReserve} · Resets {quota.resetTime}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-lg font-bold text-amber-400 mt-1">Unavailable</p>
                  <p className="text-[11px] text-zinc-500 mt-0.5">Fail-closed (sends paused)</p>
                </>
              )}
            </div>
          </div>

          {/* Campaign List */}
          <div className="rounded-2xl bg-zinc-900/60 border border-white/10 overflow-hidden">
            <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Campaign History &amp; Drafts</h2>
              <span className="text-xs text-zinc-400">{newsletters.length} total</span>
            </div>

            {isLoading ? (
              <div className="py-16 flex justify-center">
                <Loader2 className="animate-spin text-accent" size={24} />
              </div>
            ) : newsletters.length === 0 ? (
              <div className="py-16 text-center space-y-3">
                <Mail className="mx-auto text-zinc-600" size={32} />
                <p className="text-sm text-zinc-400">No newsletters yet.</p>
                <Button
                  size="sm"
                  onClick={() => {
                    resetComposer();
                    setView("compose");
                  }}
                >
                  <Plus size={14} className="mr-1.5" /> Create newsletter
                </Button>
              </div>
            ) : (
              <div className="divide-y divide-white/5">
                {newsletters.map((n) => {
                  const ds = n.deliverySummary;
                  const canDel = n.status === "draft" && !(n.sentRecipients?.length);
                  return (
                    <div
                      key={n._id}
                      className="p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-white/[0.02]"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            onClick={() => openCampaign(n)}
                            className="text-sm font-semibold text-white hover:text-accent text-left truncate max-w-[460px]"
                          >
                            {n.subject}
                          </button>
                          <span
                            className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded-full border ${getStatusBadgeClass(n.status)}`}
                          >
                            {n.status.replace("_", " ")}
                          </span>
                          <span className="text-[10px] text-zinc-500 font-mono">
                            rev {n.revision || 1}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-400">
                          <span>Updated {new Date(n.updatedAt || n.createdAt).toLocaleDateString("en-IN")}</span>
                          <span>Accepted/Sent: {n.recipientCount || 0}</span>
                          {ds && (ds.remaining > 0 || ds.unknown > 0 || ds.skipped > 0) && (
                            <span className="text-zinc-300">
                              Remaining: {ds.remaining} · Skipped: {ds.skipped}
                              {ds.unknown > 0 ? ` · Unknown: ${ds.unknown}` : ""}
                            </span>
                          )}
                          {n.pauseReason && (
                            <span className="text-amber-400 truncate max-w-[360px]">
                              {n.pauseReason}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <Button size="sm" variant="outline" onClick={() => openCampaign(n)}>
                          {LOCKED_STATUSES.has(n.status) ? "View" : "Edit"}
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => openLogsModal(n)}>
                          <ListChecks size={13} className="mr-1" /> Logs
                        </Button>
                        {(n.status === "paused" || n.status === "partially_sent") && (
                          <Button
                            size="sm"
                            onClick={() => handleDispatchBatch("resume", n)}
                            disabled={isWorking || !sendingEnabled || isPreviewEnv}
                          >
                            <PlayCircle size={13} className="mr-1" /> Resume
                          </Button>
                        )}
                        {(n.status === "approved" || n.status === "partially_sent") && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleCampaignAction(n._id, "pause")}
                            disabled={isWorking}
                          >
                            <PauseCircle size={13} className="mr-1" /> Pause
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleCampaignAction(n._id, "duplicate")}
                          disabled={isWorking}
                          title="Duplicate as new draft"
                        >
                          <Copy size={13} />
                        </Button>
                        {n.status !== "archived" && n.status !== "sending" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleCampaignAction(n._id, "archive")}
                            disabled={isWorking}
                            title="Archive campaign"
                          >
                            <Archive size={13} />
                          </Button>
                        )}
                        {canDel && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setConfirmDeleteId(n._id)}
                            className="border-red-500/30 text-red-400 hover:bg-red-500/10"
                            title="Delete unsent draft"
                          >
                            <Trash2 size={13} />
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      {/* Composer View */}
      {view === "compose" && (
        <div className="space-y-5">
          {isLocked && (
            <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-zinc-800/80 border border-white/10 text-xs text-zinc-200">
              <div className="flex items-center gap-2">
                <Lock size={15} className="text-amber-400" />
                <span>
                  This campaign is locked (<strong className="uppercase">{currentCampaign?.status}</strong>). Content and audience cannot be altered once dispatch begins.
                </span>
              </div>
              <Button
                size="sm"
                onClick={() => draftId && handleCampaignAction(draftId, "duplicate")}
              >
                <Copy size={13} className="mr-1.5" /> Duplicate as new draft
              </Button>
            </div>
          )}

          {saveStatus === "conflict" && (
            <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-200">
              <span>{saveError}</span>
              {currentCampaign && (
                <Button size="sm" variant="outline" onClick={() => openCampaign(currentCampaign)}>
                  Reload latest
                </Button>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            <div className="lg:col-span-2 space-y-4 p-5 rounded-2xl bg-zinc-900/60 border border-white/10">
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <span className="font-mono">
                  {draftId ? `Draft · rev ${revision}` : "New unsaved draft"}
                  {currentCampaign?.approvedRevision === revision && currentCampaign?.approvedAt ? (
                    <span className="ml-2 text-cyan-400">· Approved</span>
                  ) : null}
                </span>
                <span>
                  {saveStatus === "saving"
                    ? "Saving..."
                    : isDirty
                      ? "Unsaved changes"
                      : saveStatus === "saved"
                        ? "Saved"
                        : ""}
                </span>
              </div>

              <div>
                <label className="block text-xs font-mono uppercase text-zinc-400 mb-1.5">
                  Subject Line *
                </label>
                <input
                  type="text"
                  disabled={isLocked}
                  value={subject}
                  onChange={(e) => {
                    setSubject(e.target.value);
                    setIsDirty(true);
                  }}
                  placeholder="e.g., Happy New Year from CSwithBS!"
                  className="w-full bg-black/50 border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:border-accent outline-none disabled:opacity-60"
                />
              </div>

              <div>
                <label className="block text-xs font-mono uppercase text-zinc-400 mb-1.5">
                  Preheader (inbox preview text)
                </label>
                <input
                  type="text"
                  disabled={isLocked}
                  value={preheader}
                  onChange={(e) => {
                    setPreheader(e.target.value);
                    setIsDirty(true);
                  }}
                  placeholder="Short summary shown next to the subject line in Gmail/Outlook"
                  className="w-full bg-black/50 border border-white/10 rounded-xl px-4 py-2 text-sm text-white focus:border-accent outline-none disabled:opacity-60"
                />
              </div>

              <div className="flex items-center justify-between pt-1">
                <span className="text-xs font-mono uppercase text-zinc-400">Email Body</span>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={isLocked}
                    onClick={() => setShowTemplateModal(true)}
                  >
                    <Sparkles size={13} className="mr-1" /> Presets
                  </Button>
                  <button
                    type="button"
                    onClick={() => setEditorMode(editorMode === "visual" ? "html" : "visual")}
                    className="text-xs px-2.5 py-1.5 rounded-lg border border-white/10 text-zinc-300 hover:bg-white/5 flex items-center gap-1"
                  >
                    <Code size={13} /> {editorMode === "visual" ? "HTML" : "Visual"}
                  </button>
                </div>
              </div>

              {editorMode === "visual" ? (
                <div className={isLocked ? "pointer-events-none opacity-60" : ""}>
                  <EmailEditor
                    value={content}
                    onChange={(html) => {
                      setContent(html);
                      setIsDirty(true);
                    }}
                  />
                </div>
              ) : (
                <textarea
                  disabled={isLocked}
                  value={content}
                  onChange={(e) => {
                    setContent(e.target.value);
                    setIsDirty(true);
                  }}
                  rows={14}
                  className="w-full bg-black/60 border border-white/10 rounded-xl p-3 font-mono text-xs text-zinc-200 focus:border-accent outline-none disabled:opacity-60"
                />
              )}

              <div>
                <label className="block text-xs font-mono uppercase text-zinc-400 mb-1.5 flex items-center gap-1.5">
                  <FileText size={13} /> Plain-text alternative (optional, auto-generated if empty)
                </label>
                <textarea
                  disabled={isLocked}
                  value={plainText}
                  onChange={(e) => {
                    setPlainText(e.target.value);
                    setIsDirty(true);
                  }}
                  rows={4}
                  placeholder="Optional plain-text version for text-only email clients..."
                  className="w-full bg-black/50 border border-white/10 rounded-xl px-3 py-2 text-xs text-zinc-200 focus:border-accent outline-none disabled:opacity-60"
                />
              </div>
            </div>

            {/* Right Sidebar */}
            <div className="space-y-4">
              <div className="p-5 rounded-2xl bg-zinc-900/60 border border-white/10 space-y-3">
                <h3 className="text-xs font-mono uppercase text-zinc-400">Actions</h3>
                {!isLocked && (
                  <Button onClick={handleSaveDraft} disabled={isSaving} className="w-full">
                    {isSaving ? (
                      <Loader2 size={14} className="animate-spin mr-1.5" />
                    ) : (
                      <Save size={14} className="mr-1.5" />
                    )}
                    Save draft
                  </Button>
                )}
                <Button variant="outline" onClick={handleOpenPreview} className="w-full">
                  <Eye size={14} className="mr-1.5" /> Preview &amp; Test Send
                </Button>
                <Button
                  variant="outline"
                  onClick={handleOpenAudienceReview}
                  className="w-full border-cyan-500/30 text-cyan-300 hover:bg-cyan-500/10"
                >
                  <Users size={14} className="mr-1.5" /> Review Audience &amp; Send
                </Button>
                {draftId && (
                  <Button
                    variant="outline"
                    onClick={() => currentCampaign && openLogsModal(currentCampaign)}
                    className="w-full"
                  >
                    <ListChecks size={14} className="mr-1.5" /> Delivery Logs
                  </Button>
                )}
              </div>

              <div className="p-5 rounded-2xl bg-zinc-900/60 border border-white/10 space-y-3">
                <h3 className="text-xs font-mono uppercase text-zinc-400">Optional Banner (HTTPS)</h3>
                <input
                  type="url"
                  disabled={isLocked}
                  value={bannerUrl}
                  onChange={(e) => {
                    setBannerUrl(e.target.value);
                    setIsDirty(true);
                  }}
                  placeholder="https://res.cloudinary.com/..."
                  className="w-full bg-black/50 border border-white/10 rounded-lg px-3 py-2 text-xs text-white focus:border-accent outline-none disabled:opacity-60"
                />
                <input
                  type="text"
                  disabled={isLocked}
                  value={bannerAlt}
                  onChange={(e) => {
                    setBannerAlt(e.target.value);
                    setIsDirty(true);
                  }}
                  placeholder="Banner alt text"
                  className="w-full bg-black/50 border border-white/10 rounded-lg px-3 py-2 text-xs text-white focus:border-accent outline-none disabled:opacity-60"
                />
              </div>

              <div className="p-5 rounded-2xl bg-zinc-900/60 border border-white/10 space-y-3">
                <h3 className="text-xs font-mono uppercase text-zinc-400">Target Audience</h3>
                <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                  <input
                    type="radio"
                    disabled={isLocked}
                    checked={audienceMode === "all_confirmed"}
                    onChange={() => {
                      setAudienceMode("all_confirmed");
                      setIsDirty(true);
                    }}
                  />
                  All confirmed subscribers
                </label>
                <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                  <input
                    type="radio"
                    disabled={isLocked}
                    checked={audienceMode === "topic_segment"}
                    onChange={() => {
                      setAudienceMode("topic_segment");
                      setIsDirty(true);
                    }}
                  />
                  Specific topic segment
                </label>

                {audienceMode === "topic_segment" && (
                  <div className="pt-2 space-y-1.5 pl-4">
                    {NEWSLETTER_TOPICS.map((t) => (
                      <label key={t.key} className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={isLocked}
                          checked={targetTopics.includes(t.key)}
                          onChange={() => toggleTopicSelection(t.key)}
                          className="accent-accent"
                        />
                        {t.label}
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Template Picker Modal */}
      {showTemplateModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-white/10 rounded-2xl max-w-3xl w-full max-h-[85vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-serif font-bold text-white">Choose a Newsletter Template</h2>
              <button onClick={() => setShowTemplateModal(false)} className="text-zinc-400 hover:text-white">
                <X size={20} />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {EMAIL_PRESET_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  onClick={() => applyTemplate(tpl)}
                  className="text-left p-4 rounded-xl border border-white/10 bg-black/40 hover:border-accent/60 transition-colors space-y-1"
                >
                  <p className="text-[10px] font-mono uppercase text-accent">{tpl.badge}</p>
                  <p className="text-sm font-semibold text-white">{tpl.title}</p>
                  <p className="text-xs text-zinc-400">{tpl.description}</p>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Isolated Preview & Internal Test Modal */}
      {showPreviewModal && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-white/10 rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            <div className="p-4 border-b border-white/10 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-white">Email Preview</h2>
                <button
                  onClick={() => setPreviewTab("html")}
                  className={`text-xs px-2.5 py-1 rounded ${previewTab === "html" ? "bg-accent text-black font-semibold" : "text-zinc-400"}`}
                >
                  HTML
                </button>
                <button
                  onClick={() => setPreviewTab("text")}
                  className={`text-xs px-2.5 py-1 rounded ${previewTab === "text" ? "bg-accent text-black font-semibold" : "text-zinc-400"}`}
                >
                  Plain Text
                </button>
                {previewTab === "html" && (
                  <div className="flex items-center gap-1 ml-2 border-l border-white/10 pl-2">
                    <button
                      onClick={() => setPreviewDevice("desktop")}
                      className={`p-1.5 rounded ${previewDevice === "desktop" ? "bg-white/10 text-white" : "text-zinc-400"}`}
                      title="Desktop width"
                    >
                      <Monitor size={15} />
                    </button>
                    <button
                      onClick={() => setPreviewDevice("mobile")}
                      className={`p-1.5 rounded ${previewDevice === "mobile" ? "bg-white/10 text-white" : "text-zinc-400"}`}
                      title="Mobile width"
                    >
                      <Smartphone size={15} />
                    </button>
                  </div>
                )}
              </div>
              <button onClick={() => setShowPreviewModal(false)} className="text-zinc-400 hover:text-white">
                <X size={20} />
              </button>
            </div>

            <div className="flex-1 overflow-auto bg-zinc-950 p-4 flex justify-center">
              {loadingPreview ? (
                <div className="py-16">
                  <Loader2 className="animate-spin text-accent" size={24} />
                </div>
              ) : previewTab === "html" ? (
                <iframe
                  title="Isolated Email Preview"
                  sandbox=""
                  srcDoc={previewHtml}
                  className="bg-white rounded-lg border border-white/10 h-[520px] transition-all"
                  style={{ width: previewDevice === "mobile" ? "375px" : "100%", maxWidth: "680px" }}
                />
              ) : (
                <pre className="w-full max-w-2xl bg-black border border-white/10 rounded-lg p-4 text-xs text-zinc-200 whitespace-pre-wrap font-mono">
                  {previewText}
                </pre>
              )}
            </div>

            {/* Verified Internal Test Sender */}
            <div className="p-4 border-t border-white/10 bg-zinc-900 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-zinc-300">
                <ShieldCheck size={15} className="text-emerald-400 shrink-0" />
                <span>Send internal test (verified admins only):</span>
                <select
                  value={selectedTestAdmin}
                  onChange={(e) => setSelectedTestAdmin(e.target.value)}
                  className="bg-black border border-white/10 rounded-lg px-2 py-1 text-xs text-white"
                >
                  {(quota?.adminTeam || []).map((a) => (
                    <option key={a.email} value={a.email}>
                      {a.name} ({a.role})
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" disabled={isSendingTest} onClick={() => handleSendTest(false)}>
                  {isSendingTest ? <Loader2 size={13} className="animate-spin mr-1" /> : <Send size={13} className="mr-1" />}
                  Test selected admin
                </Button>
                <Button size="sm" variant="outline" disabled={isSendingTest} onClick={() => handleSendTest(true)}>
                  Test all admins
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Audience Review & Explicit Final Confirmation Modal */}
      {showAudienceModal && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-white/10 rounded-2xl max-w-xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-serif font-bold text-white">Audience Review &amp; Approval</h2>
              <button onClick={() => setShowAudienceModal(false)} className="text-zinc-400 hover:text-white">
                <X size={20} />
              </button>
            </div>

            {loadingAudience || !audienceReview ? (
              <div className="py-12 flex justify-center">
                <Loader2 className="animate-spin text-accent" size={24} />
              </div>
            ) : (
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-3 gap-2">
                  <div className="p-3 rounded-xl bg-black/40 border border-white/10">
                    <p className="text-zinc-400">Eligible</p>
                    <p className="text-xl font-bold text-emerald-400">{audienceReview.eligibleCount}</p>
                  </div>
                  <div className="p-3 rounded-xl bg-black/40 border border-white/10">
                    <p className="text-zinc-400">Safe Capacity</p>
                    <p className="text-xl font-bold text-cyan-400">
                      {audienceReview.quota.available ? audienceReview.quota.safeCapacity : "N/A"}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-black/40 border border-white/10">
                    <p className="text-zinc-400">Est. Batches</p>
                    <p className="text-xl font-bold text-white">{audienceReview.estimatedBatches}</p>
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-black/40 border border-white/10 space-y-1">
                  <p className="font-mono uppercase text-[10px] text-zinc-400 mb-1">
                    Excluded Breakdown (Revision {audienceReview.revision})
                  </p>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-zinc-300">
                    {Object.entries(audienceReview.exclusions)
                      .filter(([, count]) => count > 0)
                      .map(([reason, count]) => (
                        <div key={reason} className="flex justify-between">
                          <span className="capitalize">{reason.replace(/_/g, " ")}</span>
                          <span className="font-mono text-zinc-400">{count}</span>
                        </div>
                      ))}
                  </div>
                </div>

                {audienceReview.approvedRevision !== audienceReview.revision || !audienceReview.approvalNonce ? (
                  <div className="space-y-3 pt-2 border-t border-white/10">
                    <p className="text-zinc-300">
                      Step 1: Approve this revision to freeze the eligible recipient list ({audienceReview.eligibleCount} recipients). Later signups will never be added to this campaign.
                    </p>
                    <Button
                      onClick={handleApproveCampaign}
                      disabled={isWorking || audienceReview.eligibleCount === 0 || isLocked}
                      className="w-full"
                    >
                      <CheckCircle2 size={14} className="mr-1.5" />
                      Approve &amp; Freeze Revision {audienceReview.revision}
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-3 pt-2 border-t border-white/10">
                    <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-cyan-200">
                      Approved rev {audienceReview.approvedRevision} · Frozen count: <strong>{audienceReview.approvedEligibleCount}</strong>
                    </div>

                    <div className="flex items-center justify-between gap-3">
                      <label className="text-zinc-300">Batch size (server-capped at {audienceReview.maxBatchSize}):</label>
                      <input
                        type="number"
                        min={1}
                        max={audienceReview.maxBatchSize}
                        value={batchLimitInput}
                        onChange={(e) => setBatchLimitInput(Math.max(1, Number(e.target.value) || 1))}
                        className="w-24 bg-black border border-white/10 rounded-lg px-2 py-1 text-white"
                      />
                    </div>

                    <label className="flex items-start gap-2 text-zinc-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={confirmFinalChecked}
                        onChange={(e) => setConfirmFinalChecked(e.target.checked)}
                        className="mt-0.5 accent-accent"
                      />
                      <span>
                        I confirm sending revision <strong>{audienceReview.approvedRevision}</strong> to up to{" "}
                        <strong>{batchLimitInput}</strong> of the <strong>{audienceReview.approvedEligibleCount}</strong> frozen eligible recipients.
                      </span>
                    </label>

                    <Button
                      onClick={() => handleDispatchBatch("broadcast")}
                      disabled={
                        isWorking ||
                        !confirmFinalChecked ||
                        !audienceReview.sendingEnabled ||
                        audienceReview.isPreview ||
                        !audienceReview.quota.available ||
                        audienceReview.quota.safeCapacity < 1
                      }
                      className="w-full"
                    >
                      <Send size={14} className="mr-1.5" />
                      {!audienceReview.sendingEnabled || audienceReview.isPreview
                        ? "Sending Disabled (Kill Switch / Preview)"
                        : "Send Next Safe Batch"}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Delivery Logs Modal */}
      {showLogsModal && logsCampaign && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-white/10 rounded-2xl max-w-4xl w-full max-h-[88vh] flex flex-col overflow-hidden">
            <div className="p-4 border-b border-white/10 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-white">Delivery Logs — {logsCampaign.subject}</h2>
                {logsCampaign.pauseReason && (
                  <p className="text-xs text-amber-400 mt-0.5">{logsCampaign.pauseReason}</p>
                )}
              </div>
              <button onClick={() => setShowLogsModal(false)} className="text-zinc-400 hover:text-white">
                <X size={20} />
              </button>
            </div>

            {logsSummary && (
              <div className="grid grid-cols-4 sm:grid-cols-8 gap-2 p-4 border-b border-white/10 text-center text-[11px]">
                {(
                  [
                    ["accepted", logsSummary.accepted, "text-blue-400"],
                    ["delivered", logsSummary.delivered, "text-emerald-400"],
                    ["bounced", logsSummary.bounced, "text-red-400"],
                    ["complained", logsSummary.complained, "text-red-500"],
                    ["failed", logsSummary.failed, "text-orange-400"],
                    ["unknown", logsSummary.unknown, "text-amber-400"],
                    ["skipped", logsSummary.skipped, "text-zinc-400"],
                    ["remaining", logsSummary.remaining, "text-cyan-400"],
                  ] as const
                ).map(([label, val, color]) => (
                  <button
                    key={label}
                    onClick={() => {
                      setLogsStatusFilter(label === "remaining" ? "pending" : label);
                      setLogsPage(1);
                      fetchLogs(logsCampaign._id, 1, label === "remaining" ? "pending" : label);
                    }}
                    className="p-2 rounded-lg bg-black/40 border border-white/10 hover:border-white/25"
                  >
                    <p className={`text-base font-bold ${color}`}>{val}</p>
                    <p className="capitalize text-zinc-400">{label}</p>
                  </button>
                ))}
              </div>
            )}

            <div className="flex-1 overflow-auto p-4">
              {loadingLogs ? (
                <div className="py-12 flex justify-center">
                  <Loader2 className="animate-spin text-accent" size={24} />
                </div>
              ) : logsRows.length === 0 ? (
                <p className="text-center text-xs text-zinc-500 py-10">
                  No delivery ledger rows found for this filter.
                </p>
              ) : (
                <table className="w-full text-xs text-left">
                  <thead className="text-zinc-400 border-b border-white/10">
                    <tr>
                      <th className="py-2 pr-3">Recipient</th>
                      <th className="py-2 pr-3">Batch</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Reason / Error</th>
                      <th className="py-2">Provider ID</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 text-zinc-200">
                    {logsRows.map((row) => (
                      <tr key={row._id}>
                        <td className="py-2 pr-3 font-mono">{row.emailNormalized}</td>
                        <td className="py-2 pr-3">{row.batchIndex + 1}</td>
                        <td className="py-2 pr-3 uppercase font-mono text-[10px]">{row.status}</td>
                        <td className="py-2 pr-3 text-zinc-400 max-w-[240px] truncate">
                          {row.skipReason || row.lastError || "—"}
                        </td>
                        <td className="py-2 font-mono text-[10px] text-zinc-500">
                          {row.providerMessageId || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="p-3 border-t border-white/10 flex items-center justify-between text-xs text-zinc-400">
              <span>
                Filter: <strong className="text-white">{logsStatusFilter}</strong>
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={logsPage <= 1}
                  onClick={() => {
                    const p = logsPage - 1;
                    setLogsPage(p);
                    fetchLogs(logsCampaign._id, p, logsStatusFilter);
                  }}
                >
                  Prev
                </Button>
                <span>
                  {logsPage} / {logsTotalPages}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={logsPage >= logsTotalPages}
                  onClick={() => {
                    const p = logsPage + 1;
                    setLogsPage(p);
                    fetchLogs(logsCampaign._id, p, logsStatusFilter);
                  }}
                >
                  Next
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ContactAdminsModal
        open={showContactAdminsModal}
        onClose={() => setShowContactAdminsModal(false)}
      />

      <ConfirmDialog
        isOpen={Boolean(confirmDeleteId)}
        onClose={() => setConfirmDeleteId(null)}
        onConfirm={handleDeleteDraft}
        title="Delete unsent draft?"
        description="Only unsent draft campaigns can be deleted. Sent or historical campaigns are always preserved."
        confirmText="Delete Draft"
        variant="danger"
      />
    </div>
  );
}
