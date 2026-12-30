"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  ClipboardCheck,
  Loader2,
  Plus,
} from "lucide-react";
import { ApiError } from "@/lib/api";
import {
  assignmentsApi,
  fileStatusLabel,
  formatDeadlineWithTimezone,
  resolveDrivePublishState,
  submissionStatusLabel,
  type AssignmentListData,
} from "@/lib/assignments";
import { getCourseRoleLabel } from "@/lib/classwork";
import { CourseSectionTabs } from "@/components/course-section-tabs";
import { PrimaryModeNav } from "@/components/primary-mode-nav";

const COMMON_TIMEZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "UTC",
  "Europe/London",
  "Asia/Dhaka",
  "Asia/Tokyo",
];

export function AssignmentsListPage() {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const [data, setData] = useState<AssignmentListData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [instructions, setInstructions] = useState("");
  const [dueLocal, setDueLocal] = useState("");
  const [dueTimezone, setDueTimezone] = useState(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  });
  const [driveAccountEmail, setDriveAccountEmail] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const publishKeyRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await assignmentsApi.list(workspaceId);
      setData(next);
      if (next.availableDriveConnections?.length) {
        const firstEmail = next.availableDriveConnections[0]!.email;
        setDriveAccountEmail((prev) =>
          next.availableDriveConnections!.some(
            (c) => c.email.toLowerCase() === prev.trim().toLowerCase(),
          )
            ? prev
            : firstEmail,
        );
      } else {
        setDriveAccountEmail("");
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Could not load assignments. Try again.",
      );
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!title.trim() || !instructions.trim() || !dueLocal) {
      setSaveError("Title, instructions, and deadline are required.");
      return;
    }
    const parsedDue = new Date(dueLocal);
    if (Number.isNaN(parsedDue.getTime())) {
      setSaveError("Enter a valid deadline date and time.");
      return;
    }

    if (!publishDriveState.canPublish || !publishDriveState.selectedEmail) {
      setSaveError("Connect Google Drive before publishing an assignment.");
      return;
    }

    setSaving(true);
    setSaveError(null);
    const idempotencyKey =
      publishKeyRef.current ??
      (publishKeyRef.current =
        typeof crypto?.randomUUID === "function"
          ? crypto.randomUUID()
          : `asg-${Date.now()}`);

    try {
      await assignmentsApi.create(workspaceId, {
        title: title.trim(),
        instructions: instructions.trim(),
        dueAt: parsedDue.toISOString(),
        dueTimezone: dueTimezone.trim(),
        driveAccountEmail: publishDriveState.selectedEmail,
        idempotencyKey,
      });
      publishKeyRef.current = null;
      setTitle("");
      setInstructions("");
      setDueLocal("");
      setCreating(false);
      await load();
    } catch (err) {
      setSaveError(
        err instanceof ApiError
          ? err.message
          : "Could not publish assignment. Your draft is still here.",
      );
    } finally {
      setSaving(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6">
        <div role="status" className="animate-pulse space-y-4">
          <div className="h-7 w-48 rounded bg-surface-800" />
          <div className="h-32 rounded-xl bg-surface-900" />
          <span className="sr-only">Loading assignments</span>
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6">
        <div
          role="alert"
          className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300"
        >
          <p>{error}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-3 rounded-lg border border-red-400/40 px-3 py-1.5 text-xs font-medium text-red-200 hover:bg-red-500/20"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (!data) return null;
  const roleLabel = getCourseRoleLabel(data.role, data.canManage);
  const publishDriveState = resolveDrivePublishState(
    data.availableDriveConnections,
    driveAccountEmail,
  );
  const timezoneOptions = COMMON_TIMEZONES.includes(dueTimezone)
    ? COMMON_TIMEZONES
    : [dueTimezone, ...COMMON_TIMEZONES];

  return (
    <div className="mx-auto w-full max-w-4xl min-w-0 flex-1 overflow-x-hidden px-4 py-6 sm:px-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <PrimaryModeNav active="courses" />
        <Link
          href="/courses"
          className="inline-flex items-center gap-1.5 text-xs text-surface-400 hover:text-surface-200 focus-visible:outline-2 focus-visible:outline-primary-400"
        >
          <ArrowLeft size={13} aria-hidden="true" />
          Back to Courses
        </Link>
      </div>

      <header className="mb-6 border-b border-surface-800 pb-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium uppercase tracking-[0.16em] text-surface-400">
            <ClipboardCheck size={13} aria-hidden="true" />
            <span>{data.course.name}</span>
            <span
              data-course-role={roleLabel}
              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold normal-case tracking-normal ${
                data.canManage
                  ? "border-warm-400/40 bg-warm-400/15 text-warm-300"
                  : "border-surface-700 bg-surface-800 text-surface-300"
              }`}
            >
              {roleLabel}
            </span>
          </div>
          <CourseSectionTabs workspaceId={workspaceId} active="assignments" />
        </div>

        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-surface-100">
              Assignments
            </h1>
            <p className="mt-1 text-sm text-surface-400">
              {data.canManage
                ? "Publish assignments, review student Drive submissions, and save validated files."
                : "Submit one Google Drive PDF or ZIP named with your student ID."}
            </p>
          </div>
          {data.canManage && !creating && (
            <button
              type="button"
              onClick={() => {
                publishKeyRef.current =
                  typeof crypto?.randomUUID === "function"
                    ? crypto.randomUUID()
                    : `asg-${Date.now()}`;
                setSaveError(null);
                setCreating(true);
              }}
              className="gold-accent inline-flex min-h-10 items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium"
            >
              <Plus size={15} aria-hidden="true" />
              New assignment
            </button>
          )}
        </div>
      </header>

      {data.canManage && creating && (
        <form
          noValidate
          onSubmit={(e) => void handleCreate(e)}
          className="mb-6 rounded-xl border border-surface-700 bg-surface-900/75 p-4 sm:p-5"
        >
          <h2 className="mb-4 text-base font-semibold text-surface-100">
            Publish assignment
          </h2>
          {saveError && (
            <div
              role="alert"
              className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300"
            >
              {saveError}
            </div>
          )}
          <div className="space-y-4">
            <div>
              <label
                htmlFor="assignment-title"
                className="mb-1.5 block text-xs font-medium text-surface-300"
              >
                Title
              </label>
              <input
                id="assignment-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Homework 1: ER Modeling"
                className="w-full rounded-lg border border-surface-700 bg-surface-950/70 px-3 py-2 text-sm text-surface-100 outline-none focus:border-primary-500"
              />
            </div>
            <div>
              <label
                htmlFor="assignment-instructions"
                className="mb-1.5 block text-xs font-medium text-surface-300"
              >
                Instructions
              </label>
              <textarea
                id="assignment-instructions"
                rows={3}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="Submit your work as <student-id>.pdf or <student-id>.zip on Google Drive..."
                className="w-full rounded-lg border border-surface-700 bg-surface-950/70 px-3 py-2 text-sm text-surface-100 outline-none focus:border-primary-500"
              />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="assignment-due"
                  className="mb-1.5 block text-xs font-medium text-surface-300"
                >
                  Deadline
                </label>
                <input
                  id="assignment-due"
                  type="datetime-local"
                  value={dueLocal}
                  onChange={(e) => setDueLocal(e.target.value)}
                  className="w-full rounded-lg border border-surface-700 bg-surface-950/70 px-3 py-2 text-sm text-surface-100 outline-none focus:border-primary-500"
                />
              </div>
              <div>
                <label
                  htmlFor="assignment-timezone"
                  className="mb-1.5 block text-xs font-medium text-surface-300"
                >
                  Deadline timezone
                </label>
                <select
                  id="assignment-timezone"
                  value={dueTimezone}
                  onChange={(e) => setDueTimezone(e.target.value)}
                  className="w-full rounded-lg border border-surface-700 bg-surface-950/70 px-3 py-2 text-sm text-surface-100 outline-none focus:border-primary-500"
                >
                  {timezoneOptions.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label
                htmlFor="assignment-drive-email"
                className="mb-1.5 block text-xs font-medium text-surface-300"
              >
                Verified Google Drive account for student sharing
              </label>
              {publishDriveState.requiresConnect ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200"
                >
                  <span>
                    No verified Google Drive connection is active for this
                    course. Connect Google Drive before publishing.
                  </span>
                  <Link
                    href="/dashboard/plugins"
                    className="gold-accent inline-flex min-h-8 items-center rounded-md px-3 py-1 text-xs font-semibold"
                  >
                    Connect Google Drive
                  </Link>
                </div>
              ) : (
                <>
                  <select
                    id="assignment-drive-email"
                    value={publishDriveState.selectedEmail}
                    onChange={(e) => setDriveAccountEmail(e.target.value)}
                    className="w-full rounded-lg border border-surface-700 bg-surface-950/70 px-3 py-2 text-sm text-surface-100 outline-none focus:border-primary-500"
                  >
                    {(data.availableDriveConnections ?? []).map((conn) => (
                      <option key={conn.userId} value={conn.email}>
                        {conn.email} — {conn.displayName}
                        {conn.isCurrentUser ? " (You)" : ""}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1.5 text-[11px] text-surface-400">
                    Students will share private files with{" "}
                    <strong className="text-surface-200">
                      {publishDriveState.selectedEmail}
                    </strong>
                    .
                  </p>
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={saving || publishDriveState.requiresConnect}
                className="gold-accent inline-flex min-h-10 items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50"
              >
                {saving && <Loader2 size={14} className="animate-spin" />}
                {saving ? "Publishing..." : "Publish assignment"}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  publishKeyRef.current = null;
                  setCreating(false);
                }}
                className="min-h-10 rounded-lg border border-surface-700 px-4 py-2 text-sm text-surface-300 hover:bg-surface-800"
              >
                Cancel
              </button>
            </div>
          </div>
        </form>
      )}

      {data.assignments.length === 0 ? (
        <section className="rounded-xl border border-surface-800 bg-surface-900/40 p-8 text-center">
          <p className="text-sm text-surface-300">No assignments posted yet.</p>
        </section>
      ) : (
        <ul className="space-y-3">
          {data.assignments.map((asg) => (
            <li key={asg.id}>
              <Link
                href={`/workspaces/${workspaceId}/assignments/${asg.id}`}
                className="flex min-w-0 items-center justify-between gap-4 rounded-xl border border-surface-800 bg-surface-900/50 p-4 transition-colors hover:border-warm-400/40 hover:bg-surface-900 focus-visible:outline-2 focus-visible:outline-primary-400 sm:p-5"
              >
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-base font-semibold text-surface-100">
                    {asg.title}
                  </h2>
                  <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-surface-400">
                    <CalendarClock size={13} aria-hidden="true" />
                    <span>
                      Due {formatDeadlineWithTimezone(asg.dueAt, asg.dueTimezone)}
                    </span>
                  </p>
                  {data.canManage ? (
                    <p className="mt-2 text-xs text-surface-300">
                      {asg.readyCount ?? 0} ready · {asg.submittedCount ?? 0} of{" "}
                      {asg.totalStudents ?? 0} submitted
                    </p>
                  ) : (
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                      <span className="rounded-full border border-surface-700 bg-surface-800 px-2.5 py-0.5 text-surface-200">
                        {submissionStatusLabel(
                          asg.mySubmissionStatus ?? "MISSING",
                        )}
                      </span>
                      {asg.myFileStatus && (
                        <span className="rounded-full border border-surface-700 bg-surface-800 px-2.5 py-0.5 text-surface-200">
                          {fileStatusLabel(asg.myFileStatus)}
                        </span>
                      )}
                    </div>
                  )}
                </div>
                <ArrowRight
                  size={16}
                  className="shrink-0 text-surface-500"
                  aria-hidden="true"
                />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
