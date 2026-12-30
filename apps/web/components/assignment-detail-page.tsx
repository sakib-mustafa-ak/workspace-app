"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderDown,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/contexts/auth-context";
import {
  assignmentsApi,
  fileStatusLabel,
  formatDeadlineWithTimezone,
  formatTimestampWithTimezone,
  prevalidateDriveFileUrl,
  resolveStudentSharingState,
  submissionStatusLabel,
  type AssignmentDetailData,
  type AssignmentFileStatus,
  type SubmissionTimingStatus,
} from "@/lib/assignments";
import {
  formatSaveAllSummary,
  saveAllSubmissionsToDirectory,
  supportsDirectoryPicker,
  type DirectoryHandleLike,
  type SaveAllResult,
} from "@/lib/save-all-submissions";
import { getCourseRoleLabel } from "@/lib/classwork";
import { CourseSectionTabs } from "@/components/course-section-tabs";
import { PrimaryModeNav } from "@/components/primary-mode-nav";

function SubmissionBadge({ status }: { status: SubmissionTimingStatus }) {
  const style =
    status === "ON_TIME"
      ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
      : status === "LATE"
        ? "border-amber-500/35 bg-amber-500/15 text-amber-300"
        : "border-surface-700 bg-surface-800 text-surface-300";
  return (
    <span
      className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${style}`}
    >
      {submissionStatusLabel(status)}
    </span>
  );
}

function FileBadge({ status }: { status: AssignmentFileStatus | null }) {
  if (!status) {
    return <span className="text-xs text-surface-500">—</span>;
  }
  const style =
    status === "READY"
      ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
      : status === "NEEDS_ACCESS"
        ? "border-amber-500/35 bg-amber-500/15 text-amber-300"
        : "border-red-500/35 bg-red-500/15 text-red-300";
  return (
    <span
      className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${style}`}
    >
      {fileStatusLabel(status)}
    </span>
  );
}

