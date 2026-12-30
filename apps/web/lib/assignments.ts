import { api, ApiError } from "./api";

export type AssignmentFileStatus =
  | "READY"
  | "NEEDS_ACCESS"
  | "WRONG_FILENAME"
  | "UNSUPPORTED_FILE";

export type SubmissionTimingStatus = "ON_TIME" | "LATE" | "MISSING";

export interface AssignmentSummary {
  id: string;
  workspaceId: string;
  title: string;
  instructions: string;
  dueAt: string;
  dueTimezone: string;
  driveAccountEmail?: string | null;
  createdAt: string;
  submittedCount?: number;
  readyCount?: number;
  totalStudents?: number;
  mySubmissionStatus?: SubmissionTimingStatus;
  myFileStatus?: AssignmentFileStatus | null;
}

export type DriveConnectionStatus = "CONNECTED" | "RECONNECT_REQUIRED";

export interface VerifiedDriveConnection {
  userId: string;
  email: string;
  displayName: string;
  isCurrentUser: boolean;
}

export interface AssignmentListData {
  course: { id: string; name: string; slug: string };
  role: string;
  canManage: boolean;
  driveOAuthConfigured?: boolean;
  availableDriveConnections?: VerifiedDriveConnection[];
  myStudentId: string | null;
  assignments: AssignmentSummary[];
}

export interface SubmissionView {
  id: string;
  driveFileId: string;
  driveUrl: string;
  submittedAt: string;
  replacedAt: string | null;
  submissionStatus: Exclude<SubmissionTimingStatus, "MISSING">;
  fileStatus: AssignmentFileStatus;
  fileStatusDetail: string | null;
  driveFileName: string | null;
  driveMimeType: string | null;
  driveFileSize: number | null;
  lastCheckedAt: string;
}

export interface RosterRow {
  studentUserId: string;
  studentId: string | null;
  displayName: string;
  email: string;
  submissionStatus: SubmissionTimingStatus;
  fileStatus: AssignmentFileStatus | null;
  fileStatusDetail: string | null;
  submittedAt: string | null;
  replacedAt: string | null;
  driveUrl: string | null;
  driveFileName: string | null;
  lastCheckedAt: string | null;
}

export interface AssignmentDetailData {
  course: { id: string; name: string; slug: string };
  assignment: AssignmentSummary;
  role: string;
  canManage: boolean;
  driveOAuthConfigured: boolean;
  driveConnectionStatus: DriveConnectionStatus;
  facultyDriveEmail: string | null;
  myStudentId: string | null;
  mySubmission: SubmissionView | null;
  roster?: RosterRow[];
}

export function resolveDrivePublishState(
  connections: VerifiedDriveConnection[] | undefined,
  selectedEmail: string,
): {
  canPublish: boolean;
  requiresConnect: boolean;
  selectedEmail: string;
} {
  const list = connections ?? [];
  if (list.length === 0) {
    return { canPublish: false, requiresConnect: true, selectedEmail: "" };
  }
  const trimmed = selectedEmail.trim().toLowerCase();
  const matched =
    list.find((c) => c.email.toLowerCase() === trimmed) ?? list[0]!;
  return {
    canPublish: true,
    requiresConnect: false,
    selectedEmail: matched.email,
  };
}

export function resolveStudentSharingState(
  detail: Pick<
    AssignmentDetailData,
    "driveConnectionStatus" | "facultyDriveEmail"
  >,
): {
  canShareAndSubmit: boolean;
  sharingEmail: string | null;
  requiresReconnect: boolean;
} {
  const email = detail.facultyDriveEmail?.trim() || null;
  const connected = detail.driveConnectionStatus === "CONNECTED" && Boolean(email);
  return {
    canShareAndSubmit: connected,
    sharingEmail: connected ? email : null,
    requiresReconnect: !connected,
  };
}

export type DownloadSummary = {
  saved: number;
  needsAccess: number;
  wrongFilename: number;
  unsupportedFile: number;
  failed: number;
  skippedRows: {
    studentId: string | null;
    displayName: string;
    reason: string;
  }[];
};

const API_ORIGIN =
  typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";
const isDev =
  process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";
const BASE_URL =
  process.env.NEXT_PUBLIC_API_URL ??
  (isDev ? `${API_ORIGIN}/api/v1` : "MISSING_NEXT_PUBLIC_API_URL");

