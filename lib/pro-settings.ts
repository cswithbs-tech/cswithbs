export interface ProPaymentConfig {
  paymentsEnabled: boolean;
  priceLabel: string;
  originalPriceLabel: string;
  billingNote: string;
  upiEnabled: boolean;
  upiId: string;
  upiQrUrl: string;
  whatsappEnabled: boolean;
  whatsappNumber: string;
  whatsappMessage: string;
  razorpayEnabled: boolean;
  razorpayUrl: string;
}

export const DEFAULT_PRO_WHATSAPP_MESSAGE =
  "Hi! I would like to upgrade to CSwithBS Lifetime PRO.";

export const DEFAULT_PRO_CONFIG: ProPaymentConfig = {
  paymentsEnabled: false,
  priceLabel: "₹199",
  originalPriceLabel: "",
  billingNote: "One-time · Lifetime Access",
  upiEnabled: true,
  upiId: "",
  upiQrUrl: "",
  whatsappEnabled: true,
  whatsappNumber: "",
  whatsappMessage: DEFAULT_PRO_WHATSAPP_MESSAGE,
  razorpayEnabled: false,
  razorpayUrl: "",
};

/**
 * Normalizes global Site Settings into a strongly typed PRO payment configuration.
 */
export function parseProPaymentConfig(
  settings: Record<string, unknown> | null | undefined,
): ProPaymentConfig {
  const s = settings || {};
  const asBool = (val: unknown, fallback: boolean) =>
    typeof val === "boolean" ? val : val === undefined ? fallback : Boolean(val);
  const asStr = (val: unknown, fallback: string) =>
    typeof val === "string" && val.trim().length > 0 ? val.trim() : fallback;

  return {
    paymentsEnabled: asBool(s.payments_enabled, DEFAULT_PRO_CONFIG.paymentsEnabled),
    priceLabel: asStr(s.pro_price_label, DEFAULT_PRO_CONFIG.priceLabel),
    originalPriceLabel: typeof s.pro_original_price_label === "string" ? s.pro_original_price_label.trim() : "",
    billingNote: asStr(s.pro_billing_note, DEFAULT_PRO_CONFIG.billingNote),
    upiEnabled: asBool(s.pro_upi_enabled, DEFAULT_PRO_CONFIG.upiEnabled),
    upiId: typeof s.pro_upi_id === "string" ? s.pro_upi_id.trim() : "",
    upiQrUrl: typeof s.pro_upi_qr_url === "string" ? s.pro_upi_qr_url.trim() : "",
    whatsappEnabled: asBool(s.pro_whatsapp_enabled, DEFAULT_PRO_CONFIG.whatsappEnabled),
    whatsappNumber: typeof s.pro_whatsapp_number === "string" ? s.pro_whatsapp_number.replace(/[^\d+]/g, "") : "",
    whatsappMessage: asStr(s.pro_whatsapp_message, DEFAULT_PRO_CONFIG.whatsappMessage),
    razorpayEnabled: asBool(s.pro_razorpay_enabled, DEFAULT_PRO_CONFIG.razorpayEnabled),
    razorpayUrl: typeof s.pro_razorpay_url === "string" ? s.pro_razorpay_url.trim() : "",
  };
}

/**
 * Strips private payment destination details (UPI ID, QR URL, WhatsApp number,
 * Razorpay URL) from public responses whenever payments or that method are off.
 */
export function sanitizePublicProConfig(
  config: ProPaymentConfig,
  razorpayFeatureEnabled: boolean,
): ProPaymentConfig {
  const showUpi = config.paymentsEnabled && config.upiEnabled;
  const showWhatsapp = config.paymentsEnabled && config.whatsappEnabled;
  const showRazorpay =
    razorpayFeatureEnabled && config.paymentsEnabled && config.razorpayEnabled;

  return {
    ...config,
    upiEnabled: showUpi,
    upiId: showUpi ? config.upiId : "",
    upiQrUrl: showUpi ? config.upiQrUrl : "",
    whatsappEnabled: showWhatsapp,
    whatsappNumber: showWhatsapp ? config.whatsappNumber : "",
    razorpayEnabled: showRazorpay,
    razorpayUrl: showRazorpay ? config.razorpayUrl : "",
  };
}

