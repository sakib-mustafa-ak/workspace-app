import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { Global, Module, ValidationPipe, VersioningType } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

delete process.env.DATABASE_URL;
const databaseRequire = createRequire(
  new URL('../../../packages/database/package.json', import.meta.url),
);
const { PGlite } = databaseRequire('@electric-sql/pglite');
const { drizzle } = databaseRequire('drizzle-orm/pglite');
const { eq } = databaseRequire('drizzle-orm');
const schema = await import('../../../packages/database/dist/index.js');

const { AssignmentsModule } = await import(
  '../dist/modules/assignments/assignments.module.js'
);
const { ASSIGNMENT_DRIVE_CLIENT } = await import(
  '../dist/modules/assignments/drive-client.js'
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

const VALID_PDF = Buffer.from('%PDF-1.4\n%synthetic-student-pdf\n', 'utf8');
const VALID_ZIP = Buffer.from([
  0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x21, 0x54, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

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

  const now = new Date();
  const instructorId = randomUUID();
  const instructorBId = randomUUID();
  const otherInstructorId = randomUUID();
  const courseId = randomUUID();
  const otherCourseId = randomUUID();

  // Synthetic students covering all 7 required cases
  const sPdfId = randomUUID(); // 00142 valid PDF
  const sZipId = randomUUID(); // 00205 valid ZIP
  const sWrongNameId = randomUUID(); // 00310 wrong filename
  const sUnsupportedId = randomUUID(); // 00412 Google Doc
  const sPrivateId = randomUUID(); // 00518 private -> fixed sharing
  const sLateId = randomUUID(); // 00624 late submission
  const sMissingId = randomUUID(); // 00730 missing submission

  await db.insert(schema.users).values([
    {
      id: instructorId,
      email: 'instructor@example.test',
      displayName: 'Prof. Ada Lovelace',
      passwordHash: 'x',
      emailVerifiedAt: now,
    },
    {
      id: instructorBId,
      email: 'instructor-b@example.test',
      displayName: 'Prof. Ben',
      passwordHash: 'x',
      emailVerifiedAt: now,
    },
    {
      id: otherInstructorId,
      email: 'other-prof@example.test',
      displayName: 'Prof. Other',
      passwordHash: 'x',
      emailVerifiedAt: now,
    },
    {
      id: sPdfId,
      email: 's00142@example.test',
      displayName: 'Alice LeadingZero',
      passwordHash: 'x',
      emailVerifiedAt: now,
    },
    {
      id: sZipId,
      email: 's00205@example.test',
      displayName: 'Bob Archive',
      passwordHash: 'x',
      emailVerifiedAt: now,
    },
    {
      id: sWrongNameId,
      email: 's00310@example.test',
      displayName: 'Cara WrongName',
      passwordHash: 'x',
      emailVerifiedAt: now,
    },
    {
      id: sUnsupportedId,
      email: 's00412@example.test',
      displayName: 'Dan GoogleDoc',
      passwordHash: 'x',
      emailVerifiedAt: now,
    },
    {
      id: sPrivateId,
      email: 's00518@example.test',
      displayName: 'Eve Private',
      passwordHash: 'x',
      emailVerifiedAt: now,
    },
    {
      id: sLateId,
      email: 's00624@example.test',
      displayName: 'Frank Late',
      passwordHash: 'x',
      emailVerifiedAt: now,
    },
    {
      id: sMissingId,
      email: 's00730@example.test',
      displayName: 'Grace Missing',
      passwordHash: 'x',
      emailVerifiedAt: now,
    },
  ]);

  await db.insert(schema.workspaces).values([
    {
      id: courseId,
      name: 'CS 101 — Software Engineering',
      slug: 'cs-101-se',
      ownerId: instructorId,
      status: 'ACTIVE',
      classworkEnabled: true,
    },
    {
      id: otherCourseId,
      name: 'CS 202 — Algorithms',
      slug: 'cs-202-alg',
      ownerId: otherInstructorId,
      status: 'ACTIVE',
      classworkEnabled: true,
    },
  ]);

  await db.insert(schema.workspaceMembers).values([
    {
      workspaceId: courseId,
      userId: instructorId,
      role: 'OWNER',
      status: 'ACTIVE',
      joinedAt: now,
      deletedAt: null,
    },
    {
      workspaceId: courseId,
      userId: instructorBId,
      role: 'ADMIN',
      status: 'ACTIVE',
      joinedAt: now,
      deletedAt: null,
    },
    {
      workspaceId: otherCourseId,
      userId: otherInstructorId,
      role: 'OWNER',
      status: 'ACTIVE',
      joinedAt: now,
      deletedAt: null,
    },
    {
      workspaceId: courseId,
      userId: sPdfId,
      role: 'VIEWER',
      status: 'ACTIVE',
      studentId: '00142',
      joinedAt: now,
      deletedAt: null,
    },
    {
      workspaceId: courseId,
      userId: sZipId,
      role: 'VIEWER',
      status: 'ACTIVE',
      studentId: '00205',
      joinedAt: now,
      deletedAt: null,
    },
    {
      workspaceId: courseId,
      userId: sWrongNameId,
      role: 'VIEWER',
      status: 'ACTIVE',
      studentId: '00310',
      joinedAt: now,
      deletedAt: null,
    },
    {
      workspaceId: courseId,
      userId: sUnsupportedId,
      role: 'VIEWER',
      status: 'ACTIVE',
      studentId: '00412',
      joinedAt: now,
      deletedAt: null,
    },
    {
      workspaceId: courseId,
      userId: sPrivateId,
      role: 'VIEWER',
      status: 'ACTIVE',
      studentId: '00518',
      joinedAt: now,
      deletedAt: null,
    },
    {
      workspaceId: courseId,
      userId: sLateId,
      role: 'VIEWER',
      status: 'ACTIVE',
      studentId: '00624',
      joinedAt: now,
      deletedAt: null,
    },
    {
      workspaceId: courseId,
      userId: sMissingId,
      role: 'VIEWER',
      status: 'ACTIVE',
      studentId: '00730',
      joinedAt: now,
      deletedAt: null,
    },
  ]);

  let privateFileAccessible = false;
  const connectedEmails = new Map([
    [instructorId, 'prof.ada.drive@example.edu'],
    [instructorBId, 'prof.b.drive@example.edu'],
    [otherInstructorId, null],
  ]);

  const listConnectedFor = (instIds) =>
    (instIds ?? [])
      .map((uid) => {
        const email = connectedEmails.get(uid) ?? null;
        return email ? { userId: uid, email } : null;
      })
      .filter(Boolean);

  const fakeDrive = {
    isOAuthConfigured: () => true,
    listConnectedAccounts: async (instIds) => listConnectedFor(instIds),
    getConnectedAccountEmail: async (instIds, options) => {
      const available = listConnectedFor(instIds);
      if (options?.targetAccountEmail) {
        const found = available.find(
          (entry) =>
            entry.email.toLowerCase() ===
            options.targetAccountEmail.trim().toLowerCase(),
        );
        return found ? found.email : null;
      }
      return available[0]?.email ?? null;
    },
    inspectFile: async (instIds, fileId, options) => {
      const available = listConnectedFor(instIds);
      const target = options?.targetAccountEmail?.trim().toLowerCase();
      const resolved = target
        ? available.find((e) => e.email.toLowerCase() === target)
        : available[0];
      if (!resolved) {
        return {
          ok: false,
          reason: 'NOT_CONNECTED',
          message: 'Drive connection is disconnected.',
        };
      }
      const activeEmail = resolved.email;
      if (fileId === 'file_prof_a_only_00142') {
        if (activeEmail !== 'prof.ada.drive@example.edu') {
          return {
            ok: false,
            reason: 'NEEDS_ACCESS',
            message: 'File is only shared with prof.ada.drive@example.edu.',
          };
        }
        return {
          ok: true,
          metadata: {
            id: fileId,
            name: '00142.pdf',
            mimeType: 'application/pdf',
            size: VALID_PDF.length,
            canDownload: true,
            trashed: false,
          },
        };
      }
      if (fileId === 'file_prof_b_only_00205') {
        if (activeEmail !== 'prof.b.drive@example.edu') {
          return {
            ok: false,
            reason: 'NEEDS_ACCESS',
            message: 'File is only shared with prof.b.drive@example.edu.',
          };
        }
        return {
          ok: true,
          metadata: {
            id: fileId,
            name: '00205.zip',
            mimeType: 'application/zip',
            size: VALID_ZIP.length,
            canDownload: true,
            trashed: false,
          },
        };
      }
      if (fileId === 'file_pdf_00142_ok') {
        return {
          ok: true,
          metadata: {
            id: fileId,
            name: '00142.pdf',
            mimeType: 'application/pdf',
            size: VALID_PDF.length,
            canDownload: true,
            trashed: false,
          },
        };
      }
      if (fileId === 'file_zip_00205_ok') {
        return {
          ok: true,
          metadata: {
            id: fileId,
            name: '00205.zip',
            mimeType: 'application/zip',
            size: VALID_ZIP.length,
            canDownload: true,
            trashed: false,
          },
        };
      }
      if (fileId === 'file_wrong_00310') {
        return {
          ok: true,
          metadata: {
            id: fileId,
            name: '310.pdf', // stripped leading zeroes!
            mimeType: 'application/pdf',
            size: VALID_PDF.length,
            canDownload: true,
            trashed: false,
          },
        };
      }
      if (fileId === 'file_gdoc_00412') {
        return {
          ok: true,
          metadata: {
            id: fileId,
            name: '00412.pdf',
            mimeType: 'application/vnd.google-apps.document',
            size: null,
            canDownload: true,
            trashed: false,
          },
        };
      }
      if (fileId === 'file_priv_00518') {
        if (!privateFileAccessible) {
          return {
            ok: false,
            reason: 'NEEDS_ACCESS',
            message:
              'Share with prof.ada.drive@example.edu (Viewer with download enabled).',
          };
        }
        return {
          ok: true,
          metadata: {
            id: fileId,
            name: '00518.pdf',
            mimeType: 'application/pdf',
            size: VALID_PDF.length,
            canDownload: true,
            trashed: false,
          },
        };
      }
      if (fileId === 'file_late_00624') {
        return {
          ok: true,
          metadata: {
            id: fileId,
            name: '00624.pdf',
            mimeType: 'application/pdf',
            size: VALID_PDF.length,
            canDownload: true,
            trashed: false,
          },
        };
      }
      if (fileId === 'file_repl_00142_alt') {
        return {
          ok: true,
          metadata: {
            id: fileId,
            name: '00142.pdf',
            mimeType: 'application/pdf',
            size: VALID_PDF.length,
            canDownload: true,
            trashed: false,
          },
        };
      }
      return {
        ok: false,
        reason: 'NEEDS_ACCESS',
        message: 'Unknown file',
      };
    },
    downloadFile: async (instIds, fileId, options) => {
      const available = listConnectedFor(instIds);
      const target = options?.targetAccountEmail?.trim().toLowerCase();
      const resolved = target
        ? available.find((e) => e.email.toLowerCase() === target)
        : available[0];
      if (!resolved) {
        return {
          ok: false,
          reason: 'NOT_CONNECTED',
          message: 'Drive connection is disconnected.',
        };
      }
      const activeEmail = resolved.email;
      if (fileId === 'file_prof_b_only_00205') {
        if (activeEmail !== 'prof.b.drive@example.edu') {
          return {
            ok: false,
            reason: 'NEEDS_ACCESS',
            message: 'Download attempted with wrong instructor account.',
          };
        }
        return { ok: true, buffer: VALID_ZIP };
      }
      if (fileId === 'file_zip_00205_ok') {
        return { ok: true, buffer: VALID_ZIP };
      }
      if (fileId === 'file_priv_00518' && !privateFileAccessible) {
        return {
          ok: false,
          reason: 'NEEDS_ACCESS',
          message: 'Private file needs access',
        };
      }
      return { ok: true, buffer: VALID_PDF };
    },
  };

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
      if (!actor) return true;
      req.user = { id: String(actor) };
      return true;
    },
  };

  class TestModule {}
  Module({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        ignoreEnvVars: true,
        load: [() => ({ app: {}, plugins: {} })],
      }),
      LocalDbModule,
      AssignmentsModule,
    ],
    providers: [
      { provide: APP_GUARD, useValue: actorGuard },
      { provide: APP_GUARD, useClass: WorkspaceMembershipGuard },
    ],
  })
    // Override Drive client with deterministic FakeDriveClient
    (TestModule);

  const moduleRef = await Test.createTestingModule({
    imports: [TestModule],
  })
    .overrideProvider(ASSIGNMENT_DRIVE_CLIENT)
    .useValue(fakeDrive)
    .compile();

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
  const basePath = `/api/v1/workspaces/${courseId}/assignments`;
  const otherBasePath = `/api/v1/workspaces/${otherCourseId}/assignments`;

  // 0. Course without any connected Google Drive account cannot publish
  const otherListEmpty = await request(server)
    .get(otherBasePath)
    .set('x-test-user', otherInstructorId)
    .expect(200);
  assert.deepEqual(otherListEmpty.body.data.availableDriveConnections, []);

  await request(server)
    .post(otherBasePath)
    .set('x-test-user', otherInstructorId)
    .send({
      title: 'Blocked without Drive',
      instructions: 'Should stay unpublished.',
      dueAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      dueTimezone: 'America/New_York',
    })
    .expect(400);

  const otherListAfter = await request(server)
    .get(otherBasePath)
    .set('x-test-user', otherInstructorId)
    .expect(200);
  assert.equal(otherListAfter.body.data.assignments.length, 0);

  // Connect otherCourseId's instructor to verify cross-course Drive email is rejected in courseId
  connectedEmails.set(otherInstructorId, 'prof.other.drive@example.edu');

  // Mistyped or unmatched Drive email is rejected on publish
  await request(server)
    .post(basePath)
    .set('x-test-user', instructorId)
    .send({
      title: 'Mistyped Drive',
      instructions: 'Should reject typo.',
      dueAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      dueTimezone: 'America/New_York',
      driveAccountEmail: 'prof.ada.typo@example.edu',
    })
    .expect(400);

  await request(server)
    .post(basePath)
    .set('x-test-user', instructorId)
    .send({
      title: 'Other Course Drive',
      instructions: 'Should reject other course account.',
      dueAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      dueTimezone: 'America/New_York',
      driveAccountEmail: 'prof.other.drive@example.edu',
    })
    .expect(400);

  // Course list exposes both verified connections for Course 1 (current user first)
  const courseList = await request(server)
    .get(basePath)
    .set('x-test-user', instructorId)
    .expect(200);
  assert.deepEqual(
    courseList.body.data.availableDriveConnections.map((c) => c.email),
    ['prof.ada.drive@example.edu', 'prof.b.drive@example.edu'],
  );

  // 1. Instructor publishes assignment with timezone and canonical Drive email normalization
  const dueAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const createRes = await request(server)
    .post(basePath)
    .set('x-test-user', instructorId)
    .send({
      title: 'Homework 1: ER Modeling',
      instructions: 'Submit <student-id>.pdf or <student-id>.zip.',
      dueAt,
      dueTimezone: 'America/New_York',
      driveAccountEmail: 'PROF.ADA.DRIVE@EXAMPLE.EDU',
      idempotencyKey: 'hw1-key',
    })
    .expect(201);
  assert.equal(
    createRes.body.data.driveAccountEmail,
    'prof.ada.drive@example.edu',
  );
  const assignmentId = createRes.body.data.id;

  // 2. Reject folders & Google Docs links before inspection
  await request(server)
    .put(`${basePath}/${assignmentId}/submission`)
    .set('x-test-user', sPdfId)
    .send({ driveUrl: 'https://drive.google.com/drive/folders/1234567890abcd' })
    .expect(400);
  await request(server)
    .put(`${basePath}/${assignmentId}/submission`)
    .set('x-test-user', sPdfId)
    .send({ driveUrl: 'https://docs.google.com/document/d/1234567890abcd/edit' })
    .expect(400);

  // 3. Submit all 6 cases (leaving 00730 Missing)
  const pdfRes = await request(server)
    .put(`${basePath}/${assignmentId}/submission`)
    .set('x-test-user', sPdfId)
    .send({ driveUrl: 'https://drive.google.com/file/d/file_pdf_00142_ok/view' })
    .expect(200);
  assert.equal(pdfRes.body.data.fileStatus, 'READY');
  assert.equal(pdfRes.body.data.submissionStatus, 'ON_TIME');

  // Retrying same link does not create a second row or set replacedAt
  const retryRes = await request(server)
    .put(`${basePath}/${assignmentId}/submission`)
    .set('x-test-user', sPdfId)
    .send({ driveUrl: 'https://drive.google.com/file/d/file_pdf_00142_ok/view' })
    .expect(200);
  assert.equal(retryRes.body.data.id, pdfRes.body.data.id);
  assert.equal(retryRes.body.data.submittedAt, pdfRes.body.data.submittedAt);
  assert.equal(retryRes.body.data.replacedAt, null);

  // Replacing link preserves original submittedAt and sets replacedAt
  const replaceRes = await request(server)
    .put(`${basePath}/${assignmentId}/submission`)
    .set('x-test-user', sPdfId)
    .send({ driveUrl: 'https://drive.google.com/file/d/file_repl_00142_alt/view' })
    .expect(200);
  assert.equal(replaceRes.body.data.submittedAt, pdfRes.body.data.submittedAt);
  assert.ok(replaceRes.body.data.replacedAt);

  const zipRes = await request(server)
    .put(`${basePath}/${assignmentId}/submission`)
    .set('x-test-user', sZipId)
    .send({ driveUrl: 'https://drive.google.com/file/d/file_zip_00205_ok/view' })
    .expect(200);
  assert.equal(zipRes.body.data.fileStatus, 'READY');

  const wrongRes = await request(server)
    .put(`${basePath}/${assignmentId}/submission`)
    .set('x-test-user', sWrongNameId)
    .send({ driveUrl: 'https://drive.google.com/file/d/file_wrong_00310/view' })
    .expect(200);
  assert.equal(wrongRes.body.data.fileStatus, 'WRONG_FILENAME');

  const gdocRes = await request(server)
    .put(`${basePath}/${assignmentId}/submission`)
    .set('x-test-user', sUnsupportedId)
    .send({ driveUrl: 'https://drive.google.com/file/d/file_gdoc_00412/view' })
    .expect(200);
  assert.equal(gdocRes.body.data.fileStatus, 'UNSUPPORTED_FILE');

  const privRes = await request(server)
    .put(`${basePath}/${assignmentId}/submission`)
    .set('x-test-user', sPrivateId)
    .send({ driveUrl: 'https://drive.google.com/file/d/file_priv_00518/view' })
    .expect(200);
  assert.equal(privRes.body.data.fileStatus, 'NEEDS_ACCESS');
  const origPrivSubmittedAt = privRes.body.data.submittedAt;

  // Late submission: move assignment dueAt into past for sLateId, then restore
  const pastDue = new Date(Date.now() - 60 * 60 * 1000);
  await db
    .update(schema.courseAssignments)
    .set({ dueAt: pastDue })
    .where(eq(schema.courseAssignments.id, assignmentId));

  const lateRes = await request(server)
    .put(`${basePath}/${assignmentId}/submission`)
    .set('x-test-user', sLateId)
    .send({ driveUrl: 'https://drive.google.com/file/d/file_late_00624/view' })
    .expect(200);
  assert.equal(lateRes.body.data.submissionStatus, 'LATE');
  assert.equal(lateRes.body.data.fileStatus, 'READY');

  // Restore original dueAt so earlier 5 remain ON_TIME while sLateId has submittedAt > dueAt?
  // Instead, backdate the first 5 submissions by 2h so late stays LATE with future dueAt or keep pastDue?
  // Better: keep dueAt = 1h ago and backdate the first 5 submissions by 2h so all statuses are authentic!
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (const uid of [sPdfId, sZipId, sWrongNameId, sUnsupportedId, sPrivateId]) {
    await db
      .update(schema.assignmentSubmissions)
      .set({ submittedAt: twoHoursAgo })
      .where(eq(schema.assignmentSubmissions.studentUserId, uid));
  }

  // 4. Instructor roster includes all 7 enrolled students (incl. 00730 MISSING)
  const instDetail = await request(server)
    .get(`${basePath}/${assignmentId}`)
    .set('x-test-user', instructorId)
    .expect(200);
  assert.equal(instDetail.body.data.roster.length, 7);
  const missingRow = instDetail.body.data.roster.find(
    (r) => r.studentId === '00730',
  );
  assert.equal(missingRow.submissionStatus, 'MISSING');
  assert.equal(missingRow.fileStatus, null);

  // 5. Student sees only their own submission (no roster) and cannot access other students or other courses
  const stuDetail = await request(server)
    .get(`${basePath}/${assignmentId}`)
    .set('x-test-user', sPdfId)
    .expect(200);
  assert.equal(stuDetail.body.data.roster, undefined);
  assert.equal(stuDetail.body.data.myStudentId, '00142');

  await request(server)
    .post(`${basePath}/${assignmentId}/submissions/${sZipId}/recheck`)
    .set('x-test-user', sPdfId)
    .expect(403);
  await request(server)
    .get(`${basePath}/${assignmentId}/download-zip`)
    .set('x-test-user', sPdfId)
    .expect(403);
  await request(server)
    .get(`${basePath}/${assignmentId}`)
    .set('x-test-user', otherInstructorId)
    .expect(403);

  // 6. Download ZIP skips private/wrong/unsupported rows without failing the rest
  const zipDownload = await request(server)
    .get(`${basePath}/${assignmentId}/download-zip`)
    .set('x-test-user', instructorId)
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    })
    .expect(200);
  const summary1 = JSON.parse(zipDownload.headers['x-download-summary']);
  assert.equal(summary1.saved, 3); // 00142.pdf, 00205.zip, 00624.pdf
  assert.equal(summary1.needsAccess, 1); // 00518
  assert.equal(summary1.wrongFilename, 1); // 00310
  assert.equal(summary1.unsupportedFile, 1); // 00412
  assert.ok(
    zipDownload.body.includes(
      Buffer.from('CS 101 — Software Engineering/Homework 1 ER Modeling/00142.pdf'),
    ),
  );
  assert.ok(zipDownload.body.includes(VALID_ZIP));

  // 7. Fixing sharing on 00518 + rechecking updates fileStatus to READY while preserving original submittedAt
  privateFileAccessible = true;
  const recheckPriv = await request(server)
    .post(`${basePath}/${assignmentId}/submissions/${sPrivateId}/recheck`)
    .set('x-test-user', instructorId)
    .expect(200);
  assert.equal(recheckPriv.body.data.fileStatus, 'READY');
  assert.equal(
    recheckPriv.body.data.submittedAt,
    twoHoursAgo.toISOString(),
  );
  assert.ok(origPrivSubmittedAt);

  // 8. Multi-instructor binding: assignment published by Instructor B binds to prof.b.drive@example.edu
  const hw2Res = await request(server)
    .post(basePath)
    .set('x-test-user', instructorBId)
    .send({
      title: 'Homework 2: Instructor B Drive',
      instructions: 'Share with Instructor B.',
      dueAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
      dueTimezone: 'America/New_York',
    })
    .expect(201);
  const hw2Id = hw2Res.body.data.id;
  assert.equal(hw2Res.body.data.driveAccountEmail, 'prof.b.drive@example.edu');

  const hw2StudentListConnected = await request(server)
    .get(basePath)
    .set('x-test-user', sPdfId)
    .expect(200);
  for (const item of hw2StudentListConnected.body.data.assignments) {
    assert.equal('driveAccountEmail' in item, false);
  }
  assert.equal(
    JSON.stringify(hw2StudentListConnected.body).includes(
      'prof.b.drive@example.edu',
    ),
    false,
  );

  const hw2StudentDetail = await request(server)
    .get(`${basePath}/${hw2Id}`)
    .set('x-test-user', sPdfId)
    .expect(200);
  assert.equal(
    hw2StudentDetail.body.data.facultyDriveEmail,
    'prof.b.drive@example.edu',
  );

  // File shared only with Instructor A is rejected as NEEDS_ACCESS
  const sharedOnlyA = await request(server)
    .put(`${basePath}/${hw2Id}/submission`)
    .set('x-test-user', sPdfId)
    .send({
      driveUrl: 'https://drive.google.com/file/d/file_prof_a_only_00142/view',
    })
    .expect(200);
  assert.equal(sharedOnlyA.body.data.fileStatus, 'NEEDS_ACCESS');

  // File shared with Instructor B is accepted and downloadable via Instructor B
  const sharedWithB = await request(server)
    .put(`${basePath}/${hw2Id}/submission`)
    .set('x-test-user', sZipId)
    .send({
      driveUrl: 'https://drive.google.com/file/d/file_prof_b_only_00205/view',
    })
    .expect(200);
  assert.equal(sharedWithB.body.data.fileStatus, 'READY');

  await request(server)
    .get(`${basePath}/${hw2Id}/submissions/${sZipId}/download`)
    .set('x-test-user', instructorId)
    .expect(200);

  // 9. Disconnected or changed Drive account requires reconnection and blocks student sharing/submission
  connectedEmails.set(instructorBId, null);

  const disconnectedStudentDetail = await request(server)
    .get(`${basePath}/${hw2Id}`)
    .set('x-test-user', sPdfId)
    .expect(200);
  assert.equal(
    disconnectedStudentDetail.body.data.driveConnectionStatus,
    'RECONNECT_REQUIRED',
  );
  assert.equal(disconnectedStudentDetail.body.data.facultyDriveEmail, null);
  assert.equal(
    disconnectedStudentDetail.body.data.assignment.driveAccountEmail,
    null,
  );
  assert.equal(
    JSON.stringify(disconnectedStudentDetail.body).includes(
      'prof.b.drive@example.edu',
    ),
    false,
  );

  const disconnectedStudentList = await request(server)
    .get(basePath)
    .set('x-test-user', sPdfId)
    .expect(200);
  for (const item of disconnectedStudentList.body.data.assignments) {
    assert.equal('driveAccountEmail' in item, false);
  }
  assert.equal(
    JSON.stringify(disconnectedStudentList.body).includes(
      'prof.b.drive@example.edu',
    ),
    false,
  );

  const disconnectedInstDetail = await request(server)
    .get(`${basePath}/${hw2Id}`)
    .set('x-test-user', instructorId)
    .expect(200);
  assert.equal(
    disconnectedInstDetail.body.data.driveConnectionStatus,
    'RECONNECT_REQUIRED',
  );
  assert.equal(disconnectedInstDetail.body.data.facultyDriveEmail, null);

  // Submitting while bound Drive account is disconnected is blocked with 409
  await request(server)
    .put(`${basePath}/${hw2Id}/submission`)
    .set('x-test-user', sPdfId)
    .send({
      driveUrl: 'https://drive.google.com/file/d/file_prof_a_only_00142/view',
    })
    .expect(409);

  // Downloading while disconnected fails cleanly rather than falling back to Instructor A
  await request(server)
    .get(`${basePath}/${hw2Id}/submissions/${sZipId}/download`)
    .set('x-test-user', instructorId)
    .expect(422);

  // Changing to a different Google account still requires reconnection for HW2
  connectedEmails.set(instructorBId, 'prof.b.changed@example.edu');
  const changedInstDetail = await request(server)
    .get(`${basePath}/${hw2Id}`)
    .set('x-test-user', instructorId)
    .expect(200);
  assert.equal(
    changedInstDetail.body.data.driveConnectionStatus,
    'RECONNECT_REQUIRED',
  );
  assert.equal(changedInstDetail.body.data.facultyDriveEmail, null);

  const changedStudentDetail = await request(server)
    .get(`${basePath}/${hw2Id}`)
    .set('x-test-user', sPdfId)
    .expect(200);
  assert.equal(
    changedStudentDetail.body.data.driveConnectionStatus,
    'RECONNECT_REQUIRED',
  );
  assert.equal(changedStudentDetail.body.data.facultyDriveEmail, null);
  assert.equal(changedStudentDetail.body.data.assignment.driveAccountEmail, null);
  assert.equal(
    JSON.stringify(changedStudentDetail.body).includes(
      'prof.b.drive@example.edu',
    ),
    false,
  );

  const changedStudentList = await request(server)
    .get(basePath)
    .set('x-test-user', sPdfId)
    .expect(200);
  for (const item of changedStudentList.body.data.assignments) {
    assert.equal('driveAccountEmail' in item, false);
  }
  assert.equal(
    JSON.stringify(changedStudentList.body).includes(
      'prof.b.drive@example.edu',
    ),
    false,
  );

  // Restoring the bound Google account returns HW2 to CONNECTED
  connectedEmails.set(instructorBId, 'prof.b.drive@example.edu');
  const restoredStudentDetail = await request(server)
    .get(`${basePath}/${hw2Id}`)
    .set('x-test-user', sPdfId)
    .expect(200);
  assert.equal(
    restoredStudentDetail.body.data.driveConnectionStatus,
    'CONNECTED',
  );
  assert.equal(
    restoredStudentDetail.body.data.facultyDriveEmail,
    'prof.b.drive@example.edu',
  );

  console.log(
    'Assignments integration passed: 7-student roster, leading-zero IDs, timestamp preservation, cross-course/student denials, recheck, multi-instructor binding, verified-connection publish guard, disconnect/change reconnect flow, and ZIP archive verified.',
  );
} finally {
  if (app) await app.close();
  await database.close();
}
