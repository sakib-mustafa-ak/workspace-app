import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { Global, Module, ValidationPipe, VersioningType } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { seedDemoCourse } from './seed-demo-course.mjs';

delete process.env.DATABASE_URL;
const databaseRequire = createRequire(
  new URL('../../../packages/database/package.json', import.meta.url),
);
const { PGlite } = databaseRequire('@electric-sql/pglite');
const { drizzle } = databaseRequire('drizzle-orm/pglite');
const { eq } = databaseRequire('drizzle-orm');
const schema = await import('../../../packages/database/dist/index.js');

const { ClassworkModule } = await import(
  '../dist/modules/classwork/classwork.module.js'
);
const { WorkspacesRepository } = await import(
  '../dist/modules/workspaces/repositories/workspaces.repository.js'
);
const { WorkspaceMembershipGuard } = await import(
  '../dist/common/guards/workspace-membership.guard.js'
);
const { BusinessExceptionFilter } = await import(
  '../dist/common/filters/business-exception.filter.js'
);
const { ResponseInterceptor } = await import(
  '../dist/common/interceptors/response.interceptor.js'
);

const database = new PGlite();
const db = drizzle(database);
const migrations = new URL(
  '../../../packages/database/src/migrations/',
  import.meta.url,
);

let app;

