import { afterEach, describe, expect, it } from 'bun:test';
import type { SearchResponse } from '../../apps/web/lib/search';

process.env.NEXT_PUBLIC_API_URL = 'http://localhost:4000/api/v1';

const {
  buildSearchQueryPath,
  flattenSearchResults,
  formatSearchStatusLabel,
  getPaletteEmptyCopy,
  getPaletteViewState,
  getNextSearchOffset,
  getSearchOptionId,
  groupSearchResults,
  isPaletteSelectionAllowed,
  mergeSearchPages,
  nextPaletteIndex,
  resolveSearchItemHref,
  searchApi,
} = await import('../../apps/web/lib/search');

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const sampleResponse: SearchResponse = {
  query: 'alpha',
  workspaces: [
    { id: 'ws-1', title: 'Alpha Workspace', slug: 'alpha-ws', type: 'workspace' },
  ],
  boards: [
    {
      id: 'b-1',
      title: 'Alpha Roadmap',
      workspaceId: 'ws-1',
      workspaceName: 'Alpha Workspace',
      status: 'ACTIVE',
      type: 'board',
    },
  ],
  tasks: [
    {
      id: 't-1',
      title: 'Ship Alpha Search',
      boardId: 'b-1',
      boardName: 'Alpha Roadmap',
      workspaceId: 'ws-1',
      workspaceName: 'Alpha Workspace',
      status: 'IN_PROGRESS',
      type: 'task',
    },
  ],
  counts: { workspaces: 1, boards: 1, tasks: 1, total: 3 },
  hasMore: false,
  limit: 8,
  offset: 0,
};

