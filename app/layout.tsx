import type { Metadata } from "next";
import { NavBar } from "@/components/NavBar";
import "./globals.css";

// The layout reads the session cookie (NavBar) and the app reads live
// database/runtime state, so no page should be prerendered at build time.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "AI Production Incident Investigator",
  description: "AI-assisted root-cause investigation for simulated production incidents.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-950 text-slate-100">
        <NavBar />
        {children}
      </body>
    </html>
  );
}
