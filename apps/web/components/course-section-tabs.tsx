"use client";

import Link from "next/link";
import { BookOpen, ClipboardCheck } from "lucide-react";

export function CourseSectionTabs({
  workspaceId,
  active,
}: {
  workspaceId: string;
  active: "classwork" | "assignments";
}) {
  return (
    <nav
      aria-label="Course sections"
      className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-xl border border-surface-800 bg-surface-900/60 p-1"
    >
      <Link
        href={`/workspaces/${workspaceId}/classwork`}
        aria-current={active === "classwork" ? "page" : undefined}
        className={`inline-flex min-h-8 items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-primary-400 ${
          active === "classwork"
            ? "bg-surface-800 text-surface-100"
            : "text-surface-400 hover:bg-surface-800/50 hover:text-surface-200"
        }`}
      >
        <BookOpen size={13} aria-hidden="true" />
        <span>Today’s classwork</span>
      </Link>
      <Link
        href={`/workspaces/${workspaceId}/assignments`}
        aria-current={active === "assignments" ? "page" : undefined}
        className={`inline-flex min-h-8 items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-primary-400 ${
          active === "assignments"
            ? "border border-warm-400/35 bg-warm-400/15 text-warm-200"
            : "text-surface-400 hover:bg-surface-800/50 hover:text-surface-200"
        }`}
      >
        <ClipboardCheck size={13} aria-hidden="true" />
        <span>Assignments</span>
      </Link>
    </nav>
  );
}
