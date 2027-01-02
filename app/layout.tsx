import type { Metadata } from "next";
import { Suspense } from "react";
import { CUSTOM_TRACKING_ENABLED } from "@/lib/features";
import { Inter, Outfit, JetBrains_Mono, Lora } from "next/font/google";
import "./globals.css";
import { AuthProvider } from "./providers";
import { ToastProvider } from "./context/ToastContext";
import { ThemeProvider } from "./context/ThemeContext";
import ClientTracker from "./components/ClientTracker";
import MaintenanceGate from "./components/MaintenanceGate";
import { getSiteSettings } from "@/lib/settings";
import { GoogleTagManager } from "@next/third-parties/google";
import { GlobalNotificationObserver } from "./components/GlobalNotificationObserver";
import ProgressBarProvider from "./components/ProgressBarProvider";
import { SafeVercelAnalytics } from "./components/SafeVercelAnalytics";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const outfit = Outfit({ subsets: ["latin"], variable: "--font-outfit" });
const jetbrainsMono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono" });
const lora = Lora({ subsets: ["latin"], variable: "--font-lora" });

export async function generateMetadata(): Promise<Metadata> {
  const config = await getSiteSettings();
  const isIndexed = config.public_indexing !== false;
  const siteTitle = (config.site_title as string) || "CSWITHBS";
  const siteTagline =
    (config.site_tagline as string) || "Academic Portfolio & Study Materials";

  const fullDescription = siteTagline;

  return {
    metadataBase: new URL("https://www.cswithbs.com"),
    title: {
      default: `${siteTitle} | ${siteTagline}`,
      template: `%s | ${siteTitle}`,
    },
    description: fullDescription,
    openGraph: {
      title: siteTitle,
      description: siteTagline,
      url: "https://www.cswithbs.com",
      siteName: siteTitle,
      locale: "en_US",
      type: "website",
    },
    twitter: {
      card: "summary_large_image",
      title: siteTitle,
      description: siteTagline,
    },
    robots: {
      index: isIndexed,
      follow: true,
    },
    verification: {
      google: "LGlet2ea5c-cEiDOaxycV-yBBJYjISLFCKOfIms_800",
    },
  };
}

const GTM_ID = "GTM-TNZK4B27";

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const themeInitScript = `(function(){try{var p=location.pathname||'';if(p.startsWith('/admin')||p.startsWith('/writers-hub')){document.documentElement.dataset.theme='dark';return;}var t=localStorage.getItem('cswithbs_theme_v2');document.documentElement.dataset.theme=(t==='dark')?'dark':'light';}catch(e){document.documentElement.dataset.theme='light';}})();`;

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body
        className={`${inter.variable} ${outfit.variable} ${jetbrainsMono.variable} ${lora.variable} antialiased font-sans bg-background text-foreground`}
      >
        <noscript>
          <iframe
            src={`https://www.googletagmanager.com/ns.html?id=${GTM_ID}`}
            height="0"
            width="0"
            style={{ display: "none", visibility: "hidden" }}
          />
        </noscript>
        <GoogleTagManager gtmId={GTM_ID} />
        <SafeVercelAnalytics />
        <ProgressBarProvider />
        <ThemeProvider>
          <AuthProvider>
            <ToastProvider>
              <GlobalNotificationObserver />
              {CUSTOM_TRACKING_ENABLED && (
                <Suspense fallback={null}>
                  <ClientTracker />
                </Suspense>
              )}
              <MaintenanceGate>{children}</MaintenanceGate>
            </ToastProvider>
          </AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