export function buildWhatsappPaymentUrl(
  config: ProPaymentConfig,
  userEmail?: string | null,
  userName?: string | null,
): string | null {
  const digitsOnly = config.whatsappNumber.replace(/\D/g, "");
  if (!digitsOnly) return null;

  const lines = [config.whatsappMessage];
  if (config.priceLabel) lines.push(`Plan: CSwithBS Lifetime PRO (${config.priceLabel})`);
  if (userName) lines.push(`Name: ${userName}`);
  if (userEmail) lines.push(`Registered Email: ${userEmail}`);

  return `https://wa.me/${digitsOnly}?text=${encodeURIComponent(lines.join("\n"))}`;
}

const STRICT_INR_LABEL_REGEX = /^\s*(?:₹|INR\s*)?(\d+(?:\.\d{1,2})?)\s*$/i;

/**
 * Strictly parses a price label such as "₹199", "INR 199", or "199.50"
 * into integer paise. Returns null if the string is ambiguous or invalid
 * (preventing bugs like "₹199.50" -> 19950 INR or "₹199 (was ₹499)" -> 199499 INR).
 */
export function parseProPriceToPaise(priceLabel: string): number | null {
  if (typeof priceLabel !== "string") return null;
  const cleaned = priceLabel.replace(/,/g, "").trim();
  const match = cleaned.match(STRICT_INR_LABEL_REGEX);
  if (!match) return null;
  const inr = Number(match[1]);
  if (!Number.isFinite(inr) || inr < 1) return null;
  return Math.round(inr * 100);
}

/**
 * Extracts exact INR numeric string (e.g. "199" or "199.50") for UPI deep links.
 */
export function parseProAmountForUpi(priceLabel: string): string | null {
  const paise = parseProPriceToPaise(priceLabel);
  if (paise === null) return null;
  return paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2);
}

/**
 * Extracts integer INR amount in paise from priceLabel (e.g., "₹199" -> 19900 paise).
 * Falls back to 19900 paise (₹199) only if label cannot be parsed.
 */
export function getProAmountInPaise(priceLabel: string): number {
  return parseProPriceToPaise(priceLabel) ?? 199 * 100;
}

export function isRazorpayApiConfigured(): boolean {
  return Boolean(
    process.env.RAZORPAY_KEY_ID?.trim() &&
      process.env.RAZORPAY_KEY_SECRET?.trim(),
  );
}

export function getRazorpayMode(keyId?: string | null): "test" | "live" {
  return String(keyId || "").startsWith("rzp_live_") ? "live" : "test";
}

/**
 * Generates a deterministic short reference code tied to a user's ID
 * (e.g. "CSWBS-F9EBC8") so UPI bank notes and admin records match effortlessly.
 */
export function getPaymentReferenceCode(userId?: string | null): string {
  const cleaned = String(userId || "").replace(/[^a-zA-Z0-9]/g, "");
  if (!cleaned) return "CSWBS-PRO";
  return `CSWBS-${cleaned.slice(-6).toUpperCase()}`;
}

export interface ProAccessUserLike {
  isPremium?: boolean | null;
  roles?: string[] | null;
  premiumExpiryDate?: Date | string | null;
}

const PRIVILEGED_ROLES = new Set(["ADMIN", "SUPER_ADMIN", "WRITER"]);

export function hasActiveProAccess(user?: ProAccessUserLike | null): boolean {
  if (!user) return false;
  const roles = Array.isArray(user.roles)
    ? user.roles.map((r) => String(r).toUpperCase())
    : [];
  if (roles.some((r) => PRIVILEGED_ROLES.has(r))) return true;

  const flaggedPro = Boolean(user.isPremium) || roles.includes("PREMIUM");
  if (!flaggedPro) return false;

  if (user.premiumExpiryDate) {
    const expiry = new Date(user.premiumExpiryDate);
    if (!Number.isNaN(expiry.getTime()) && expiry.getTime() <= Date.now()) {
      return false;
    }
  }
  return true;
}

export interface ResourceItemLike {
  url?: string;
  isPremium?: boolean;
  [key: string]: unknown;
}

/**
 * Strips raw URLs from premium resources whenever the viewer is not entitled to PRO.
 */
export function sanitizeResourcesForViewer<T extends ResourceItemLike>(
  resources: T[] | undefined | null,
  canAccessPremium: boolean,
): T[] {
  if (!Array.isArray(resources)) return [];
  return resources.map((r) =>
    r?.isPremium && !canAccessPremium ? { ...r, url: "" } : r,
  );
}
