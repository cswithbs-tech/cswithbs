import type { Metadata } from "next";
import { Container } from "@/app/components/ui/Container";
import { getSiteSettings } from "@/lib/settings";
import {
  isRazorpayApiConfigured,
  parseProPaymentConfig,
  sanitizePublicProConfig,
} from "@/lib/pro-settings";
import { RAZORPAY_ENABLED } from "@/lib/features";
import { PricingClient } from "./PricingClient";

export const revalidate = 60;

export async function generateMetadata(): Promise<Metadata> {
  const settings = await getSiteSettings();
  const rawConfig = parseProPaymentConfig(settings);
  const paymentsEnabled = rawConfig.paymentsEnabled === true;
  return {
    title: "CSwithBS PRO | Lifetime Access",
    description:
      "Upgrade to CSwithBS Lifetime PRO for permanent access to premium notes, exam solutions, and downloadable revision PDFs.",
    robots: {
      index: paymentsEnabled,
      follow: true,
    },
  };
}

export default async function PricingPage() {
  const settings = await getSiteSettings();
  const rawConfig = parseProPaymentConfig(settings);
  const config = sanitizePublicProConfig(rawConfig, RAZORPAY_ENABLED);
  const razorpayConfigured =
    RAZORPAY_ENABLED && config.paymentsEnabled && isRazorpayApiConfigured();

  return (
    <div className="min-h-screen bg-background text-foreground pt-24 pb-24">
      <Container>
        <PricingClient
          config={config}
          razorpayConfigured={razorpayConfigured}
        />
      </Container>
    </div>
  );
}
