import { describe, expect, it } from "bun:test";
import { ApiError } from "../../apps/web/lib/api";
import {
  fileStatusLabel,
  formatDeadlineWithTimezone,
  prevalidateDriveFileUrl,
  sanitizeFolderSegment,
  submissionStatusLabel,
  type RosterRow,
} from "../../apps/web/lib/assignments";
import {
  formatSaveAllSummary,
  saveAllSubmissionsToDirectory,
  type DirectoryHandleLike,
  type FileHandleLike,
} from "../../apps/web/lib/save-all-submissions";

class MemoryDirectoryHandle implements DirectoryHandleLike {
  readonly dirs = new Map<string, MemoryDirectoryHandle>();
  readonly files = new Map<string, Uint8Array>();

  async getDirectoryHandle(
    name: string,
    opts?: { create?: boolean },
  ): Promise<DirectoryHandleLike> {
    const existing = this.dirs.get(name);
    if (existing) return existing;
    if (!opts?.create) {
      const err = new Error("Not found");
      err.name = "NotFoundError";
      throw err;
    }
    const created = new MemoryDirectoryHandle();
    this.dirs.set(name, created);
    return created;
  }

  async getFileHandle(
    name: string,
    opts?: { create?: boolean },
  ): Promise<FileHandleLike> {
    const existing = this.files.get(name);
    if (!opts?.create && !existing) {
      const err = new Error("Not found");
      err.name = "NotFoundError";
      throw err;
    }
    return {
      createWritable: async () => {
        let written = new Uint8Array(0);
        return {
          write: async (data: Uint8Array | BufferSource) => {
            written =
              data instanceof Uint8Array
                ? new Uint8Array(data)
                : new Uint8Array(data as ArrayBuffer);
          },
          close: async () => {
            this.files.set(name, written);
          },
        };
      },
    };
  }
}

describe("Assignment submission web helpers & Save All", () => {
  it("validates Google Drive URLs, formats timezone deadlines, and separates status labels", () => {
    expect(
      prevalidateDriveFileUrl(
        "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQr/view?usp=sharing",
      ),
    ).toBeNull();
    expect(
      prevalidateDriveFileUrl(
        "https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQr",
      ),
    ).toContain("Folder links are not accepted");
    expect(
      prevalidateDriveFileUrl(
        "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQr/edit",
      ),
    ).toContain("Google Docs");

    expect(
      formatDeadlineWithTimezone(
        "2026-12-30T17:00:00.000Z",
        "America/New_York",
      ),
    ).toContain("America/New_York");
    expect(submissionStatusLabel("ON_TIME")).toBe("On time");
    expect(submissionStatusLabel("LATE")).toBe("Late");
    expect(submissionStatusLabel("MISSING")).toBe("Missing");
    expect(fileStatusLabel("NEEDS_ACCESS")).toBe("Needs access");
    expect(sanitizeFolderSegment("CS 101: Intro / Lab", "course")).toBe(
      "CS 101 Intro Lab",
    );
  });

  it("saves valid PDF and ZIP, preserves existing files, handles cancel, and continues past failures", async () => {
    const root = new MemoryDirectoryHandle();
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);

    const roster: RosterRow[] = [
      {
        studentUserId: "u1",
        studentId: "00142",
        displayName: "Alice",
        email: "a@example.test",
        submissionStatus: "ON_TIME",
        fileStatus: "READY",
        fileStatusDetail: null,
        submittedAt: "2026-12-30T10:00:00.000Z",
        replacedAt: null,
        driveUrl: "https://drive.google.com/file/d/f1/view",
        driveFileName: "00142.pdf",
        lastCheckedAt: "2026-12-30T10:00:00.000Z",
      },
      {
        studentUserId: "u2",
        studentId: "00205",
        displayName: "Bob",
        email: "b@example.test",
        submissionStatus: "LATE",
        fileStatus: "READY",
        fileStatusDetail: null,
        submittedAt: "2026-12-30T18:00:00.000Z",
        replacedAt: null,
        driveUrl: "https://drive.google.com/file/d/f2/view",
        driveFileName: "00205.zip",
        lastCheckedAt: "2026-12-30T18:00:00.000Z",
      },
      {
        studentUserId: "u3",
        studentId: "00518",
        displayName: "Eve",
        email: "e@example.test",
        submissionStatus: "ON_TIME",
        fileStatus: "NEEDS_ACCESS",
        fileStatusDetail: "Private",
        submittedAt: "2026-12-30T10:05:00.000Z",
        replacedAt: null,
        driveUrl: "https://drive.google.com/file/d/f3/view",
        driveFileName: null,
        lastCheckedAt: "2026-12-30T10:05:00.000Z",
      },
      {
        studentUserId: "u4",
        studentId: "00730",
        displayName: "Grace",
        email: "g@example.test",
        submissionStatus: "MISSING",
        fileStatus: null,
        fileStatusDetail: null,
        submittedAt: null,
        replacedAt: null,
        driveUrl: null,
        driveFileName: null,
        lastCheckedAt: null,
      },
    ];

    const downloadFile = async (uid: string) => {
      if (uid === "u1") return { bytes: pdfBytes, filename: "00142.pdf" };
      if (uid === "u2") return { bytes: zipBytes, filename: "00205.zip" };
      throw new ApiError(422, "NEEDS_ACCESS", "Share with faculty account.");
    };

    // Cancel leaves directory untouched
    const cancelled = await saveAllSubmissionsToDirectory({
      pickDirectory: async () => {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      },
      courseName: "CS 101",
      assignmentTitle: "HW 1",
      roster,
      downloadFile,
    });
    expect(cancelled.cancelled).toBe(true);
    expect(root.dirs.size).toBe(0);

    // First Save All writes 2 files and records 1 needsAccess
    const first = await saveAllSubmissionsToDirectory({
      pickDirectory: async () => root,
      courseName: "CS 101",
      assignmentTitle: "HW 1",
      roster,
      downloadFile,
    });
    expect(first.saved).toBe(2);
    expect(first.needsAccess).toBe(1);
    expect(formatSaveAllSummary(first)).toBe("2 saved · 1 need access");

    const folder = root.dirs.get("CS 101")?.dirs.get("HW 1");
    expect(folder?.files.get("00142.pdf")).toEqual(pdfBytes);
    expect(folder?.files.get("00205.zip")).toEqual(zipBytes);

    // Second Save All never overwrites existing files
    const second = await saveAllSubmissionsToDirectory({
      pickDirectory: async () => root,
      courseName: "CS 101",
      assignmentTitle: "HW 1",
      roster,
      downloadFile,
    });
    expect(second.saved).toBe(0);
    expect(second.alreadyExists).toBe(2);
    expect(second.needsAccess).toBe(1);
    expect(formatSaveAllSummary(second)).toBe(
      "0 saved · 1 need access · 2 already exist",
    );
  });
});
