"use client";

import { AuthLayout, AuthInput } from "../../components/AuthLayout";
import { Button } from "../../components/ui/Button";
import Link from "next/link";
import { signIn } from "next-auth/react";
import { useState, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlError = searchParams.get('error');

  useEffect(() => {
    if (urlError === 'RegistrationClosed') {
        setError("Registration is currently closed by the administrator.");
    } else if (urlError) {
        setError(urlError);
    }
  }, [urlError]);

  const handleSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      setLoading(true);
      setError('');

      try {
          const res = await signIn('credentials', {
              email,
              password,
              redirect: false,
          });

          if (res?.error) {
              setError("Invalid email or password");
          } else {
              router.push('/');
          }
      } catch (err) {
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
                onClick={() => signIn('google', { callbackUrl: '/' })}
            >
                {/* Google Icon */}
                <svg className="h-5 w-5 absolute left-4" viewBox="0 0 24 24">
                    <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
                    <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
                    <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
                    <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
                </svg>
                Sign in with Google
            </Button>

        </div>

        <div className="relative mb-6">
            <div className="absolute inset-0 flex items-center">
                <span className="w-full border-t border-white/10 light:border-border" />
            </div>
            <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-[#000000] light:bg-card px-2 text-zinc-500 light:text-muted">Or continue with</span>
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
                    <Link href="#" className="text-sm font-medium text-muted hover:text-accent transition-colors">
                        Forgot password?
                    </Link>
                </div>
            </div>

            {error && (
                <div className="text-red-500 text-sm bg-red-500/10 p-2 rounded border border-red-500/20">{error}</div>
            )}

            <Button variant="primary" className="w-full mt-2" size="lg" isLoading={loading}>
                {loading ? 'Verifying...': 'Sign In'}
            </Button>
            
            <p className="text-center text-sm text-zinc-500 light:text-muted mt-4">
                Don't have an account?{' '}
                <Link href="/signup" className="font-medium text-white light:text-foreground hover:text-accent transition-colors">
                    Sign up
                </Link>
            </p>
        </form>
    </AuthLayout>
  );
}
