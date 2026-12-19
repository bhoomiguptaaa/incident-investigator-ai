import Link from "next/link";
import { getCurrentUser } from "@/lib/auth/server-component-context";
import { SignOutButton } from "@/components/SignOutButton";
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
      <nav className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 py-4">
        <Link href="/" className="flex items-center gap-2 font-semibold text-slate-100">
          <span className="inline-block h-2.5 w-2.5 rounded-full bg-sky-400" aria-hidden />
          AI Incident Investigator
        </Link>
        {demo ? (
          <span
            title="Demo mode: pre-seeded incidents and deterministic mock AI fallback when live Gemini is unavailable."
            className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-amber-300"
          >
            Demo · pre-seeded data
          </span>
        ) : null}
        <div className="flex items-center gap-1 text-sm">
          {LINKS.filter((link) => !link.requiresAuth || user).map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="rounded-md px-3 py-1.5 text-slate-300 transition-colors hover:bg-slate-800/70 hover:text-slate-50"
            >
              {link.label}
            </Link>
          ))}
          {user ? (
            <div className="ml-2 flex items-center gap-2 border-l border-slate-800 pl-3">
              <span className="text-xs text-slate-400">{user.email}</span>
              <SignOutButton />
            </div>
          ) : (
            <Link
              href="/login"
              className="ml-2 rounded-md border-l border-slate-800 px-3 py-1.5 pl-3 text-slate-300 transition-colors hover:bg-slate-800/70 hover:text-slate-50"
            >
              Log in
            </Link>
          )}
        </div>
      </nav>
    </header>
  );
}
