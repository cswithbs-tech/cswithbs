import { Header } from "../components/Header";
import { Footer } from "../components/Footer";
import { FeedbackCard } from "../components/ui/FeedbackCard";
import { WelcomeModal } from "../components/WelcomeModal";
import { NewsletterOptInPrompt } from "../components/NewsletterOptInPrompt";

export default function MainLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <>
      <Header />
      <main className="flex-1">
        {children}
      </main>
      <Footer />
      <FeedbackCard />
      <WelcomeModal />
      <NewsletterOptInPrompt />
    </>
  );
}
