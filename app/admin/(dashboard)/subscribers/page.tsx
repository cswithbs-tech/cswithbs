"use client";

import { useEffect, useState, useCallback } from "react";
import {
  Users,
  Search,
  Download,
  Mail,
  CheckCircle2,
  XCircle,
  Loader2,
  UserPlus,
  X,
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
  Ban,
  ClipboardCheck,
} from "lucide-react";
import { useToast } from "@/app/context/ToastContext";
import { Button } from "@/app/components/ui/Button";
import { NEWSLETTER_TOPICS } from "@/lib/newsletter-config";

interface Subscriber {
  _id: string;
  email: string;
  active?: boolean;
  status?: string;
  consentStatus?: string;
  consentSource?: string;
  confirmedAt?: string | null;
  source?: string;
  topics?: string[];
  exclusionReason?: string;
  createdAt: string;
}

interface StatsData {
  total: number;
  confirmed: number;
  pending: number;
  unsubscribed: number;
  suppressed: number;
  legacyUnverified: number;
  registeredUsers: number;
}

interface AuditReport {
  totalRegisteredUsers: number;
  adminCount: number;
  studentUsersCount: number;
  registeredNotInSubscribers: number;
  audit: {
    totalSubscribers: number;
    confirmed: number;
    pending: number;
    legacyUnverified: number;
    unsubscribed: number;
    bounced: number;
    complained: number;
    suppressed: number;
    adminRecordsPresent: number;
    registeredUserOverlap: number;
    registeredUserImports: number;
  };
  message: string;
}