try {
  const journal = JSON.parse(
    await readFile(new URL('meta/_journal.json', migrations), 'utf8'),
  );
  for (const entry of journal.entries) {
    await database.exec(
      await readFile(new URL(`${entry.tag}.sql`, migrations), 'utf8'),
    );
  }

  const {
    courseId,
    personalWorkspaceId,
    facultyId,
    studentId,
    personalOwnerId,
    outsiderId,
    softDeletedId,
  } = await seedDemoCourse(db, schema, { passwordHash: 'x' });

  class LocalDbModule {}
  Global()(LocalDbModule);
  Module({
    providers: [{ provide: schema.DATABASE, useValue: db }],
    exports: [schema.DATABASE],
  })(LocalDbModule);

  const actorGuard = {
    canActivate: (context) => {
      const req = context.switchToHttp().getRequest();
      const actor = req.headers['x-test-user'];
      if (!actor) return true; // let WorkspaceMembershipGuard fail closed 401
      req.user = { id: String(actor) };
      return true;
    },
  };

  class TestModule {}
  Module({
    imports: [LocalDbModule, ClassworkModule],
    providers: [
      { provide: APP_GUARD, useValue: actorGuard },
      { provide: APP_GUARD, useClass: WorkspaceMembershipGuard },
    ],
  })(TestModule);

  const moduleRef = await Test.createTestingModule({
    imports: [TestModule],
  }).compile();

  app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new BusinessExceptionFilter());
  app.useGlobalInterceptors(new ResponseInterceptor());
  await app.init();

  const server = app.getHttpServer();
  const workspacesRepo = moduleRef.get(WorkspacesRepository);
  const basePath = `/api/v1/workspaces/${courseId}/classwork`;
  const personalPath = `/api/v1/workspaces/${personalWorkspaceId}/classwork`;

  // 0. Explicit course eligibility: personal workspace has classworkEnabled=false and endpoints deny even its OWNER
  const personalWorkspaces = await workspacesRepo.listByUser(personalOwnerId);
  assert.equal(personalWorkspaces.length, 1);
  assert.equal(personalWorkspaces[0].classworkEnabled, false);
  assert.equal(personalWorkspaces[0].myRole, 'OWNER');

  const facultyWorkspaces = await workspacesRepo.listByUser(facultyId);
  assert.equal(facultyWorkspaces.length, 1);
  assert.equal(facultyWorkspaces[0].classworkEnabled, true);
  assert.equal(facultyWorkspaces[0].myRole, 'OWNER');

  const studentWorkspaces = await workspacesRepo.listByUser(studentId);
  assert.equal(studentWorkspaces.length, 1);
  assert.equal(studentWorkspaces[0].classworkEnabled, true);
  assert.equal(studentWorkspaces[0].myRole, 'VIEWER');

  await request(server)
    .get(personalPath)
    .set('x-test-user', personalOwnerId)
    .expect(403);
  await request(server)
    .post(personalPath)
    .set('x-test-user', personalOwnerId)
    .send({ topic: 'Personal Note', instructions: 'Not a course' })
    .expect(403);
  await request(server)
    .patch(`${personalPath}/${randomUUID()}`)
    .set('x-test-user', personalOwnerId)
    .send({ topic: 'Personal Edit' })
    .expect(403);

  // 1. Unauthenticated / outsider / soft-deleted access denied
  await request(server).get(basePath).expect(401);
  await request(server)
    .get(basePath)
    .set('x-test-user', outsiderId)
    .expect(403);
  await request(server)
    .get(basePath)
    .set('x-test-user', softDeletedId)
    .expect(403);

  // 2. Student starts with empty list and cannot publish
  const emptyRes = await request(server)
    .get(basePath)
    .set('x-test-user', studentId)
    .expect(200);
  assert.equal(emptyRes.body.data.canPublish, false);
  assert.deepEqual(emptyRes.body.data.posts, []);

  await request(server)
    .post(basePath)
    .set('x-test-user', studentId)
    .send({ topic: 'Student Hack', instructions: 'Not allowed' })
    .expect(403);

  // 3. Server rejects blank/whitespace, blank idempotencyKey, and non-HTTP(S) URLs
  await request(server)
    .post(basePath)
    .set('x-test-user', facultyId)
    .send({ topic: '   ', instructions: 'Read ch 1' })
    .expect(400);
  await request(server)
    .post(basePath)
    .set('x-test-user', facultyId)
    .send({ topic: 'Valid', instructions: '  \n ' })
    .expect(400);
  await request(server)
    .post(basePath)
    .set('x-test-user', facultyId)
    .send({
      topic: 'Valid',
      instructions: 'Read ch 1',
      idempotencyKey: '   ',
    })
    .expect(400);
  await request(server)
    .post(basePath)
    .set('x-test-user', facultyId)
    .send({
      topic: 'Valid',
      instructions: 'Read ch 1',
      resourceUrl: 'javascript:alert(1)',
    })
    .expect(400);

  // 4. Idempotent publish retry produces exactly 1 persistent post; identical intentional posts still succeed
  const retryKey = randomUUID();
  const post1Payload = {
    topic: 'Lecture 1: Course Overview',
    instructions: 'Paragraph 1.\n\nParagraph 2.',
    idempotencyKey: retryKey,
  };
  const post1Res = await request(server)
    .post(basePath)
    .set('x-test-user', facultyId)
    .send(post1Payload)
    .expect(201);
  const post1 = post1Res.body.data;
  assert.equal(post1.resourceUrl, null);

  const post1RetryRes = await request(server)
    .post(basePath)
    .set('x-test-user', facultyId)
    .send(post1Payload)
    .expect(201);
  assert.equal(post1RetryRes.body.data.id, post1.id);

  // Reusing the same key with different content is rejected cleanly
  await request(server)
    .post(basePath)
    .set('x-test-user', facultyId)
    .send({
      topic: 'Lecture 1: Different Topic',
      instructions: 'Paragraph 1.\n\nParagraph 2.',
      idempotencyKey: retryKey,
    })
    .expect(409);

  // Concurrent duplicate publish with one key creates exactly 1 row
  const concurrentKey = randomUUID();
  const [c1, c2] = await Promise.all([
    request(server)
      .post(basePath)
      .set('x-test-user', facultyId)
      .send({
        topic: 'Lecture 1: Course Overview',
        instructions: 'Paragraph 1.\n\nParagraph 2.',
        idempotencyKey: concurrentKey,
      })
      .expect(201),
    request(server)
      .post(basePath)
      .set('x-test-user', facultyId)
      .send({
        topic: 'Lecture 1: Course Overview',
        instructions: 'Paragraph 1.\n\nParagraph 2.',
        idempotencyKey: concurrentKey,
      })
      .expect(201),
  ]);
  assert.equal(c1.body.data.id, c2.body.data.id);
  assert.notEqual(c1.body.data.id, post1.id);

  // Backdate post1 by 24h to simulate yesterday's post surviving midnight
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await db
    .update(schema.classworkPosts)
    .set({ publishedAt: yesterday, createdAt: yesterday, updatedAt: yesterday })
    .where(eq(schema.classworkPosts.id, post1.id));

  const post2Res = await request(server)
    .post(basePath)
    .set('x-test-user', facultyId)
    .send({
      topic: 'Lecture 2: ER Modeling',
      instructions: 'Bring two entities.\n\nReview the notes before class.',
      resourceUrl: 'https://example.edu/cs101/lecture-2',
      idempotencyKey: randomUUID(),
    })
    .expect(201);
  const post2 = post2Res.body.data;

  // 5. Student cannot edit either post
  await request(server)
    .patch(`${basePath}/${post1.id}`)
    .set('x-test-user', studentId)
    .send({ topic: 'Hijacked' })
    .expect(403);

  // 6. Faculty edits older post1 -> publishedAt and newest-first order preserved
  const editRes = await request(server)
    .patch(`${basePath}/${post1.id}`)
    .set('x-test-user', facultyId)
    .send({
      topic: 'Lecture 1: Course Overview (Corrected)',
      instructions: 'Paragraph 1.\n\nUpdated Paragraph 2.',
      resourceUrl: '',
    })
    .expect(200);
  assert.equal(editRes.body.data.publishedAt, yesterday.toISOString());
  assert.equal(editRes.body.data.edited, true);

  const studentListRes = await request(server)
    .get(basePath)
    .set('x-test-user', studentId)
    .expect(200);
  const posts = studentListRes.body.data.posts;
  assert.equal(posts.length, 3);
  assert.equal(posts[0].id, post2.id);
  assert.equal(posts[1].id, c1.body.data.id);
  assert.equal(posts[2].id, post1.id);
  assert.equal(posts[2].topic, 'Lecture 1: Course Overview (Corrected)');
  assert.equal(posts[2].publishedAt, yesterday.toISOString());

  // 7. Fixture-only second course: same account teaches CS 101 (OWNER) and attends MATH 204 (VIEWER)
  const secondCourseId = randomUUID();
  await db.insert(schema.workspaces).values({
    id: secondCourseId,
    name: 'MATH 204 — Linear Algebra',
    slug: 'math-204-la',
    ownerId: outsiderId,
    status: 'ACTIVE',
    classworkEnabled: true,
  });
  await db.insert(schema.workspaceMembers).values([
    {
      workspaceId: secondCourseId,
      userId: outsiderId,
      role: 'OWNER',
      status: 'ACTIVE',
      joinedAt: new Date(),
      deletedAt: null,
    },
    {
      workspaceId: secondCourseId,
      userId: facultyId,
      role: 'VIEWER',
      status: 'ACTIVE',
      joinedAt: new Date(),
      deletedAt: null,
    },
  ]);

  const dualRoleWorkspaces = await workspacesRepo.listByUser(facultyId);
  const cs101Row = dualRoleWorkspaces.find((w) => w.id === courseId);
  const math204Row = dualRoleWorkspaces.find((w) => w.id === secondCourseId);
  assert.equal(cs101Row?.myRole, 'OWNER');
  assert.equal(math204Row?.myRole, 'VIEWER');

  const cs101View = await request(server)
    .get(basePath)
    .set('x-test-user', facultyId)
    .expect(200);
  assert.equal(cs101View.body.data.canPublish, true);

  const math204Path = `/api/v1/workspaces/${secondCourseId}/classwork`;
  const math204View = await request(server)
    .get(math204Path)
    .set('x-test-user', facultyId)
    .expect(200);
  assert.equal(math204View.body.data.role, 'VIEWER');
  assert.equal(math204View.body.data.canPublish, false);

  await request(server)
    .post(math204Path)
    .set('x-test-user', facultyId)
    .send({ topic: 'Student Cannot Post', instructions: 'Denied by server' })
    .expect(403);

  console.log(
    'Classwork integration passed: course eligibility, dual-role per-course permissions, idempotent retries, intentional identical posts, midnight-spanning order after edit, and faculty/student/personal-owner/outsider permissions verified.',
  );
} finally {
  if (app) await app.close();
  await database.close();
}
