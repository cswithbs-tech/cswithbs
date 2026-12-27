"use client";

import { Suspense, useEffect, useState, useCallback } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import {
  CheckCircle2,
  XCircle,
  Clock,
  CreditCard,
  ExternalLink,
  RefreshCw,
  Settings,
  ListChecks,
  X,
  Search,
} from "lucide-react";
import { useToast } from "@/app/context/ToastContext";
import { PaymentSettingsTab } from "./PaymentSettingsTab";

interface PaymentRequestRow {
  _id: string;
  method: string;
  amountLabel: string;
  utrNumber: string;
  referenceCode?: string;
  screenshotUrl: string;
  note: string;
  status: "pending" | "approved" | "rejected";
  fulfillmentStatus?: "pending" | "processing" | "fulfilled" | "failed" | "not_required";
  fulfillmentAttempts?: number;
  fulfillmentLastError?: string;
  fulfilledAt?: string | null;
  notificationSent?: boolean;
  needsReconciliation?: boolean;
  adminNote: string;
  reviewedBy: string;
  reviewedAt: string | null;
  createdAt: string | null;
  user: {
    _id: string;
    name: string;
    email: string;
    image: string;
    isPremium: boolean;
  } | null;
}

interface Counts {
  pending: number;
  approved: number;
  rejected: number;
  needsReconciliation: number;
}

function AdminPaymentsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { showToast } = useToast();

  const initialTab = searchParams.get("tab") === "settings" ? "settings" : "requests";
  const [activeTab, setActiveTab] = useState<"requests" | "settings">(initialTab);

  const [statusFilter, setStatusFilter] = useState<"all" | "pending" | "approved" | "rejected" | "needs_reconciliation">("pending");
  const [requests, setRequests] = useState<PaymentRequestRow[]>([]);
  const [counts, setCounts] = useState<Counts>({ pending: 0, approved: 0, rejected: 0, needsReconciliation: 0 });
  const [loading, setLoading] = useState(true);
  const [actingId, setActingId] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [rejectModalRow, setRejectModalRow] = useState<PaymentRequestRow | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [searchQuery, setSearchQuery] = useState("");

  const switchTab = (tab: "requests" | "settings") => {
    setActiveTab(tab);
    router.replace(tab === "settings" ? "/admin/payments?tab=settings" : "/admin/payments", {
      scroll: false,
    });
  };

  const loadRequests = useCallback(
    async (filter: "all" | "pending" | "approved" | "rejected" | "needs_reconciliation") => {
      const qs = filter === "all" ? "" : `?status=${filter}`;
      const res = await fetch(`/api/admin/payments${qs}`);
      if (!res.ok) throw new Error("Failed to load payment requests");
      return res.json();
    },
    [],
  );

  const fetchRequests = useCallback(async () => {
    setLoading(true);
    try {
      const data = await loadRequests(statusFilter);
      setRequests(data.requests || []);
      if (data.counts) setCounts(data.counts);
    } catch {
      showToast("Failed to load payment requests", "error");
    } finally {
      setLoading(false);
    }
  }, [loadRequests, statusFilter, showToast]);

  useEffect(() => {
    let cancelled = false;
    loadRequests(statusFilter)
      .then((data) => {
        if (cancelled) return;
        if (activeTab === "requests") {
          setRequests(data.requests || []);
        }
        if (data.counts) setCounts(data.counts);
      })
      .catch(() => {
        if (!cancelled && activeTab === "requests") {
          showToast("Failed to load payment requests", "error");
        }
      })
      .finally(() => {
        if (!cancelled && activeTab === "requests") setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, loadRequests, statusFilter, showToast]);

  const handleReview = async (
    id: string,
    action: "approve" | "reject" | "retry_fulfillment" | "retry_notification",
    adminNote = "",
  ) => {
    setActingId(id);
    try {
      const res = await fetch(`/api/admin/payments/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, adminNote }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Action failed");
      showToast(
        action === "approve"
          ? data.notificationSent
            ? "Approved! Student upgraded to Lifetime PRO."
            : "Approved and PRO activated (notification pending — use Retry Notice)."
          : action === "retry_fulfillment"
            ? "PRO fulfillment completed and verified."
            : action === "retry_notification"
              ? "Student notification sent."
              : "Payment request rejected and student notified.",
        "success",
      );
      setRejectModalRow(null);
      setRejectReason("");
      await fetchRequests();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to update request", "error");
    } finally {
      setActingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2.5">
            <CreditCard className="w-6 h-6 text-accent" />
            PRO Payments
          </h1>
          <p className="text-sm text-zinc-400 mt-1">
            Manage payment requests, pricing, UPI/WhatsApp/Razorpay options, and the live payment page toggle in one place.
          </p>
        </div>
        {activeTab === "requests" && (
          <button
            onClick={fetchRequests}
            className="px-3.5 py-2 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs font-semibold text-zinc-200 flex items-center gap-1.5 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        )}
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-zinc-800 pb-3">
        <button
          onClick={() => switchTab("requests")}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition-colors ${
            activeTab === "requests"
              ? "bg-accent text-black"
              : "text-zinc-400 hover:text-white hover:bg-zinc-800/70"
          }`}
        >
          <ListChecks className="w-4 h-4" />
          Requests
          {counts.pending > 0 && (
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                activeTab === "requests"
                  ? "bg-black/20 text-black"
                  : "bg-amber-500/20 text-amber-400"
              }`}
            >
              {counts.pending}
            </span>
          )}
        </button>

        <button
          onClick={() => switchTab("settings")}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition-colors ${
            activeTab === "settings"
              ? "bg-accent text-black"
              : "text-zinc-400 hover:text-white hover:bg-zinc-800/70"
          }`}
        >
          <Settings className="w-4 h-4" />
          Settings
        </button>
      </div>

      {activeTab === "settings" ? (
        <PaymentSettingsTab />
      ) : (
        <div className="space-y-6">
          {/* Stat Cards / Filter Tabs */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {[
              { key: "pending", label: "Pending Review", count: counts.pending, tone: "text-amber-400 border-amber-500/30 bg-amber-500/10" },
              { key: "approved", label: "Approved", count: counts.approved, tone: "text-emerald-400 border-emerald-500/30 bg-emerald-500/10" },
              { key: "rejected", label: "Rejected", count: counts.rejected, tone: "text-rose-400 border-rose-500/30 bg-rose-500/10" },
              { key: "needs_reconciliation", label: "Needs Check", count: counts.needsReconciliation, tone: "text-orange-400 border-orange-500/30 bg-orange-500/10" },
              { key: "all", label: "All Requests", count: counts.pending + counts.approved + counts.rejected, tone: "text-zinc-200 border-zinc-700 bg-zinc-900" },
            ].map((tab) => {
              const active = statusFilter === tab.key;
              return (
                <button
                  key={tab.key}
                  onClick={() => setStatusFilter(tab.key as "all" | "pending" | "approved" | "rejected" | "needs_reconciliation")}
                  className={`p-4 rounded-xl border text-left transition-all ${
                    active
                      ? `${tab.tone} ring-1 ring-white/20`
                      : "border-zinc-800 bg-zinc-900/50 text-zinc-400 hover:border-zinc-700"
                  }`}
                >
                  <div className="text-2xl font-black text-white">{tab.count}</div>
                  <div className="text-xs font-semibold uppercase tracking-wider mt-1">{tab.label}</div>
                </button>
              );
            })}
          </div>

          {/* Search Bar */}
          <div className="relative max-w-md">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by Ref ID, UTR, name, or email..."
              className="w-full pl-10 pr-9 py-2.5 rounded-xl border border-zinc-800 bg-zinc-950/80 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-accent"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Requests Table */}
          <div className="rounded-2xl border border-zinc-800 bg-zinc-950/60 overflow-hidden">
            {loading ? (
              <div className="p-12 text-center text-zinc-500 text-sm">Loading payment requests...</div>
            ) : (() => {
              const q = searchQuery.trim().toLowerCase();
              const filtered = q
                ? requests.filter((row) =>
                    [
                      row.referenceCode || "",
                      row.utrNumber || "",
                      row.user?.name || "",
                      row.user?.email || "",
                      row.note || "",
                    ].some((field) => field.toLowerCase().includes(q)),
                  )
                : requests;

              if (filtered.length === 0) {
                return (
                  <div className="p-12 text-center text-zinc-500 text-sm">
                    {q
                      ? `No payment requests match "${searchQuery.trim()}".`
                      : `No ${statusFilter === "all" ? "" : statusFilter} payment requests found.`}
                  </div>
                );
              }

              return (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-zinc-900/80 text-[11px] uppercase tracking-wider text-zinc-400 border-b border-zinc-800">
                    <tr>
                      <th className="px-5 py-3.5">Student</th>
                      <th className="px-5 py-3.5">Amount / Ref / UTR</th>
                      <th className="px-5 py-3.5">Proof</th>
                      <th className="px-5 py-3.5">Status</th>
                      <th className="px-5 py-3.5">Submitted</th>
                      <th className="px-5 py-3.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {filtered.map((row) => (
                      <tr key={row._id} className="hover:bg-zinc-900/40 transition-colors">
                        <td className="px-5 py-4">
                          <div className="font-semibold text-white">{row.user?.name || "Deleted User"}</div>
                          <div className="text-xs text-zinc-400">{row.user?.email || "—"}</div>
                          {row.note && (
                            <div className="text-[11px] text-zinc-500 mt-1 italic">&ldquo;{row.note}&rdquo;</div>
                          )}
                        </td>
                        <td className="px-5 py-4">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-amber-400">{row.amountLabel}</span>
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border ${
                              row.method === "razorpay_checkout"
                                ? "bg-blue-500/15 border-blue-500/30 text-blue-300"
                                : row.method === "whatsapp_upi"
                                  ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-300"
                                  : "bg-zinc-800 border-zinc-700 text-zinc-300"
                            }`}>
                              {row.method === "razorpay_checkout"
                                ? "Razorpay"
                                : row.method === "whatsapp_upi"
                                  ? "WhatsApp"
                                  : "UPI QR"}
                            </span>
                            {row.referenceCode && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/25 font-mono text-[10px] font-bold text-amber-300 select-all">
                                {row.referenceCode}
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-xs text-zinc-200 mt-1 select-all">
                            UTR: {row.utrNumber}
                          </div>
                        </td>
                        <td className="px-5 py-4">
                          {row.screenshotUrl ? (
                            <button
                              onClick={() => setPreviewImage(row.screenshotUrl)}
                              className="inline-flex items-center gap-1.5 text-xs text-accent hover:underline"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              View Screenshot
                            </button>
                          ) : (
                            <span className="text-xs text-zinc-600">No screenshot</span>
                          )}
                        </td>
                        <td className="px-5 py-4">
                          {row.status === "pending" && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-400 border border-amber-500/30">
                              <Clock className="w-3 h-3" /> Pending
                            </span>
                          )}
                          {row.status === "approved" && (
                            <div className="space-y-1">
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                                <CheckCircle2 className="w-3 h-3" /> Approved
                              </span>
                              {row.fulfillmentStatus === "failed" && (
                                <div className="text-[10px] font-bold text-rose-400">
                                  Fulfillment failed{row.fulfillmentLastError ? `: ${row.fulfillmentLastError}` : ""}
                                </div>
                              )}
                              {row.fulfillmentStatus === "processing" && (
                                <div className="text-[10px] font-bold text-amber-400">
                                  Processing...
                                </div>
                              )}
                              {row.needsReconciliation && row.fulfillmentStatus === "fulfilled" && (
                                <div className="text-[10px] font-bold text-orange-400">
                                  No active PRO on account
                                </div>
                              )}
                              {row.fulfillmentStatus === "fulfilled" && !row.notificationSent && row.method === "upi_request" && (
                                <div className="text-[10px] text-amber-300">
                                  Notice pending
                                </div>
                              )}
                            </div>
                          )}
                          {row.status === "rejected" && (
                            <div>
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-500/15 text-rose-400 border border-rose-500/30">
                                <XCircle className="w-3 h-3" /> Rejected
                              </span>
                              {row.adminNote && (
                                <p className="text-[11px] text-zinc-500 mt-1 max-w-[180px] truncate" title={row.adminNote}>
                                  {row.adminNote}
                                </p>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-5 py-4 text-xs text-zinc-400 whitespace-nowrap">
                          {row.createdAt ? new Date(row.createdAt).toLocaleString() : "—"}
                        </td>
                        <td className="px-5 py-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            {row.status === "pending" ? (
                              <>
                                <button
                                  onClick={() => handleReview(row._id, "approve")}
                                  disabled={actingId === row._id}
                                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors disabled:opacity-50"
                                >
                                  {actingId === row._id ? "..." : "Approve PRO"}
                                </button>
                                <button
                                  onClick={() => {
                                    setRejectModalRow(row);
                                    setRejectReason("");
                                  }}
                                  disabled={actingId === row._id}
                                  className="px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-400 border border-rose-500/30 text-xs font-bold transition-colors disabled:opacity-50"
                                >
                                  Reject
                                </button>
                              </>
                            ) : (
                              <div className="flex flex-col items-end gap-1.5">
                                {row.method === "upi_request" && row.needsReconciliation && row.user && (
                                  <button
                                    onClick={() => handleReview(row._id, "retry_fulfillment")}
                                    disabled={actingId === row._id}
                                    className="px-2.5 py-1 rounded-lg bg-orange-500/20 hover:bg-orange-500/30 text-orange-300 border border-orange-500/30 text-[11px] font-bold transition-colors disabled:opacity-50"
                                  >
                                    {actingId === row._id ? "..." : "Retry Fulfillment"}
                                  </button>
                                )}
                                {row.method === "upi_request" &&
                                  ((row.status === "approved" && row.fulfillmentStatus === "fulfilled") ||
                                    row.status === "rejected") &&
                                  !row.notificationSent &&
                                  row.user && (
                                    <button
                                      onClick={() => handleReview(row._id, "retry_notification")}
                                      disabled={actingId === row._id}
                                      className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 text-[11px] font-bold transition-colors disabled:opacity-50"
                                    >
                                      {actingId === row._id ? "..." : "Retry Notice"}
                                    </button>
                                  )}
                                <span className="text-[11px] text-zinc-500">
                                  {row.reviewedBy ? `By ${row.reviewedBy}` : "Reviewed"}
                                </span>
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Screenshot Preview Modal */}
      {previewImage && (
        <div
          className="fixed inset-0 z-[100] bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setPreviewImage(null)}
        >
          <div className="relative max-w-2xl w-full" onClick={(e) => e.stopPropagation()}>
            <button
              onClick={() => setPreviewImage(null)}
              className="absolute -top-10 right-0 text-zinc-300 hover:text-white flex items-center gap-1 text-xs font-bold"
            >
              <X className="w-4 h-4" /> Close
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={previewImage}
              alt="Payment Screenshot"
              className="w-full max-h-[80vh] object-contain rounded-xl border border-zinc-700 bg-zinc-950"
            />
          </div>
        </div>
      )}

      {/* Reject Reason Modal */}
      {rejectModalRow && (
        <div
          className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setRejectModalRow(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-zinc-700 bg-zinc-900 p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg font-bold text-white">Reject Payment Request</h3>
            <p className="text-xs text-zinc-400">
              UTR <span className="font-mono text-zinc-200">{rejectModalRow.utrNumber}</span> by{" "}
              <span className="text-zinc-200">{rejectModalRow.user?.email || "Deleted User"}</span>. Add an optional reason sent to the student:
            </p>
            <textarea
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="e.g., UTR not found in bank statement or screenshot unclear"
              className="w-full rounded-lg border border-zinc-700 bg-black/50 px-3 py-2 text-sm text-white focus:outline-none focus:border-rose-500"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setRejectModalRow(null)}
                className="px-4 py-2 rounded-lg text-xs font-semibold text-zinc-300 bg-zinc-800 hover:bg-zinc-700"
              >
                Cancel
              </button>
              <button
                onClick={() => handleReview(rejectModalRow._id, "reject", rejectReason)}
                disabled={actingId === rejectModalRow._id}
                className="px-4 py-2 rounded-lg text-xs font-bold text-white bg-rose-600 hover:bg-rose-500 disabled:opacity-50"
              >
                {actingId === rejectModalRow._id ? "Rejecting..." : "Confirm Reject"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function AdminPaymentsPage() {
  return (
    <Suspense
      fallback={
        <div className="p-12 text-center text-sm text-zinc-500">
          Loading PRO Payments...
        </div>
      }
    >
      <AdminPaymentsContent />
    </Suspense>
  );
}