function badgeForStatus(status?: string, consent?: string) {
  const s = String(status || "").toLowerCase();
  if (s === "confirmed" && (consent === "double_opt_in" || consent === "explicit")) {
    return { label: "confirmed", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30" };
  }
  if (s === "complained") {
    return { label: "complained", cls: "bg-red-500/20 text-red-300 border-red-500/40" };
  }
  if (s === "bounced") {
    return { label: "bounced", cls: "bg-red-500/15 text-red-300 border-red-500/30" };
  }
  if (s === "suppressed") {
    return { label: "suppressed", cls: "bg-orange-500/15 text-orange-300 border-orange-500/30" };
  }
  if (s === "unsubscribed") {
    return { label: "unsubscribed", cls: "bg-zinc-700/40 text-zinc-300 border-zinc-600/40" };
  }
  if (consent === "legacy_unverified") {
    return { label: "legacy review", cls: "bg-amber-500/15 text-amber-300 border-amber-500/30" };
  }
  return { label: "pending", cls: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30" };
}

export default function SubscribersPage() {
  const [subscribers, setSubscribers] = useState<Subscriber[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [topicFilter, setTopicFilter] = useState("all");
  const [consentFrom, setConsentFrom] = useState("");
  const [consentTo, setConsentTo] = useState("");
  const [sortBy, setSortBy] = useState("alpha_asc");
  const [page, setPage] = useState(1);
  const [limit] = useState(20);
  const [totalPages, setTotalPages] = useState(1);
  const [totalFiltered, setTotalFiltered] = useState(0);

  const [stats, setStats] = useState<StatsData>({
    total: 0,
    confirmed: 0,
    pending: 0,
    unsubscribed: 0,
    suppressed: 0,
    legacyUnverified: 0,
    registeredUsers: 0,
  });

  const [showAddModal, setShowAddModal] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [newSource, setNewSource] = useState("admin-manual");
  const [explicitConsentChecked, setExplicitConsentChecked] = useState(false);
  const [isAdding, setIsAdding] = useState(false);

  const [auditReport, setAuditReport] = useState<AuditReport | null>(null);
  const [showAuditModal, setShowAuditModal] = useState(false);
  const [runningAudit, setRunningAudit] = useState(false);

  const { showToast } = useToast() || { showToast: console.log };

  const fetchSubscribers = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: String(limit),
        sort: sortBy,
      });
      if (searchTerm.trim()) params.set("q", searchTerm.trim());
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (sourceFilter !== "all") params.set("source", sourceFilter);
      if (topicFilter !== "all") params.set("topic", topicFilter);
      if (consentFrom) params.set("consentFrom", consentFrom);
      if (consentTo) params.set("consentTo", consentTo);

      const res = await fetch(`/api/admin/subscribers?${params.toString()}`);
      if (!res.ok) throw new Error("Failed to load subscribers");
      const data = await res.json();
      setSubscribers(Array.isArray(data.subscribers) ? data.subscribers : []);
      setTotalPages(data.pagination?.totalPages || 1);
      setTotalFiltered(data.pagination?.total || 0);
      if (data.stats) {
        setStats({
          total: Number(data.stats.total || 0),
          confirmed: Number(data.stats.confirmed ?? data.stats.active ?? 0),
          pending: Number(data.stats.pending || 0),
          unsubscribed: Number(data.stats.unsubscribed || 0),
          suppressed: Number(data.stats.suppressed || 0),
          legacyUnverified: Number(data.stats.legacyUnverified || 0),
          registeredUsers: Number(data.stats.registeredUsers || 0),
        });
      }
    } catch {
      showToast("Failed to load subscribers.", "error");
    } finally {
      setLoading(false);
    }
  }, [page, limit, sortBy, searchTerm, statusFilter, sourceFilter, topicFilter, consentFrom, consentTo, showToast]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      void fetchSubscribers();
    });
    return () => {
      active = false;
    };
  }, [fetchSubscribers]);

  const handleRunAudit = async () => {
    setShowAuditModal(true);
    setRunningAudit(true);
    try {
      const res = await fetch("/api/admin/subscribers/sync", { method: "GET" });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Audit failed.", "error");
      } else {
        setAuditReport(data);
      }
    } catch {
      showToast("Network error running consent audit.", "error");
    } finally {
      setRunningAudit(false);
    }
  };

  const handleAddSubscriber = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEmail.trim()) return;
    setIsAdding(true);
    try {
      const res = await fetch("/api/admin/subscribers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: newEmail.trim(),
          source: newSource,
          explicitConsentConfirmed: explicitConsentChecked,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Could not add subscriber.", "error");
      } else {
        showToast(data.message || "Subscriber added.", "success");
        setShowAddModal(false);
        setNewEmail("");
        setExplicitConsentChecked(false);
        fetchSubscribers();
      }
    } catch {
      showToast("Network error adding subscriber.", "error");
    } finally {
      setIsAdding(false);
    }
  };

  const handleSuppress = async (id: string) => {
    try {
      const res = await fetch("/api/admin/subscribers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action: "suppress" }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Failed to suppress subscriber.", "error");
      } else {
        showToast("Subscriber suppressed from all future broadcasts.", "success");
        fetchSubscribers();
      }
    } catch {
      showToast("Network error suppressing subscriber.", "error");
    }
  };

  const handleExportCsv = async () => {
    try {
      const params = new URLSearchParams({ export: "true", sort: sortBy });
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (sourceFilter !== "all") params.set("source", sourceFilter);
      if (topicFilter !== "all") params.set("topic", topicFilter);
      const res = await fetch(`/api/admin/subscribers?${params.toString()}`);
      if (!res.ok) {
        showToast("Export failed.", "error");
        return;
      }
      const rows: Subscriber[] = await res.json();
      const csv = [
        "email,status,consentStatus,source,confirmedAt,createdAt",
        ...rows.map((r) =>
          [
            JSON.stringify(r.email || ""),
            JSON.stringify(r.status || ""),
            JSON.stringify(r.consentStatus || ""),
            JSON.stringify(r.source || ""),
            JSON.stringify(r.confirmedAt || ""),
            JSON.stringify(r.createdAt || ""),
          ].join(","),
        ),
      ].join("\n");
      const blob = new Blob([csv], { type: "text/csv" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "cswithbs-subscribers-audit.csv";
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      showToast("Failed to export CSV.", "error");
    }
  };

  return (
    <div className="space-y-6 pb-16">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <h1 className="text-2xl font-serif font-bold text-white flex items-center gap-2">
            <Users className="text-accent" size={24} />
            Newsletter Subscribers
          </h1>
          <p className="text-xs text-zinc-400 mt-1">
            Consent-audited subscriber list. Registered accounts are never auto-subscribed without opt-in.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={handleRunAudit}>
            <ClipboardCheck size={14} className="mr-1.5" /> Read-Only Consent Audit
          </Button>
          <Button size="sm" variant="outline" onClick={handleExportCsv}>
            <Download size={14} className="mr-1.5" /> Export CSV
          </Button>
          <Button size="sm" onClick={() => setShowAddModal(true)}>
            <UserPlus size={14} className="mr-1.5" /> Add Subscriber
          </Button>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="p-4 rounded-xl bg-zinc-900/70 border border-white/10">
          <p className="text-[11px] uppercase text-zinc-400">Confirmed Eligible</p>
          <p className="text-2xl font-bold text-emerald-400 mt-1">{stats.confirmed}</p>
        </div>
        <div className="p-4 rounded-xl bg-zinc-900/70 border border-white/10">
          <p className="text-[11px] uppercase text-zinc-400">Pending</p>
          <p className="text-2xl font-bold text-cyan-400 mt-1">{stats.pending}</p>
        </div>
        <div className="p-4 rounded-xl bg-zinc-900/70 border border-white/10">
          <p className="text-[11px] uppercase text-zinc-400">Legacy Review</p>
          <p className="text-2xl font-bold text-amber-400 mt-1">{stats.legacyUnverified}</p>
        </div>
        <div className="p-4 rounded-xl bg-zinc-900/70 border border-white/10">
          <p className="text-[11px] uppercase text-zinc-400">Unsubscribed</p>
          <p className="text-2xl font-bold text-zinc-200 mt-1">{stats.unsubscribed}</p>
        </div>
        <div className="p-4 rounded-xl bg-zinc-900/70 border border-white/10">
          <p className="text-[11px] uppercase text-zinc-400">Suppressed</p>
          <p className="text-2xl font-bold text-red-400 mt-1">{stats.suppressed}</p>
        </div>
      </div>

      {/* Filters */}
      <div className="p-4 rounded-2xl bg-zinc-900/60 border border-white/10 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
        <div className="relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
          <input
            value={searchTerm}
            onChange={(e) => {
              setSearchTerm(e.target.value);
              setPage(1);
            }}
            placeholder="Search email..."
            className="w-full bg-black/50 border border-white/10 rounded-lg pl-9 pr-3 py-2 text-xs text-white outline-none focus:border-accent"
          />
        </div>
        <select
          value={sourceFilter}
          onChange={(e) => {
            setSourceFilter(e.target.value);
            setPage(1);
          }}
          className="bg-black/50 border border-white/10 rounded-lg px-2.5 py-2 text-xs text-white"
        >
          <option value="all">All sources</option>
          <option value="homepage">Homepage</option>
          <option value="registration">Registration</option>
          <option value="registered-user">Legacy import</option>
          <option value="admin-manual">Admin manual</option>
        </select>
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="bg-black/50 border border-white/10 rounded-lg px-2.5 py-2 text-xs text-white"
        >
          <option value="all">All statuses</option>
          <option value="confirmed">Confirmed eligible</option>
          <option value="pending">Pending confirmation</option>
          <option value="legacy_unverified">Legacy unverified</option>
          <option value="unsubscribed">Unsubscribed</option>
          <option value="bounced">Hard bounced</option>
          <option value="complained">Complained</option>
          <option value="suppressed">Suppressed</option>
        </select>
        <select
          value={topicFilter}
          onChange={(e) => {
            setTopicFilter(e.target.value);
            setPage(1);
          }}
          className="bg-black/50 border border-white/10 rounded-lg px-2.5 py-2 text-xs text-white"
        >
          <option value="all">All topics</option>
          {NEWSLETTER_TOPICS.map((t) => (
            <option key={t.key} value={t.key}>
              {t.label}
            </option>
          ))}
        </select>
        <input
          type="date"
          value={consentFrom}
          onChange={(e) => {
            setConsentFrom(e.target.value);
            setPage(1);
          }}
          title="Consent date from"
          className="bg-black/50 border border-white/10 rounded-lg px-2.5 py-2 text-xs text-white"
        />
        <input
          type="date"
          value={consentTo}
          onChange={(e) => {
            setConsentTo(e.target.value);
            setPage(1);
          }}
          title="Consent date to"
          className="bg-black/50 border border-white/10 rounded-lg px-2.5 py-2 text-xs text-white"
        />
      </div>

      {/* Table */}
      <div className="rounded-2xl bg-zinc-900/60 border border-white/10 overflow-x-auto">
        {loading ? (
          <div className="py-16 flex justify-center">
            <Loader2 className="animate-spin text-accent" size={24} />
          </div>
        ) : subscribers.length === 0 ? (
          <div className="py-16 text-center text-sm text-zinc-400">
            No matching subscribers found.
          </div>
        ) : (
          <table className="w-full text-xs text-left min-w-[780px]">
            <thead className="text-zinc-400 border-b border-white/10 bg-black/20">
              <tr>
                <th className="py-3 px-4">Email</th>
                <th className="py-3 px-3">Status</th>
                <th className="py-3 px-3">Consent</th>
                <th className="py-3 px-3">Source</th>
                <th className="py-3 px-3">Exclusion Reason</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-zinc-200">
              {subscribers.map((sub) => {
                const badge = badgeForStatus(sub.status, sub.consentStatus);
                const alreadySuppressed = ["complained", "bounced", "suppressed", "unsubscribed"].includes(
                  String(sub.status || "").toLowerCase(),
                );
                return (
                  <tr key={sub._id} className="hover:bg-white/[0.02]">
                    <td className="py-3 px-4 font-mono flex items-center gap-2">
                      <Mail size={13} className="text-zinc-500 shrink-0" />
                      {sub.email}
                    </td>
                    <td className="py-3 px-3">
                      <span className={`px-2 py-0.5 rounded-full border text-[10px] font-mono uppercase ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-zinc-400">
                      {sub.consentStatus || "none"}
                      {sub.confirmedAt ? (
                        <div className="text-[10px] text-zinc-500">
                          {new Date(sub.confirmedAt).toLocaleDateString("en-IN")}
                        </div>
                      ) : null}
                    </td>
                    <td className="py-3 px-3 text-zinc-400">{sub.source || "—"}</td>
                    <td className="py-3 px-3">
                      {sub.exclusionReason ? (
                        <span className="inline-flex items-center gap-1 text-amber-300">
                          <XCircle size={12} /> {sub.exclusionReason}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-emerald-400">
                          <CheckCircle2 size={12} /> Eligible
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right">
                      {!alreadySuppressed && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleSuppress(sub._id)}
                          className="border-orange-500/30 text-orange-300 hover:bg-orange-500/10"
                        >
                          <Ban size={12} className="mr-1" /> Suppress
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        <div className="px-4 py-3 border-t border-white/10 flex items-center justify-between text-xs text-zinc-400">
          <span>
            Showing {subscribers.length} of {totalFiltered}
          </span>
          <div className="flex items-center gap-2">
            <select
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value);
                setPage(1);
              }}
              className="bg-black/50 border border-white/10 rounded px-2 py-1 text-xs text-white"
            >
              <option value="alpha_asc">A–Z</option>
              <option value="alpha_desc">Z–A</option>
              <option value="newest">Newest</option>
              <option value="oldest">Oldest</option>
            </select>
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
              <ChevronLeft size={14} />
            </Button>
            <span>
              {page} / {totalPages}
            </span>
            <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
              <ChevronRight size={14} />
            </Button>
          </div>
        </div>
      </div>

      {/* Add Subscriber Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleAddSubscriber}
            className="bg-zinc-900 border border-white/10 rounded-2xl max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-serif font-bold text-white">Add Subscriber</h2>
              <button type="button" onClick={() => setShowAddModal(false)} className="text-zinc-400 hover:text-white">
                <X size={18} />
              </button>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Email address</label>
              <input
                type="email"
                required
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                className="w-full bg-black/50 border border-white/10 rounded-lg px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Source label</label>
              <input
                type="text"
                value={newSource}
                onChange={(e) => setNewSource(e.target.value)}
                className="w-full bg-black/50 border border-white/10 rounded-lg px-3 py-2 text-sm text-white"
              />
            </div>
            <label className="flex items-start gap-2 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={explicitConsentChecked}
                onChange={(e) => setExplicitConsentChecked(e.target.checked)}
                className="mt-0.5 accent-accent"
              />
              <span>
                I attest that this recipient gave explicit opt-in consent. (Leave unchecked to save as <strong>pending</strong>.)
              </span>
            </label>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setShowAddModal(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={isAdding}>
                {isAdding ? <Loader2 size={14} className="animate-spin mr-1.5" /> : null}
                Save
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* Read-Only Consent Audit Modal */}
      {showAuditModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-white/10 rounded-2xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-serif font-bold text-white flex items-center gap-2">
                <ShieldCheck size={18} className="text-emerald-400" /> Read-Only Consent Audit
              </h2>
              <button onClick={() => setShowAuditModal(false)} className="text-zinc-400 hover:text-white">
                <X size={18} />
              </button>
            </div>
            {runningAudit || !auditReport ? (
              <div className="py-10 flex justify-center">
                <Loader2 className="animate-spin text-accent" size={24} />
              </div>
            ) : (
              <div className="space-y-3 text-xs text-zinc-300">
                <p className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-200">
                  {auditReport.message}
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <div className="p-2.5 rounded-lg bg-black/40 border border-white/10">
                    Registered accounts (non-admin): <strong>{auditReport.studentUsersCount}</strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-black/40 border border-white/10">
                    Not in subscriber list: <strong>{auditReport.registeredNotInSubscribers}</strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-black/40 border border-white/10">
                    Confirmed eligible: <strong>{auditReport.audit.confirmed}</strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-black/40 border border-white/10">
                    Legacy unverified: <strong>{auditReport.audit.legacyUnverified}</strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-black/40 border border-white/10">
                    Registered-user imports: <strong>{auditReport.audit.registeredUserImports}</strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-black/40 border border-white/10">
                    Hard bounced / complained: <strong>{auditReport.audit.bounced + auditReport.audit.complained}</strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-black/40 border border-white/10">
                    Unsubscribed: <strong>{auditReport.audit.unsubscribed}</strong>
                  </div>
                  <div className="p-2.5 rounded-lg bg-black/40 border border-white/10">
                    Admin emails present in list: <strong>{auditReport.audit.adminRecordsPresent}</strong>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
