"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Eye, EyeOff, Lock, ArrowRight, Loader2, CheckCircle2 } from "lucide-react";
import { API_BASE } from "@/lib/constants";

export default function ResetPasswordPage() {
  // null = not read yet, "" = missing from the URL
  const [token, setToken] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [form, setForm] = useState({ password: "", confirm: "" });
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setToken(params.get("token") ?? "");
    // Keep the token out of browser history and Referer headers.
    window.history.replaceState(null, "", "/reset-password");
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    if (form.password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (form.password !== form.confirm) {
      setError("Passwords don't match.");
      return;
    }

    setIsLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/auth/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password: form.password }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        setError(
          typeof data.error === "string" ? data.error : "Something went wrong. Please try again."
        );
        setIsLoading(false);
        return;
      }

      setDone(true);
    } catch {
      setError("Something went wrong. Please try again.");
    }
    setIsLoading(false);
  };

  if (token === null) {
    return null;
  }

  if (done) {
    return (
      <div className="w-full max-w-md space-y-8">
        <div>
          <CheckCircle2 className="h-10 w-10 text-brand-600" />
          <h1 className="mt-4 text-3xl font-extrabold text-stone-900">Password updated</h1>
          <p className="mt-2 text-sm text-stone-500">
            Your password has been changed and you&apos;ve been signed out everywhere else. Sign in
            with your new password to continue.
          </p>
        </div>
        <Link href="/login" className="btn-primary w-full justify-center text-base !py-3.5">
          Sign in
          <ArrowRight className="h-4 w-4" />
        </Link>
      </div>
    );
  }

  if (!token) {
    return (
      <div className="w-full max-w-md space-y-8">
        <div>
          <h1 className="text-3xl font-extrabold text-stone-900">Invalid reset link</h1>
          <p className="mt-2 text-sm text-stone-500">
            This link is missing its reset code. Please request a new one.
          </p>
        </div>
        <Link href="/forgot-password" className="btn-primary w-full justify-center text-base !py-3.5">
          Request a new link
          <ArrowRight className="h-4 w-4" />
        </Link>
      </div>
    );
  }

  return (
    <div className="w-full max-w-md space-y-8">
      <div>
        <h1 className="text-3xl font-extrabold text-stone-900">Choose a new password</h1>
        <p className="mt-2 text-sm text-stone-500">Use at least 8 characters.</p>
      </div>

      <form onSubmit={handleSubmit} noValidate className="space-y-5">
        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}{" "}
            {error.includes("expired") && (
              <Link href="/forgot-password" className="font-semibold underline">
                Request a new link
              </Link>
            )}
          </div>
        )}

        <div className="space-y-1.5">
          <label htmlFor="password" className="text-sm font-medium text-stone-700">
            New password
          </label>
          <div className="relative">
            <Lock className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
            <input
              id="password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={128}
              placeholder="••••••••"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              className="input-field pl-10 pr-10"
            />
            <button
              type="button"
              className="absolute right-3.5 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-600"
              onClick={() => setShowPassword(!showPassword)}
              aria-label={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="confirm" className="text-sm font-medium text-stone-700">
            Confirm new password
          </label>
          <div className="relative">
            <Lock className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
            <input
              id="confirm"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              required
              maxLength={128}
              placeholder="••••••••"
              value={form.confirm}
              onChange={(e) => setForm({ ...form, confirm: e.target.value })}
              className="input-field pl-10"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={isLoading}
          className="btn-primary w-full justify-center text-base !py-3.5"
        >
          {isLoading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <>
              Update password
              <ArrowRight className="h-4 w-4" />
            </>
          )}
        </button>
      </form>
    </div>
  );
}
