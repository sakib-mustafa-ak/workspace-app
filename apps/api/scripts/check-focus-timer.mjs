import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD, ModuleRef, Reflector } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import request from 'supertest';

// Disposable PGlite integration verification; never touches DATABASE_URL or production data.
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
const { JwtAuthGuard } = await import(
  '../dist/modules/auth/guards/jwt-auth.guard.js'
);
const { TokenService } = await import(
  '../dist/modules/auth/services/token.service.js'
);
const { EMAIL_DNS } = await import(
  '../dist/modules/auth/services/email-domain.service.js'
);
const { MAIL_PROVIDER } = await import(
  '../dist/modules/auth/mail/mail.provider.js'
);
const { BoardAccessModule } = await import(
  '../dist/common/board-access/board-access.module.js'
);
const { BoardAccessService } = await import(
  '../dist/common/board-access/board-access.service.js'
);
const { BoardAccessGuard } = await import(
  '../dist/common/board-access/board-access.guard.js'
);
const { WorkspaceMembershipGuard } = await import(
  '../dist/common/guards/workspace-membership.guard.js'
);
const { PluginsModule } = await import(
  '../dist/modules/plugins/plugins.module.js'
);
const { PluginsService } = await import(
  '../dist/modules/plugins/plugins.service.js'
);
const { FocusTimerController } = await import(
  '../dist/modules/plugins/focus-timer.controller.js'
);
const { FocusTimerService } = await import(
  '../dist/modules/plugins/focus-timer.service.js'
);

