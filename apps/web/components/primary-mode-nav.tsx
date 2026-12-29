"use client";

import Link from "next/link";
import { GraduationCap, LayoutDashboard } from "lucide-react";

export function PrimaryModeNav({
  active,
}: {
  active: "personal" | "courses";
}) {
  return (
    <nav
      aria-label="Primary sections"
      className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-xl border border-surface-800 bg-surface-900/70 p-1"
    >
      <Link
        href="/dashboard"
        aria-current={active === "personal" ? "page" : undefined}
        className={`inline-flex min-h-9 items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-primary-400 ${
          active === "personal"
            ? "bg-surface-800 text-surface-100 shadow-xs"
            : "text-surface-400 hover:bg-surface-800/50 hover:text-surface-200"
        }`}
      >
        <LayoutDashboard size={14} aria-hidden="true" />
        <span>Personal</span>
      </Link>
      <Link
        href="/courses"
        aria-current={active === "courses" ? "page" : undefined}
        className={`inline-flex min-h-9 items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-primary-400 ${
          active === "courses"
            ? "border border-warm-400/35 bg-warm-400/15 text-warm-200"
            : "text-surface-400 hover:bg-surface-800/50 hover:text-surface-200"
        }`}
      >
        <GraduationCap size={14} aria-hidden="true" />
        <span>Courses</span>
      </Link>
    </nav>
  );
}
