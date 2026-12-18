import assert from 'node:assert/strict';
import 'reflect-metadata';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import request from 'supertest';

delete process.env.DATABASE_URL;

const requireDatabase = createRequire(
  new URL('../../../packages/database/package.json', import.meta.url),
);
const { PGlite } = requireDatabase('@electric-sql/pglite');
const { drizzle } = requireDatabase('drizzle-orm/pglite');
const schema = await import('../../../packages/database/dist/index.js');

const { DatabaseModule } = await import(
  '../dist/infrastructure/database/database.module.js'
);
const { RedisModule } = await import(
  '../dist/infrastructure/redis/redis.module.js'
);
const { AuthModule } = await import('../dist/modules/auth/auth.module.js');
const { JwtAuthGuard } = await import(
  '../dist/modules/auth/guards/jwt-auth.guard.js'
);
const { WorkspaceMembershipGuard } = await import(
  '../dist/common/guards/workspace-membership.guard.js'
);
const { BoardAccessModule } = await import(
  '../dist/common/board-access/board-access.module.js'
);
const { BoardAccessGuard } = await import(
  '../dist/common/board-access/board-access.guard.js'
);
const { BoardsModule } = await import(
  '../dist/modules/boards/boards.module.js'
);
const { BoardsEventBus } = await import(
  '../dist/modules/boards/events/boards.events.js'
);
const { PluginsModule } = await import(
  '../dist/modules/plugins/plugins.module.js'
);
const { NotionImportController } = await import(
  '../dist/modules/plugins/notion-import.controller.js'
);
const { NotionImportService } = await import(
  '../dist/modules/plugins/notion-import.service.js'
);
const { NotionProviderService } = await import(
  '../dist/modules/plugins/notion-provider.service.js'
);
const { WorkspaceRoleService } = await import(
  '../dist/common/services/workspace-role.service.js'
);
const { ResponseInterceptor } = await import(
  '../dist/common/interceptors/response.interceptor.js'
);
const { BusinessExceptionFilter } = await import(
  '../dist/common/filters/business-exception.filter.js'
);
const { EMAIL_DNS } = await import(
  '../dist/modules/auth/services/email-domain.service.js'
);
const { TokenService } = await import(
  '../dist/modules/auth/services/token.service.js'
);

const database = new PGlite();
const db = drizzle(database);
const encryptionKey = randomBytes(32).toString('base64');
const realFetch = globalThis.fetch;
const fetchCalls = [];
let slowNotionDelayMs = 0;
let onDatabaseQueryHook = null;

