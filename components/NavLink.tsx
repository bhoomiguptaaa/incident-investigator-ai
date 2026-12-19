"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

function isActivePath(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  if (href === "/incidents") {
    return pathname === "/incidents" || (pathname.startsWith("/incidents/") && pathname !== "/incidents/upload");
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function NavLink({ href, label }: { href: string; label: string }) {
  const pathname = usePathname();
  const active = isActivePath(pathname, href);

  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={
        active
          ? "rounded-md bg-slate-800 px-3 py-1.5 font-medium text-slate-50 ring-1 ring-slate-700"
          : "rounded-md px-3 py-1.5 text-slate-300 transition-colors hover:bg-slate-800/70 hover:text-slate-50"
      }
    >
      {label}
    </Link>
  );
}
