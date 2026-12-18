import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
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
const { AuthModule } = await import('../dist/modules/auth/auth.module.js');
const { SearchModule } = await import(
  '../dist/modules/search/search.module.js'
);
const { JwtAuthGuard } = await import(
  '../dist/modules/auth/guards/jwt-auth.guard.js'
);
const { TokenService } = await import(
  '../dist/modules/auth/services/token.service.js'
);
const { EMAIL_DNS } = await import(
  '../dist/modules/auth/services/email-domain.service.js'
);
const { ResponseInterceptor } = await import(
  '../dist/common/interceptors/response.interceptor.js'
);
const { BusinessExceptionFilter } = await import(
  '../dist/common/filters/business-exception.filter.js'
);

const database = new PGlite();
const db = drizzle(database);
const migrations = new URL(
  '../../../packages/database/src/migrations/',
  import.meta.url,
);
const journal = JSON.parse(
  await readFile(new URL('meta/_journal.json', migrations), 'utf8'),
);

let app;

try {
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
              publicBaseUrl: 'http://127.0.0.1:3000',
              corsOrigins: ['http://127.0.0.1:3000'],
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
          }),
        ],
      }),
      DatabaseModule,
      AuthModule,
      SearchModule,
    ],
    providers: [{ provide: APP_GUARD, useClass: JwtAuthGuard }],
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

  const http = request(app.getHttpServer());
  const tokenService = app.get(TokenService);

  const createSignedInUser = async (name, email) => {
    const userId = randomUUID();
    const sessionId = randomUUID();
    await db.insert(schema.users).values({
      id: userId,
      email,
      displayName: name,
      passwordHash: 'test-only-hash',
      emailVerifiedAt: new Date(),
    });
    await db.insert(schema.sessions).values({
      id: sessionId,
      userId,
      refreshTokenHash: createHash('sha256')
        .update(`refresh-${userId}`)
        .digest('hex'),
      expiresAt: new Date(Date.now() + 3600_000),
    });
    const { token: accessToken } = await tokenService.signAccessToken({
      sub: userId,
      role: 'USER',
      sid: sessionId,
    });
    return { userId, accessToken };
  };

  const alice = await createSignedInUser('Alice', 'alice@search.test');
  const bob = await createSignedInUser('Bob', 'bob@search.test');
  const removedUser = await createSignedInUser('Removed', 'removed@search.test');
  const outsider = await createSignedInUser('Outsider', 'outsider@search.test');

  const [wsShared, wsDeleted, wsForeign] = await db
    .insert(schema.workspaces)
    .values([
      { name: 'Searchable Alpha', slug: 'searchable-alpha', ownerId: alice.userId },
      {
        name: 'Searchable Deleted WS',
        slug: 'searchable-deleted-ws',
        ownerId: alice.userId,
        status: 'DELETED',
        deletedAt: new Date(),
      },
      { name: 'Searchable Foreign', slug: 'searchable-foreign', ownerId: outsider.userId },
    ])
    .returning();

  await db.insert(schema.workspaceMembers).values([
    {
      workspaceId: wsShared.id,
      userId: alice.userId,
      role: 'OWNER',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
    {
      workspaceId: wsShared.id,
      userId: bob.userId,
      role: 'EDITOR',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
    {
      workspaceId: wsShared.id,
      userId: removedUser.userId,
      role: 'EDITOR',
      status: 'REMOVED',
      joinedAt: new Date(),
      deletedAt: new Date(),
    },
    {
      workspaceId: wsDeleted.id,
      userId: alice.userId,
      role: 'OWNER',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
    {
      workspaceId: wsForeign.id,
      userId: outsider.userId,
      role: 'OWNER',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
  ]);

  const [
    boardPublic,
    boardRestricted,
    boardDeleted,
    boardForeign,
    boardWildcard,
    boardPage2,
  ] = await db
    .insert(schema.boards)
    .values([
      {
        name: 'Searchable Public Board',
        workspaceId: wsShared.id,
        position: 0,
        accessUserIds: null,
      },
      {
        name: 'Searchable Restricted Board',
        workspaceId: wsShared.id,
        position: 1,
        accessUserIds: [alice.userId],
      },
      {
        name: 'Searchable Deleted Board',
        workspaceId: wsShared.id,
        position: 2,
        deletedAt: new Date(),
      },
      {
        name: 'Searchable Foreign Board',
        workspaceId: wsForeign.id,
        position: 0,
      },
      {
        name: 'Literal 100%_match\\path',
        workspaceId: wsShared.id,
        position: 3,
      },
      {
        name: 'Searchable Extra Board',
        workspaceId: wsShared.id,
        position: 4,
      },
    ])
    .returning();

  const [colPublic, colRestricted, colDeleted, colForeign, colWildcard] = await db
    .insert(schema.boardColumns)
    .values([
      { boardId: boardPublic.id, name: 'Todo', position: 0 },
      { boardId: boardRestricted.id, name: 'Todo', position: 0 },
      { boardId: boardDeleted.id, name: 'Todo', position: 0 },
      { boardId: boardForeign.id, name: 'Todo', position: 0 },
      { boardId: boardWildcard.id, name: 'Todo', position: 0 },
    ])
    .returning();

  await db.insert(schema.tasks).values([
    {
      workspaceId: wsShared.id,
      boardId: boardPublic.id,
      columnId: colPublic.id,
      title: 'Searchable Public Task',
      status: 'IN_PROGRESS',
      createdById: alice.userId,
    },
    {
      workspaceId: wsShared.id,
      boardId: boardRestricted.id,
      columnId: colRestricted.id,
      title: 'Searchable Secret Task',
      createdById: alice.userId,
    },
    {
      workspaceId: wsShared.id,
      boardId: boardDeleted.id,
      columnId: colDeleted.id,
      title: 'Searchable Ghost Task',
      createdById: alice.userId,
    },
    {
      workspaceId: wsShared.id,
      boardId: boardPublic.id,
      columnId: colPublic.id,
      title: 'Searchable SoftDeleted Task',
      createdById: alice.userId,
      deletedAt: new Date(),
    },
    {
      workspaceId: wsForeign.id,
      boardId: boardForeign.id,
      columnId: colForeign.id,
      title: 'Searchable Foreign Task',
      createdById: outsider.userId,
    },
    {
      workspaceId: wsShared.id,
      boardId: boardWildcard.id,
      columnId: colWildcard.id,
      title: 'Task 100%_done\\ok',
      createdById: alice.userId,
    },
  ]);

  // 1. Unauthenticated request must fail with 401
  await http.get('/api/v1/search?q=Searchable').expect(401);

  // 2. Query validation checks
  await http
    .get('/api/v1/search?limit=51')
    .set('Authorization', `Bearer ${alice.accessToken}`)
    .expect(400);
  await http
    .get('/api/v1/search?limit=0')
    .set('Authorization', `Bearer ${alice.accessToken}`)
    .expect(400);
  await http
    .get('/api/v1/search?offset=-1')
    .set('Authorization', `Bearer ${alice.accessToken}`)
    .expect(400);
  await http
    .get('/api/v1/search?types=workspaces,bogus')
    .set('Authorization', `Bearer ${alice.accessToken}`)
    .expect(400);

  // 3. Alice (OWNER) sees public + restricted boards/tasks, NOT deleted or foreign
  const aliceRes = await http
    .get('/api/v1/search?q=Searchable')
    .set('Authorization', `Bearer ${alice.accessToken}`)
    .expect(200);
  const aliceData = aliceRes.body.data;
  assert.deepEqual(
    aliceData.workspaces.map((w) => w.id),
    [wsShared.id],
  );
  assert.equal(aliceData.counts.workspaces, 1);
  assert.equal(aliceData.counts.boards, 3); // public, restricted, extra
  assert.equal(aliceData.counts.tasks, 2); // public task, secret task (NOT ghost, softdeleted, foreign)
  assert.equal(aliceData.counts.total, 6);
  assert.equal(aliceData.boards[0].workspaceName, 'Searchable Alpha');
  assert.equal(aliceData.tasks[0].boardName !== undefined, true);

  // 4. Bob (EDITOR excluded from boardRestricted) sees ONLY public + extra boards & public task in BOTH items AND counts/total!
  const bobRes = await http
    .get('/api/v1/search?q=Searchable')
    .set('Authorization', `Bearer ${bob.accessToken}`)
    .expect(200);
  const bobData = bobRes.body.data;
  assert.deepEqual(
    bobData.boards.map((b) => b.id).sort(),
    [boardPublic.id, boardPage2.id].sort(),
  );
  assert.equal(
    bobData.boards.some((b) => b.id === boardRestricted.id),
    false,
  );
  assert.deepEqual(
    bobData.tasks.map((t) => t.title),
    ['Searchable Public Task'],
  );
  assert.equal(bobData.counts.workspaces, 1);
  assert.equal(bobData.counts.boards, 2);
  assert.equal(bobData.counts.tasks, 1);
  assert.equal(bobData.counts.total, 4);

  // 5. Removed member sees ZERO results and ZERO counts
  const removedRes = await http
    .get('/api/v1/search?q=Searchable')
    .set('Authorization', `Bearer ${removedUser.accessToken}`)
    .expect(200);
  assert.deepEqual(removedRes.body.data.counts, {
    workspaces: 0,
    boards: 0,
    tasks: 0,
    total: 0,
  });
  assert.equal(removedRes.body.data.workspaces.length, 0);
  assert.equal(removedRes.body.data.boards.length, 0);
  assert.equal(removedRes.body.data.tasks.length, 0);

  // 6. Cross-account isolation: outsider sees only foreign workspace/board/task
  const outsiderRes = await http
    .get('/api/v1/search?q=Searchable')
    .set('Authorization', `Bearer ${outsider.accessToken}`)
    .expect(200);
  assert.deepEqual(
    outsiderRes.body.data.workspaces.map((w) => w.id),
    [wsForeign.id],
  );
  assert.deepEqual(
    outsiderRes.body.data.boards.map((b) => b.id),
    [boardForeign.id],
  );
  assert.deepEqual(
    outsiderRes.body.data.tasks.map((t) => t.title),
    ['Searchable Foreign Task'],
  );

  // 7. Wildcard escaping: '%' and '_' must NOT match everything
  const percentOnly = await http
    .get(`/api/v1/search?q=${encodeURIComponent('%')}`)
    .set('Authorization', `Bearer ${bob.accessToken}`)
    .expect(200);
  assert.equal(percentOnly.body.data.workspaces.length, 0);
  assert.deepEqual(
    percentOnly.body.data.boards.map((b) => b.id),
    [boardWildcard.id],
  );
  assert.deepEqual(
    percentOnly.body.data.tasks.map((t) => t.title),
    ['Task 100%_done\\ok'],
  );

  const underscoreProbe = await http
    .get(`/api/v1/search?q=${encodeURIComponent('100%_')}`)
    .set('Authorization', `Bearer ${bob.accessToken}`)
    .expect(200);
  assert.equal(underscoreProbe.body.data.counts.boards, 1);
  assert.equal(underscoreProbe.body.data.counts.tasks, 1);

  const wildcardNonMatch = await http
    .get(`/api/v1/search?q=${encodeURIComponent('_____')}`)
    .set('Authorization', `Bearer ${bob.accessToken}`)
    .expect(200);
  assert.equal(wildcardNonMatch.body.data.counts.total, 0);

  // 8. Pagination: limit, offset, hasMore, types
  const page1 = await http
    .get('/api/v1/search?q=Searchable&types=boards&limit=1&offset=0')
    .set('Authorization', `Bearer ${bob.accessToken}`)
    .expect(200);
  assert.equal(page1.body.data.boards.length, 1);
  assert.equal(page1.body.data.counts.boards, 2);
  assert.equal(page1.body.data.counts.workspaces, 0);
  assert.equal(page1.body.data.counts.tasks, 0);
  assert.equal(page1.body.data.hasMore, true);
  assert.equal(page1.body.data.limit, 1);
  assert.equal(page1.body.data.offset, 0);

  const page2 = await http
    .get('/api/v1/search?q=Searchable&types=boards&limit=1&offset=1')
    .set('Authorization', `Bearer ${bob.accessToken}`)
    .expect(200);
  assert.equal(page2.body.data.boards.length, 1);
  assert.notEqual(page2.body.data.boards[0].id, page1.body.data.boards[0].id);
  assert.equal(page2.body.data.hasMore, false);

  // 9. Empty-query quick-jump returns bounded accessible workspaces & boards (not tasks or restricted boards)
  const quickJump = await http
    .get('/api/v1/search?q=&limit=10')
    .set('Authorization', `Bearer ${bob.accessToken}`)
    .expect(200);
  assert.equal(quickJump.body.data.query, '');
  assert.equal(quickJump.body.data.workspaces.length, 1);
  assert.equal(quickJump.body.data.boards.length, 3); // public, wildcard, extra (NOT restricted/deleted/foreign)
  assert.equal(quickJump.body.data.tasks.length, 0);
  assert.deepEqual(quickJump.body.data.counts, {
    workspaces: 1,
    boards: 3,
    tasks: 0,
    total: 4,
  });

  // 10. Pagination bounds: offset > 500 or non-numeric offset rejected (400), deterministic ordering preserved
  await http
    .get('/api/v1/search?q=Searchable&offset=501')
    .set('Authorization', `Bearer ${bob.accessToken}`)
    .expect(400);
  await http
    .get('/api/v1/search?q=Searchable&offset=10abc')
    .set('Authorization', `Bearer ${bob.accessToken}`)
    .expect(400);

  const det1 = await http
    .get('/api/v1/search?q=Searchable&types=boards&limit=2&offset=0')
    .set('Authorization', `Bearer ${bob.accessToken}`)
    .expect(200);
  const det2 = await http
    .get('/api/v1/search?q=Searchable&types=boards&limit=2&offset=0')
    .set('Authorization', `Bearer ${bob.accessToken}`)
    .expect(200);
  assert.deepEqual(
    det1.body.data.boards.map((b) => b.id),
    det2.body.data.boards.map((b) => b.id),
  );

  console.log(
    'Search authorization & pagination integration passed: SQL ACL isolation, removed members, deleted resources, wildcard escaping, bounded pagination, deterministic ordering, and empty-query quick-jump verified.',
  );
} finally {
  if (app) await app.close();
  await database.close();
}
