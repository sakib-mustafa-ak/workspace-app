"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  Upload,
} from "lucide-react";
import { boardsApi, type Board } from "@/lib/boards";
import { workspacesApi, type Workspace } from "@/lib/workspaces";
import {
  createNotionIdempotencyKey,
  notionImportApi,
  type NotionImportPreview,
  type NotionImportResult,
  type NotionSourceItem,
} from "@/lib/notion-import";

const buttonClass =
  "rounded-lg border border-surface-700 px-3 py-2 text-xs font-medium text-surface-300 hover:bg-surface-800 disabled:cursor-not-allowed disabled:opacity-40";
const selectClass =
  "mt-1 w-full min-w-0 rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 text-sm text-surface-200 disabled:opacity-50";

export function NotionImportPanel({
  onImported,
}: {
  onImported?: (result: NotionImportResult) => void;
}) {
  const [sources, setSources] = useState<NotionSourceItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMoreSources, setHasMoreSources] = useState(false);
  const [selectedSourceId, setSelectedSourceId] = useState("");

  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState("");
  const [boards, setBoards] = useState<Board[]>([]);
  const [selectedBoardId, setSelectedBoardId] = useState("");

  const [loadingInit, setLoadingInit] = useState(false);
  const [loadingMoreSources, setLoadingMoreSources] = useState(false);
  const [loadingBoards, setLoadingBoards] = useState(false);
  const [busyAction, setBusyAction] = useState<"preview" | "import" | null>(
    null,
  );

  const [preview, setPreview] = useState<NotionImportPreview | null>(null);
  const [result, setResult] = useState<NotionImportResult | null>(null);
  const [error, setError] = useState("");

  const idempotencyKeyRef = useRef<string>(createNotionIdempotencyKey());
  const inFlightRef = useRef(false);

  const selectedSource =
    sources.find((item) => item.id === selectedSourceId) ?? null;

  const resetPreviewAndKey = useCallback(() => {
    setPreview(null);
    setResult(null);
    setError("");
    idempotencyKeyRef.current = createNotionIdempotencyKey();
  }, []);

  const loadSourcesAndWorkspaces = useCallback(async () => {
    setLoadingInit(true);
    setError("");
    try {
      const [sourcesPage, accessibleWorkspaces] = await Promise.all([
        notionImportApi.sources(),
        workspacesApi.list(),
      ]);
      setSources(sourcesPage.items);
      setNextCursor(sourcesPage.nextCursor);
      setHasMoreSources(sourcesPage.hasMore);
      setWorkspaces(accessibleWorkspaces);

      setSelectedSourceId((prev) =>
        sourcesPage.items.some((s) => s.id === prev)
          ? prev
          : (sourcesPage.items[0]?.id ?? ""),
      );
      setSelectedWorkspaceId((prev) =>
        accessibleWorkspaces.some((w) => w.id === prev)
          ? prev
          : (accessibleWorkspaces[0]?.id ?? ""),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not load Notion sources or workspaces.",
      );
    } finally {
      setLoadingInit(false);
    }
  }, []);

  useEffect(() => {
    void loadSourcesAndWorkspaces();
  }, [loadSourcesAndWorkspaces]);

  useEffect(() => {
    let active = true;
    if (!selectedWorkspaceId) {
      setBoards([]);
      setSelectedBoardId("");
      return;
    }
    setLoadingBoards(true);
    boardsApi
      .list(selectedWorkspaceId)
      .then((list) => {
        if (!active) return;
        const activeBoards = list.filter((b) => b.status === "ACTIVE");
        setBoards(activeBoards);
        setSelectedBoardId((prev) =>
          activeBoards.some((b) => b.id === prev) ? prev : "",
        );
      })
      .catch(() => {
        if (!active) return;
        setBoards([]);
        setSelectedBoardId("");
      })
      .finally(() => {
        if (active) setLoadingBoards(false);
      });
    return () => {
      active = false;
    };
  }, [selectedWorkspaceId]);

  async function loadMoreSources() {
    if (!nextCursor || loadingMoreSources) return;
    setLoadingMoreSources(true);
    setError("");
    try {
      const page = await notionImportApi.sources(nextCursor);
      setSources((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const merged = [...prev];
        for (const item of page.items) {
          if (!seen.has(item.id)) merged.push(item);
        }
        return merged;
      });
      setNextCursor(page.nextCursor);
      setHasMoreSources(page.hasMore);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not load additional Notion sources.",
      );
    } finally {
      setLoadingMoreSources(false);
    }
  }

  async function runPreview() {
    if (!selectedSource || !selectedWorkspaceId || inFlightRef.current) return;
    inFlightRef.current = true;
    setBusyAction("preview");
    setError("");
    setResult(null);
    idempotencyKeyRef.current = createNotionIdempotencyKey();
    try {
      const nextPreview = await notionImportApi.preview({
        sourceId: selectedSource.id,
        sourceType: selectedSource.type,
        workspaceId: selectedWorkspaceId,
        ...(selectedBoardId ? { boardId: selectedBoardId } : {}),
      });
      setPreview(nextPreview);
    } catch (err) {
      setPreview(null);
      setError(
        err instanceof Error
          ? err.message
          : "Could not preview this Notion source.",
      );
    } finally {
      inFlightRef.current = false;
      setBusyAction(null);
    }
  }

  async function runImport() {
    if (
      !selectedSource ||
      !selectedWorkspaceId ||
      !preview ||
      inFlightRef.current
    ) {
      return;
    }
    inFlightRef.current = true;
    setBusyAction("import");
    setError("");
    try {
      const importResult = await notionImportApi.importSource({
        sourceId: selectedSource.id,
        sourceType: selectedSource.type,
        workspaceId: selectedWorkspaceId,
        ...(selectedBoardId ? { boardId: selectedBoardId } : {}),
        idempotencyKey: idempotencyKeyRef.current,
      });
      setResult(importResult);
      onImported?.(importResult);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not complete Notion import.",
      );
    } finally {
      inFlightRef.current = false;
      setBusyAction(null);
    }
  }

  const busy = loadingInit || busyAction !== null;

  return (
    <div className="mt-4 min-w-0 space-y-4 border-t border-surface-800 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-xs leading-relaxed text-surface-400">
          Preview authorized Notion pages or databases before importing them as
          plain-text boards, columns, tasks, and checklists.
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            resetPreviewAndKey();
            void loadSourcesAndWorkspaces();
          }}
          className={buttonClass}
          aria-label="Refresh Notion sources"
        >
          <span className="inline-flex items-center gap-1.5">
            <RefreshCw
              size={12}
              className={loadingInit ? "animate-spin motion-reduce:animate-none" : ""}
            />
            Refresh
          </span>
        </button>
      </div>

      {loadingInit && sources.length === 0 ? (
        <p
          role="status"
          className="flex items-center gap-2 text-xs text-surface-400"
        >
          <Loader2
            size={14}
            className="animate-spin motion-reduce:animate-none"
          />
          Loading authorized Notion sources…
        </p>
      ) : (
        <div className="space-y-3">
          <div className="min-w-0">
            <label
              htmlFor="notion-source-select"
              className="block text-xs font-medium text-surface-300"
            >
              Notion page or database
            </label>
            <select
              id="notion-source-select"
              disabled={busy || sources.length === 0}
              value={selectedSourceId}
              onChange={(event) => {
                setSelectedSourceId(event.target.value);
                resetPreviewAndKey();
              }}
              className={selectClass}
            >
              {sources.length === 0 ? (
                <option value="">No shared Notion pages or databases</option>
              ) : (
                sources.map((item) => (
                  <option key={item.id} value={item.id}>
                    [{item.type === "database" ? "Database" : "Page"}]{" "}
                    {item.title}
                  </option>
                ))
              )}
            </select>
            {hasMoreSources && (
              <button
                type="button"
                disabled={busy || loadingMoreSources}
                onClick={() => void loadMoreSources()}
                className="mt-2 text-xs text-primary-400 hover:underline disabled:opacity-50"
              >
                {loadingMoreSources
                  ? "Loading more sources…"
                  : "Load more Notion sources"}
              </button>
            )}
          </div>

          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <div className="min-w-0">
              <label
                htmlFor="notion-workspace-select"
                className="block text-xs font-medium text-surface-300"
              >
                Destination workspace
              </label>
              <select
                id="notion-workspace-select"
                disabled={busy || workspaces.length === 0}
                value={selectedWorkspaceId}
                onChange={(event) => {
                  setSelectedWorkspaceId(event.target.value);
                  setSelectedBoardId("");
                  resetPreviewAndKey();
                }}
                className={selectClass}
              >
                {workspaces.length === 0 ? (
                  <option value="">No accessible workspaces</option>
                ) : (
                  workspaces.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="min-w-0">
              <label
                htmlFor="notion-board-select"
                className="block text-xs font-medium text-surface-300"
              >
                Destination board
              </label>
              <select
                id="notion-board-select"
                disabled={busy || loadingBoards || !selectedWorkspaceId}
                value={selectedBoardId}
                onChange={(event) => {
                  setSelectedBoardId(event.target.value);
                  resetPreviewAndKey();
                }}
                className={selectClass}
              >
                <option value="">Create a new board</option>
                {boards.map((board) => (
                  <option key={board.id} value={board.id}>
                    Append to: {board.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy || !selectedSource || !selectedWorkspaceId}
              onClick={() => void runPreview()}
              className={buttonClass}
            >
              {busyAction === "preview" ? (
                <span className="inline-flex items-center gap-1.5">
                  <Loader2
                    size={13}
                    className="animate-spin motion-reduce:animate-none"
                  />
                  Generating preview…
                </span>
              ) : (
                "Preview import"
              )}
            </button>
          </div>
        </div>
      )}

      {error && (
        <p
          role="alert"
          className="break-words rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-xs text-red-400"
        >
          {error}
        </p>
      )}

      {preview && (
        <section
          aria-label="Notion import preview"
          className="min-w-0 space-y-3 rounded-lg border border-surface-800 bg-surface-950 p-3.5"
        >
          <div className="min-w-0">
            <h3 className="break-words text-sm font-semibold text-surface-100">
              {preview.name}
            </h3>
            <p className="mt-1 text-xs text-surface-400">
              {preview.lists.length} columns · {preview.cardCount} tasks ·{" "}
              {preview.checklistItemCount} checklist items
            </p>
          </div>

          {preview.duplicateWarning?.alreadyImported && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-2.5 text-xs text-amber-300"
            >
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <div className="min-w-0">
                <p className="break-words font-medium">
                  This Notion source was already imported to this workspace (
                  {preview.duplicateWarning.previousImportCount} prior{" "}
                  {preview.duplicateWarning.previousImportCount === 1
                    ? "import"
                    : "imports"}
                  ).
                </p>
                {preview.duplicateWarning.lastBoardId && (
                  <Link
                    href={`/workspaces/${selectedWorkspaceId}/boards/${preview.duplicateWarning.lastBoardId}`}
                    className="mt-1 inline-flex items-center gap-1 underline underline-offset-4"
                  >
                    Open previous board
                    <ExternalLink size={11} />
                  </Link>
                )}
              </div>
            </div>
          )}

          {preview.truncated && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-2.5 text-xs text-amber-300"
            >
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <p className="min-w-0 break-words">
                {preview.truncationReason ??
                  "Some Notion items or blocks were truncated to stay within import limits."}
              </p>
            </div>
          )}

          <ul className="max-h-40 divide-y divide-surface-800 overflow-y-auto rounded-lg border border-surface-800">
            {preview.lists.map((col, idx) => (
              <li
                key={`${col.name}-${idx}`}
                className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
              >
                <span className="min-w-0 break-words text-surface-200">
                  {col.name}
                </span>
                <span className="shrink-0 text-surface-400">
                  {col.cards} {col.cards === 1 ? "task" : "tasks"}
                </span>
              </li>
            ))}
          </ul>

          {preview.unsupportedBlocks.length > 0 && (
            <div className="rounded-lg border border-surface-800 bg-surface-900/50 p-2.5 text-xs text-surface-400">
              <p className="font-medium text-surface-300">
                Unsupported blocks skipped
              </p>
              <ul className="mt-1.5 flex flex-wrap gap-1.5">
                {preview.unsupportedBlocks.map((block) => (
                  <li
                    key={block.type}
                    className="rounded border border-surface-700 bg-surface-950 px-2 py-0.5 font-mono text-[11px]"
                  >
                    {block.type}: {block.count}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {preview.warnings.length > 0 && (
            <ul className="list-disc space-y-1 pl-4 text-[11px] leading-relaxed text-surface-400">
              {preview.warnings.map((warning) => (
                <li key={warning} className="break-words">
                  {warning}
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={busy || Boolean(result && !result.duplicate)}
              onClick={() => void runImport()}
              className="gold-accent inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
            >
              {busyAction === "import" ? (
                <Loader2
                  size={14}
                  className="animate-spin motion-reduce:animate-none"
                />
              ) : (
                <Upload size={14} />
              )}
              {busyAction === "import"
                ? "Importing…"
                : selectedBoardId
                  ? "Import into board"
                  : "Import as new board"}
            </button>
          </div>
        </section>
      )}

      {result && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs text-emerald-300"
        >
          <div className="flex min-w-0 items-start gap-2">
            <CheckCircle2 size={15} className="mt-0.5 shrink-0" />
            <div className="min-w-0">
              <p className="break-words font-medium">
                {result.duplicate
                  ? `Already imported (${result.board.name}).`
                  : result.createdNewBoard
                    ? `Created board "${result.board.name}".`
                    : `Imported columns and tasks into "${result.board.name}".`}
              </p>
              <p className="mt-0.5 text-surface-400">
                {result.preview.lists.length} columns ·{" "}
                {result.preview.cardCount} tasks ·{" "}
                {result.preview.checklistItemCount} checklist items
              </p>
            </div>
          </div>
          <Link
            href={`/workspaces/${result.board.workspaceId}/boards/${result.board.id}`}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-emerald-500/40 px-3 py-1.5 font-medium text-emerald-200 hover:bg-emerald-500/10"
          >
            Open board
            <ExternalLink size={12} />
          </Link>
        </div>
      )}
    </div>
  );
}
