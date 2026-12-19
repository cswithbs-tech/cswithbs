import { Container } from "../../components/ui/Container";
import { ContactForm } from "../../components/ContactForm";
import { Suspense } from "react";
import { Metadata } from "next";
import {
  Mail,
  Globe,
  User,
  Facebook,
  Linkedin,
  GraduationCap,
  MapPin,
} from "lucide-react";

export const metadata: Metadata = {
  title: "Contact | Buddhadev Sasmal",
  description:
    "Get in touch with Professor Buddhadev Sasmal for academic collaborations, student queries, or website feedback.",
};

export default function ContactPage() {
  return (
    <div className="bg-[#050505] light:bg-background min-h-screen pt-24 pb-20 font-sans text-zinc-300 light:text-[#37332E] selection:bg-accent/30 selection:text-white light:selection:text-foreground transition-colors">
      <Container>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 lg:gap-24 mb-16">
          {/* Left Column: Contact Info */}
          <div className="flex flex-col justify-center">
            <h1 className="text-4xl md:text-5xl lg:text-[4rem] font-serif font-medium text-white light:text-foreground mb-12 leading-tight">
              Get in Touch.
            </h1>

            <div className="space-y-10">
              {/* Academic & Personal Contact */}
              <div className="flex items-start gap-4">
                <div className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-xl bg-white/5 light:bg-card border border-white/10 light:border-border text-accent transition-colors hover:bg-accent/10 hover:border-accent/30">
                  <Mail className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-lg font-serif font-medium text-white light:text-foreground mb-1">
                    Academic & Personal Inquiry
                  </h3>
                  <p className="text-zinc-400 light:text-muted mb-2 text-sm leading-relaxed max-w-xs">
                    For research, students, and personal messages.
                  </p>
                  {/* UPDATE HERE: Change your personal/academic email below */}
                  <a
                    href="mailto:buddhadev.sasmal.2529@gmail.com"
                    className="text-white light:text-foreground hover:text-accent font-medium transition-colors"
                  >
                    buddhadev.sasmal.2529@gmail.com
                  </a>
                </div>
              </div>

              {/* Website Related Contact */}
              <div className="flex items-start gap-4">
                <div className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-xl bg-white/5 light:bg-card border border-white/10 light:border-border text-zinc-300 light:text-foreground transition-colors hover:bg-white/10 light:hover:bg-surface-elevated hover:border-white/30">
                  <Globe className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-lg font-serif font-medium text-white light:text-foreground mb-1">
                    Website & Technical Support
                  </h3>
                  <p className="text-zinc-400 light:text-muted mb-2 text-sm leading-relaxed max-w-xs">
                    For reporting site issues or technical feedback.
                  </p>
                  <a
                    href="mailto:support@cswithbs.com"
                    className="text-white light:text-foreground hover:text-accent font-medium transition-colors"
                  >
                    support@cswithbs.com
                  </a>
                </div>
              </div>

              {/* Office / Location */}
              <div className="flex items-start gap-4">
                <div className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-xl bg-white/5 light:bg-card border border-white/10 light:border-border text-accent transition-colors hover:bg-white/10 light:hover:bg-surface-elevated hover:border-white/30">
                  <MapPin className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-lg font-serif font-medium text-white light:text-foreground mb-1">
                    Academic Office
                  </h3>
                  {/* UPDATE HERE: Change your physical address below */}
                  <p className="text-zinc-400 light:text-muted mb-2 text-sm leading-relaxed max-w-xs">
                    Midnapore, Paschim Medinipur
                    <br />
                    West Bengal, 721129, India
                  </p>
                </div>
              </div>

              {/* Professional Socials */}
              <div className="flex items-start gap-4 pt-4 border-t border-white/10 light:border-border">
                <div className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-xl bg-white/5 light:bg-card border border-white/10 light:border-border text-white light:text-foreground">
                  <User className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-lg font-serif font-medium text-white light:text-foreground mb-3">
                    Professional Networks
                  </h3>
                  <div className="flex gap-4">
                    {/* UPDATE HERE: Put your Google Scholar link in the href="#" below */}
                    <a
                      href="https://scholar.google.com/citations?user=qE2uisoAAAAJ&hl=en"
                      className="flex items-center justify-center w-10 h-10 rounded-full bg-white/5 light:bg-card border border-white/10 light:border-border text-zinc-400 light:text-muted hover:text-white light:hover:text-foreground hover:bg-accent/20 hover:border-accent/50 transition-all"
                      title="Google Scholar"
                    >
                      <GraduationCap className="w-5 h-5" />
                    </a>
                    {/* UPDATE HERE: Put your LinkedIn link in the href="#" below */}
                    <a
                      href="https://www.linkedin.com/in/buddhadev-sasmal-391346159/"
                      className="flex items-center justify-center w-10 h-10 rounded-full bg-white/5 light:bg-card border border-white/10 light:border-border text-zinc-400 light:text-muted hover:text-white light:hover:text-foreground hover:bg-accent/20 hover:border-accent/50 transition-all"
                      title="LinkedIn"
                    >
                      <Linkedin className="w-5 h-5" />
                    </a>
                    {/* UPDATE HERE: Put your Facebook link in the href="#" below */}
                    <a
                      href="https://www.facebook.com/share/1ExjhBinXw/"
                      className="flex items-center justify-center w-10 h-10 rounded-full bg-white/5 light:bg-card border border-white/10 light:border-border text-zinc-400 light:text-muted hover:text-white light:hover:text-foreground hover:bg-accent/20 hover:border-accent/50 transition-all"
                      title="Facebook"
                    >
                      <Facebook className="w-5 h-5" />
                    </a>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Contact Form */}
          <div className="flex lg:justify-end">
            <div className="w-full max-w-lg bg-white/5 light:bg-card backdrop-blur-2xl rounded-3xl border border-white/10 light:border-border p-8 md:p-10 shadow-2xl light:shadow-lg relative overflow-hidden">
              {/* Glassmorphism Background Gradients */}
              <div className="absolute top-0 right-0 w-64 h-64 bg-accent/10 rounded-full blur-[80px] pointer-events-none"></div>
              <div className="absolute bottom-0 left-0 w-64 h-64 bg-zinc-800/30 light:bg-accent/5 rounded-full blur-[80px] pointer-events-none"></div>

              <div className="relative z-10">
                <h2 className="text-3xl font-serif font-medium text-white light:text-foreground mb-6">
                  Need Support?
                </h2>
                <p className="text-zinc-400 light:text-muted mb-8 text-sm">
                  Raise a ticket below and we will get back to you.
                </p>
                <Suspense fallback={<div className="h-96 flex items-center justify-center text-zinc-500 light:text-muted">Loading form...</div>}>
                  <ContactForm />
                </Suspense>
              </div>
            </div>
          </div>
        </div>
      </Container>
    </div>
  );
}
