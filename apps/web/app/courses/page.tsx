"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, BookOpen, GraduationCap } from "lucide-react";
import { PrimaryModeNav } from "@/components/primary-mode-nav";
import { SkeletonCard } from "@/components/skeleton";
import {
  getCourseRoleLabel,
  splitPersonalAndCourseWorkspaces,
} from "@/lib/classwork";
import { workspacesApi, type Workspace } from "@/lib/workspaces";

export default function CoursesPage() {
  const [courses, setCourses] = useState<Workspace[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await workspacesApi.list();
      const { courseWorkspaces } = splitPersonalAndCourseWorkspaces(list);
      setCourses(courseWorkspaces);
    } catch {
      setError("Could not load your courses. Please try again.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="min-w-0 flex-1 shrink-0 overflow-x-hidden bg-surface-950">
      <div className="mx-auto w-full max-w-4xl min-w-0 px-4 py-6 sm:px-6">
        <header className="mb-6 border-b border-surface-800 pb-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <PrimaryModeNav active="courses" />
            <p className="font-mono text-[11px] text-surface-500">
              courses / overview
            </p>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-surface-100 sm:text-3xl">
            Courses
          </h1>
          <p className="mt-2 text-sm text-surface-400">
            Open a course to view or publish Today’s classwork.
          </p>
        </header>

        {error ? (
          <div
            role="alert"
            className="rounded-xl border border-red-500/30 bg-red-500/10 p-6 text-center"
          >
            <p className="text-sm font-medium text-red-300">{error}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="mt-4 rounded-lg border border-red-400/40 px-4 py-2 text-xs font-medium text-red-200 hover:bg-red-500/20"
            >
              Try again
            </button>
          </div>
        ) : loading ? (
          <div className="space-y-3" role="status">
            {Array.from({ length: 2 }).map((_, i) => (
              <SkeletonCard key={i} className="relative overflow-hidden">
                <div className="animate-shimmer absolute inset-0 bg-gradient-to-r from-transparent via-surface-700/20 to-transparent" />
              </SkeletonCard>
            ))}
            <span className="sr-only">Loading courses</span>
          </div>
        ) : courses.length === 0 ? (
          <section
            aria-label="No courses"
            className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-surface-700/60 bg-surface-900/30 px-6 py-20 text-center"
          >
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-surface-800/80">
              <GraduationCap
                size={30}
                className="text-surface-500"
                aria-hidden="true"
              />
            </div>
            <h2 className="mt-5 text-base font-semibold text-surface-200">
              No courses yet.
            </h2>
            <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-surface-500">
              Courses you teach or attend will appear here.
            </p>
          </section>
        ) : (
          <section aria-labelledby="courses-list-heading">
            <h2
              id="courses-list-heading"
              className="mb-4 text-sm font-semibold text-surface-200"
            >
              Your courses{" "}
              <span className="ml-2 text-xs font-normal text-surface-500">
                {courses.length}
              </span>
            </h2>
            <ul className="space-y-3">
              {courses.map((course) => {
                const roleLabel = getCourseRoleLabel(course.myRole);
                const isInstructor = roleLabel === "Instructor";
                return (
                  <li key={course.id}>
                    <Link
                      href={`/workspaces/${course.id}/classwork`}
                      className="flex min-w-0 items-center justify-between gap-4 rounded-xl border border-surface-800 bg-surface-900/50 p-4 transition-colors hover:border-warm-400/40 hover:bg-surface-900 focus-visible:outline-2 focus-visible:outline-primary-400 sm:p-5"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-3.5">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-warm-400/30 bg-warm-400/10 text-warm-300">
                          <BookOpen size={18} aria-hidden="true" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="truncate text-sm font-semibold text-surface-100 sm:text-base">
                              {course.name}
                            </h3>
                            <span
                              data-course-role={roleLabel}
                              className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                                isInstructor
                                  ? "border-warm-400/40 bg-warm-400/15 text-warm-300"
                                  : "border-surface-700 bg-surface-800/80 text-surface-300"
                              }`}
                            >
                              {roleLabel}
                            </span>
                          </div>
                          {course.description && (
                            <p className="mt-1 line-clamp-1 text-xs text-surface-400">
                              {course.description}
                            </p>
                          )}
                          <p className="mt-1.5 text-xs text-surface-500">
                            Today’s classwork
                          </p>
                        </div>
                      </div>
                      <ArrowRight
                        size={16}
                        className="shrink-0 text-surface-500"
                        aria-hidden="true"
                      />
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
