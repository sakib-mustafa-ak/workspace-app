jest.mock('@repo/database', () => {
  const actual = jest.requireActual<Record<string, unknown>>('@repo/database');
  return {
    ...actual,
    BOARD_DESCRIPTION_MAX_LENGTH: 2048,
    TASK_DESCRIPTION_MAX_LENGTH: 10000,
    accountPlugins: {
      id: 'accountPlugins.id',
      userId: 'accountPlugins.userId',
      key: 'accountPlugins.key',
      enabled: 'accountPlugins.enabled',
      credentials: 'accountPlugins.credentials',
      credentialsContext: 'accountPlugins.credentialsContext',
      updatedAt: 'accountPlugins.updatedAt',
    },
    notionImportRuns: {
      id: 'notionImportRuns.id',
      workspaceId: 'notionImportRuns.workspaceId',
      userId: 'notionImportRuns.userId',
      idempotencyKey: 'notionImportRuns.idempotencyKey',
      sourceId: 'notionImportRuns.sourceId',
      sourceType: 'notionImportRuns.sourceType',
      boardId: 'notionImportRuns.boardId',
      status: 'notionImportRuns.status',
      summary: 'notionImportRuns.summary',
      createdAt: 'notionImportRuns.createdAt',
      updatedAt: 'notionImportRuns.updatedAt',
    },
  };
});

import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  auditEvents,
  boardColumns,
  boards,
  checklistItems,
  notionImportRuns,
  tasks,
  type Db,
} from '@repo/database';
import { BoardAccessService } from '../../common/board-access/board-access.service';
import { WorkspaceRoleService } from '../../common/services/workspace-role.service';
import { BoardsEventBus } from '../boards/events/boards.events';
import { encryptTokens } from './plugin-crypto';
import { parseNotionSource, sanitizePlainText } from './notion-parser';
import { NotionProviderService } from './notion-provider.service';
import {
  NOTION_IN_PROGRESS_STALE_MS,
  NotionImportService,
} from './notion-import.service';

