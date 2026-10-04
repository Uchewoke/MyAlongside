"use client";

import Link from "next/link";
import { useState } from "react";
import { Mail, ArrowRight, ArrowLeft, Loader2, CheckCircle2 } from "lucide-react";
import { API_BASE } from "@/lib/constants";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [sentMessage, setSentMessage] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    if (!email) {
      setError("Please enter your email address.");
      return;
    }

    setIsLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/auth/forgot-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        setError(
          typeof data.error === "string"
            ? data.error
            : res.status === 429
            ? "Too many attempts. Please wait a few minutes and try again."
            : "Something went wrong. Please try again."
        );
        setIsLoading(false);
        return;
      }

      setSentMessage(
        typeof data.message === "string"
          ? data.message
          : "If an account exists for that email, we've sent a link to reset your password."
      );
    } catch {
      setError("Something went wrong. Please try again.");
    }
    setIsLoading(false);
  };

  if (sentMessage) {
    return (
      <div className="w-full max-w-md space-y-8">
        <div>
          <CheckCircle2 className="h-10 w-10 text-brand-600" />
          <h1 className="mt-4 text-3xl font-extrabold text-stone-900">Check your email</h1>
          <p className="mt-2 text-sm text-stone-500">{sentMessage}</p>
          <p className="mt-2 text-sm text-stone-500">
            The link expires in 30 minutes. Don&apos;t see it? Check your spam folder.
          </p>
        </div>
        <Link href="/login" className="btn-primary w-full justify-center text-base !py-3.5">
          <ArrowLeft className="h-4 w-4" />
          Back to sign in
        </Link>
      </div>
    );
  }

  return (
    <div className="w-full max-w-md space-y-8">
      <div>
        <h1 className="text-3xl font-extrabold text-stone-900">Forgot your password?</h1>
        <p className="mt-2 text-sm text-stone-500">
          Enter the email you signed up with and we&apos;ll send you a link to reset it.
        </p>
      </div>

      <form onSubmit={handleSubmit} noValidate className="space-y-5">
        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        <div className="space-y-1.5">
          <label htmlFor="email" className="text-sm font-medium text-stone-700">
            Email address
          </label>
          <div className="relative">
            <Mail className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
            <input
              id="email"
              type="email"
              autoComplete="email"
              required
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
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
              Send reset link
              <ArrowRight className="h-4 w-4" />
            </>
          )}
        </button>
      </form>

      <p className="text-center text-sm text-stone-500">
        Remembered it?{" "}
        <Link href="/login" className="font-semibold text-brand-600 hover:text-brand-700">
          Back to sign in
        </Link>
      </p>
    </div>
  );
}
