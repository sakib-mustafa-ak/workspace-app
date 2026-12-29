import { describe, expect, it } from "bun:test";
import {
  createPublishIdempotencyKey,
  formatPublicationDate,
  getCourseRoleLabel,
  replaceEditedPost,
  splitPersonalAndCourseWorkspaces,
  upsertPublishedPost,
  validateClassworkInput,
  type ClassworkPost,
} from "../../apps/web/lib/classwork";

describe("Today's classwork client helpers", () => {
  it("validates required trimmed fields and optional HTTP(S) resource links", () => {
    const blank = validateClassworkInput({
      topic: "   ",
      instructions: "\n\t ",
      resourceUrl: "ftp://files.example.edu/notes.pdf",
    });
    expect(blank.normalized).toBeNull();
    expect(blank.errors.topic).toBe("Topic is required.");
    expect(blank.errors.instructions).toBe("Instructions are required.");
    expect(blank.errors.resourceUrl).toContain("http:// or https://");

    const validNoLink = validateClassworkInput({
      topic: "  Lecture 1: Intro  ",
      instructions: "Read section 1.\n\nComplete quiz.",
      resourceUrl: "   ",
    });
    expect(validNoLink.errors).toEqual({});
    expect(validNoLink.normalized).toEqual({
      topic: "Lecture 1: Intro",
      instructions: "Read section 1.\n\nComplete quiz.",
      resourceUrl: null,
    });

    const validWithLink = validateClassworkInput({
      topic: "Lecture 2",
      instructions: "Bring laptop.",
      resourceUrl: "https://example.edu/slides/2",
    });
    expect(validWithLink.errors).toEqual({});
    expect(validWithLink.normalized?.resourceUrl).toBe(
      "https://example.edu/slides/2",
    );
  });

  it("formats actual publication date and keeps latest first without duplicates or order shifts on edit", () => {
    expect(formatPublicationDate("2026-12-29T23:55:00.000Z")).toContain("2026");

    const older: ClassworkPost = {
      id: "p1",
      workspaceId: "w1",
      topic: "Older",
      instructions: "Old body",
      resourceUrl: null,
      publishedAt: "2026-12-29T10:00:00.000Z",
      updatedAt: "2026-12-29T10:00:00.000Z",
      edited: false,
      authorName: "Prof. Ada",
    };
    const newer: ClassworkPost = {
      id: "p2",
      workspaceId: "w1",
      topic: "Newer",
      instructions: "New body",
      resourceUrl: "https://example.edu/2",
      publishedAt: "2026-12-30T09:00:00.000Z",
      updatedAt: "2026-12-30T09:00:00.000Z",
      edited: false,
      authorName: "Prof. Ada",
    };

    const list = upsertPublishedPost(
      upsertPublishedPost([older], newer),
      newer,
    );
    expect(list.map((p) => p.id)).toEqual(["p2", "p1"]);

    const editedOlder = replaceEditedPost(list, {
      ...older,
      topic: "Older (Edited)",
      updatedAt: "2026-12-30T10:00:00.000Z",
      edited: true,
    });
    expect(editedOlder.map((p) => p.id)).toEqual(["p2", "p1"]);
    expect(editedOlder[1]?.topic).toBe("Older (Edited)");
  });

  it("generates distinct non-empty publish idempotency keys per form session", () => {
    const first = createPublishIdempotencyKey();
    const second = createPublishIdempotencyKey();
    expect(first.trim().length).toBeGreaterThan(0);
    expect(second.trim().length).toBeGreaterThan(0);
    expect(first).not.toBe(second);
  });

  it("splits personal and course workspaces and maps course roles cleanly", () => {
    const { personalWorkspaces, courseWorkspaces } =
      splitPersonalAndCourseWorkspaces([
        { id: "w1", classworkEnabled: false },
        { id: "c1", classworkEnabled: true },
        { id: "w2" },
        { id: "c2", classworkEnabled: true },
      ]);
    expect(personalWorkspaces.map((w) => w.id)).toEqual(["w1", "w2"]);
    expect(courseWorkspaces.map((w) => w.id)).toEqual(["c1", "c2"]);

    expect(getCourseRoleLabel("OWNER")).toBe("Instructor");
    expect(getCourseRoleLabel("ADMIN")).toBe("Instructor");
    expect(getCourseRoleLabel("VIEWER", false)).toBe("Student");
    expect(getCourseRoleLabel("VIEWER", true)).toBe("Instructor");
    expect(getCourseRoleLabel(undefined)).toBe("Student");
  });
});