describe('command palette helpers', () => {
  it('wraps keyboard navigation index across ArrowDown, ArrowUp, Home, and End', () => {
    expect(nextPaletteIndex(0, 'ArrowDown', 0)).toBe(-1);
    expect(nextPaletteIndex(-1, 'ArrowDown', 3)).toBe(0);
    expect(nextPaletteIndex(0, 'ArrowDown', 3)).toBe(1);
    expect(nextPaletteIndex(2, 'ArrowDown', 3)).toBe(0);

    expect(nextPaletteIndex(-1, 'ArrowUp', 3)).toBe(2);
    expect(nextPaletteIndex(0, 'ArrowUp', 3)).toBe(2);
    expect(nextPaletteIndex(2, 'ArrowUp', 3)).toBe(1);

    expect(nextPaletteIndex(2, 'Home', 3)).toBe(0);
    expect(nextPaletteIndex(0, 'End', 3)).toBe(2);
  });

  it('resolves workspace, board, and task navigation URLs cleanly', () => {
    expect(
      resolveSearchItemHref({
        id: 'ws-1',
        title: 'Alpha',
        slug: 'alpha',
        type: 'workspace',
      }),
    ).toBe('/workspaces/ws-1');

    expect(
      resolveSearchItemHref({
        id: 'b-1',
        title: 'Roadmap',
        workspaceId: 'ws-1',
        workspaceName: 'Alpha',
        status: 'ACTIVE',
        type: 'board',
      }),
    ).toBe('/workspaces/ws-1/boards/b-1');

    expect(
      resolveSearchItemHref({
        id: 'task 1/a',
        title: 'Task',
        boardId: 'b-1',
        boardName: 'Roadmap',
        workspaceId: 'ws-1',
        workspaceName: 'Alpha',
        status: 'TODO',
        type: 'task',
      }),
    ).toBe('/workspaces/ws-1/boards/b-1?task=task%201%2Fa');
  });

  it('flattens and groups results in Workspaces -> Boards -> Tasks order', () => {
    const flat = flattenSearchResults(sampleResponse);
    expect(flat.map((item) => item.type)).toEqual([
      'workspace',
      'board',
      'task',
    ]);
    expect(getSearchOptionId(flat[0]!)).toBe(
      'command-palette-option-workspace-ws-1',
    );

    const groups = groupSearchResults(sampleResponse);
    expect(groups.map((g) => g.label)).toEqual([
      'Workspaces',
      'Boards',
      'Tasks',
    ]);
    expect(groups[1]?.total).toBe(1);
  });

  it('computes loading, error, empty, and results states plus empty copy', () => {
    expect(
      getPaletteViewState({ loading: true, error: '', data: null }),
    ).toBe('loading');
    expect(
      getPaletteViewState({
        loading: false,
        error: 'Network failure',
        data: sampleResponse,
      }),
    ).toBe('error');
    expect(
      getPaletteViewState({
        loading: false,
        error: '',
        data: {
          query: 'missing',
          workspaces: [],
          boards: [],
          tasks: [],
          counts: { workspaces: 0, boards: 0, tasks: 0, total: 0 },
          hasMore: false,
          limit: 8,
          offset: 0,
        },
      }),
    ).toBe('empty');
    expect(
      getPaletteViewState({
        loading: true,
        error: '',
        data: sampleResponse,
      }),
    ).toBe('results');

    expect(getPaletteEmptyCopy('   ').title).toContain('No accessible');
    expect(getPaletteEmptyCopy('xyz').description).toContain('"xyz"');
    expect(formatSearchStatusLabel('IN_PROGRESS')).toBe('In progress');
  });

  it('builds search query paths and forwards AbortSignal to fetch', async () => {
    expect(
      buildSearchQueryPath({
        q: '100% test',
        limit: 8,
        offset: 0,
        types: ['workspaces', 'boards'],
      }),
    ).toBe('/search?q=100%25+test&limit=8&offset=0&types=workspaces%2Cboards');

    let observedUrl = '';
    let observedSignal: AbortSignal | null | undefined;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      observedUrl = String(input);
      observedSignal = init?.signal;
      return Response.json({ success: true, data: sampleResponse });
    }) as typeof fetch;

    const controller = new AbortController();
    const res = await searchApi.query(
      { q: 'alpha', limit: 8 },
      { signal: controller.signal },
    );

    expect(res.counts.total).toBe(3);
    expect(observedUrl).toBe('http://localhost:4000/api/v1/search?q=alpha&limit=8');
    expect(observedSignal).toBeDefined();
    controller.abort();
    expect(observedSignal?.aborted).toBe(true);
  });

  it('prevents stale palette selection during debounce/loading/query mismatch and merges paginated results', () => {
    expect(
      isPaletteSelectionAllowed({
        loading: true,
        isTypingDebounce: false,
        query: 'alpha',
        data: sampleResponse,
      }),
    ).toBe(false);
    expect(
      isPaletteSelectionAllowed({
        loading: false,
        isTypingDebounce: true,
        query: 'alph',
        data: sampleResponse,
      }),
    ).toBe(false);
    expect(
      isPaletteSelectionAllowed({
        loading: false,
        isTypingDebounce: false,
        query: 'beta',
        data: sampleResponse,
      }),
    ).toBe(false);
    expect(
      isPaletteSelectionAllowed({
        loading: false,
        isTypingDebounce: false,
        query: '  alpha  ',
        data: sampleResponse,
      }),
    ).toBe(true);

    const merged = mergeSearchPages(
      { ...sampleResponse, hasMore: true, limit: 1, offset: 0 },
      {
        query: 'alpha',
        workspaces: [
          sampleResponse.workspaces[0]!,
          { id: 'ws-2', title: 'Alpha Two', slug: 'alpha-two', type: 'workspace' },
        ],
        boards: [],
        tasks: [],
        counts: { workspaces: 2, boards: 1, tasks: 1, total: 4 },
        hasMore: false,
        limit: 1,
        offset: 1,
      },
    );
    expect(merged.workspaces.map((w) => w.id)).toEqual(['ws-1', 'ws-2']);
    expect(merged.boards.map((b) => b.id)).toEqual(['b-1']);
    expect(merged.hasMore).toBe(false);
    expect(merged.offset).toBe(1);

    expect(
      getNextSearchOffset({
        ...sampleResponse,
        hasMore: true,
        limit: 8,
        offset: 488,
        maxOffset: 500,
      }),
    ).toBe(496);
    expect(
      getNextSearchOffset({
        ...sampleResponse,
        hasMore: true,
        limit: 8,
        offset: 496,
        maxOffset: 500,
      }),
    ).toBeNull();
    expect(
      getNextSearchOffset({
        ...sampleResponse,
        hasMore: false,
        limit: 8,
        offset: 0,
        maxOffset: 500,
      }),
    ).toBeNull();
  });
});
