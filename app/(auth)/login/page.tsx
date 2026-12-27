"use client";

import { AuthLayout, AuthInput } from "../../components/AuthLayout";
import { Button } from "../../components/ui/Button";
import Link from "next/link";
import { signIn } from "next-auth/react";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

const LOGIN_ERROR_MESSAGES: Record<string, string> = {
  RegistrationClosed:
    "Registration is currently closed by the administrator.",
  OAuthEmailMissing:
    "Your social account did not provide an email address.",
  UnverifiedEmail:
    "Please verify your email address with your social provider before signing in.",
  CredentialsSignin: "Invalid email or password.",
  OAuthAccountNotLinked:
    "This email is already associated with another sign-in method.",
  OAuthSignin: "Could not start social sign-in. Please try again.",
  OAuthCallback: "Social sign-in failed. Please try again.",
  OAuthCreateAccount:
    "Could not create your account from this social provider.",
  AccessDenied: "Access denied. You do not have permission to sign in.",
  Configuration:
    "Authentication is temporarily unavailable. Please try again later.",
  Verification: "The sign-in link is invalid or has expired.",
  SessionRequired: "Please sign in to continue.",
  Default: "Unable to sign in. Please try again.",
};

function getSafeCallbackUrl(raw: string | null): string {
  if (!raw) return "/";
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    trimmed.includes("\\") ||
    /[\u0000-\u001F\u007F]/.test(trimmed)
  ) {
    return "/";
  }
  try {
    const parsed = new URL(trimmed, "http://localhost");
    if (
      parsed.origin !== "http://localhost" ||
      parsed.pathname.startsWith("//") ||
      parsed.pathname === "/login" ||
      parsed.pathname.startsWith("/login/")
    ) {
      return "/";
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}

function getSafeErrorMessage(urlError: string | null): string {
  if (!urlError) return "";
  return Object.prototype.hasOwnProperty.call(LOGIN_ERROR_MESSAGES, urlError)
    ? LOGIN_ERROR_MESSAGES[urlError]
    : LOGIN_ERROR_MESSAGES.Default;
}

function LoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const searchParams = useSearchParams();
  const callbackUrl = getSafeCallbackUrl(searchParams.get("callbackUrl"));
  const displayedError = error || getSafeErrorMessage(searchParams.get("error"));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError("");

    try {
      const res = await signIn("credentials", {
        email,
        password,
        callbackUrl,
        redirect: false,
      });

      if (res?.error) {
        setError("Invalid email or password");
      } else {
        router.push(callbackUrl);
      }
    } catch {
      setError("Something went wrong");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title="Welcome Back"
      subtitle="Sign in to your account to continue"
    >
      <div className="flex flex-col gap-3 mb-6">
        <Button
          variant="outline"
          className="w-full relative"
          onClick={() => signIn("google", { callbackUrl })}
        >
          {/* Google Icon */}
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
          Sign in with Google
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

      <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
        <AuthInput
          label="Email"
          type="email"
          value={email}
          onChange={(e: any) => setEmail(e.target.value)}
          placeholder="john@example.com"
        />

        <div className="space-y-1">
          <AuthInput
            label="Password"
            type="password"
            value={password}
            onChange={(e: any) => setPassword(e.target.value)}
            placeholder="••••••••"
          />
          <div className="flex justify-end">
            <Link
              href="#"
              className="text-sm font-medium text-muted hover:text-accent transition-colors"
            >
              Forgot password?
            </Link>
          </div>
        </div>

        {displayedError && (
          <div className="text-red-500 text-sm bg-red-500/10 p-2 rounded border border-red-500/20">
            {displayedError}
          </div>
        )}

        <Button
          variant="primary"
          className="w-full mt-2"
          size="lg"
          isLoading={loading}
        >
          {loading ? "Verifying..." : "Sign In"}
        </Button>

        <p className="text-center text-sm text-zinc-500 light:text-muted mt-4">
          Don't have an account?{" "}
          <Link
            href="/signup"
            className="font-medium text-white light:text-foreground hover:text-accent transition-colors"
          >
            Sign up
          </Link>
        </p>
      </form>
    </AuthLayout>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <AuthLayout
          title="Welcome Back"
          subtitle="Sign in to your account to continue"
        >
          <div className="h-64" />
        </AuthLayout>
      }
    >
      <LoginForm />
    </Suspense>
  );
}
