import { api } from "./api";

export const CLASSWORK_TOPIC_MAX_LENGTH = 160;
export const CLASSWORK_INSTRUCTIONS_MAX_LENGTH = 5000;
export const CLASSWORK_RESOURCE_URL_MAX_LENGTH = 2048;

export interface ClassworkPost {
  id: string;
  workspaceId: string;
  topic: string;
  instructions: string;
  resourceUrl: string | null;
  publishedAt: string;
  updatedAt: string;
  edited: boolean;
  authorName: string;
}

export interface ClassworkPageData {
  course: {
    id: string;
    name: string;
    slug: string;
  };
  role: string;
  canPublish: boolean;
  posts: ClassworkPost[];
}

export interface ClassworkFormValues {
  topic: string;
  instructions: string;
  resourceUrl: string;
}

export interface ClassworkFieldErrors {
  topic?: string;
  instructions?: string;
  resourceUrl?: string;
}

export function validateClassworkInput(values: ClassworkFormValues): {
  errors: ClassworkFieldErrors;
  normalized: {
    topic: string;
    instructions: string;
    resourceUrl: string | null;
  } | null;
} {
  const errors: ClassworkFieldErrors = {};
  const topic = values.topic.trim();
  if (!topic) {
    errors.topic = "Topic is required.";
  } else if (topic.length > CLASSWORK_TOPIC_MAX_LENGTH) {
    errors.topic = `Topic must be at most ${CLASSWORK_TOPIC_MAX_LENGTH} characters.`;
  }

  const instructions = values.instructions.replace(/\r\n/g, "\n").trim();
  if (!instructions) {
    errors.instructions = "Instructions are required.";
  } else if (instructions.length > CLASSWORK_INSTRUCTIONS_MAX_LENGTH) {
    errors.instructions = `Instructions must be at most ${CLASSWORK_INSTRUCTIONS_MAX_LENGTH} characters.`;
  }

  const rawUrl = values.resourceUrl.trim();
  let normalizedUrl: string | null = null;
  if (rawUrl) {
    if (rawUrl.length > CLASSWORK_RESOURCE_URL_MAX_LENGTH) {
      errors.resourceUrl = `Resource link must be at most ${CLASSWORK_RESOURCE_URL_MAX_LENGTH} characters.`;
    } else {
      try {
        const parsed = new URL(rawUrl);
        if (
          (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
          !parsed.hostname
        ) {
          errors.resourceUrl =
            "Resource link must use an http:// or https:// URL.";
        } else {
          normalizedUrl = parsed.toString();
        }
      } catch {
        errors.resourceUrl =
          "Enter a valid HTTP or HTTPS resource URL (for example, https://example.com).";
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    return { errors, normalized: null };
  }

  return {
    errors: {},
    normalized: {
      topic,
      instructions,
      resourceUrl: normalizedUrl,
    },
  };
}

export function formatPublicationDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function upsertPublishedPost(
  posts: ClassworkPost[],
  created: ClassworkPost,
): ClassworkPost[] {
  const withoutDuplicate = posts.filter((item) => item.id !== created.id);
  return [created, ...withoutDuplicate].sort((a, b) => {
    const timeDiff =
      new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime();
    if (timeDiff !== 0) return timeDiff;
    return b.id.localeCompare(a.id);
  });
}

export function replaceEditedPost(
  posts: ClassworkPost[],
  updated: ClassworkPost,
): ClassworkPost[] {
  return posts.map((item) => (item.id === updated.id ? updated : item));
}

export type CourseRoleLabel = "Instructor" | "Student";

export function getCourseRoleLabel(
  role: string | undefined,
  canPublish?: boolean,
): CourseRoleLabel {
  if (canPublish === true || role === "OWNER" || role === "ADMIN") {
    return "Instructor";
  }
  return "Student";
}

export function splitPersonalAndCourseWorkspaces<
  T extends { classworkEnabled?: boolean },
>(workspaces: T[]): { personalWorkspaces: T[]; courseWorkspaces: T[] } {
  const personalWorkspaces: T[] = [];
  const courseWorkspaces: T[] = [];
  for (const ws of workspaces) {
    if (ws.classworkEnabled) {
      courseWorkspaces.push(ws);
    } else {
      personalWorkspaces.push(ws);
    }
  }
  return { personalWorkspaces, courseWorkspaces };
}

export function createPublishIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `cw-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export const classworkApi = {
  list: (workspaceId: string) =>
    api.get<ClassworkPageData>(`/workspaces/${workspaceId}/classwork`),
  create: (
    workspaceId: string,
    body: {
      topic: string;
      instructions: string;
      resourceUrl: string | null;
      idempotencyKey?: string;
    },
  ) =>
    api.post<ClassworkPost>(`/workspaces/${workspaceId}/classwork`, body),
  update: (
    workspaceId: string,
    postId: string,
    body: { topic: string; instructions: string; resourceUrl: string | null },
  ) =>
    api.patch<ClassworkPost>(
      `/workspaces/${workspaceId}/classwork/${postId}`,
      body,
    ),
};
