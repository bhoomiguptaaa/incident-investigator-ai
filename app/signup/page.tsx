import Link from "next/link";
import { Suspense } from "react";
import { SignupForm } from "@/components/SignupForm";

export default function SignupPage() {
  return (
    <main className="flex min-h-[calc(100vh-4rem)] items-center justify-center px-4 py-12 sm:px-6">
      <section className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-900/40 p-6 shadow-2xl shadow-black/20 sm:p-8">
        <div className="mb-6 flex flex-col gap-1.5">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-50">Sign up</h1>
          <p className="text-sm text-slate-400">
            Create an account to upload your own incidents and run investigations on them.
          </p>
        </div>

        <Suspense fallback={<p className="text-sm text-slate-400">Loading signup form...</p>}>
          <SignupForm />
        </Suspense>

        <div className="mt-6 flex flex-col gap-2 border-t border-slate-800 pt-4 text-sm text-slate-400">
          <p>
            Already have an account?{" "}
            <Link
              href="/login"
              className="rounded font-medium text-sky-400 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              Log in
            </Link>
          </p>
          <Link
            href="/"
            className="self-start rounded font-medium text-sky-400 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            Continue as guest
          </Link>
        </div>
      </section>
    </main>
  );
}
