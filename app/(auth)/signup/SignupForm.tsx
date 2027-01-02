"use client";

import { AuthLayout, AuthInput } from "../../components/AuthLayout";
import { Button } from "../../components/ui/Button";
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";

interface SignupFormProps {
  registrationEnabled: boolean;
}

export function SignupForm({ registrationEnabled }: SignupFormProps) {
  const [formData, setFormData] = useState({
    name: "",
    email: "",
    password: "",
  });
  const [newsletterOptIn, setNewsletterOptIn] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const [newsletterNote, setNewsletterNote] = useState("");
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData((prev) => ({ ...prev, [e.target.name]: e.target.value }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError("");

    try {
      const res = await fetch("/api/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...formData, newsletterOptIn }),
      });

      if (res.ok) {
        const regData = (await res.json().catch(() => ({}))) as {
          newsletterConfirmationStatus?: string;
        };
        const confStatus = regData.newsletterConfirmationStatus || "not_requested";
        let redirectAfterLogin = "/";
        if (newsletterOptIn) {
          if (confStatus === "sent") {
            setNewsletterNote(
              "Account created! Check your inbox for your optional newsletter confirmation link.",
            );
          } else if (confStatus === "already_confirmed") {
            setNewsletterNote("Account created!");
          } else if (confStatus === "disabled" || confStatus === "preview" || confStatus === "no_provider" || confStatus === "provider_error") {
            setNewsletterNote(
              "Account created! We couldn't send the optional newsletter confirmation email right now — you can retry anytime in your profile.",
            );
            redirectAfterLogin = "/profile";
          } else {
            setNewsletterNote(
              "Account created! You can review your newsletter preferences anytime in your profile.",
            );
          }
        }
        setSuccess(true);
        // Auto login (succeeds independently of newsletter email delivery)
        const loginRes = await signIn("credentials", {
          email: formData.email,
          password: formData.password,
          redirect: false,
        });

        if (loginRes?.error) {
          // Fallback if auto-login fails
          router.push("/login");
        } else {
          router.push(redirectAfterLogin);
        }
      } else {
        const data = await res.json();
        setError(data.error || "Registration failed");
        setLoading(false); // Stop loading if error
      }
    } catch {
      setError("Something went wrong");
      setLoading(false);
    }
    // Note: We don't set loading(false) on success because we are redirecting
  };

  if (!registrationEnabled) {
    return (
      <AuthLayout
        title="Registration Closed"
        subtitle="We aren't accepting new members at this time."
      >
        <div className="bg-amber-500/10 border border-amber-500/20 p-8 rounded-2xl text-center space-y-4">
          <div className="text-4xl">🔐</div>
          <p className="text-zinc-400 text-sm leading-relaxed">
            Public registration is currently disabled by the administrator. If
            you believe this is an error, please contact the site owner.
          </p>
          <div className="pt-4">
            <Link href="/login">
              <Button variant="outline" className="w-full">
                Back to Sign In
              </Button>
            </Link>
          </div>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Create Account"
      subtitle="Join the CSwithBS community today"
    >
      <div className="flex flex-col gap-3 mb-6">
        <Button
          variant="outline"
          className="w-full relative"
          onClick={() => signIn("google", { callbackUrl: "/" })}
        >
          <svg className="h-5 w-5 absolute left-4" viewBox="0 0 24 24">
            <path
              d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
              fill="#4285F4"
            />
            <path
              d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              fill="#34A853"
            />
            <path
              d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
              fill="#FBBC05"
            />
            <path
              d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
              fill="#EA4335"
            />
          </svg>
          Sign up with Google
        </Button>
      </div>

      <div className="relative mb-6">
        <div className="absolute inset-0 flex items-center">
          <span className="w-full border-t border-white/10 light:border-border" />
        </div>
        <div className="relative flex justify-center text-xs uppercase">
          <span className="bg-[#000000] light:bg-card px-2 text-zinc-500 light:text-muted">
            Or continue with
          </span>
        </div>
      </div>
      {success ? (
        <div className="text-center p-6 bg-green-500/10 border border-green-500/20 rounded-lg">
          <h3 className="text-xl font-bold text-green-500 mb-2">
            Account Created!
          </h3>
          <p className="text-zinc-400">
            {newsletterNote || "Signing you in..."}
          </p>
        </div>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
          <AuthInput
            label="Full Name"
            type="text"
            name="name"
            value={formData.name}
            onChange={handleChange}
            placeholder="John Doe"
          />

          <AuthInput
            label="Email"
            type="email"
            name="email"
            value={formData.email}
            onChange={handleChange}
            placeholder="john@example.com"
          />

          <AuthInput
            label="Password"
            type="password"
            name="password"
            value={formData.password}
            onChange={handleChange}
            placeholder="••••••••"
          />

          <label className="flex items-start gap-2.5 text-xs text-zinc-400 light:text-muted cursor-pointer select-none pt-1">
            <input
              type="checkbox"
              name="newsletterOptIn"
              checked={newsletterOptIn}
              onChange={(e) => setNewsletterOptIn(e.target.checked)}
              className="mt-0.5 rounded border-white/20 accent-accent"
            />
            <span>
              Email me new study notes, course updates and occasional greetings.
              I’ll confirm by email.
            </span>
          </label>

          {error && (
            <div className="text-red-500 text-sm bg-red-500/10 p-2 rounded border border-red-500/20">
              {error}
            </div>
          )}

          <Button
            variant="primary"
            className="w-full mt-2"
            size="lg"
            isLoading={loading}
          >
            {loading ? "Creating..." : "Create Account"}
          </Button>

          <p className="text-center text-sm text-zinc-500 light:text-muted mt-4">
            Already have an account?{" "}
            <Link
              href="/login"
              className="font-medium text-white light:text-foreground hover:text-accent transition-colors"
            >
              Sign in
            </Link>
          </p>
        </form>
      )}
    </AuthLayout>
  );
}
