"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Building2,
  CheckSquare,
  Columns3,
  CornerDownLeft,
  Loader2,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import {
  flattenSearchResults,
  formatSearchStatusLabel,
  getNextSearchOffset,
  getPaletteEmptyCopy,
  getPaletteViewState,
  getSearchOptionId,
  groupSearchResults,
  isPaletteSelectionAllowed,
  mergeSearchPages,
  nextPaletteIndex,
  resolveSearchItemHref,
  searchApi,
  type SearchItem,
  type SearchResponse,
} from "@/lib/search";

const SEARCH_DEBOUNCE_MS = 180;
const PALETTE_LIMIT = 8;

function ItemIcon({ type }: { type: SearchItem["type"] }) {
  if (type === "workspace") {
    return <Building2 size={15} className="shrink-0 text-primary-400" />;
  }
  if (type === "board") {
    return <Columns3 size={15} className="shrink-0 text-primary-400" />;
  }
  return <CheckSquare size={15} className="shrink-0 text-surface-400" />;
}

function itemContextText(item: SearchItem): string {
  if (item.type === "workspace") {
    return `Workspace · /${item.slug}`;
  }
  if (item.type === "board") {
    return item.workspaceName;
  }
  return `${item.workspaceName} · ${item.boardName}`;
}

export function WorkbenchSearch({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const [retryToken, setRetryToken] = useState(0);

  const trap = useFocusTrap(true, onClose);
  const listRef = useRef<HTMLDivElement>(null);
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setDebouncedQuery("");
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const requestSeq = ++requestSeqRef.current;

    setLoading(true);
    setLoadingMore(false);
    setActiveIndex(-1);
    setError("");

    void searchApi
      .query(
        { q: debouncedQuery, limit: PALETTE_LIMIT, offset: 0 },
        { signal: controller.signal },
      )
      .then((next) => {
        if (controller.signal.aborted || requestSeq !== requestSeqRef.current) {
          return;
        }
        setResults(next);
        const totalItems = flattenSearchResults(next).length;
        setActiveIndex(totalItems > 0 ? 0 : -1);
      })
      .catch((err: unknown) => {
        if (
          controller.signal.aborted ||
          requestSeq !== requestSeqRef.current ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          return;
        }
        setError("Search could not load. Check your connection and retry.");
      })
      .finally(() => {
        if (!controller.signal.aborted && requestSeq === requestSeqRef.current) {
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [debouncedQuery, retryToken]);

  const flatItems = useMemo(() => flattenSearchResults(results), [results]);
  const groups = useMemo(() => groupSearchResults(results), [results]);

  const indexByOptionId = useMemo(() => {
    const map = new Map<string, number>();
    flatItems.forEach((item, index) => {
      map.set(getSearchOptionId(item), index);
    });
    return map;
  }, [flatItems]);

  const isTypingDebounce = query.trim() !== debouncedQuery;
  const selectionAllowed = isPaletteSelectionAllowed({
    loading,
    isTypingDebounce,
    query,
    data: results,
  });

  const activeItem =
    selectionAllowed && activeIndex >= 0 && activeIndex < flatItems.length
      ? flatItems[activeIndex]
      : undefined;

  useEffect(() => {
    if (!activeItem || !listRef.current) return;
    const optionEl = listRef.current.querySelector<HTMLElement>(
      `#${CSS.escape(getSearchOptionId(activeItem))}`,
    );
    optionEl?.scrollIntoView({ block: "nearest" });
  }, [activeItem]);

  const viewState = getPaletteViewState({ loading, error, data: results });
  const emptyCopy = getPaletteEmptyCopy(debouncedQuery);
  const nextSearchOffset = getNextSearchOffset(results);

  const handleLoadMore = () => {
    if (
      !results ||
      nextSearchOffset === null ||
      loading ||
      loadingMore ||
      isTypingDebounce
    ) {
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const requestSeq = ++requestSeqRef.current;

    setLoadingMore(true);
    setError("");

    void searchApi
      .query(
        { q: debouncedQuery, limit: results.limit, offset: nextSearchOffset },
        { signal: controller.signal },
      )
      .then((nextPage) => {
        if (controller.signal.aborted || requestSeq !== requestSeqRef.current) {
          return;
        }
        setResults((prev) => (prev ? mergeSearchPages(prev, nextPage) : nextPage));
      })
      .catch((err: unknown) => {
        if (
          controller.signal.aborted ||
          requestSeq !== requestSeqRef.current ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          return;
        }
        setError("Could not load more results. Check your connection and retry.");
      })
      .finally(() => {
        if (!controller.signal.aborted && requestSeq === requestSeqRef.current) {
          setLoadingMore(false);
        }
      });
  };

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }

    if (!selectionAllowed) {
      if (event.key === "Enter") {
        event.preventDefault();
      }
      return;
    }

    if (
      event.key === "ArrowDown" ||
      event.key === "ArrowUp" ||
      event.key === "Home" ||
      event.key === "End"
    ) {
      if (flatItems.length === 0) return;
      event.preventDefault();
      const key = event.key;
      setActiveIndex((prev) => nextPaletteIndex(prev, key, flatItems.length));
      return;
    }

    if (event.key === "Enter" && activeItem) {
      event.preventDefault();
      router.push(resolveSearchItemHref(activeItem));
      onClose();
    }
  };

  const handleRetry = () => {
    setError("");
    setRetryToken((token) => token + 1);
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center bg-black/60 p-3 pt-[10vh] sm:px-4 sm:pt-[14vh]"
      onClick={onClose}
    >
      <div
        ref={trap}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette search"
        className="flex max-h-[80vh] w-full max-w-xl flex-col overflow-hidden rounded-sm border border-surface-700 bg-surface-950 shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-surface-800 px-3 py-2">
          <Search size={16} className="shrink-0 text-primary-400" />
          <input
            type="text"
            role="combobox"
            aria-expanded={true}
            aria-controls="workbench-search-listbox"
            aria-autocomplete="list"
            aria-activedescendant={
              activeItem ? getSearchOptionId(activeItem) : undefined
            }
            aria-label="Search workspaces, boards, and tasks"
            placeholder="Jump to workspace, board, or task…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(-1);
              setError("");
            }}
            onKeyDown={handleInputKeyDown}
            className="min-w-0 flex-1 bg-transparent py-2 text-sm text-surface-100 placeholder:text-surface-500 outline-none"
          />
          {(loading || isTypingDebounce) && (
            <Loader2
              size={15}
              aria-hidden="true"
              className="shrink-0 animate-spin text-surface-400"
            />
          )}
          {query.length > 0 && (
            <button
              type="button"
              aria-label="Clear search"
              title="Clear search"
              onClick={() => {
                setQuery("");
                setError("");
              }}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm text-surface-400 hover:bg-surface-800 hover:text-surface-200"
            >
              <X size={14} />
            </button>
          )}
          <button
            type="button"
            aria-label="Close search"
            title="Close search"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm text-surface-400 hover:bg-surface-800 hover:text-surface-200"
          >
            <span className="sr-only">Close</span>
            <span
              aria-hidden="true"
              className="font-mono text-[10px] text-surface-500"
            >
              ESC
            </span>
          </button>
        </div>

        <div
          ref={listRef}
          id="workbench-search-listbox"
          role="listbox"
          aria-label="Search results"
          aria-live="polite"
          className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-2"
        >
          {viewState === "error" && (
            <div
              role="alert"
              className="flex flex-col items-start justify-between gap-3 rounded-sm border border-red-900/50 bg-red-950/30 p-3 sm:flex-row sm:items-center"
            >
              <p className="text-xs text-red-300">{error}</p>
              <button
                type="button"
                onClick={handleRetry}
                className="gold-accent inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-sm border px-3 py-1.5 text-xs font-medium"
              >
                <RotateCcw size={13} />
                Retry
              </button>
            </div>
          )}

          {viewState === "loading" && (
            <div
              role="status"
              className="flex items-center gap-2 p-3 text-xs text-surface-400"
            >
              <Loader2 size={14} className="animate-spin text-primary-400" />
              <span>
                {debouncedQuery ? "Searching workspaces, boards, and tasks…" : "Loading quick jump…"}
              </span>
            </div>
          )}

          {viewState === "empty" && (
            <div className="p-4 text-center">
              <p className="text-sm font-medium text-surface-200">
                {emptyCopy.title}
              </p>
              <p className="mt-1 text-xs text-surface-500">
                {emptyCopy.description}
              </p>
              {query.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setError("");
                  }}
                  className="mt-3 inline-flex min-h-[36px] items-center rounded-sm border border-surface-700 bg-surface-900 px-3 py-1.5 text-xs text-surface-200 hover:bg-surface-800"
                >
                  Show quick jump
                </button>
              )}
            </div>
          )}

          {viewState === "results" && (
            <div
              className={`space-y-2 transition-opacity ${
                selectionAllowed ? "" : "pointer-events-none opacity-50"
              }`}
              aria-busy={!selectionAllowed}
            >
              {!selectionAllowed && (
                <p role="status" className="px-2 pt-1 text-[11px] text-surface-400">
                  Updating results…
                </p>
              )}
              {!debouncedQuery && (
                <p className="px-2 pt-1 text-[10px] font-semibold uppercase tracking-wider text-surface-500">
                  Quick jump
                </p>
              )}
              {groups.map((group) => {
                const groupLabelId = `workbench-search-group-${group.type}`;
                return (
                  <div
                    key={group.type}
                    role="group"
                    aria-labelledby={groupLabelId}
                    className="space-y-0.5"
                  >
                    <div
                      id={groupLabelId}
                      className="flex items-center justify-between px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-surface-500"
                    >
                      <span>{group.label}</span>
                      <span className="tnum text-surface-500">{group.total}</span>
                    </div>
                    {group.items.map((item) => {
                      const optionId = getSearchOptionId(item);
                      const flatIndex = indexByOptionId.get(optionId) ?? -1;
                      const isActive = flatIndex === activeIndex;
                      const href = resolveSearchItemHref(item);
                      const statusLabel =
                        item.type !== "workspace" && item.status
                          ? formatSearchStatusLabel(item.status)
                          : null;

                      return (
                        <Link
                          key={optionId}
                          id={optionId}
                          href={href}
                          role="option"
                          tabIndex={selectionAllowed ? 0 : -1}
                          aria-disabled={!selectionAllowed || undefined}
                          aria-selected={isActive}
                          onMouseEnter={() => {
                            if (selectionAllowed) setActiveIndex(flatIndex);
                          }}
                          onClick={(event) => {
                            if (!selectionAllowed) {
                              event.preventDefault();
                              return;
                            }
                            onClose();
                          }}
                          className={`flex min-h-[44px] w-full min-w-0 items-center gap-3 rounded-sm border-l-2 px-2.5 py-2 text-sm transition-colors ${
                            isActive
                              ? "border-[var(--gold-edge)] bg-surface-800/80 text-surface-50"
                              : "border-transparent text-surface-300 hover:bg-surface-800/40 hover:text-surface-100"
                          }`}
                        >
                          <ItemIcon type={item.type} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">
                              {item.title}
                            </span>
                            <span className="block truncate text-[11px] text-surface-500">
                              {itemContextText(item)}
                            </span>
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5">
                            {statusLabel && (
                              <span className="rounded-sm border border-surface-700 bg-surface-900 px-1.5 py-0.5 text-[10px] text-surface-400">
                                {statusLabel}
                              </span>
                            )}
                            {isActive && (
                              <span className="gold-accent hidden items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[10px] font-medium sm:inline-flex">
                                Open
                                <CornerDownLeft size={10} />
                              </span>
                            )}
                          </span>
                        </Link>
                      );
                    })}
                  </div>
                );
              })}
              {selectionAllowed && nextSearchOffset !== null && (
                <div className="pt-1">
                  <button
                    type="button"
                    aria-label="Load more search results"
                    disabled={loadingMore}
                    onClick={handleLoadMore}
                    className="flex min-h-[38px] w-full items-center justify-center gap-2 rounded-sm border border-surface-700 bg-surface-900/70 px-3 py-1.5 text-xs font-medium text-surface-200 hover:bg-surface-800 disabled:opacity-50"
                  >
                    {loadingMore ? (
                      <>
                        <Loader2 size={13} className="animate-spin" />
                        Loading more…
                      </>
                    ) : (
                      "Load more results"
                    )}
                  </button>
                </div>
              )}
              {selectionAllowed &&
                nextSearchOffset === null &&
                results &&
                flatItems.length < results.counts.total && (
                  <p className="px-2 py-1.5 text-center text-[11px] text-surface-500">
                    Refine your search to view more results.
                  </p>
                )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-surface-800 bg-workbench-chrome px-3 py-2 text-[11px] text-surface-500">
          <div className="flex flex-wrap items-center gap-3">
            <span className="hidden sm:inline">
              <kbd className="rounded-sm border border-surface-700 bg-surface-900 px-1 py-0.5 font-mono text-[10px] text-surface-300">
                ↑↓
              </kbd>{" "}
              Navigate
            </span>
            <span className="hidden sm:inline">
              <kbd className="rounded-sm border border-surface-700 bg-surface-900 px-1 py-0.5 font-mono text-[10px] text-surface-300">
                ↵
              </kbd>{" "}
              Open
            </span>
            <span>
              <kbd className="rounded-sm border border-surface-700 bg-surface-900 px-1 py-0.5 font-mono text-[10px] text-surface-300">
                Esc
              </kbd>{" "}
              Close
            </span>
          </div>
          {results && (
            <span className="tnum">
              {results.counts.total}{" "}
              {results.counts.total === 1 ? "accessible match" : "accessible matches"}
              {results.hasMore ? "+" : ""}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
