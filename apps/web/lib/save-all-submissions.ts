import { ApiError } from "./api";
import {
  sanitizeFolderSegment,
  type RosterRow,
} from "./assignments";

export interface DirectoryHandleLike {
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<DirectoryHandleLike>;
  getFileHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FileHandleLike>;
}

export interface FileHandleLike {
  createWritable(): Promise<WritableFileStreamLike>;
}

export interface WritableFileStreamLike {
  write(data: Uint8Array | BufferSource): Promise<void>;
  close(): Promise<void>;
}

export type SaveAllAffectedRow = {
  studentId: string | null;
  displayName: string;
  outcome:
    | "already_exists"
    | "needs_access"
    | "wrong_filename"
    | "unsupported_file"
    | "failed";
  detail: string;
};

export type SaveAllResult = {
  cancelled: boolean;
  saved: number;
  alreadyExists: number;
  needsAccess: number;
  wrongFilename: number;
  unsupportedFile: number;
  failed: number;
  affectedRows: SaveAllAffectedRow[];
};

export function supportsDirectoryPicker(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as unknown as { showDirectoryPicker?: unknown })
      .showDirectoryPicker === "function"
  );
}

export function formatSaveAllSummary(result: SaveAllResult): string {
  if (result.cancelled) return "Folder selection cancelled. No files were changed.";
  const parts: string[] = [`${result.saved} saved`];
  if (result.needsAccess > 0) parts.push(`${result.needsAccess} need access`);
  if (result.wrongFilename > 0)
    parts.push(`${result.wrongFilename} wrong filename`);
  if (result.unsupportedFile > 0)
    parts.push(`${result.unsupportedFile} unsupported`);
  if (result.alreadyExists > 0)
    parts.push(`${result.alreadyExists} already exist`);
  if (result.failed > 0) parts.push(`${result.failed} failed`);
  return parts.join(" · ");
}

function expectedExtensionFromRow(row: RosterRow): "pdf" | "zip" | null {
  if (row.driveFileName?.toLowerCase().endsWith(".zip")) return "zip";
  if (row.driveFileName?.toLowerCase().endsWith(".pdf")) return "pdf";
  return null;
}

async function fileExistsInDirectory(
  dir: DirectoryHandleLike,
  filename: string,
): Promise<boolean> {
  try {
    await dir.getFileHandle(filename, { create: false });
    return true;
  } catch (err) {
    if (
      err &&
      typeof err === "object" &&
      "name" in err &&
      (err as { name: string }).name === "NotFoundError"
    ) {
      return false;
    }
    return false;
  }
}

export async function saveAllSubmissionsToDirectory(options: {
  pickDirectory: () => Promise<DirectoryHandleLike>;
  courseName: string;
  assignmentTitle: string;
  roster: RosterRow[];
  downloadFile: (
    studentUserId: string,
  ) => Promise<{ bytes: Uint8Array; filename: string }>;
  onProgress?: (completed: number, total: number, currentName: string) => void;
}): Promise<SaveAllResult> {
  let rootDir: DirectoryHandleLike;
  try {
    rootDir = await options.pickDirectory();
  } catch (err) {
    if (
      err &&
      typeof err === "object" &&
      "name" in err &&
      (err as { name: string }).name === "AbortError"
    ) {
      return {
        cancelled: true,
        saved: 0,
        alreadyExists: 0,
        needsAccess: 0,
        wrongFilename: 0,
        unsupportedFile: 0,
        failed: 0,
        affectedRows: [],
      };
    }
    throw err;
  }

  const courseFolder = sanitizeFolderSegment(options.courseName, "course");
  const assignmentFolder = sanitizeFolderSegment(
    options.assignmentTitle,
    "assignment",
  );
  const courseDir = await rootDir.getDirectoryHandle(courseFolder, {
    create: true,
  });
  const assignmentDir = await courseDir.getDirectoryHandle(assignmentFolder, {
    create: true,
  });

  const submittedRows = options.roster.filter(
    (row) => row.submissionStatus !== "MISSING",
  );
  const result: SaveAllResult = {
    cancelled: false,
    saved: 0,
    alreadyExists: 0,
    needsAccess: 0,
    wrongFilename: 0,
    unsupportedFile: 0,
    failed: 0,
    affectedRows: [],
  };

  for (let i = 0; i < submittedRows.length; i++) {
    const row = submittedRows[i]!;
    options.onProgress?.(i + 1, submittedRows.length, row.displayName);

    // Check expected target filename first so we never overwrite an existing file on disk.
    const ext = expectedExtensionFromRow(row);
    if (row.studentId && ext) {
      const candidateName = `${row.studentId}.${ext}`;
      if (await fileExistsInDirectory(assignmentDir, candidateName)) {
        result.alreadyExists += 1;
        result.affectedRows.push({
          studentId: row.studentId,
          displayName: row.displayName,
          outcome: "already_exists",
          detail: `${candidateName} already exists in the chosen folder (preserved).`,
        });
        continue;
      }
    }

    try {
      const { bytes, filename } = await options.downloadFile(row.studentUserId);
      if (await fileExistsInDirectory(assignmentDir, filename)) {
        result.alreadyExists += 1;
        result.affectedRows.push({
          studentId: row.studentId,
          displayName: row.displayName,
          outcome: "already_exists",
          detail: `${filename} already exists in the chosen folder (preserved).`,
        });
        continue;
      }

      const fileHandle = await assignmentDir.getFileHandle(filename, {
        create: true,
      });
      const writable = await fileHandle.createWritable();
      await writable.write(bytes);
      await writable.close();
      result.saved += 1;
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      const message =
        err instanceof Error ? err.message : "Could not download file.";
      if (code === "NEEDS_ACCESS") {
        result.needsAccess += 1;
        result.affectedRows.push({
          studentId: row.studentId,
          displayName: row.displayName,
          outcome: "needs_access",
          detail: message,
        });
      } else if (code === "WRONG_FILENAME") {
        result.wrongFilename += 1;
        result.affectedRows.push({
          studentId: row.studentId,
          displayName: row.displayName,
          outcome: "wrong_filename",
          detail: message,
        });
      } else if (code === "UNSUPPORTED_FILE") {
        result.unsupportedFile += 1;
        result.affectedRows.push({
          studentId: row.studentId,
          displayName: row.displayName,
          outcome: "unsupported_file",
          detail: message,
        });
      } else {
        result.failed += 1;
        result.affectedRows.push({
          studentId: row.studentId,
          displayName: row.displayName,
          outcome: "failed",
          detail: message,
        });
      }
    }
  }

  return result;
}
