import { randomUUID } from 'node:crypto';

export const DEMO_ACCOUNTS = {
  faculty: {
    email: 'faculty@example.test',
    displayName: 'Prof. Ada Lovelace',
  },
  student: {
    email: 'student@example.test',
    displayName: 'Sam Student',
  },
  personalOwner: {
    email: 'personal@example.test',
    displayName: 'Pat Personal',
  },
  outsider: {
    email: 'outsider@example.test',
    displayName: 'Outside User',
  },
  softDeleted: {
    email: 'deleted@example.test',
    displayName: 'Removed Member',
  },
};

export async function seedDemoCourse(
  db,
  schema,
  { passwordHash = 'x', now = new Date() } = {},
) {
  const facultyId = randomUUID();
  const studentId = randomUUID();
  const personalOwnerId = randomUUID();
  const outsiderId = randomUUID();
  const softDeletedId = randomUUID();
  const courseId = randomUUID();
  const personalWorkspaceId = randomUUID();

  await db.insert(schema.users).values([
    {
      id: facultyId,
      email: DEMO_ACCOUNTS.faculty.email,
      displayName: DEMO_ACCOUNTS.faculty.displayName,
      passwordHash,
      emailVerifiedAt: now,
    },
    {
      id: studentId,
      email: DEMO_ACCOUNTS.student.email,
      displayName: DEMO_ACCOUNTS.student.displayName,
      passwordHash,
      emailVerifiedAt: now,
    },
    {
      id: personalOwnerId,
      email: DEMO_ACCOUNTS.personalOwner.email,
      displayName: DEMO_ACCOUNTS.personalOwner.displayName,
      passwordHash,
      emailVerifiedAt: now,
    },
    {
      id: outsiderId,
      email: DEMO_ACCOUNTS.outsider.email,
      displayName: DEMO_ACCOUNTS.outsider.displayName,
      passwordHash,
      emailVerifiedAt: now,
    },
    {
      id: softDeletedId,
      email: DEMO_ACCOUNTS.softDeleted.email,
      displayName: DEMO_ACCOUNTS.softDeleted.displayName,
      passwordHash,
      emailVerifiedAt: now,
    },
  ]);

  await db.insert(schema.workspaces).values([
    {
      id: courseId,
      name: 'CS 101 — Software Engineering',
      slug: 'cs-101-se',
      ownerId: facultyId,
      status: 'ACTIVE',
      classworkEnabled: true,
    },
    {
      id: personalWorkspaceId,
      name: 'Personal Workspace',
      slug: 'personal-workspace',
      ownerId: personalOwnerId,
      status: 'ACTIVE',
      classworkEnabled: false,
    },
  ]);

  await db.insert(schema.workspaceMembers).values([
    {
      workspaceId: courseId,
      userId: facultyId,
      role: 'OWNER',
      status: 'ACTIVE',
      joinedAt: now,
      deletedAt: null,
    },
    {
      workspaceId: courseId,
      userId: studentId,
      role: 'VIEWER',
      status: 'ACTIVE',
      studentId: '00142',
      joinedAt: now,
      deletedAt: null,
    },
    {
      workspaceId: courseId,
      userId: softDeletedId,
      role: 'ADMIN',
      status: 'ACTIVE',
      joinedAt: now,
      deletedAt: now,
    },
    {
      workspaceId: personalWorkspaceId,
      userId: personalOwnerId,
      role: 'OWNER',
      status: 'ACTIVE',
      joinedAt: now,
      deletedAt: null,
    },
  ]);

  return {
    courseId,
    personalWorkspaceId,
    facultyId,
    studentId,
    personalOwnerId,
    outsiderId,
    softDeletedId,
  };
}
