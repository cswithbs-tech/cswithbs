import type { Metadata } from "next";
import { Container } from "@/app/components/ui/Container";
import { getSiteSettings } from "@/lib/settings";
import {
  isRazorpayApiConfigured,
  parseProPaymentConfig,
} from "@/lib/pro-settings";
import { PricingClient } from "./PricingClient";

export const revalidate = 60;

export const metadata: Metadata = {
  title: "CSwithBS PRO | Lifetime Access",
  description:
    "Upgrade to CSwithBS Lifetime PRO for permanent access to premium notes, exam solutions, and downloadable revision PDFs.",
};

export default async function PricingPage() {
  const settings = await getSiteSettings();
  const config = parseProPaymentConfig(settings);
  const razorpayConfigured = isRazorpayApiConfigured();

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