function buildMockNotionResponse(url, init = {}) {
  const method = (init.method ?? 'GET').toUpperCase();
  if (url === 'https://api.notion.com/v1/oauth/token' && method === 'POST') {
    const auth = init.headers?.Authorization ?? init.headers?.authorization ?? '';
    assert.ok(
      auth.startsWith('Basic '),
      'Notion token exchange must use Basic auth',
    );
    const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
    assert.equal(decoded, 'notion-client-id:notion-client-secret');
    return Response.json({
      access_token: 'notion-secret-token-value',
      bot_id: 'bot-1',
      workspace_name: 'Mock Notion',
    });
  }

  if (url === 'https://api.notion.com/v1/search' && method === 'POST') {
    return Response.json({
      results: [
        {
          id: 'db-roadmap-1',
          object: 'database',
          url: 'https://www.notion.so/db-roadmap-1',
          last_edited_time: '2026-12-01T10:00:00.000Z',
          title: [{ plain_text: 'Product Roadmap' }],
        },
        {
          id: 'page-sprint-1',
          object: 'page',
          url: 'https://www.notion.so/page-sprint-1',
          last_edited_time: '2026-12-02T10:00:00.000Z',
          properties: {
            title: {
              type: 'title',
              title: [{ plain_text: 'Sprint Notes' }],
            },
          },
        },
      ],
      has_more: false,
      next_cursor: null,
    });
  }

  if (url === 'https://api.notion.com/v1/databases/db-roadmap-1' && method === 'GET') {
    return Response.json({
      id: 'db-roadmap-1',
      title: [{ plain_text: '<script>alert(1)</script>Product Roadmap' }],
      description: [{ plain_text: '<b>Sanitized</b> roadmap' }],
      properties: {
        Name: { type: 'title' },
        Status: {
          type: 'status',
          status: { options: [{ name: 'To Do' }, { name: 'Done' }] },
        },
        Due: { type: 'date' },
      },
    });
  }

  if (
    url === 'https://api.notion.com/v1/databases/db-roadmap-1/query' &&
    method === 'POST'
  ) {
    const body = JSON.parse(String(init.body ?? '{}'));
    const cursor = body.start_cursor ?? null;
    if (!cursor) {
      return Response.json({
        results: [
          {
            id: 'card-alpha-1',
            properties: {
              Name: {
                type: 'title',
                title: [
                  {
                    plain_text:
                      '<img src=x onerror=alert(1)>Ship Notion Importer',
                  },
                ],
              },
              Status: { type: 'status', status: { name: 'Done' } },
              Due: {
                type: 'date',
                date: { start: '2026-12-25T00:00:00.000Z' },
              },
            },
          },
        ],
        has_more: true,
        next_cursor: 'page-2',
      });
    }
    const pageNum = Number(cursor.split('-')[1] ?? 2);
    return Response.json({
      results: [
        {
          id: `card-page-${pageNum}`,
          properties: {
            Name: {
              type: 'title',
              title: [{ plain_text: `Task from page ${pageNum}` }],
            },
            Status: { type: 'status', status: { name: 'To Do' } },
          },
        },
      ],
      // Stay has_more=true beyond MAX_PAGES (5) to prove bounded pagination + truncation!
      has_more: true,
      next_cursor: `page-${pageNum + 1}`,
    });
  }

  if (
    url.startsWith('https://api.notion.com/v1/blocks/card-alpha-1/children') &&
    method === 'GET'
  ) {
    return Response.json({
      results: [
        {
          id: 'blk-1',
          type: 'paragraph',
          paragraph: {
            rich_text: [
              { plain_text: '<script>xss()</script>Clean paragraph' },
            ],
          },
        },
        {
          id: 'blk-2',
          type: 'to_do',
          to_do: {
            rich_text: [{ plain_text: 'Verify checklist' }],
            checked: true,
          },
        },
        {
          id: 'blk-3',
          type: 'image',
          image: {
            type: 'external',
            external: { url: 'https://evil-attachment.example/secret.png' },
          },
        },
        {
          id: 'blk-4',
          type: 'pdf',
          pdf: {
            type: 'external',
            external: { url: 'https://evil-attachment.example/spec.pdf' },
          },
        },
        { id: 'blk-5', type: 'video' },
        { id: 'blk-6', type: 'synced_block' },
      ],
      has_more: false,
      next_cursor: null,
    });
  }

  if (
    url.startsWith('https://api.notion.com/v1/blocks/card-page-') &&
    method === 'GET'
  ) {
    return Response.json({ results: [], has_more: false, next_cursor: null });
  }

  if (url === 'https://api.notion.com/v1/pages/page-sprint-1' && method === 'GET') {
    return Response.json({
      id: 'page-sprint-1',
      properties: {
        title: { type: 'title', title: [{ plain_text: 'Sprint Notes' }] },
      },
    });
  }

  if (
    url.startsWith('https://api.notion.com/v1/blocks/page-sprint-1/children') &&
    method === 'GET'
  ) {
    return Response.json({
      results: [
        {
          id: 'pg-blk-1',
          type: 'heading_2',
          heading_2: { rich_text: [{ plain_text: 'Action Items' }] },
        },
        {
          id: 'pg-blk-2',
          type: 'to_do',
          to_do: { rich_text: [{ plain_text: 'Follow up' }], checked: false },
        },
      ],
      has_more: false,
      next_cursor: null,
    });
  }

  return Response.json(
    { message: 'RAW_NOTION_ERROR_SHOULD_NOT_LEAK' },
    { status: 500 },
  );
}