export function formatDeadlineWithTimezone(
  dueAtIso: string,
  timeZone: string,
): string {
  const date = new Date(dueAtIso);
  if (Number.isNaN(date.getTime())) return `${dueAtIso} (${timeZone})`;
  try {
    const formatted = date.toLocaleString("en-US", {
      timeZone,
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
    return `${formatted} (${timeZone})`;
  } catch {
    return `${date.toLocaleString("en-US")} (${timeZone})`;
  }
}

export function formatTimestampWithTimezone(
  iso: string | null,
  timeZone?: string,
): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return date.toLocaleString("en-US", {
      ...(timeZone ? { timeZone } : {}),
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
  } catch {
    return date.toLocaleString("en-US");
  }
}

export function submissionStatusLabel(status: SubmissionTimingStatus): string {
  if (status === "ON_TIME") return "On time";
  if (status === "LATE") return "Late";
  return "Missing";
}

export function fileStatusLabel(
  status: AssignmentFileStatus | null,
): string {
  if (!status) return "—";
  if (status === "READY") return "Ready";
  if (status === "NEEDS_ACCESS") return "Needs access";
  if (status === "WRONG_FILENAME") return "Wrong filename";
  return "Unsupported file";
}

export function prevalidateDriveFileUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "Paste a Google Drive file link.";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "Enter a valid Google Drive file URL (for example, https://drive.google.com/file/d/.../view).";
  }
  if (parsed.protocol !== "https:") {
    return "Google Drive file links must use https://.";
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "docs.google.com") {
    return "Google Docs, Sheets, Slides, and Forms are not supported. Export a PDF or ZIP named with your student ID and submit a drive.google.com file link.";
  }
  if (host !== "drive.google.com") {
    return "Submit a Google Drive file link from drive.google.com.";
  }
  if (parsed.pathname.includes("/folders/")) {
    return "Folder links are not accepted. Submit a single PDF or ZIP file link.";
  }
  const match = parsed.pathname.match(/\/file\/d\/([^/]+)/);
  const fileId = match?.[1] ?? parsed.searchParams.get("id");
  if (!fileId || !/^[A-Za-z0-9_-]{10,128}$/.test(fileId)) {
    return "Could not find a Google Drive file ID in that link.";
  }
  return null;
}

export function sanitizeFolderSegment(value: string, fallback: string): string {
  const withoutControls = Array.from(value, (ch) =>
    ch.charCodeAt(0) < 32 ? " " : ch,
  ).join("");
  const cleaned = withoutControls
    .replace(/[<>:"/\\|?*]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[. ]+|[. ]+$/g, "")
    .slice(0, 80);
  if (!cleaned || cleaned === "." || cleaned === "..") return fallback;
  return cleaned;
}

async function fetchBinaryWithAuth(path: string): Promise<Response> {
  const token =
    typeof window !== "undefined" ? localStorage.getItem("accessToken") : null;
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    let code = "DOWNLOAD_FAILED";
    let message = "Download failed.";
    try {
      const json = (await res.json()) as {
        code?: string;
        message?: string;
        error?: { code?: string; message?: string };
      };
      code = json.code ?? json.error?.code ?? code;
      message = json.message ?? json.error?.message ?? message;
    } catch {
      // ignore non-json
    }
    throw new ApiError(res.status, code, message);
  }
  return res;
}

export const assignmentsApi = {
  list: (workspaceId: string) =>
    api.get<AssignmentListData>(`/workspaces/${workspaceId}/assignments`),

  create: (
    workspaceId: string,
    body: {
      title: string;
      instructions: string;
      dueAt: string;
      dueTimezone: string;
      driveAccountEmail?: string;
      idempotencyKey?: string;
    },
  ) =>
    api.post<AssignmentSummary>(
      `/workspaces/${workspaceId}/assignments`,
      body,
    ),

  getDetail: (workspaceId: string, assignmentId: string) =>
    api.get<AssignmentDetailData>(
      `/workspaces/${workspaceId}/assignments/${assignmentId}`,
    ),

  submitLink: (
    workspaceId: string,
    assignmentId: string,
    driveUrl: string,
  ) =>
    api.put<SubmissionView>(
      `/workspaces/${workspaceId}/assignments/${assignmentId}/submission`,
      { driveUrl },
    ),

  recheck: (
    workspaceId: string,
    assignmentId: string,
    studentUserId: string,
  ) =>
    api.post<SubmissionView>(
      `/workspaces/${workspaceId}/assignments/${assignmentId}/submissions/${studentUserId}/recheck`,
    ),

  downloadSubmissionFile: async (
    workspaceId: string,
    assignmentId: string,
    studentUserId: string,
  ): Promise<{ bytes: Uint8Array; filename: string }> => {
    const res = await fetchBinaryWithAuth(
      `/workspaces/${workspaceId}/assignments/${assignmentId}/submissions/${studentUserId}/download`,
    );
    const filename =
      res.headers.get("X-Submission-Filename") ?? "submission.bin";
    const buffer = await res.arrayBuffer();
    return { bytes: new Uint8Array(buffer), filename };
  },

  downloadAssignmentZip: async (
    workspaceId: string,
    assignmentId: string,
  ): Promise<{
    blob: Blob;
    filename: string;
    summary: DownloadSummary | null;
  }> => {
    const res = await fetchBinaryWithAuth(
      `/workspaces/${workspaceId}/assignments/${assignmentId}/download-zip`,
    );
    const disposition = res.headers.get("Content-Disposition") ?? "";
    const match = disposition.match(/filename="([^"]+)"/);
    const filename = match?.[1] ?? "assignment-submissions.zip";
    const summaryRaw = res.headers.get("X-Download-Summary");
    let summary: DownloadSummary | null = null;
    if (summaryRaw) {
      try {
        summary = JSON.parse(summaryRaw) as DownloadSummary;
      } catch {
        summary = null;
      }
    }
    const blob = await res.blob();
    return { blob, filename, summary };
  },
};
