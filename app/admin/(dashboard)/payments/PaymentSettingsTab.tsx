"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  CreditCard,
  Upload,
  RefreshCw,
  Clock,
  User,
  ShieldAlert,
} from "lucide-react";
import { useToast } from "@/app/context/ToastContext";
import { DEFAULT_PRO_CONFIG } from "@/lib/pro-settings";

interface SettingMeta {
  value: unknown;
  updatedBy?: string;
  updatedAt?: string;
}

interface ProFormState {
  payments_enabled: boolean;
  pro_price_label: string;
  pro_original_price_label: string;
  pro_billing_note: string;
  pro_upi_enabled: boolean;
  pro_upi_id: string;
  pro_upi_qr_url: string;
  pro_whatsapp_enabled: boolean;
  pro_whatsapp_number: string;
  pro_whatsapp_message: string;
  pro_razorpay_enabled: boolean;
  pro_razorpay_url: string;
}

const Toggle = ({
  active,
  onChange,
  disabled,
}: {
  active: boolean;
  onChange: (v: boolean) => void;
  disabled: boolean;
}) => (
  <button
    type="button"
    onClick={() => onChange(!active)}
    disabled={disabled}
    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-accent focus:ring-offset-2 focus:ring-offset-black ${
      active ? "bg-accent" : "bg-zinc-700"
    } ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
  >
    <span
      className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform shadow-md ${
        active ? "translate-x-6" : "translate-x-1"
      }`}
    />
  </button>
);

const INITIAL_FORM: ProFormState = {
  payments_enabled: false,
  pro_price_label: DEFAULT_PRO_CONFIG.priceLabel,
  pro_original_price_label: "",
  pro_billing_note: DEFAULT_PRO_CONFIG.billingNote,
  pro_upi_enabled: true,
  pro_upi_id: "",
  pro_upi_qr_url: "",
  pro_whatsapp_enabled: true,
  pro_whatsapp_number: "",
  pro_whatsapp_message: DEFAULT_PRO_CONFIG.whatsappMessage,
  pro_razorpay_enabled: false,
  pro_razorpay_url: "",
};

export function PaymentSettingsTab() {
  const router = useRouter();
  const { data: session } = useSession();
  const { showToast } = useToast();

  const sessionRoles = Array.isArray((session?.user as { roles?: string[] } | undefined)?.roles)
    ? ((session?.user as { roles?: string[] }).roles || []).map((r) => String(r).toUpperCase())
    : [];
  const isSuperAdmin = sessionRoles.includes("SUPER_ADMIN");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploadingQr, setUploadingQr] = useState(false);
  const [metadata, setMetadata] = useState<Record<string, SettingMeta>>({});
  const [originalState, setOriginalState] = useState<ProFormState>(INITIAL_FORM);
  const [formState, setFormState] = useState<ProFormState>(INITIAL_FORM);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/admin/settings")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("Failed"))))
      .then((data: Record<string, SettingMeta>) => {
        if (cancelled) return;
        setMetadata(data);
        const loaded: ProFormState = {
          payments_enabled: Boolean(data.payments_enabled?.value),
          pro_price_label:
            typeof data.pro_price_label?.value === "string" && data.pro_price_label.value
              ? data.pro_price_label.value
              : DEFAULT_PRO_CONFIG.priceLabel,
          pro_original_price_label:
            typeof data.pro_original_price_label?.value === "string"
              ? data.pro_original_price_label.value
              : "",
          pro_billing_note:
            typeof data.pro_billing_note?.value === "string" && data.pro_billing_note.value
              ? data.pro_billing_note.value
              : DEFAULT_PRO_CONFIG.billingNote,
          pro_upi_enabled:
            data.pro_upi_enabled?.value !== undefined
              ? Boolean(data.pro_upi_enabled.value)
              : true,
          pro_upi_id:
            typeof data.pro_upi_id?.value === "string" ? data.pro_upi_id.value : "",
          pro_upi_qr_url:
            typeof data.pro_upi_qr_url?.value === "string" ? data.pro_upi_qr_url.value : "",
          pro_whatsapp_enabled:
            data.pro_whatsapp_enabled?.value !== undefined
              ? Boolean(data.pro_whatsapp_enabled.value)
              : true,
          pro_whatsapp_number:
            typeof data.pro_whatsapp_number?.value === "string"
              ? data.pro_whatsapp_number.value
              : "",
          pro_whatsapp_message:
            typeof data.pro_whatsapp_message?.value === "string" &&
            data.pro_whatsapp_message.value
              ? data.pro_whatsapp_message.value
              : DEFAULT_PRO_CONFIG.whatsappMessage,
          pro_razorpay_enabled: Boolean(data.pro_razorpay_enabled?.value),
          pro_razorpay_url:
            typeof data.pro_razorpay_url?.value === "string"
              ? data.pro_razorpay_url.value
              : "",
        };
        setOriginalState(loaded);
        setFormState(loaded);
      })
      .catch(() => {
        if (!cancelled) showToast("Failed to load payment settings", "error");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [showToast]);

  const hasChanges = useMemo(() => {
    const keys = Object.keys(formState) as Array<keyof ProFormState>;
    return keys.some((key) => formState[key] !== originalState[key]);
  }, [formState, originalState]);

  const updateField = <K extends keyof ProFormState>(key: K, value: ProFormState[K]) => {
    setFormState((prev) => ({ ...prev, [key]: value }));
  };

  const handleQrUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingQr(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("folder", "general");
      const res = await fetch("/api/upload", { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Upload failed");
      updateField("pro_upi_qr_url", String(data.url || ""));
      showToast("QR image uploaded. Remember to click Save Settings.", "success");
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : "Failed to upload QR image",
        "error",
      );
    } finally {
      setUploadingQr(false);
      e.target.value = "";
    }
  };

  const saveChanges = async () => {
    if (!isSuperAdmin) {
      showToast("Only a Super Admin can modify payment settings.", "error");
      return;
    }
    setSaving(true);
    try {
      const keys = (Object.keys(formState) as Array<keyof ProFormState>).filter(
        (key) => formState[key] !== originalState[key],
      );

      for (const key of keys) {
        const res = await fetch("/api/admin/settings", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key, value: formState[key] }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || `Failed to update ${key}`);
        }
        setOriginalState((prev) => ({ ...prev, [key]: formState[key] }));
        setMetadata((prev) => ({
          ...prev,
          [key]: {
            value: data.value,
            updatedBy: data.updatedBy,
            updatedAt: data.updatedAt,
          },
        }));
      }

      showToast("Payment settings saved successfully", "success");
      router.refresh();
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : "Failed to save payment settings",
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  const latestAudit = useMemo(() => {
    const relevantKeys = Object.keys(INITIAL_FORM);
    const items = relevantKeys
      .map((k) => metadata[k])
      .filter((s): s is SettingMeta => Boolean(s?.updatedAt))
      .sort(
        (a, b) =>
          new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime(),
      );
    return items[0] || null;
  }, [metadata]);

  if (loading) {
    return (
      <div className="p-12 rounded-2xl border border-zinc-800 bg-zinc-950/60 text-center text-sm text-zinc-500">
        Loading payment settings...
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-amber-500/20 bg-zinc-900/40 p-6 space-y-6">
      <div>
        <h2 className="text-lg font-bold text-white flex items-center gap-2">
          <CreditCard size={18} className="text-amber-400" />
          CSwithBS PRO &amp; Payments (Lifetime)
        </h2>
        <p className="text-zinc-400 text-sm mt-1">
          Control whether the live <code className="text-accent font-mono text-xs">/pricing</code> page is active or falls back to the &ldquo;PRO is coming soon!&rdquo; alert.
        </p>
      </div>

      {!isSuperAdmin && (
        <div className="p-3.5 rounded-xl border border-amber-500/30 bg-amber-500/10 flex items-center gap-2.5 text-xs text-amber-300">
          <ShieldAlert size={16} className="shrink-0" />
          <span>Read-only view: Only a <strong>Super Admin</strong> can modify payment configuration.</span>
        </div>
      )}

      {/* Master Toggle */}
      <div className="flex items-center justify-between gap-4 p-4 rounded-xl border border-zinc-800 bg-black/40">
        <div>
          <h3 className="text-sm font-bold text-white">Enable Payment Page</h3>
          <p className="text-xs text-zinc-400 mt-0.5">
            {formState.payments_enabled
              ? "ON — Clicking PRO buttons opens /pricing with your enabled payment methods."
              : "OFF — Clicking PRO buttons shows the \"PRO is coming soon! Stay tuned.\" alert."}
          </p>
        </div>
        <Toggle
          active={formState.payments_enabled}
          onChange={(v) => updateField("payments_enabled", v)}
          disabled={saving}
        />
      </div>

      {/* Plan Pricing */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider">
            Display Price
          </label>
          <input
            type="text"
            value={formState.pro_price_label}
            onChange={(e) => updateField("pro_price_label", e.target.value)}
            placeholder="₹199"
            className="w-full bg-black/50 border border-zinc-700 rounded-lg px-4 py-2 text-sm text-zinc-200 focus:outline-none focus:border-accent/50 transition-all"
          />
        </div>
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider">
            Original Price (Optional)
          </label>
          <input
            type="text"
            value={formState.pro_original_price_label}
            onChange={(e) => updateField("pro_original_price_label", e.target.value)}
            placeholder="₹499"
            className="w-full bg-black/50 border border-zinc-700 rounded-lg px-4 py-2 text-sm text-zinc-200 focus:outline-none focus:border-accent/50 transition-all"
          />
        </div>
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider">
            Billing Note
          </label>
          <input
            type="text"
            value={formState.pro_billing_note}
            onChange={(e) => updateField("pro_billing_note", e.target.value)}
            placeholder="One-time · Lifetime Access"
            className="w-full bg-black/50 border border-zinc-700 rounded-lg px-4 py-2 text-sm text-zinc-200 focus:outline-none focus:border-accent/50 transition-all"
          />
        </div>
      </div>

      {/* Method 1: UPI QR + In-Site Request Form */}
      <div className="p-4 rounded-xl border border-zinc-800 bg-black/30 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-bold text-white">
              UPI QR + In-Site Request Form (₹0 fee)
            </h3>
            <p className="text-xs text-zinc-500">
              Students pay via UPI, enter UTR/screenshot, and you approve in the Requests tab.
            </p>
          </div>
          <Toggle
            active={formState.pro_upi_enabled}
            onChange={(v) => updateField("pro_upi_enabled", v)}
            disabled={saving}
          />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider">
              UPI ID
            </label>
            <input
              type="text"
              value={formState.pro_upi_id}
              onChange={(e) => updateField("pro_upi_id", e.target.value)}
              placeholder="yourname@upi"
              className="w-full bg-black/50 border border-zinc-700 rounded-lg px-4 py-2 text-sm text-zinc-200 font-mono focus:outline-none focus:border-accent/50 transition-all"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider">
              UPI QR Code Image URL
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={formState.pro_upi_qr_url}
                onChange={(e) => updateField("pro_upi_qr_url", e.target.value)}
                placeholder="https://..."
                className="flex-1 bg-black/50 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:border-accent/50 transition-all"
              />
              <label className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors">
                <Upload size={13} />
                {uploadingQr ? "..." : "Upload"}
                <input
                  type="file"
                  accept="image/*"
                  onChange={handleQrUpload}
                  className="hidden"
                  disabled={uploadingQr}
                />
              </label>
            </div>
          </div>
        </div>
        {formState.pro_upi_qr_url && (
          <div className="flex items-center gap-3 pt-1">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={formState.pro_upi_qr_url}
              alt="UPI QR Preview"
              className="w-16 h-16 rounded-lg object-contain bg-white p-1 border border-zinc-700"
            />
            <span className="text-xs text-zinc-400">QR preview</span>
          </div>
        )}
      </div>

      {/* Method 2: WhatsApp + UPI */}
      <div className="p-4 rounded-xl border border-zinc-800 bg-black/30 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-bold text-white">
              WhatsApp + UPI Support (₹0 fee)
            </h3>
            <p className="text-xs text-zinc-500">
              Opens WhatsApp pre-filled with the student&apos;s name, email, and plan.
            </p>
          </div>
          <Toggle
            active={formState.pro_whatsapp_enabled}
            onChange={(v) => updateField("pro_whatsapp_enabled", v)}
            disabled={saving}
          />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider">
              WhatsApp Number (with country code)
            </label>
            <input
              type="text"
              value={formState.pro_whatsapp_number}
              onChange={(e) => updateField("pro_whatsapp_number", e.target.value)}
              placeholder="919876543210"
              className="w-full bg-black/50 border border-zinc-700 rounded-lg px-4 py-2 text-sm text-zinc-200 font-mono focus:outline-none focus:border-accent/50 transition-all"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider">
              Pre-filled Greeting
            </label>
            <input
              type="text"
              value={formState.pro_whatsapp_message}
              onChange={(e) => updateField("pro_whatsapp_message", e.target.value)}
              placeholder={DEFAULT_PRO_CONFIG.whatsappMessage}
              className="w-full bg-black/50 border border-zinc-700 rounded-lg px-4 py-2 text-sm text-zinc-200 focus:outline-none focus:border-accent/50 transition-all"
            />
          </div>
        </div>
      </div>

      {/* Method 3: Razorpay Checkout */}
      <div className="p-4 rounded-xl border border-zinc-800 bg-black/30 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-bold text-white">
              Razorpay In-Page Checkout (Automated)
            </h3>
            <p className="text-xs text-zinc-500">
              When <code className="text-accent font-mono text-[11px]">RAZORPAY_KEY_ID</code> &amp; <code className="text-accent font-mono text-[11px]">RAZORPAY_KEY_SECRET</code> are set in env vars, the site opens Razorpay&apos;s in-page popup and auto-upgrades students immediately.
            </p>
          </div>
          <Toggle
            active={formState.pro_razorpay_enabled}
            onChange={(v) => updateField("pro_razorpay_enabled", v)}
            disabled={saving}
          />
        </div>
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider">
            Fallback Hosted Payment Page URL (Optional)
          </label>
          <input
            type="url"
            value={formState.pro_razorpay_url}
            onChange={(e) => updateField("pro_razorpay_url", e.target.value)}
            placeholder="https://pages.razorpay.com/..."
            className="w-full bg-black/50 border border-zinc-700 rounded-lg px-4 py-2 text-sm text-zinc-200 focus:outline-none focus:border-accent/50 transition-all"
          />
          <p className="text-[11px] text-zinc-500">
            Only used if server API keys are not configured. To switch Razorpay accounts later, simply replace the two env vars and restart/redeploy.
          </p>
        </div>
      </div>

      {/* Save / Discard Footer */}
      <div className="pt-4 border-t border-zinc-800 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4 text-[10px] uppercase tracking-widest text-zinc-500 font-medium">
          {latestAudit?.updatedAt ? (
            <>
              <span className="flex items-center gap-1.5">
                <Clock size={12} className="text-zinc-600" />
                Last updated{" "}
                {new Date(latestAudit.updatedAt).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
              {latestAudit.updatedBy && (
                <span className="flex items-center gap-1.5">
                  <User size={12} className="text-zinc-600" />
                  By {latestAudit.updatedBy}
                </span>
              )}
            </>
          ) : (
            <span>No changes saved yet</span>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          {hasChanges && (
            <button
              type="button"
              onClick={() => setFormState(originalState)}
              disabled={saving}
              className="px-4 py-2 text-xs font-semibold text-zinc-300 bg-zinc-800 hover:bg-zinc-700 rounded-lg transition-colors disabled:opacity-50"
            >
              Discard
            </button>
          )}
          <button
            type="button"
            onClick={saveChanges}
            disabled={!hasChanges || saving || !isSuperAdmin}
            className="px-5 py-2 text-xs font-bold text-black bg-accent hover:bg-accent-hover rounded-lg transition-colors flex items-center gap-2 disabled:opacity-50"
          >
            {saving ? (
              <>
                <RefreshCw size={13} className="animate-spin" /> Saving...
              </>
            ) : (
              "Save Settings"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