export function AssignmentDetailPage() {
  const { workspaceId, assignmentId } = useParams<{
    workspaceId: string;
    assignmentId: string;
  }>();
  const { user } = useAuth();
  const [data, setData] = useState<AssignmentDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [driveUrl, setDriveUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [recheckingId, setRecheckingId] = useState<string | null>(null);

  const [canPickDirectory, setCanPickDirectory] = useState(false);
  const [savingAll, setSavingAll] = useState(false);
  const [saveProgress, setSaveProgress] = useState<string | null>(null);
  const [saveResult, setSaveResult] = useState<SaveAllResult | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [downloadingZip, setDownloadingZip] = useState(false);

  useEffect(() => {
    setCanPickDirectory(supportsDirectoryPicker());
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await assignmentsApi.getDetail(workspaceId, assignmentId);
      setData(next);
      if (next.mySubmission?.driveUrl) {
        setDriveUrl((prev) => prev || next.mySubmission!.driveUrl);
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Could not load assignment. Try again.",
      );
    } finally {
      setLoading(false);
    }
  }, [workspaceId, assignmentId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleSubmitLink(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const preErr = prevalidateDriveFileUrl(driveUrl);
    if (preErr) {
      setSubmitError(preErr);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const receipt = await assignmentsApi.submitLink(
        workspaceId,
        assignmentId,
        driveUrl.trim(),
      );
      setData((prev) => (prev ? { ...prev, mySubmission: receipt } : prev));
    } catch (err) {
      setSubmitError(
        err instanceof ApiError
          ? err.message
          : "Could not submit your Drive link. Try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRecheck(studentUserId: string) {
    if (recheckingId) return;
    setRecheckingId(studentUserId);
    try {
      const updated = await assignmentsApi.recheck(
        workspaceId,
        assignmentId,
        studentUserId,
      );
      setData((prev) => {
        if (!prev) return prev;
        if (!prev.canManage) {
          return { ...prev, mySubmission: updated };
        }
        return {
          ...prev,
          roster: prev.roster?.map((row) =>
            row.studentUserId === studentUserId
              ? {
                  ...row,
                  submissionStatus: updated.submissionStatus,
                  fileStatus: updated.fileStatus,
                  fileStatusDetail: updated.fileStatusDetail,
                  driveFileName: updated.driveFileName,
                  lastCheckedAt: updated.lastCheckedAt,
                }
              : row,
          ),
        };
      });
    } finally {
      setRecheckingId(null);
    }
  }

  async function handleSaveAll() {
    if (!data?.roster || savingAll) return;
    const picker = (
      window as unknown as {
        showDirectoryPicker?: (opts: {
          mode: "readwrite";
        }) => Promise<DirectoryHandleLike>;
      }
    ).showDirectoryPicker;
    if (!picker) return;

    setSavingAll(true);
    setSaveError(null);
    setSaveResult(null);
    setSaveProgress("Choose a folder on your computer...");
    try {
      const result = await saveAllSubmissionsToDirectory({
        pickDirectory: () => picker({ mode: "readwrite" }),
        courseName: data.course.name,
        assignmentTitle: data.assignment.title,
        roster: data.roster,
        downloadFile: (studentUserId) =>
          assignmentsApi.downloadSubmissionFile(
            workspaceId,
            assignmentId,
            studentUserId,
          ),
        onProgress: (done, total, name) => {
          setSaveProgress(`Saving ${done} of ${total}: ${name}`);
        },
      });
      setSaveResult(result);
      await load();
    } catch (err) {
      setSaveError(
        err instanceof Error
          ? err.message
          : "Could not save submissions to the selected folder.",
      );
    } finally {
      setSavingAll(false);
      setSaveProgress(null);
    }
  }

  async function handleDownloadZip() {
    if (downloadingZip) return;
    setDownloadingZip(true);
    setSaveError(null);
    try {
      const { blob, filename, summary } =
        await assignmentsApi.downloadAssignmentZip(workspaceId, assignmentId);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);

      if (summary) {
        setSaveResult({
          cancelled: false,
          saved: summary.saved,
          alreadyExists: 0,
          needsAccess: summary.needsAccess,
          wrongFilename: summary.wrongFilename,
          unsupportedFile: summary.unsupportedFile,
          failed: summary.failed,
          affectedRows: summary.skippedRows.map((s) => ({
            studentId: s.studentId,
            displayName: s.displayName,
            outcome: "failed",
            detail: s.reason,
          })),
        });
      }
    } catch (err) {
      setSaveError(
        err instanceof ApiError ? err.message : "Could not build ZIP download.",
      );
    } finally {
      setDownloadingZip(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
        <div role="status" className="animate-pulse space-y-4">
          <div className="h-7 w-56 rounded bg-surface-800" />
          <div className="h-44 rounded-xl bg-surface-900" />
          <span className="sr-only">Loading assignment</span>
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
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
  const studentSharing = resolveStudentSharingState(data);

  return (
    <div className="mx-auto w-full max-w-5xl min-w-0 flex-1 overflow-x-hidden px-4 py-6 sm:px-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <PrimaryModeNav active="courses" />
        <Link
          href={`/workspaces/${workspaceId}/assignments`}
          className="inline-flex items-center gap-1.5 text-xs text-surface-400 hover:text-surface-200 focus-visible:outline-2 focus-visible:outline-primary-400"
        >
          <ArrowLeft size={13} aria-hidden="true" />
          Back to Assignments
        </Link>
      </div>

      <header className="mb-6 border-b border-surface-800 pb-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium uppercase tracking-[0.16em] text-surface-400">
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

        <h1 className="text-2xl font-semibold tracking-tight text-surface-100">
          {data.assignment.title}
        </h1>
        <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs font-medium text-warm-300">
          <CalendarClock size={14} aria-hidden="true" />
          <span>
            Due{" "}
            {formatDeadlineWithTimezone(
              data.assignment.dueAt,
              data.assignment.dueTimezone,
            )}
          </span>
        </p>
        <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-surface-200">
          {data.assignment.instructions}
        </p>
      </header>

      {!data.canManage ? (
        <div className="space-y-6">
          <section
            aria-label="Submission instructions"
            className="rounded-xl border border-surface-800 bg-surface-900/60 p-4 sm:p-5"
          >
            <h2 className="text-sm font-semibold text-surface-100">
              Submit your Google Drive file
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-surface-300">
              Your authoritative course student ID is{" "}
              <strong className="font-mono text-warm-300">
                {data.myStudentId ?? "Unassigned"}
              </strong>
              . Name your file{" "}
              <code className="rounded bg-surface-800 px-1.5 py-0.5 text-surface-100">
                {data.myStudentId ?? "<student-id>"}.pdf
              </code>{" "}
              or{" "}
              <code className="rounded bg-surface-800 px-1.5 py-0.5 text-surface-100">
                {data.myStudentId ?? "<student-id>"}.zip
              </code>
              .
            </p>
            {studentSharing.canShareAndSubmit && studentSharing.sharingEmail ? (
              <p className="mt-2 text-xs leading-relaxed text-surface-400">
                Share your private file directly with{" "}
                <strong className="text-surface-200">
                  {studentSharing.sharingEmail}
                </strong>{" "}
                (Viewer with download enabled). Do not use “Anyone with the
                link.”
              </p>
            ) : (
              <div
                role="alert"
                className="mt-3 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200"
              >
                Your instructor must reconnect Google Drive before students can
                share and submit files for this assignment.
              </div>
            )}

            <form
              noValidate
              onSubmit={(e) => void handleSubmitLink(e)}
              className="mt-4 space-y-3"
            >
              <div>
                <label
                  htmlFor="student-drive-url"
                  className="mb-1.5 block text-xs font-medium text-surface-300"
                >
                  Google Drive file link
                </label>
                <input
                  id="student-drive-url"
                  type="url"
                  value={driveUrl}
                  onChange={(e) => {
                    setDriveUrl(e.target.value);
                    if (submitError) setSubmitError(null);
                  }}
                  placeholder="https://drive.google.com/file/d/.../view"
                  className="w-full rounded-lg border border-surface-700 bg-surface-950/70 px-3 py-2.5 text-sm text-surface-100 outline-none placeholder:text-surface-500 focus:border-primary-500"
                />
              </div>

              {submitError && (
                <p role="alert" className="text-xs text-red-400">
                  {submitError}
                </p>
              )}

              <button
                type="submit"
                disabled={
                  submitting ||
                  !data.myStudentId ||
                  studentSharing.requiresReconnect
                }
                className="gold-accent inline-flex min-h-10 items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50"
              >
                {submitting && <Loader2 size={14} className="animate-spin" />}
                {data.mySubmission ? "Update Drive link" : "Turn in link"}
              </button>
            </form>
          </section>

          {data.mySubmission && (
            <section
              aria-label="Submission receipt"
              data-submission-receipt="true"
              className="rounded-xl border border-surface-700 bg-surface-900/75 p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-surface-100">
                    <CheckCircle2
                      size={16}
                      className="text-emerald-400"
                      aria-hidden="true"
                    />
                    <span>Submission receipt</span>
                  </h2>
                  <p className="mt-1 text-xs text-surface-400">
                    Submitted:{" "}
                    <span className="text-surface-200">
                      {formatTimestampWithTimezone(
                        data.mySubmission.submittedAt,
                        data.assignment.dueTimezone,
                      )}
                    </span>
                  </p>
                  {data.mySubmission.replacedAt && (
                    <p className="mt-0.5 text-xs text-surface-400">
                      Link replaced:{" "}
                      <span className="text-surface-200">
                        {formatTimestampWithTimezone(
                          data.mySubmission.replacedAt,
                          data.assignment.dueTimezone,
                        )}
                      </span>
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <SubmissionBadge
                    status={data.mySubmission.submissionStatus}
                  />
                  <FileBadge status={data.mySubmission.fileStatus} />
                </div>
              </div>

              {data.mySubmission.fileStatusDetail && (
                <p
                  role="status"
                  className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
                >
                  {data.mySubmission.fileStatusDetail}
                </p>
              )}

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <a
                  href={data.mySubmission.driveUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-surface-700 px-3 py-1.5 text-xs font-medium text-surface-200 hover:bg-surface-800"
                >
                  <ExternalLink size={13} aria-hidden="true" />
                  Open in Drive
                </a>
                {user?.id && (
                  <button
                    type="button"
                    disabled={recheckingId !== null}
                    onClick={() => void handleRecheck(user.id)}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-surface-700 px-3 py-1.5 text-xs font-medium text-surface-200 hover:bg-surface-800 disabled:opacity-50"
                  >
                    <RefreshCw
                      size={13}
                      className={recheckingId === user.id ? "animate-spin" : ""}
                    />
                    Recheck
                  </button>
                )}
              </div>
            </section>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {!data.driveOAuthConfigured && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200"
            >
              <ShieldAlert size={15} className="mt-0.5 shrink-0" />
              <span>
                Google Drive OAuth server variables are not configured in this
                environment (`PLUGIN_GOOGLE_CLIENT_ID`,
                `PLUGIN_GOOGLE_CLIENT_SECRET`). Connect Google Drive from
                Plugins once configured.
              </span>
            </div>
          )}

          {data.driveConnectionStatus !== "CONNECTED" && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-200"
            >
              <div className="flex items-start gap-2.5">
                <ShieldAlert size={15} className="mt-0.5 shrink-0" />
                <span>
                  The Google Drive connection for this assignment changed or was
                  removed. Reconnect Google Drive before directing students to
                  share files.
                </span>
              </div>
              <Link
                href="/dashboard/plugins"
                className="gold-accent inline-flex min-h-8 items-center rounded-md px-3 py-1 text-xs font-semibold"
              >
                Connect Google Drive
              </Link>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-surface-800 bg-surface-900/60 p-4">
            <div>
              <h2 className="text-sm font-semibold text-surface-100">
                Course submission roster ({data.roster?.length ?? 0} students)
              </h2>
              <p className="mt-0.5 text-xs text-surface-400">
                Files save as{" "}
                <code className="text-surface-300">
                  &lt;folder&gt;/&lt;course&gt;/&lt;assignment&gt;/&lt;student-id&gt;.pdf|.zip
                </code>
                . Existing files are never overwritten.
              </p>
              {data.driveConnectionStatus === "CONNECTED" &&
                data.facultyDriveEmail && (
                  <p className="mt-1 text-xs text-surface-300">
                    Connected Drive account:{" "}
                    <strong className="text-warm-300">
                      {data.facultyDriveEmail}
                    </strong>
                  </p>
                )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {canPickDirectory && (
                <button
                  type="button"
                  disabled={
                    savingAll ||
                    downloadingZip ||
                    data.driveConnectionStatus !== "CONNECTED"
                  }
                  onClick={() => void handleSaveAll()}
                  className="gold-accent inline-flex min-h-10 items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  {savingAll ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <FolderDown size={14} aria-hidden="true" />
                  )}
                  Save all submissions
                </button>
              )}
              <button
                type="button"
                disabled={
                  downloadingZip ||
                  savingAll ||
                  data.driveConnectionStatus !== "CONNECTED"
                }
                onClick={() => void handleDownloadZip()}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-surface-700 bg-surface-900 px-3.5 py-2 text-xs font-medium text-surface-200 hover:bg-surface-800 disabled:opacity-50"
              >
                {downloadingZip ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Download size={14} aria-hidden="true" />
                )}
                Download ZIP
              </button>
            </div>
          </div>

          {saveProgress && (
            <p role="status" className="text-xs text-surface-300">
              {saveProgress}
            </p>
          )}
          {saveError && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-300"
            >
              {saveError}
            </div>
          )}
          {saveResult && (
            <div
              role="status"
              data-save-summary="true"
              className="rounded-xl border border-surface-700 bg-surface-900/80 p-4 text-xs text-surface-200"
            >
              <p className="font-semibold text-surface-100">
                {formatSaveAllSummary(saveResult)}
              </p>
              {saveResult.affectedRows.length > 0 && (
                <ul className="mt-2 space-y-1 text-surface-300">
                  {saveResult.affectedRows.map((item, idx) => (
                    <li key={`${item.studentId ?? item.displayName}-${idx}`}>
                      <span className="font-mono text-warm-300">
                        {item.studentId ?? "—"}
                      </span>{" "}
                      ({item.displayName}): {item.detail}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="overflow-x-auto rounded-xl border border-surface-800 bg-surface-900/50">
            <table className="w-full min-w-[720px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-surface-800 bg-surface-900/90 text-[11px] uppercase tracking-wider text-surface-400">
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Student ID
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Name
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Submission time
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Submission status
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    File status
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-800/80">
                {(data.roster ?? []).map((row) => (
                  <tr
                    key={row.studentUserId}
                    data-roster-student-id={row.studentId ?? ""}
                    className="hover:bg-surface-800/40"
                  >
                    <td className="px-4 py-3 font-mono font-medium text-warm-300">
                      {row.studentId ?? "—"}
                    </td>
                    <td className="px-4 py-3 text-surface-100">
                      <div className="font-medium">{row.displayName}</div>
                      {row.driveFileName && (
                        <div className="mt-0.5 text-[11px] text-surface-400">
                          {row.driveFileName}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-surface-300">
                      <div>
                        {formatTimestampWithTimezone(
                          row.submittedAt,
                          data.assignment.dueTimezone,
                        )}
                      </div>
                      {row.replacedAt && (
                        <div className="mt-0.5 text-[11px] text-surface-500">
                          Replaced{" "}
                          {formatTimestampWithTimezone(
                            row.replacedAt,
                            data.assignment.dueTimezone,
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <SubmissionBadge status={row.submissionStatus} />
                    </td>
                    <td className="px-4 py-3">
                      <FileBadge status={row.fileStatus} />
                      {row.fileStatusDetail && (
                        <p className="mt-1 max-w-xs text-[11px] leading-snug text-surface-400">
                          {row.fileStatusDetail}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {row.driveUrl ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <a
                            href={row.driveUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded border border-surface-700 px-2.5 py-1 text-[11px] font-medium text-surface-200 hover:bg-surface-800"
                          >
                            <ExternalLink size={11} aria-hidden="true" />
                            Open in Drive
                          </a>
                          <button
                            type="button"
                            disabled={recheckingId === row.studentUserId}
                            onClick={() =>
                              void handleRecheck(row.studentUserId)
                            }
                            className="inline-flex items-center gap-1 rounded border border-surface-700 px-2.5 py-1 text-[11px] font-medium text-surface-200 hover:bg-surface-800 disabled:opacity-50"
                          >
                            <RefreshCw
                              size={11}
                              className={
                                recheckingId === row.studentUserId
                                  ? "animate-spin"
                                  : ""
                              }
                            />
                            Recheck
                          </button>
                        </div>
                      ) : (
                        <span className="text-surface-500">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