describe('NotionParser', () => {
  it('strips scripts and HTML tags into inert plain text', () => {
    expect(
      sanitizePlainText(
        '<script>alert("xss")</script><b>Hello</b> <img src=x onerror=alert(1)>World',
      ),
    ).toBe('Hello World');
    expect(sanitizePlainText('<script>only()</script>')).toBe('');
  });

  it('parses a Notion database with status columns, due dates, checklists, and unsupported blocks', () => {
    const parsed = parseNotionSource({
      sourceType: 'database',
      sourceId: 'db-1',
      database: {
        id: 'db-1',
        title: [{ plain_text: '<script>evil()</script>Roadmap DB' }],
        description: [{ plain_text: '<b>Q4</b> priorities' }],
        properties: {
          Name: { type: 'title' },
          Status: {
            type: 'status',
            status: {
              options: [{ name: 'To Do' }, { name: 'Done' }],
            },
          },
          Due: { type: 'date' },
        },
      },
      items: [
        {
          page: {
            id: 'card-1',
            properties: {
              Name: {
                type: 'title',
                title: [{ plain_text: '<img src=x onerror=alert(1)>Ship API' }],
              },
              Status: { type: 'status', status: { name: 'Done' } },
              Due: {
                type: 'date',
                date: { start: '2026-12-20T10:00:00.000Z' },
              },
              Notes: {
                type: 'rich_text',
                rich_text: [{ plain_text: 'Verify <i>audit</i> logs' }],
              },
            },
          },
          blocks: [
            {
              type: 'paragraph',
              paragraph: { rich_text: [{ plain_text: 'Run checks' }] },
            },
            {
              type: 'to_do',
              to_do: {
                rich_text: [{ plain_text: '<b>Unit</b> tests' }],
                checked: true,
              },
            },
            { type: 'image' },
            { type: 'pdf' },
            { type: 'image' },
          ],
        },
        {
          page: {
            id: 'card-2',
            properties: {
              Name: {
                type: 'title',
                title: [{ plain_text: '<script>x()</script>' }],
              },
            },
          },
          blocks: [],
        },
      ],
      truncated: true,
      truncationReason:
        'Database import is limited to 100 items across 5 pages.',
    });

    expect(parsed.name).toBe('Roadmap DB');
    expect(parsed.description).toBe('Q4 priorities');
    expect(parsed.columns.map((c) => c.name)).toEqual([
      'To Do',
      'Done',
      'Imported',
    ]);
    expect(parsed.columns[1]?.cards[0]).toEqual({
      title: 'Ship API',
      description: 'Verify audit logs\nRun checks',
      status: 'DONE',
      dueDate: '2026-12-20T10:00:00.000Z',
      items: [{ text: 'Unit tests', completed: true }],
    });
    expect(parsed.columns[2]?.cards[0]?.title).toBe('Untitled');
    expect(parsed.preview.unsupportedBlocks).toEqual([
      { type: 'image', count: 2 },
      { type: 'pdf', count: 1 },
    ]);
    expect(parsed.preview.truncated).toBe(true);
    expect(parsed.preview.truncationReason).toContain('100 items');
  });

  it('defaults database columns to Imported when no Select or Status property exists', () => {
    const parsed = parseNotionSource({
      sourceType: 'database',
      sourceId: 'db-2',
      database: {
        id: 'db-2',
        title: [{ plain_text: 'Simple List' }],
        properties: { Name: { type: 'title' } },
      },
      items: [
        {
          page: {
            id: 'p-1',
            properties: {
              Name: { type: 'title', title: [{ plain_text: 'Item A' }] },
            },
          },
          blocks: [],
        },
      ],
      truncated: false,
    });
    expect(parsed.columns).toHaveLength(1);
    expect(parsed.columns[0]?.name).toBe('Imported');
    expect(parsed.columns[0]?.cards[0]?.title).toBe('Item A');
  });

  it('parses a Notion page into columns, tasks, checklists, and unsupported blocks', () => {
    const parsed = parseNotionSource({
      sourceType: 'page',
      sourceId: 'page-1',
      page: {
        id: 'page-1',
        properties: {
          title: {
            type: 'title',
            title: [{ plain_text: 'Sprint Plan' }],
          },
        },
      },
      blocks: [
        {
          type: 'heading_2',
          heading_2: { rich_text: [{ plain_text: 'In Progress' }] },
        },
        {
          type: 'heading_3',
          heading_3: { rich_text: [{ plain_text: 'Build Notion Importer' }] },
        },
        {
          type: 'paragraph',
          paragraph: { rich_text: [{ plain_text: 'Safe plain text' }] },
        },
        {
          type: 'to_do',
          to_do: { rich_text: [{ plain_text: 'Add parser' }], checked: true },
        },
        { type: 'video' },
        { type: 'synced_block' },
        { type: 'embed' },
        { type: 'audio' },
      ],
      truncated: false,
    });

    expect(parsed.name).toBe('Sprint Plan');
    expect(parsed.columns[0]?.name).toBe('In Progress');
    expect(parsed.columns[0]?.cards[0]).toEqual({
      title: 'Build Notion Importer',
      description: 'Safe plain text',
      status: 'IN_PROGRESS',
      dueDate: null,
      items: [{ text: 'Add parser', completed: true }],
    });
    expect(parsed.preview.unsupportedBlocks).toEqual([
      { type: 'audio', count: 1 },
      { type: 'embed', count: 1 },
      { type: 'synced_block', count: 1 },
      { type: 'video', count: 1 },
    ]);
  });
});

