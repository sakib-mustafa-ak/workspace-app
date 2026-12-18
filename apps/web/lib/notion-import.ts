import { api } from "./api";
import type { Board } from "./boards";

export type NotionSourceType = "database" | "page";

export type NotionSourceItem = {
  id: string;
  type: NotionSourceType;
  title: string;
  lastEditedTime: string | null;
  url: string | null;
};

export type NotionSourcesResponse = {
  items: NotionSourceItem[];
  nextCursor: string | null;
  hasMore: boolean;
};

export type NotionUnsupportedBlock = {
  type: string;
  count: number;
};

export type NotionDuplicateWarning = {
  alreadyImported: boolean;
  previousImportCount: number;
  lastImportedAt: string | null;
  lastBoardId: string | null;
};

export type NotionImportPreview = {
  sourceId: string;
  sourceType: NotionSourceType;
  name: string;
  description: string | null;
  lists: Array<{ name: string; cards: number }>;
  cardCount: number;
  checklistItemCount: number;
  unsupportedBlocks: NotionUnsupportedBlock[];
  truncated: boolean;
  truncationReason?: string;
  warnings: string[];
  duplicateWarning?: NotionDuplicateWarning;
};

export type NotionImportResult = {
  board: Board;
  preview: NotionImportPreview;
  duplicate: boolean;
  createdNewBoard: boolean;
};

export function createNotionIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `notion-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const notionImportApi = {
  sources: (cursor?: string) =>
    api.get<NotionSourcesResponse>(
      `/plugins/notion/sources${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
    ),
  preview: (input: {
    sourceId: string;
    sourceType: NotionSourceType;
    workspaceId: string;
    boardId?: string;
  }) => api.post<NotionImportPreview>("/plugins/notion/preview", input),
  importSource: (input: {
    sourceId: string;
    sourceType: NotionSourceType;
    workspaceId: string;
    boardId?: string;
    idempotencyKey: string;
  }) => api.post<NotionImportResult>("/plugins/notion/import", input),
};
