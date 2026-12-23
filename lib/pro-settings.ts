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

/**
 * Extracts integer INR amount from priceLabel (e.g., "₹199" -> 19900 paise).
 * Falls back to 19900 paise (₹199) if label has no valid positive number.
 */
export function getProAmountInPaise(priceLabel: string): number {
  const digits = priceLabel.replace(/[^\d]/g, "");
  const inr = parseInt(digits, 10);
  if (!Number.isFinite(inr) || inr < 1) {
    return 199 * 100;
  }
  return inr * 100;
}

export function isRazorpayApiConfigured(): boolean {
  return Boolean(
    process.env.RAZORPAY_KEY_ID?.trim() &&
      process.env.RAZORPAY_KEY_SECRET?.trim(),
  );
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