describe('NotionProviderService', () => {
  const encryptionKey = Buffer.alloc(32, 7).toString('base64');

  afterEach(() => jest.restoreAllMocks());

  function buildProvider(row: Record<string, unknown> | null) {
    const db = {
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue(row ? [row] : []),
          }),
        }),
      }),
      update: jest.fn(),
    } as unknown as Db;
    const config = new ConfigService({
      plugins: { encryptionKey },
    });
    return new NotionProviderService(db, config);
  }

  it('retries once on 429/503, enforces Notion headers, and never fetches external attachment URLs', async () => {
    const encrypted = encryptTokens(
      { accessToken: 'secret-notion-token' },
      encryptionKey,
      'account:user-1:notion',
    );
    const provider = buildProvider({
      id: 'ap-1',
      userId: 'user-1',
      enabled: true,
      credentials: encrypted,
      credentialsContext: 'account:user-1:notion',
    });

    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'rate limited secret' }), {
          status: 429,
          headers: { 'retry-after': '0' },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: 'page-1',
          properties: {
            title: { type: 'title', title: [{ plain_text: 'Spec' }] },
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          results: [
            {
              id: 'b-1',
              type: 'image',
              image: { external: { url: 'https://evil.example/image.png' } },
            },
          ],
          has_more: false,
          next_cursor: null,
        }),
      );

    const fetched = await provider.fetchSourceContent(
      'user-1',
      'page-1',
      'page',
    );
    expect(fetched.sourceType).toBe('page');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const [url, init] of fetchMock.mock.calls) {
      const urlStr =
        typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      expect(urlStr.startsWith('https://api.notion.com/v1/')).toBe(true);
      expect(urlStr).not.toContain('evil.example');
      expect(init?.redirect).toBe('error');
      expect(init?.headers).toMatchObject({
        'Notion-Version': '2022-06-28',
        Authorization: 'Bearer secret-notion-token',
      });
    }
  });

  it('never leaks raw Notion error bodies or tokens on provider failure', async () => {
    const encrypted = encryptTokens(
      { accessToken: 'secret-notion-token-xyz' },
      encryptionKey,
      'account:user-1:notion',
    );
    const provider = buildProvider({
      id: 'ap-1',
      userId: 'user-1',
      enabled: true,
      credentials: encrypted,
      credentialsContext: 'account:user-1:notion',
    });

    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          message: 'RAW_SENSITIVE_ERROR secret-notion-token-xyz',
        }),
        { status: 500 },
      ),
    );

    await expect(provider.listSources('user-1')).rejects.toThrow(
      BadGatewayException,
    );
    try {
      await provider.listSources('user-1');
    } catch (err) {
      expect((err as Error).message).not.toContain('RAW_SENSITIVE_ERROR');
      expect((err as Error).message).not.toContain('secret-notion-token-xyz');
    }
  });

  it('rejects concurrent disconnect/reconnect during token refresh via CAS', async () => {
    const expiredEncrypted = encryptTokens(
      {
        accessToken: 'expired-token',
        refreshToken: 'refresh-token-1',
        expiresAt: Date.now() - 60_000,
      },
      encryptionKey,
      'account:user-1:notion',
    );
    const db = {
      select: jest
        .fn()
        .mockReturnValueOnce({
          from: jest.fn().mockReturnValue({
            where: jest.fn().mockReturnValue({
              limit: jest.fn().mockResolvedValue([
                {
                  id: 'ap-1',
                  userId: 'user-1',
                  enabled: true,
                  credentials: expiredEncrypted,
                  credentialsContext: 'account:user-1:notion',
                },
              ]),
            }),
          }),
        })
        .mockReturnValueOnce({
          from: jest.fn().mockReturnValue({
            where: jest.fn().mockReturnValue({
              limit: jest
                .fn()
                .mockResolvedValue([{ enabled: false, hasCreds: null }]),
            }),
          }),
        }),
      update: jest.fn().mockReturnValue({
        set: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            returning: jest.fn().mockResolvedValue([]),
          }),
        }),
      }),
    } as unknown as Db;

    const config = new ConfigService({
      plugins: {
        encryptionKey,
        notion: { clientId: 'cid', clientSecret: 'csec' },
      },
    });
    const provider = new NotionProviderService(db, config);
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        access_token: 'new-token',
        refresh_token: 'new-refresh',
        expires_in: 3600,
      }),
    );

    await expect(provider.listSources('user-1')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('enforces execution deadline and external request budget', async () => {
    const encrypted = encryptTokens(
      { accessToken: 'secret-notion-token' },
      encryptionKey,
      'account:user-1:notion',
    );
    const provider = buildProvider({
      id: 'ap-1',
      userId: 'user-1',
      enabled: true,
      credentials: encrypted,
      credentialsContext: 'account:user-1:notion',
    });

    await expect(
      provider.fetchSourceContent('user-1', 'page-1', 'page', {
        deadlineMs: -1,
      }),
    ).rejects.toThrow(GatewayTimeoutException);

    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        Response.json({
          id: 'page-1',
          properties: {
            title: { type: 'title', title: [{ plain_text: 'Budget Page' }] },
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          results: [
            {
              id: 'container-1',
              type: 'toggle',
              has_children: true,
              toggle: { rich_text: [{ plain_text: 'Toggle' }] },
            },
          ],
          has_more: false,
          next_cursor: null,
        }),
      );

    const budgeted = await provider.fetchSourceContent(
      'user-1',
      'page-1',
      'page',
      { maxRequests: 2 },
    );
    expect(budgeted.truncated).toBe(true);
    expect(budgeted.truncationReason).toContain('external request limit');
  });
});