const database = new PGlite();
const db = drizzle(database);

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

  const [owner, editor, viewer] = Array.from({ length: 3 }, () => randomUUID());
  for (const [index, id] of [owner, editor, viewer].entries()) {
    await db.insert(schema.users).values({
      id,
      email: `focus-${index}@example.test`,
      displayName: `Focus User ${index}`,
      passwordHash: 'test-only',
      emailVerifiedAt: new Date(),
    });
  }

  const [workspace, otherWorkspace] = await db
    .insert(schema.workspaces)
    .values([
      { name: 'Focus Primary', slug: 'focus-primary', ownerId: owner },
      { name: 'Focus Secondary', slug: 'focus-secondary', ownerId: owner },
    ])
    .returning();

  for (const [userId, role] of [
    [owner, 'OWNER'],
    [editor, 'EDITOR'],
    [viewer, 'VIEWER'],
  ]) {
    await db.insert(schema.workspaceMembers).values({
      workspaceId: workspace.id,
      userId,
      role,
      status: 'ACTIVE',
      joinedAt: new Date(),
    });
  }
  await db.insert(schema.workspaceMembers).values({
    workspaceId: otherWorkspace.id,
    userId: editor,
    role: 'EDITOR',
    status: 'ACTIVE',
    joinedAt: new Date(),
  });

  const [board, otherBoard] = await db
    .insert(schema.boards)
    .values([
      { workspaceId: workspace.id, name: 'Secret Board Name', position: 0 },
      { workspaceId: otherWorkspace.id, name: 'Other Board', position: 0 },
    ])
    .returning();
  const [column, otherColumn] = await db
    .insert(schema.boardColumns)
    .values([
      { boardId: board.id, name: 'Todo', position: 0 },
      { boardId: otherBoard.id, name: 'Todo', position: 0 },
    ])
    .returning();
  const [task, otherTask] = await db
    .insert(schema.tasks)
    .values([
      {
        workspaceId: workspace.id,
        boardId: board.id,
        columnId: column.id,
        title: 'Confidential Task Title',
        createdById: owner,
      },
      {
        workspaceId: otherWorkspace.id,
        boardId: otherBoard.id,
        columnId: otherColumn.id,
        title: 'Other Workspace Task',
        createdById: owner,
      },
    ])
    .returning();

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
            plugins: {
              encryptionKey: randomBytes(32).toString('base64'),
            },
          }),
        ],
      }),
      ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
      DatabaseModule,
      AuthModule,
      BoardAccessModule,
      PluginsModule,
    ],
    controllers: [FocusTimerController],
    providers: [
      FocusTimerService,
      { provide: APP_GUARD, useClass: JwtAuthGuard },
      { provide: APP_GUARD, useClass: WorkspaceMembershipGuard },
      { provide: APP_GUARD, useClass: ThrottlerGuard },
      { provide: APP_GUARD, useClass: BoardAccessGuard },
    ],
  })
    .overrideProvider(schema.DATABASE)
    .useValue(db)
    .overrideProvider(EMAIL_DNS)
    .useValue({ acceptsMail: async () => true })
    .overrideProvider(MAIL_PROVIDER)
    .useValue({ send: async () => undefined })
    .compile();

  app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  await app.init();

  const tokens = moduleRef.get(TokenService);
  const plugins = moduleRef.get(PluginsService);
  const focus = moduleRef.get(FocusTimerService);
  const access = moduleRef.get(BoardAccessService);

  async function bearerFor(userId) {
    const sessionId = randomUUID();
    await db.insert(schema.sessions).values({
      id: sessionId,
      userId,
      refreshTokenHash: createHash('sha256')
        .update(randomBytes(16))
        .digest('hex'),
      expiresAt: new Date(Date.now() + 3600_000),
    });
    const signed = await tokens.signAccessToken({
      sub: userId,
      role: 'USER',
      sid: sessionId,
    });
    return `Bearer ${signed.token}`;
  }

  const editorAuth = await bearerFor(editor);
  const viewerAuth = await bearerFor(viewer);
  const http = request(app.getHttpServer());
  const focusBase = '/api/v1/plugins/focus';

  // 1. Auth & validation checks
  await http.get(`${focusBase}/current`).expect(401);
  await http
    .put(`${focusBase}/preferences`)
    .set('Authorization', editorAuth)
    .send({ workMinutes: 2, breakMinutes: 5 })
    .expect(400);

  await http
    .put(`${focusBase}/preferences`)
    .set('Authorization', editorAuth)
    .send({ workMinutes: 30, breakMinutes: 10 })
    .expect(200);

  // Viewer cannot start focus timer
  await plugins.setEnabled(null, viewer, 'focus-timer', true);
  await http
    .post(`${focusBase}/start`)
    .set('Authorization', viewerAuth)
    .send({ workspaceId: workspace.id, taskId: task.id })
    .expect(403);

  // Enable both add-ons for editor
  await plugins.setEnabled(null, editor, 'focus-timer', true);
  await plugins.setEnabled(null, editor, 'time-tracking', true);

  // 2. Concurrent race between manual task timer & focus timer allows ONLY 1 winner (409 on loser)
  const race = await Promise.allSettled([
    plugins.startTimer(workspace.id, editor, task.id),
    focus.start(editor, { workspaceId: workspace.id, taskId: task.id }),
  ]);
  const fulfilled = race.filter((r) => r.status === 'fulfilled');
  const rejected = race.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1, 'Exactly one timer start may win');
  assert.equal(rejected.length, 1, 'Loser must fail with conflict');
  assert.equal(rejected[0].reason.getStatus(), 409);

  // Clean up winner before next scenarios
  await focus.stop(editor);
  await plugins.stopTimer(null, editor);

  // 3. Cross-workspace conflict: manual timer in workspace A blocks focus timer in workspace B
  await plugins.startTimer(workspace.id, editor, task.id);
  await http
    .post(`${focusBase}/start`)
    .set('Authorization', editorAuth)
    .send({ workspaceId: otherWorkspace.id, taskId: otherTask.id })
    .expect(409);
  await plugins.stopTimer(null, editor);

  // 4. Pause/resume/reload timestamp accuracy & break phase not adding task_time_entries
  const priorAudits = await db
    .select()
    .from(schema.auditEvents)
    .where(schema.eq(schema.auditEvents.action, 'plugin.focus.started'));
  const priorEntries = await db
    .select()
    .from(schema.taskTimeEntries)
    .where(schema.eq(schema.taskTimeEntries.userId, editor));

  const startRes = await http
    .post(`${focusBase}/start`)
    .set('Authorization', editorAuth)
    .send({
      workspaceId: workspace.id,
      taskId: task.id,
      workMinutes: 25,
      breakMinutes: 5,
    })
    .expect(201);
  assert.equal(startRes.body.session.phase, 'WORK');
  assert.equal(startRes.body.session.status, 'RUNNING');
  assert.equal(startRes.body.preferences.workMinutes, 30);

  // Audit event stores IDs only, no task title
  const audits = await db
    .select()
    .from(schema.auditEvents)
    .where(schema.eq(schema.auditEvents.action, 'plugin.focus.started'));
  assert.equal(audits.length, priorAudits.length + 1);
  assert.equal(JSON.stringify(audits).includes('Confidential'), false);

  // Simulate 40 minutes elapsed during WORK (1500s cap) -> pause must cap task_time_entries at 1500s
  const fortyMinsAgo = new Date(Date.now() - 40 * 60 * 1000);
  const [openWorkEntry] = await db
    .select()
    .from(schema.taskTimeEntries)
    .where(
      schema.and(
        schema.eq(schema.taskTimeEntries.userId, editor),
        schema.isNull(schema.taskTimeEntries.endedAt),
      ),
    );
  assert.ok(openWorkEntry);
  await db
    .update(schema.focusSessions)
    .set({ phaseStartedAt: fortyMinsAgo })
    .where(schema.eq(schema.focusSessions.id, startRes.body.session.id));
  await db
    .update(schema.taskTimeEntries)
    .set({ startedAt: fortyMinsAgo })
    .where(schema.eq(schema.taskTimeEntries.id, openWorkEntry.id));

  const pauseRes = await http
    .post(`${focusBase}/pause`)
    .set('Authorization', editorAuth)
    .expect(201);
  assert.equal(pauseRes.body.session.status, 'PAUSED');
  assert.equal(pauseRes.body.session.elapsedPhaseSeconds, 1500);

  const entriesAfterPause = await db
    .select()
    .from(schema.taskTimeEntries)
    .where(schema.eq(schema.taskTimeEntries.userId, editor));
  assert.equal(entriesAfterPause.length, priorEntries.length + 1);
  const pausedEntry = entriesAfterPause.find((e) => e.id === openWorkEntry.id);
  assert.ok(pausedEntry?.endedAt);
  const recordedMs =
    pausedEntry.endedAt.getTime() - pausedEntry.startedAt.getTime();
  assert.equal(recordedMs, 1500 * 1000);

  // Reload check via GET /current
  const reloadRes = await http
    .get(`${focusBase}/current`)
    .set('Authorization', editorAuth)
    .expect(200);
  assert.ok(reloadRes.body.serverNow);
  assert.equal(reloadRes.body.session.elapsedPhaseSeconds, 1500);

  // Advance to BREAK phase -> resume during BREAK must NOT add task_time_entries
  const breakRes = await http
    .post(`${focusBase}/next-phase`)
    .set('Authorization', editorAuth)
    .expect(201);
  assert.equal(breakRes.body.session.phase, 'BREAK');
  assert.equal(breakRes.body.session.completedWorkCycles, 1);
  assert.equal(breakRes.body.session.status, 'PAUSED');

  await http
    .post(`${focusBase}/resume`)
    .set('Authorization', editorAuth)
    .expect(201);
  const entriesDuringBreak = await db
    .select()
    .from(schema.taskTimeEntries)
    .where(schema.eq(schema.taskTimeEntries.userId, editor));
  assert.equal(entriesDuringBreak.length, priorEntries.length + 1);

  // Advance back to WORK while RUNNING -> opens a new task_time_entries row
  const workAgainRes = await http
    .post(`${focusBase}/next-phase`)
    .set('Authorization', editorAuth)
    .expect(201);
  assert.equal(workAgainRes.body.session.phase, 'WORK');
  const entriesBackInWork = await db
    .select()
    .from(schema.taskTimeEntries)
    .where(schema.eq(schema.taskTimeEntries.userId, editor));
  assert.equal(entriesBackInWork.length, priorEntries.length + 2);
  assert.equal(
    entriesBackInWork.filter((e) => e.endedAt === null).length,
    1,
  );

  // 5. Disabling time-tracking or focus-timer stops active focus session & closes task_time_entries
  await plugins.setEnabled(null, editor, 'time-tracking', false);
  const afterDisableTracking = await http
    .get(`${focusBase}/current`)
    .set('Authorization', editorAuth)
    .expect(200);
  assert.equal(afterDisableTracking.body.session, null);
  const closedAfterTrackingDisable = await db
    .select()
    .from(schema.taskTimeEntries)
    .where(schema.eq(schema.taskTimeEntries.userId, editor));
  assert.ok(closedAfterTrackingDisable.every((e) => e.endedAt !== null));

  await plugins.setEnabled(null, editor, 'time-tracking', true);
  await http
    .post(`${focusBase}/start`)
    .set('Authorization', editorAuth)
    .send({ workspaceId: workspace.id, taskId: task.id })
    .expect(201);
  await plugins.setEnabled(null, editor, 'focus-timer', false);
  const closedAfterFocusDisable = await db
    .select()
    .from(schema.taskTimeEntries)
    .where(schema.eq(schema.taskTimeEntries.userId, editor));
  assert.ok(closedAfterFocusDisable.every((e) => e.endedAt !== null));

  // 6. Revoking board access auto-stops focus session on current() and resume() and leaks zero names
  await plugins.setEnabled(null, editor, 'focus-timer', true);
  await http
    .post(`${focusBase}/start`)
    .set('Authorization', editorAuth)
    .send({ workspaceId: workspace.id, taskId: task.id })
    .expect(201);
  await access.set(board.id, owner, workspace.id, []);

  const revokedCurrent = await http
    .get(`${focusBase}/current`)
    .set('Authorization', editorAuth)
    .expect(200);
  assert.equal(revokedCurrent.body.session, null);
  assert.equal(revokedCurrent.body.accessRevoked, true);
  const revokedCurrentJson = JSON.stringify(revokedCurrent.body);
  assert.equal(revokedCurrentJson.includes('Confidential Task Title'), false);
  assert.equal(revokedCurrentJson.includes('Secret Board Name'), false);
  assert.equal(revokedCurrentJson.includes('Focus Primary'), false);

  const openAfterCurrentRevoke = await db
    .select()
    .from(schema.taskTimeEntries)
    .where(
      schema.and(
        schema.eq(schema.taskTimeEntries.userId, editor),
        schema.isNull(schema.taskTimeEntries.endedAt),
      ),
    );
  assert.equal(openAfterCurrentRevoke.length, 0);

  // Restore board access, start + pause, revoke again, then call resume()
  await access.set(board.id, owner, workspace.id, null);
  await http
    .post(`${focusBase}/start`)
    .set('Authorization', editorAuth)
    .send({ workspaceId: workspace.id, taskId: task.id })
    .expect(201);
  await http
    .post(`${focusBase}/pause`)
    .set('Authorization', editorAuth)
    .expect(201);
  await access.set(board.id, owner, workspace.id, []);

  const revokedResume = await http
    .post(`${focusBase}/resume`)
    .set('Authorization', editorAuth)
    .expect(201);
  assert.equal(revokedResume.body.session, null);
  assert.equal(revokedResume.body.accessRevoked, true);
  assert.equal(
    JSON.stringify(revokedResume.body).includes('Confidential Task Title'),
    false,
  );

  // Restore access: verify manual stopTimer cannot close focus-generated entry,
  // skipping WORK does not increment completedWorkCycles, and duplicate next-phase returns 409
  await access.set(board.id, owner, workspace.id, null);
  const skipTestStart = await http
    .post(`${focusBase}/start`)
    .set('Authorization', editorAuth)
    .send({ workspaceId: workspace.id, taskId: task.id })
    .expect(201);

  await assert.rejects(
    () => plugins.stopTimer(workspace.id, editor),
    (err) => err?.status === 409,
  );

  const [skipResult, staleResult] = await Promise.all([
    http
      .post(`${focusBase}/next-phase`)
      .set('Authorization', editorAuth)
      .send({
        sessionId: skipTestStart.body.session.id,
        expectedPhase: 'WORK',
        expectedCompletedWorkCycles: 0,
        expectedStatus: 'RUNNING',
      }),
    http
      .post(`${focusBase}/next-phase`)
      .set('Authorization', editorAuth)
      .send({
        sessionId: skipTestStart.body.session.id,
        expectedPhase: 'WORK',
        expectedCompletedWorkCycles: 0,
        expectedStatus: 'RUNNING',
      }),
  ]);
  const statuses = [skipResult.status, staleResult.status].sort();
  assert.deepEqual(statuses, [201, 409]);
  const winner = skipResult.status === 201 ? skipResult.body : staleResult.body;
  assert.equal(winner.session.phase, 'BREAK');
  assert.equal(winner.session.completedWorkCycles, 0);
  assert.equal(winner.session.revision, 2);
  assert.equal(winner.lastTransition, 'skipped');

  // Stale expectedRevision is rejected (409), while current expectedRevision succeeds (201)
  await http
    .post(`${focusBase}/pause`)
    .set('Authorization', editorAuth)
    .send({ expectedRevision: 1 })
    .expect(409);
  const pausedRev3 = await http
    .post(`${focusBase}/pause`)
    .set('Authorization', editorAuth)
    .send({ expectedRevision: 2 })
    .expect(201);
  assert.equal(pausedRev3.body.session.revision, 3);

  // Stop, start a fresh WORK session backdated 40m, then disable focus-timer -> capped time entry
  await http
    .post(`${focusBase}/stop`)
    .set('Authorization', editorAuth)
    .expect(201);
  const capStart = await http
    .post(`${focusBase}/start`)
    .set('Authorization', editorAuth)
    .send({ workspaceId: workspace.id, taskId: task.id, workMinutes: 25 })
    .expect(201);
  const [capEntry] = await db
    .select()
    .from(schema.taskTimeEntries)
    .where(
      schema.and(
        schema.eq(schema.taskTimeEntries.userId, editor),
        schema.isNull(schema.taskTimeEntries.endedAt),
      ),
    );
  const fortyBack = new Date(Date.now() - 40 * 60 * 1000);
  await db
    .update(schema.focusSessions)
    .set({ phaseStartedAt: fortyBack })
    .where(schema.eq(schema.focusSessions.id, capStart.body.session.id));
  await db
    .update(schema.taskTimeEntries)
    .set({ startedAt: fortyBack })
    .where(schema.eq(schema.taskTimeEntries.id, capEntry.id));

  await plugins.setEnabled(null, editor, 'focus-timer', false);
  const [cappedAfterDisable] = await db
    .select()
    .from(schema.taskTimeEntries)
    .where(schema.eq(schema.taskTimeEntries.id, capEntry.id));
  assert.ok(cappedAfterDisable?.endedAt);
  assert.equal(
    cappedAfterDisable.endedAt.getTime() - cappedAfterDisable.startedAt.getTime(),
    1500 * 1000,
  );

  console.log(
    'Focus timer integration passed: JwtAuthGuard, concurrent lock (409), cross-workspace exclusion, capped WORK time on pause & disable, manual-stop protection, concurrent next-phase guard, skipped vs completed cycles, and access-revocation auto-stop without leakage.',
  );
} finally {
  if (app) await app.close();
  await database.close();
}
