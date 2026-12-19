import Link from "next/link";
import { getCurrentUser } from "@/lib/auth/server-component-context";
import { SignOutButton } from "@/components/SignOutButton";
import { NavLink } from "@/components/NavLink";
import { isDemoMode } from "@/lib/config/demo-mode";

const LINKS = [
  { href: "/", label: "Dashboard" },
  { href: "/incidents", label: "Incidents" },
  { href: "/incidents/upload", label: "Upload", requiresAuth: true },
  { href: "/evaluation", label: "Evaluation" },
  { href: "/observability", label: "Observability" },
  { href: "/about", label: "About" },
];

export async function NavBar() {
  const user = await getCurrentUser();
  const demo = isDemoMode();

  return (
    <header className="sticky top-0 z-10 border-b border-slate-800 bg-slate-950/90 backdrop-blur">
      <nav className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6 sm:py-4">
        <Link href="/" className="flex shrink-0 items-center gap-2 font-semibold text-slate-100">
          <span className="inline-block h-2.5 w-2.5 rounded-full bg-sky-400" aria-hidden />
          AI Incident Investigator
        </Link>
        {demo ? (
          <span
            title="Demo mode: pre-seeded incidents and deterministic mock AI fallback when live Gemini is unavailable."
            className="shrink-0 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-amber-300"
          >
            Demo · pre-seeded data
          </span>
        ) : null}
        <div className="ml-auto flex min-w-0 flex-wrap items-center gap-1 text-sm">
          {LINKS.filter((link) => !link.requiresAuth || user).map((link) => (
            <NavLink key={link.href} href={link.href} label={link.label} />
          ))}
          {user ? (
            <div className="ml-1 flex items-center gap-2 border-l border-slate-800 pl-3 sm:ml-2">
              <span className="max-w-[9rem] truncate text-xs text-slate-400 sm:max-w-none">{user.email}</span>
              <SignOutButton />
            </div>
          ) : (
            <Link
              href="/login"
              className="ml-1 rounded-md border border-slate-600 bg-slate-800 px-3 py-1.5 font-medium text-slate-100 transition-colors hover:border-slate-500 hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 sm:ml-2"
            >
              Log in
            </Link>
          )}
        </div>
      </nav>
    </header>
  );
}
