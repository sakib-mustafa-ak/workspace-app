"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Calendar,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import {
  buildCalendarMonthGrid,
  formatCalendarDayAriaLabel,
  getTasksForCalendarDate,
  isSameCalendarDay,
  toLocalDay,
} from "@/lib/calendar";
import { tasksApi, type Task } from "@/lib/tasks";

const WEEK_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default function CalendarPage() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [currentDate, setCurrentDate] = useState(() => toLocalDay(new Date()));
  const [selectedDate, setSelectedDate] = useState<Date>(() =>
    toLocalDay(new Date()),
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const fetchTasks = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const allTasks = await tasksApi.listByUser(1000);
      setTasks(allTasks.filter((t) => Boolean(t.dueDate)));
    } catch {
      setLoadError("Could not load tasks. Please try again.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchTasks();
  }, [fetchTasks]);

  const navigateMonth = (direction: number) => {
    setCurrentDate((prev) => {
      const next = new Date(prev.getFullYear(), prev.getMonth() + direction, 1);
      return next;
    });
  };

  const today = toLocalDay(new Date());
  const days = buildCalendarMonthGrid(currentDate, tasks);
  const selectedDateTasks = getTasksForCalendarDate(tasks, selectedDate);

  return (
    <div className="flex min-h-full min-w-0 flex-1 flex-col overflow-x-hidden bg-surface-950 text-surface-100">
      <header className="border-b border-surface-800 bg-surface-900/70 px-4 py-4 sm:px-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-surface-300 transition-colors hover:bg-surface-800 hover:text-surface-100 focus-visible:outline-2 focus-visible:outline-primary-400"
          >
            <ArrowLeft size={14} aria-hidden="true" />
            <span>Back to Personal</span>
          </Link>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Calendar size={20} className="shrink-0 text-warm-300" aria-hidden="true" />
            <h1 className="text-xl font-semibold tracking-tight text-surface-100">
              Calendar
            </h1>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Refresh tasks"
              disabled={loading}
              onClick={() => void fetchTasks()}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-surface-700 bg-surface-900 text-surface-300 hover:bg-surface-800 hover:text-surface-100 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-primary-400"
            >
              <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            </button>
            <button
              type="button"
              onClick={() => {
                const nextToday = toLocalDay(new Date());
                setCurrentDate(nextToday);
                setSelectedDate(nextToday);
              }}
              className="gold-accent rounded-lg px-3.5 py-2 text-xs font-medium focus-visible:outline-2 focus-visible:outline-primary-400"
            >
              Today
            </button>
          </div>
        </div>
      </header>

      <div className="flex min-w-0 flex-1 flex-col lg:flex-row">
        <div className="min-w-0 flex-1 p-4 sm:p-6">
          <div className="mb-4 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => navigateMonth(-1)}
              className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-surface-700 bg-surface-900 px-3 py-1.5 text-xs font-medium text-surface-200 transition-colors hover:bg-surface-800 focus-visible:outline-2 focus-visible:outline-primary-400"
            >
              <ChevronLeft size={14} aria-hidden="true" />
              <span>Previous</span>
            </button>
            <h2 className="text-center text-base font-semibold text-surface-100 sm:text-lg">
              {currentDate.toLocaleDateString("en-US", {
                month: "long",
                year: "numeric",
              })}
            </h2>
            <button
              type="button"
              onClick={() => navigateMonth(1)}
              className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-surface-700 bg-surface-900 px-3 py-1.5 text-xs font-medium text-surface-200 transition-colors hover:bg-surface-800 focus-visible:outline-2 focus-visible:outline-primary-400"
            >
              <span>Next</span>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>

          {loadError ? (
            <div
              role="alert"
              className="rounded-xl border border-red-500/40 bg-red-500/10 p-6 text-center"
            >
              <p className="text-sm font-medium text-red-200">{loadError}</p>
              <button
                type="button"
                onClick={() => void fetchTasks()}
                className="mt-4 rounded-lg border border-red-400/50 bg-red-500/15 px-4 py-2 text-xs font-medium text-red-100 hover:bg-red-500/25 focus-visible:outline-2 focus-visible:outline-primary-400"
              >
                Retry
              </button>
            </div>
          ) : loading && tasks.length === 0 ? (
            <div
              role="status"
              className="flex items-center justify-center rounded-xl border border-surface-800 bg-surface-900/50 py-16"
            >
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary-400 border-t-transparent" />
              <span className="sr-only">Loading calendar tasks</span>
            </div>
          ) : (
            <div className="grid grid-cols-7 gap-px overflow-hidden rounded-xl border border-surface-700 bg-surface-800">
              {WEEK_DAYS.map((day) => (
                <div
                  key={day}
                  className="bg-surface-900 px-1 py-2 text-center text-[11px] font-semibold uppercase tracking-wide text-surface-300 sm:px-2 sm:text-xs"
                >
                  {day}
                </div>
              ))}

              {days.map((day) => {
                const isSelected = isSameCalendarDay(selectedDate, day.date);
                const isTodayDay = isSameCalendarDay(today, day.date);

                return (
                  <button
                    key={day.key}
                    type="button"
                    data-calendar-day={day.key}
                    aria-label={formatCalendarDayAriaLabel(
                      day.date,
                      day.tasks.length,
                    )}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedDate(day.date)}
                    className={`relative flex min-h-[54px] flex-col items-start justify-start p-1.5 text-left transition-colors focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-primary-400 sm:min-h-[84px] sm:p-2 ${
                      day.isCurrentMonth
                        ? "bg-surface-900 hover:bg-surface-800/80"
                        : "bg-surface-950/90 hover:bg-surface-900/80"
                    } ${
                      isSelected
                        ? "bg-surface-800 ring-2 ring-inset ring-warm-400"
                        : ""
                    }`}
                  >
                    <span
                      className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs font-medium ${
                        isTodayDay
                          ? "bg-warm-400 font-semibold text-surface-950"
                          : day.isCurrentMonth
                            ? "text-surface-100"
                            : "text-surface-500"
                      }`}
                    >
                      {day.date.getDate()}
                    </span>

                    {day.tasks.length > 0 && (
                      <>
                        {/* Mobile (360px): always show a clear indicator even when a day has 1 task */}
                        <span
                          data-task-indicator="true"
                          className="mt-1 inline-flex items-center gap-1 rounded-full border border-warm-400/40 bg-warm-400/20 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-warm-200 sm:hidden"
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full bg-warm-300"
                            aria-hidden="true"
                          />
                          <span>{day.tasks.length}</span>
                        </span>

                        {/* Desktop: readable task title chips */}
                        <div className="mt-1 hidden w-full space-y-1 sm:block">
                          {day.tasks.slice(0, 2).map((task) => (
                            <div
                              key={task.id}
                              className="truncate rounded border border-primary-500/30 bg-primary-500/20 px-1.5 py-0.5 text-[11px] font-medium text-primary-200"
                            >
                              {task.title}
                            </div>
                          ))}
                          {day.tasks.length > 2 && (
                            <div className="px-0.5 text-[11px] font-medium text-surface-300">
                              +{day.tasks.length - 2} more
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <aside
          aria-label="Selected day tasks"
          className="w-full shrink-0 border-t border-surface-800 bg-surface-900/70 p-4 sm:p-5 lg:w-80 lg:border-l lg:border-t-0"
        >
          <h3 className="mb-3 text-sm font-semibold text-surface-100">
            {selectedDate.toLocaleDateString("en-US", {
              weekday: "long",
              month: "long",
              day: "numeric",
            })}
          </h3>

          {loadError ? (
            <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 p-3">
              <p className="text-xs text-red-200">{loadError}</p>
              <button
                type="button"
                onClick={() => void fetchTasks()}
                className="mt-2 rounded border border-red-400/40 px-2.5 py-1 text-xs font-medium text-red-100 hover:bg-red-500/20"
              >
                Retry
              </button>
            </div>
          ) : loading && tasks.length === 0 ? (
            <p className="text-xs text-surface-400">Loading tasks…</p>
          ) : selectedDateTasks.length === 0 ? (
            <p className="rounded-lg border border-dashed border-surface-700 bg-surface-950/60 px-3 py-4 text-xs text-surface-300">
              No tasks due
            </p>
          ) : (
            <div className="space-y-2.5">
              {selectedDateTasks.map((task) => (
                <div
                  key={task.id}
                  data-calendar-task-card="true"
                  className="rounded-lg border border-surface-700 bg-surface-800/80 p-3"
                >
                  <p className="break-words text-sm font-medium text-surface-100">
                    {task.title}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                        task.status === "DONE"
                          ? "bg-emerald-500/20 text-emerald-300"
                          : task.status === "IN_PROGRESS"
                            ? "bg-amber-500/20 text-amber-300"
                            : "bg-surface-700 text-surface-200"
                      }`}
                    >
                      {task.status}
                    </span>
                    <span
                      className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                        task.priority === "HIGH" || task.priority === "CRITICAL"
                          ? "bg-red-500/20 text-red-300"
                          : task.priority === "MEDIUM"
                            ? "bg-amber-500/20 text-amber-300"
                            : "bg-surface-700 text-surface-200"
                      }`}
                    >
                      {task.priority}
                    </span>
                    <Link
                      href={`/workspaces/${task.workspaceId}/boards/${task.boardId}`}
                      className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-warm-300 hover:underline focus-visible:outline-2 focus-visible:outline-primary-400"
                    >
                      <span>Open board</span>
                      <ExternalLink size={11} aria-hidden="true" />
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