describe('NotionImportService', () => {
  const sampleFetched = {
    sourceType: 'page' as const,
    sourceId: 'page-1',
    page: {
      id: 'page-1',
      properties: {
        title: { type: 'title', title: [{ plain_text: 'Board Title' }] },
      },
    },
    blocks: [
      {
        type: 'heading_2',
        heading_2: { rich_text: [{ plain_text: 'Backlog' }] },
      },
      {
        type: 'to_do',
        to_do: {
          rich_text: [{ plain_text: 'First task item' }],
          checked: false,
        },
      },
    ],
    truncated: false,
  };

  function setup(options?: {
    existingRun?: Record<string, unknown> | null;
    txFail?: boolean;
    restrictedAccessUserIds?: string[] | null;
    reclaimedStaleRun?: Record<string, unknown> | null;
    boardAccessRejected?: boolean;
  }) {
    const writes: Array<{ table: unknown; rows: unknown }> = [];
    const runUpdatedAt = new Date('2026-12-10T01:00:00.000Z');
    const forUpdate = jest.fn().mockImplementation(() => {
      const callIndex = forUpdate.mock.calls.length;
      if (callIndex === 1) {
        return Promise.resolve([
          {
            id: 'run-1',
            status: 'IN_PROGRESS',
            updatedAt: options?.reclaimedStaleRun?.updatedAt ?? runUpdatedAt,
          },
        ]);
      }
      return Promise.resolve([
        {
          id: 'ws-1',
          workspaceId: 'ws-1',
          name: 'Existing Board',
          status: 'ACTIVE',
          accessUserIds: options?.restrictedAccessUserIds ?? null,
        },
      ]);
    });
    const tx = {
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockImplementation(() => {
            const rows = [
              {
                position: 2,
                id: 'ws-1',
                role: 'EDITOR',
                status: 'ACTIVE',
              },
            ];
            return Object.assign(Promise.resolve(rows), {
              for: forUpdate,
              limit: jest.fn().mockResolvedValue(rows),
            });
          }),
        }),
      }),
      insert: jest.fn().mockImplementation((table: unknown) => ({
        values: (rows: unknown) => {
          if (options?.txFail && table === tasks) {
            throw new Error('Simulated DB write error');
          }
          writes.push({ table, rows });
          return Object.assign(Promise.resolve(), {
            returning: () =>
              Promise.resolve([
                {
                  id: 'board-new',
                  workspaceId: 'ws-1',
                  name: 'Board Title',
                  status: 'ACTIVE',
                },
              ]),
          });
        },
      })),
      update: jest.fn().mockReturnValue({
        set: jest.fn().mockReturnValue({
          where: jest.fn().mockResolvedValue([]),
        }),
      }),
    };

    const claimReturning = jest
      .fn()
      .mockResolvedValue(
        options?.existingRun ? [] : [{ id: 'run-1', updatedAt: runUpdatedAt }],
      );
    const db = {
      insert: jest.fn().mockReturnValue({
        values: jest.fn().mockReturnValue({
          onConflictDoNothing: jest.fn().mockReturnValue({
            returning: claimReturning,
          }),
        }),
      }),
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest
              .fn()
              .mockResolvedValue(
                options?.existingRun ? [options.existingRun] : [],
              ),
            orderBy: jest.fn().mockResolvedValue([]),
          }),
        }),
      }),
      update: jest.fn().mockReturnValue({
        set: jest.fn().mockReturnValue({
          where: jest.fn().mockImplementation(() =>
            Object.assign(Promise.resolve([]), {
              returning: () =>
                Promise.resolve(
                  options?.reclaimedStaleRun ? [options.reclaimedStaleRun] : [],
                ),
            }),
          ),
        }),
      }),
      transaction: jest
        .fn()
        .mockImplementation(
          async (fn: (executor: typeof tx) => Promise<unknown>) => fn(tx),
        ),
    } as unknown as Db;

    const provider = {
      listSources: jest.fn(),
      fetchSourceContent: jest.fn().mockResolvedValue(sampleFetched),
    } as unknown as NotionProviderService;
    const roles = {
      requireWorkspaceRole: jest.fn().mockResolvedValue(undefined),
    } as unknown as WorkspaceRoleService;
    const boardAccess = {
      require: options?.boardAccessRejected
        ? jest
            .fn()
            .mockRejectedValue(new ForbiddenException('Board access denied.'))
        : jest.fn().mockResolvedValue({
            board: {
              id: 'board-existing',
              workspaceId: 'ws-1',
              status: 'ACTIVE',
            },
            role: 'EDITOR',
          }),
    } as unknown as BoardAccessService;
    const events = {
      publishBoardCreated: jest.fn(),
    } as unknown as BoardsEventBus;

    const service = new NotionImportService(
      db,
      provider,
      roles,
      boardAccess,
      events,
    );
    return { service, db, tx, writes, roles, boardAccess, events, forUpdate };
  }

  it('revalidates destination board access on COMPLETED replay and strips internal fields', async () => {
    const savedSummary = {
      board: { id: 'board-1', workspaceId: 'ws-1', name: 'Board Title' },
      preview: { sourceId: 'page-1', cardCount: 1 },
      createdNewBoard: true,
    };
    const { service, db, events, boardAccess } = setup({
      existingRun: {
        id: 'run-1',
        sourceId: 'page-1',
        sourceType: 'page',
        boardId: 'board-1',
        status: 'COMPLETED',
        summary: { ...savedSummary, requestedBoardId: null },
        updatedAt: new Date(),
      },
    });

    const result = await service.importSource('user-1', {
      sourceId: 'page-1',
      sourceType: 'page',
      workspaceId: 'ws-1',
      idempotencyKey: 'idem-1',
    });

    expect(boardAccess.require).toHaveBeenCalledWith(
      'board-1',
      'user-1',
      'ws-1',
    );
    expect(result).toEqual({ ...savedSummary, duplicate: true });
    expect(db.transaction).not.toHaveBeenCalled();
    expect(events.publishBoardCreated).not.toHaveBeenCalled();

    const revoked = setup({
      existingRun: {
        id: 'run-1',
        sourceId: 'page-1',
        sourceType: 'page',
        boardId: 'board-1',
        status: 'COMPLETED',
        summary: { ...savedSummary, requestedBoardId: null },
        updatedAt: new Date(),
      },
      boardAccessRejected: true,
    });
    await expect(
      revoked.service.importSource('user-1', {
        sourceId: 'page-1',
        sourceType: 'page',
        workspaceId: 'ws-1',
        idempotencyKey: 'idem-1',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects idempotencyKey reuse for a different destination board', async () => {
    const { service } = setup({
      existingRun: {
        id: 'run-1',
        sourceId: 'page-1',
        sourceType: 'page',
        boardId: 'board-1',
        status: 'COMPLETED',
        summary: {
          board: { id: 'board-1', workspaceId: 'ws-1', name: 'Board Title' },
          preview: { sourceId: 'page-1', cardCount: 1 },
          createdNewBoard: false,
          requestedBoardId: 'board-1',
        },
        updatedAt: new Date(),
      },
    });

    await expect(
      service.importSource('user-1', {
        sourceId: 'page-1',
        sourceType: 'page',
        workspaceId: 'ws-1',
        boardId: 'board-2',
        idempotencyKey: 'idem-1',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('throws 409 Conflict when an identical idempotencyKey is IN_PROGRESS and recovers stale IN_PROGRESS runs', async () => {
    const { service, db } = setup({
      existingRun: {
        id: 'run-1',
        sourceId: 'page-1',
        sourceType: 'page',
        boardId: null,
        status: 'IN_PROGRESS',
        summary: { requestedBoardId: null },
        updatedAt: new Date(),
      },
    });

    await expect(
      service.importSource('user-1', {
        sourceId: 'page-1',
        sourceType: 'page',
        workspaceId: 'ws-1',
        idempotencyKey: 'idem-1',
      }),
    ).rejects.toThrow(ConflictException);
    expect(db.transaction).not.toHaveBeenCalled();

    const reclaimedAt = new Date();
    const staleSetup = setup({
      existingRun: {
        id: 'run-1',
        sourceId: 'page-1',
        sourceType: 'page',
        boardId: null,
        status: 'IN_PROGRESS',
        summary: { requestedBoardId: null },
        updatedAt: new Date(Date.now() - NOTION_IN_PROGRESS_STALE_MS - 10_000),
      },
      reclaimedStaleRun: {
        id: 'run-1',
        updatedAt: reclaimedAt,
      },
    });
    const recovered = await staleSetup.service.importSource('user-1', {
      sourceId: 'page-1',
      sourceType: 'page',
      workspaceId: 'ws-1',
      idempotencyKey: 'idem-1',
    });
    expect(recovered.duplicate).toBe(false);
    expect(staleSetup.db.transaction).toHaveBeenCalledTimes(1);
  });

  it('re-checks EDITOR role and board access inside transaction and logs IDs/counts only to auditEvents', async () => {
    const { service, roles, boardAccess, writes, events, forUpdate } = setup();

    await service.importSource('user-1', {
      sourceId: 'page-1',
      sourceType: 'page',
      workspaceId: 'ws-1',
      boardId: 'board-existing',
      idempotencyKey: 'idem-existing-board',
    });

    expect(forUpdate).toHaveBeenCalledWith('update');
    expect(roles.requireWorkspaceRole).toHaveBeenCalledTimes(2);
    expect(boardAccess.require).toHaveBeenCalledWith(
      'board-existing',
      'user-1',
      'ws-1',
    );
    // Existing board import must not publish BoardCreated.
    expect(events.publishBoardCreated).not.toHaveBeenCalled();

    const restrictedSetup = setup({
      restrictedAccessUserIds: ['owner-only'],
    });
    await expect(
      restrictedSetup.service.importSource('user-1', {
        sourceId: 'page-1',
        sourceType: 'page',
        workspaceId: 'ws-1',
        boardId: 'board-existing',
        idempotencyKey: 'idem-restricted-board',
      }),
    ).rejects.toThrow(ForbiddenException);

    const auditWrite = writes.find((w) => w.table === auditEvents);
    expect(auditWrite).toBeDefined();
    expect(auditWrite?.rows).toMatchObject({
      action: 'plugin.notion.imported',
      resourceType: 'board',
      metadata: {
        sourceId: 'page-1',
        sourceType: 'page',
        createdNewBoard: false,
        columnCount: 1,
        taskCount: 1,
        checklistItemCount: 1,
      },
    });
    const serializedAudit = JSON.stringify(auditWrite?.rows);
    expect(serializedAudit).not.toContain('First task item');
    expect(serializedAudit).not.toContain('Board Title');
    expect(writes.some((w) => w.table === boardColumns)).toBe(true);
    expect(writes.some((w) => w.table === tasks)).toBe(true);
    expect(writes.some((w) => w.table === checklistItems)).toBe(true);
    expect(writes.some((w) => w.table === boards)).toBe(false);
  });

  it('aborts and marks run FAILED without publishing BoardCreated when transaction fails', async () => {
    const { service, db, events } = setup({ txFail: true });
    await expect(
      service.importSource('user-1', {
        sourceId: 'page-1',
        sourceType: 'page',
        workspaceId: 'ws-1',
        idempotencyKey: 'idem-fail',
      }),
    ).rejects.toThrow('Simulated DB write error');
    expect(events.publishBoardCreated).not.toHaveBeenCalled();
    expect(db.update).toHaveBeenCalledWith(notionImportRuns);
  });

  it('rejects permission loss occurring before the transaction commit', async () => {
    const { service, roles, db } = setup();
    (roles.requireWorkspaceRole as jest.Mock)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(
        new ForbiddenException('Insufficient workspace role.'),
      );

    await expect(
      service.importSource('user-1', {
        sourceId: 'page-1',
        sourceType: 'page',
        workspaceId: 'ws-1',
        idempotencyKey: 'idem-revoked',
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(db.update).toHaveBeenCalledWith(notionImportRuns);
  });
});
