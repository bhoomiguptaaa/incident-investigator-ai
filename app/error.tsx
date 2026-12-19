"use client";

import Link from "next/link";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  console.error("Page render failed:", error);
  return (
    <main className="mx-auto flex max-w-3xl flex-col items-center gap-4 px-6 py-20 text-center">
      <h1 className="text-xl font-semibold text-slate-50">Something went wrong</h1>
      <p className="max-w-md text-sm text-slate-400">
        This page could not load its data. The incident store or AI provider may be temporarily unavailable.
        Try again, or go back to the dashboard.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={() => reset()}
          className="rounded-md bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400"
        >
          Try again
        </button>
        <Link
          href="/"
          className="rounded-md border border-slate-700 bg-slate-900 px-4 py-2 text-sm font-medium text-slate-200 transition-colors hover:border-slate-500"
        >
          Back to dashboard
        </Link>
      </div>
    </main>
  );
}
