"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

const INPUT_CLASS =
  "w-full rounded-md border border-slate-600 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 transition-colors hover:border-slate-500 focus:border-sky-400 focus:outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900";

const PRIMARY_BUTTON_CLASS =
  "inline-flex items-center justify-center gap-2 rounded-md bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900 disabled:cursor-not-allowed disabled:opacity-60";

const SECONDARY_BUTTON_CLASS =
  "inline-flex items-center justify-center gap-2 rounded-md border border-slate-600 bg-slate-900 px-4 py-2 text-sm font-medium text-slate-100 transition-colors hover:border-slate-500 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900 disabled:cursor-not-allowed disabled:opacity-60";

interface LoginFormProps {
  demoEnabled?: boolean;
  demoEmail?: string;
}

export function LoginForm({ demoEnabled = false, demoEmail }: LoginFormProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [demoSubmitting, setDemoSubmitting] = useState(false);
  const [showResetHelp, setShowResetHelp] = useState(false);

  const busy = submitting || demoSubmitting;

  function redirectAfterAuth() {
    // Only follow same-origin, absolute-path "next" values — an unvalidated redirect target
    // would let ?next=https://evil.com send a just-authenticated user off-site.
    const next = searchParams.get("next");
    const safeNext =
      next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\")
        ? next
        : "/incidents";
    router.push(safeNext);
    router.refresh();
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        setError(body?.error ?? "Login failed. Please try again.");
        return;
      }
      redirectAfterAuth();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDemoLogin() {
    setError(null);
    setDemoSubmitting(true);
    try {
      const response = await fetch("/api/auth/demo", { method: "POST" });
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        setError(body?.error ?? "Demo login failed. Please try again.");
        return;
      }
      redirectAfterAuth();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setDemoSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="login-email" className="text-xs font-medium text-slate-200">
          Email
        </label>
        <input
          id="login-email"
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          required
          placeholder="you@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={INPUT_CLASS}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="login-password" className="text-xs font-medium text-slate-200">
            Password
          </label>
          <button
            type="button"
            onClick={() => setShowResetHelp((value) => !value)}
            aria-expanded={showResetHelp}
            className="rounded text-xs font-medium text-sky-400 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            Forgot password?
          </button>
        </div>
        <div className="relative">
          <input
            id="login-password"
            name="password"
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            required
            placeholder="Enter your password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={`${INPUT_CLASS} pr-16`}
          />
          <button
            type="button"
            onClick={() => setShowPassword((value) => !value)}
            aria-label={showPassword ? "Hide password" : "Show password"}
            aria-pressed={showPassword}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded px-2 py-1 text-xs font-medium text-slate-300 transition-colors hover:text-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            {showPassword ? "Hide" : "Show"}
          </button>
        </div>
        {showResetHelp ? (
          <p className="rounded-md border border-slate-700 bg-slate-950/50 px-3 py-2 text-xs text-slate-300">
            Password reset is not available in this deployment. If demo login is available, use it;
            otherwise create a new account.
          </p>
        ) : null}
      </div>

      <div aria-live="polite" aria-atomic="true" className="min-h-[1.25rem]">
        {error ? <p className="text-sm text-rose-400">{error}</p> : null}
      </div>

      <button type="submit" disabled={busy} className={PRIMARY_BUTTON_CLASS}>
        {submitting ? (
          <>
            <span
              aria-hidden="true"
              className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
            />
            Logging in...
          </>
        ) : (
          "Log in"
        )}
      </button>

      {demoEnabled ? (
        <div className="flex flex-col gap-2 rounded-lg border border-slate-800 bg-slate-950/40 p-3">
          <button type="button" onClick={handleDemoLogin} disabled={busy} className={SECONDARY_BUTTON_CLASS}>
            {demoSubmitting ? (
              <>
                <span
                  aria-hidden="true"
                  className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
                />
                Logging in as demo user...
              </>
            ) : (
              "Log in as demo user"
            )}
          </button>
          {demoEmail ? (
            <p className="text-center text-xs text-slate-400">
              Demo account: <span className="text-slate-300">{demoEmail}</span>
            </p>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