globalThis.fetch = async (url, init = {}) => {
  const href = String(url);
  fetchCalls.push({ url: href, init });
  if (!href.startsWith('https://api.notion.com/v1/')) {
    throw new Error(`Unexpected external non-Notion fetch: ${href}`);
  }
  assert.equal(init.redirect, 'error', 'Notion fetch must set redirect: error');
  assert.equal(
    init.headers?.['Notion-Version'],
    '2022-06-28',
    'Notion-Version header must be 2022-06-28',
  );
  if (slowNotionDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, slowNotionDelayMs));
  }
  if (onDatabaseQueryHook && href.includes('/databases/db-roadmap-1/query')) {
    await onDatabaseQueryHook();
  }
  return buildMockNotionResponse(href, init);
};

let app;
try {
  const migrations = new URL(
    '../../../packages/database/src/migrations/',
    import.meta.url,
  );
  const journal = JSON.parse(
    await readFile(new URL('meta/_journal.json', migrations), 'utf8'),
  );
  for (const entry of journal.entries) {
    await database.exec(
      await readFile(new URL(`${entry.tag}.sql`, migrations), 'utf8'),
    );
  }

  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [
          () => ({
            app: {
              nodeEnv: 'test',
              port: 0,
              publicBaseUrl: 'https://workspace.example.test',
              corsOrigins: ['https://workspace.example.test'],
            },
            auth: {
              jwt: {
                access: {
                  secret: 'test-access-secret-at-least-32-chars!!',
                  ttlSeconds: 900,
                },
                refresh: {
                  secret: 'test-refresh-secret-at-least-32-chars!',
                  ttlSeconds: 3600,
                },
              },
            },
            mail: {
              provider: 'recorder',
              from: 'noreply@example.test',
              devInbox: false,
            },
            plugins: {
              encryptionKey,
              notion: {
                clientId: 'notion-client-id',
                clientSecret: 'notion-client-secret',
              },
            },
          }),
        ],
      }),
      DatabaseModule,
      RedisModule,
      AuthModule,
      BoardAccessModule,
      BoardsModule,
      PluginsModule,
    ],
    controllers: [NotionImportController],
    providers: [
      NotionProviderService,
      NotionImportService,
      WorkspaceRoleService,
      { provide: APP_GUARD, useClass: JwtAuthGuard },
      { provide: APP_GUARD, useClass: WorkspaceMembershipGuard },
      { provide: APP_GUARD, useClass: BoardAccessGuard },
    ],
  })
    .overrideProvider(schema.DATABASE)
    .useValue(db)
    .overrideProvider(EMAIL_DNS)
    .useValue({ acceptsMail: async () => true })
    .compile();

  app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  );
  app.useGlobalFilters(new BusinessExceptionFilter());
  app.useGlobalInterceptors(new ResponseInterceptor());
  await app.init();

  const tokenService = moduleRef.get(TokenService);
  const boardsEvents = moduleRef.get(BoardsEventBus);
  const createdEvents = [];
  boardsEvents.onBoardCreated((evt) => createdEvents.push(evt));

  async function seedUser(email, displayName) {
    const id = randomUUID();
    const sid = randomUUID();
    await db.insert(schema.users).values({
      id,
      email,
      displayName,
      passwordHash: 'test-only',
      emailVerifiedAt: new Date(),
      status: 'ACTIVE',
    });
    await db.insert(schema.sessions).values({
      id: sid,
      userId: id,
      refreshTokenHash: `hash-${sid}`,
      expiresAt: new Date(Date.now() + 3600_000),
    });
    const { token: accessToken } = await tokenService.signAccessToken({
      sub: id,
      sid,
    });
    return { id, accessToken };
  }

  const owner = await seedUser('owner@example.test', 'Owner');
  const editor = await seedUser('editor@example.test', 'Editor');
  const viewer = await seedUser('viewer@example.test', 'Viewer');
  const outsider = await seedUser('outsider@example.test', 'Outsider');

  const [wsA, wsForeign] = await db
    .insert(schema.workspaces)
    .values([
      { name: 'Workspace A', slug: 'workspace-a', ownerId: owner.id },
      { name: 'Foreign', slug: 'foreign-ws', ownerId: outsider.id },
    ])
    .returning();

  await db.insert(schema.workspaceMembers).values([
    {
      workspaceId: wsA.id,
      userId: owner.id,
      role: 'OWNER',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
    {
      workspaceId: wsA.id,
      userId: editor.id,
      role: 'EDITOR',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
    {
      workspaceId: wsA.id,
      userId: viewer.id,
      role: 'VIEWER',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
    {
      workspaceId: wsForeign.id,
      userId: outsider.id,
      role: 'OWNER',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
  ]);

  const [restrictedBoard] = await db
    .insert(schema.boards)
    .values({
      workspaceId: wsA.id,
      name: 'Restricted Board',
      position: 0,
      accessUserIds: [owner.id],
    })
    .returning();

  const http = request(app.getHttpServer());

  // 1. Mocked Notion OAuth: owner=user, Basic auth, no scope, replay/cross-account/expiry
  await http.get('/api/v1/plugins/notion/sources').expect(401);
  const connectRes = await http
    .post('/api/v1/plugins/notion/connect')
    .set('Authorization', `Bearer ${owner.accessToken}`)
    .expect(201);
  const authUrl = new URL(connectRes.body.data.url);
  assert.equal(authUrl.origin + authUrl.pathname, 'https://api.notion.com/v1/oauth/authorize');
  assert.equal(authUrl.searchParams.get('owner'), 'user');
  assert.equal(authUrl.searchParams.has('scope'), false);

  // Cross-account OAuth state hijacking rejected
  await http
    .post('/api/v1/plugins/notion/complete')
    .set('Authorization', `Bearer ${outsider.accessToken}`)
    .send({ state: connectRes.body.data.state, code: 'code-1' })
    .expect(400);

  // Expired state rejected
  await db
    .update(schema.accountPluginOauthStates)
    .set({ expiresAt: new Date(0) });
  await http
    .post('/api/v1/plugins/notion/complete')
    .set('Authorization', `Bearer ${owner.accessToken}`)
    .send({ state: connectRes.body.data.state, code: 'code-1' })
    .expect(400);

  // Fresh connect + valid complete + replay rejection
  const connect2 = await http
    .post('/api/v1/plugins/notion/connect')
    .set('Authorization', `Bearer ${owner.accessToken}`)
    .expect(201);
  await http
    .post('/api/v1/plugins/notion/complete')
    .set('Authorization', `Bearer ${owner.accessToken}`)
    .send({ state: connect2.body.data.state, code: 'code-2' })
    .expect(201);
  // Replay must fail (409 because already connected / state consumed)
  await http
    .post('/api/v1/plugins/notion/complete')
    .set('Authorization', `Bearer ${owner.accessToken}`)
    .send({ state: connect2.body.data.state, code: 'code-2' })
    .expect((res) => assert.ok(res.status === 400 || res.status === 409));

  // Verify credentials are encrypted and never present in GET /api/v1/plugins
  const catalogRes = await http
    .get('/api/v1/plugins')
    .set('Authorization', `Bearer ${owner.accessToken}`)
    .expect(200);
  const serializedCatalog = JSON.stringify(catalogRes.body);
  assert.ok(!serializedCatalog.includes('notion-secret-token-value'));
  assert.ok(!serializedCatalog.includes('"credentials"'));

  // 2. List Notion sources
  const sourcesRes = await http
    .get('/api/v1/plugins/notion/sources')
    .set('Authorization', `Bearer ${owner.accessToken}`)
    .expect(200);
  assert.equal(sourcesRes.body.data.items.length, 2);
  assert.ok(sourcesRes.body.data.items.length <= 25);

  // Editor without Notion connected gets 403
  await http
    .get('/api/v1/plugins/notion/sources')
    .set('Authorization', `Bearer ${editor.accessToken}`)
    .expect(403);

  // 3. Cross-workspace & viewer & restricted-board denial (403)
  await http
    .post('/api/v1/plugins/notion/preview')
    .set('Authorization', `Bearer ${viewer.accessToken}`)
    .send({
      sourceId: 'db-roadmap-1',
      sourceType: 'database',
      workspaceId: wsA.id,
    })
    .expect(403);
  await http
    .post('/api/v1/plugins/notion/preview')
    .set('Authorization', `Bearer ${owner.accessToken}`)
    .send({
      sourceId: 'db-roadmap-1',
      sourceType: 'database',
      workspaceId: wsForeign.id,
    })
    .expect(403);

  // Connect Notion for editor so we can test board restriction + commit-time role downgrade
  const edConnect = await http
    .post('/api/v1/plugins/notion/connect')
    .set('Authorization', `Bearer ${editor.accessToken}`)
    .expect(201);
  await http
    .post('/api/v1/plugins/notion/complete')
    .set('Authorization', `Bearer ${editor.accessToken}`)
    .send({ state: edConnect.body.data.state, code: 'code-ed' })
    .expect(201);
  await http
    .post('/api/v1/plugins/notion/preview')
    .set('Authorization', `Bearer ${editor.accessToken}`)
    .send({
      sourceId: 'page-sprint-1',
      sourceType: 'page',
      workspaceId: wsA.id,
      boardId: restrictedBoard.id,
    })
    .expect(403);

  // 4. Preview sanitization, truncation, and unsupported blocks
  const previewRes = await http
    .post('/api/v1/plugins/notion/preview')
    .set('Authorization', `Bearer ${owner.accessToken}`)
    .send({
      sourceId: 'db-roadmap-1',
      sourceType: 'database',
      workspaceId: wsA.id,
    })
    .expect(200);
  const preview = previewRes.body.data;
  assert.equal(preview.name, 'Product Roadmap');
  assert.equal(preview.truncated, true);
  assert.ok(preview.truncationReason.includes('100 items'));
  assert.deepEqual(preview.unsupportedBlocks, [
    { type: 'image', count: 1 },
    { type: 'pdf', count: 1 },
    { type: 'synced_block', count: 1 },
    { type: 'video', count: 1 },
  ]);
  assert.equal(preview.duplicateWarning.alreadyImported, false);
  const previewStr = JSON.stringify(preview);
  assert.ok(!previewStr.includes('<script'));
  assert.ok(!previewStr.includes('onerror='));
  assert.ok(!previewStr.includes('notion-secret-token-value'));

  // 5. Concurrent duplicate import with same idempotencyKey -> creates only 1 board/run
  slowNotionDelayMs = 60;
  const idemKey = `notion-race-${randomUUID()}`;
  const [race1, race2] = await Promise.allSettled([
    http
      .post('/api/v1/plugins/notion/import')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        sourceId: 'db-roadmap-1',
        sourceType: 'database',
        workspaceId: wsA.id,
        idempotencyKey: idemKey,
      }),
    http
      .post('/api/v1/plugins/notion/import')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        sourceId: 'db-roadmap-1',
        sourceType: 'database',
        workspaceId: wsA.id,
        idempotencyKey: idemKey,
      }),
  ]);
  slowNotionDelayMs = 0;

  assert.equal(race1.status, 'fulfilled');
  assert.equal(race2.status, 'fulfilled');
  const statuses = [race1.value.status, race2.value.status].sort();
  assert.ok(
    (statuses[0] === 201 && statuses[1] === 409) ||
      (statuses[0] === 201 && statuses[1] === 201),
    `Unexpected concurrent status pair: ${statuses.join(', ')}`,
  );

  const boardsAfterRace = await db
    .select()
    .from(schema.boards)
    .where(schema.eq(schema.boards.workspaceId, wsA.id));
  // restrictedBoard + 1 imported board = 2
  assert.equal(boardsAfterRace.length, 2);
  const runsAfterRace = await db.select().from(schema.notionImportRuns);
  assert.equal(runsAfterRace.length, 1);
  assert.equal(runsAfterRace[0].status, 'COMPLETED');
  assert.equal(createdEvents.length, 1);

  // Replay with same idempotencyKey returns duplicate: true with saved summary
  const replayImport = await http
    .post('/api/v1/plugins/notion/import')
    .set('Authorization', `Bearer ${owner.accessToken}`)
    .send({
      sourceId: 'db-roadmap-1',
      sourceType: 'database',
      workspaceId: wsA.id,
      idempotencyKey: idemKey,
    })
    .expect(201);
  assert.equal(replayImport.body.data.duplicate, true);
  assert.equal(
    replayImport.body.data.board.id,
    runsAfterRace[0].boardId,
  );

  // Preview now warns that sourceId was already imported to workspaceId
  const previewAgain = await http
    .post('/api/v1/plugins/notion/preview')
    .set('Authorization', `Bearer ${owner.accessToken}`)
    .send({
      sourceId: 'db-roadmap-1',
      sourceType: 'database',
      workspaceId: wsA.id,
    })
    .expect(200);
  assert.equal(previewAgain.body.data.duplicateWarning.alreadyImported, true);
  assert.equal(previewAgain.body.data.duplicateWarning.previousImportCount, 1);

  // Audit event contains IDs + counts only, zero credentials or imported text
  const audits = await db.select().from(schema.auditEvents);
  const notionAudit = audits.find((a) => a.action === 'plugin.notion.imported');
  assert.ok(notionAudit);
  const auditJson = JSON.stringify(notionAudit);
  assert.ok(!auditJson.includes('Ship Notion Importer'));
  assert.ok(!auditJson.includes('Clean paragraph'));
  assert.ok(!auditJson.includes('notion-secret-token-value'));

  // 6. Permission re-check on commit: downgrade editor -> VIEWER mid-fetch
  onDatabaseQueryHook = async () => {
    await db
      .update(schema.workspaceMembers)
      .set({ role: 'VIEWER' })
      .where(
        schema.and(
          schema.eq(schema.workspaceMembers.workspaceId, wsA.id),
          schema.eq(schema.workspaceMembers.userId, editor.id),
        ),
      );
  };
  const downgradeKey = `notion-downgrade-${randomUUID()}`;
  await http
    .post('/api/v1/plugins/notion/import')
    .set('Authorization', `Bearer ${editor.accessToken}`)
    .send({
      sourceId: 'db-roadmap-1',
      sourceType: 'database',
      workspaceId: wsA.id,
      idempotencyKey: downgradeKey,
    })
    .expect(403);
  onDatabaseQueryHook = null;

  const boardsAfterDowngrade = await db
    .select()
    .from(schema.boards)
    .where(schema.eq(schema.boards.workspaceId, wsA.id));
  assert.equal(boardsAfterDowngrade.length, 2);
  const [failedRun] = await db
    .select()
    .from(schema.notionImportRuns)
    .where(schema.eq(schema.notionImportRuns.idempotencyKey, downgradeKey));
  assert.equal(failedRun.status, 'FAILED');
  assert.equal(createdEvents.length, 1);

  // 7. Import into an existing boardId (page-sprint-1 -> restrictedBoard)
  const restrictedImportKey = `notion-existing-${randomUUID()}`;
  await http
    .post('/api/v1/plugins/notion/import')
    .set('Authorization', `Bearer ${owner.accessToken}`)
    .send({
      sourceId: 'page-sprint-1',
      sourceType: 'page',
      workspaceId: wsA.id,
      boardId: restrictedBoard.id,
      idempotencyKey: restrictedImportKey,
    })
    .expect(201);
  assert.equal(createdEvents.length, 1);

  // 8. Destination-bound idempotency & completed-replay access revalidation
  const otherBoard = boardsAfterRace.find((b) => b.id !== restrictedBoard.id);
  assert.ok(otherBoard);
  await http
    .post('/api/v1/plugins/notion/import')
    .set('Authorization', `Bearer ${owner.accessToken}`)
    .send({
      sourceId: 'page-sprint-1',
      sourceType: 'page',
      workspaceId: wsA.id,
      boardId: otherBoard.id,
      idempotencyKey: restrictedImportKey,
    })
    .expect(409);

  // Restore editor role, grant restrictedBoard temporarily to run an import, then revoke and verify replay -> 403
  await db
    .update(schema.workspaceMembers)
    .set({ role: 'EDITOR' })
    .where(
      schema.and(
        schema.eq(schema.workspaceMembers.workspaceId, wsA.id),
        schema.eq(schema.workspaceMembers.userId, editor.id),
      ),
    );
  const editorRestrictedKey = `notion-editor-restricted-${randomUUID()}`;
  await db
    .update(schema.boards)
    .set({ accessUserIds: [editor.id] })
    .where(schema.eq(schema.boards.id, restrictedBoard.id));
  await http
    .post('/api/v1/plugins/notion/import')
    .set('Authorization', `Bearer ${editor.accessToken}`)
    .send({
      sourceId: 'page-sprint-1',
      sourceType: 'page',
      workspaceId: wsA.id,
      boardId: restrictedBoard.id,
      idempotencyKey: editorRestrictedKey,
    })
    .expect(201);
  await db
    .update(schema.boards)
    .set({ accessUserIds: [owner.id] })
    .where(schema.eq(schema.boards.id, restrictedBoard.id));
  await http
    .post('/api/v1/plugins/notion/import')
    .set('Authorization', `Bearer ${editor.accessToken}`)
    .send({
      sourceId: 'page-sprint-1',
      sourceType: 'page',
      workspaceId: wsA.id,
      boardId: restrictedBoard.id,
      idempotencyKey: editorRestrictedKey,
    })
    .expect(403);

  // 9. Duplicate warning in preview() must NOT reveal restricted boards
  const previewNoLeak = await http
    .post('/api/v1/plugins/notion/preview')
    .set('Authorization', `Bearer ${editor.accessToken}`)
    .send({
      sourceId: 'page-sprint-1',
      sourceType: 'page',
      workspaceId: wsA.id,
    })
    .expect(200);
  assert.equal(previewNoLeak.body.data.duplicateWarning.alreadyImported, false);
  assert.equal(previewNoLeak.body.data.duplicateWarning.previousImportCount, 0);
  assert.equal(previewNoLeak.body.data.duplicateWarning.lastBoardId, null);

  // 10. Stale IN_PROGRESS recovery (> 2 minutes old)
  const staleKey = `notion-stale-${randomUUID()}`;
  await db.insert(schema.notionImportRuns).values({
    workspaceId: wsA.id,
    userId: owner.id,
    idempotencyKey: staleKey,
    sourceId: 'page-sprint-1',
    sourceType: 'page',
    boardId: otherBoard.id,
    status: 'IN_PROGRESS',
    summary: { requestedBoardId: otherBoard.id },
    createdAt: new Date(Date.now() - 5 * 60_000),
    updatedAt: new Date(Date.now() - 5 * 60_000),
  });
  const staleRecovered = await http
    .post('/api/v1/plugins/notion/import')
    .set('Authorization', `Bearer ${owner.accessToken}`)
    .send({
      sourceId: 'page-sprint-1',
      sourceType: 'page',
      workspaceId: wsA.id,
      boardId: otherBoard.id,
      idempotencyKey: staleKey,
    })
    .expect(201);
  assert.equal(staleRecovered.body.data.duplicate, false);

  // Confirm zero external attachment URLs were ever fetched
  assert.ok(
    fetchCalls.every((c) => c.url.startsWith('https://api.notion.com/v1/')),
  );
  assert.ok(
    !fetchCalls.some((c) => c.url.includes('evil-attachment.example')),
  );

  console.log(
    'Notion import integration passed: OAuth (owner=user, Basic auth, no scope, expiry/replay/cross-account), bounded API & zero attachment fetches, HTML/script neutralization, truncation & unsupported blocks, 403 cross-workspace/viewer/board-access, destination-bound idempotency, replay access revalidation, restricted-board duplicate-warning isolation, stale IN_PROGRESS recovery, audit hygiene, and commit-time permission re-check.',
  );
} finally {
  globalThis.fetch = realFetch;
  if (app) await app.close();
  await database.close();
}
