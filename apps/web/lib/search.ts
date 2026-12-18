import { api } from './api';

export const MAX_SEARCH_OFFSET = 500;

export type SearchResourceType = 'workspaces' | 'boards' | 'tasks';

export interface SearchWorkspaceItem {
  id: string;
  title: string;
  slug: string;
  type: 'workspace';
}

export interface SearchBoardItem {
  id: string;
  title: string;
  workspaceId: string;
  workspaceName: string;
  status: string;
  type: 'board';
}

export interface SearchTaskItem {
  id: string;
  title: string;
  boardId: string;
  boardName: string;
  workspaceId: string;
  workspaceName: string;
  status: string;
  type: 'task';
}

export type SearchItem = SearchWorkspaceItem | SearchBoardItem | SearchTaskItem;

export interface SearchCounts {
  workspaces: number;
  boards: number;
  tasks: number;
  total: number;
}

export interface SearchResponse {
  query: string;
  workspaces: SearchWorkspaceItem[];
  boards: SearchBoardItem[];
  tasks: SearchTaskItem[];
  counts: SearchCounts;
  hasMore: boolean;
  limit: number;
  offset: number;
  maxOffset?: number;
}

export interface SearchGroup {
  type: SearchResourceType;
  label: string;
  total: number;
  items: SearchItem[];
}

export type CommandPaletteViewState = 'loading' | 'error' | 'empty' | 'results';

export interface SearchQueryParams {
  q?: string;
  limit?: number;
  offset?: number;
  types?: SearchResourceType[];
}

export function buildSearchQueryPath(params: SearchQueryParams = {}): string {
  const searchParams = new URLSearchParams();
  if (params.q !== undefined) {
    searchParams.set('q', params.q);
  }
  if (params.limit !== undefined) {
    searchParams.set('limit', String(params.limit));
  }
  if (params.offset !== undefined) {
    searchParams.set('offset', String(params.offset));
  }
  if (params.types && params.types.length > 0) {
    searchParams.set('types', params.types.join(','));
  }
  const qs = searchParams.toString();
  return qs ? `/search?${qs}` : '/search';
}

export function resolveSearchItemHref(item: SearchItem): string {
  switch (item.type) {
    case 'workspace':
      return `/workspaces/${item.id}`;
    case 'board':
      return `/workspaces/${item.workspaceId}/boards/${item.id}`;
    case 'task':
      return `/workspaces/${item.workspaceId}/boards/${item.boardId}?task=${encodeURIComponent(item.id)}`;
  }
}

export function getSearchOptionId(item: SearchItem): string {
  return `command-palette-option-${item.type}-${item.id}`;
}

export function flattenSearchResults(data: SearchResponse | null): SearchItem[] {
  if (!data) return [];
  return [...data.workspaces, ...data.boards, ...data.tasks];
}

export function groupSearchResults(data: SearchResponse | null): SearchGroup[] {
  if (!data) return [];
  const groups: SearchGroup[] = [];
  if (data.workspaces.length > 0) {
    groups.push({
      type: 'workspaces',
      label: 'Workspaces',
      total: data.counts.workspaces,
      items: data.workspaces,
    });
  }
  if (data.boards.length > 0) {
    groups.push({
      type: 'boards',
      label: 'Boards',
      total: data.counts.boards,
      items: data.boards,
    });
  }
  if (data.tasks.length > 0) {
    groups.push({
      type: 'tasks',
      label: 'Tasks',
      total: data.counts.tasks,
      items: data.tasks,
    });
  }
  return groups;
}

export function nextPaletteIndex(
  current: number,
  key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End',
  total: number,
): number {
  if (total <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return total - 1;
  if (key === 'ArrowDown') {
    return current < 0 || current >= total - 1 ? 0 : current + 1;
  }
  return current <= 0 ? total - 1 : current - 1;
}

export function getPaletteViewState(state: {
  loading: boolean;
  error: string;
  data: SearchResponse | null;
}): CommandPaletteViewState {
  if (state.error) return 'error';
  if (state.loading && !state.data) return 'loading';
  if (!state.data) return 'loading';
  return flattenSearchResults(state.data).length === 0 ? 'empty' : 'results';
}

export function isPaletteSelectionAllowed(state: {
  loading: boolean;
  isTypingDebounce: boolean;
  query: string;
  data: SearchResponse | null;
}): boolean {
  if (state.loading || state.isTypingDebounce || !state.data) return false;
  return state.data.query === state.query.trim();
}

function mergeUniqueById<T extends { id: string }>(
  existing: readonly T[],
  incoming: readonly T[],
): T[] {
  if (incoming.length === 0) return [...existing];
  const seen = new Set(existing.map((item) => item.id));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

export function mergeSearchPages(
  current: SearchResponse,
  next: SearchResponse,
): SearchResponse {
  return {
    query: next.query,
    workspaces: mergeUniqueById(current.workspaces, next.workspaces),
    boards: mergeUniqueById(current.boards, next.boards),
    tasks: mergeUniqueById(current.tasks, next.tasks),
    counts: next.counts,
    hasMore: next.hasMore,
    limit: next.limit,
    offset: next.offset,
    maxOffset: next.maxOffset ?? current.maxOffset,
  };
}

export function getNextSearchOffset(
  data: SearchResponse | null,
): number | null {
  if (!data || !data.hasMore) return null;
  const maxOffset = data.maxOffset ?? MAX_SEARCH_OFFSET;
  const nextOffset = data.offset + data.limit;
  return nextOffset <= maxOffset ? nextOffset : null;
}

export function getPaletteEmptyCopy(query: string): {
  title: string;
  description: string;
} {
  const trimmed = query.trim();
  if (!trimmed) {
    return {
      title: 'No accessible workspaces or boards yet',
      description: 'Create or join a workspace to jump right in.',
    };
  }
  return {
    title: 'No matching results',
    description: `No workspaces, boards, or tasks matched "${trimmed}".`,
  };
}

export function formatSearchStatusLabel(status: string): string {
  switch (status) {
    case 'BACKLOG':
      return 'Backlog';
    case 'TODO':
      return 'To do';
    case 'IN_PROGRESS':
      return 'In progress';
    case 'IN_REVIEW':
      return 'In review';
    case 'DONE':
      return 'Done';
    case 'CANCELLED':
      return 'Cancelled';
    case 'ACTIVE':
      return 'Active';
    case 'ARCHIVED':
      return 'Archived';
    default:
      return status;
  }
}

export const searchApi = {
  query: (
    params: SearchQueryParams = {},
    options?: { signal?: AbortSignal },
  ): Promise<SearchResponse> =>
    api.get<SearchResponse>(buildSearchQueryPath(params), {
      signal: options?.signal,
    }),
};
