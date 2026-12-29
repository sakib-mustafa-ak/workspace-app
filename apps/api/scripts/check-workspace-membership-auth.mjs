import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

delete process.env.DATABASE_URL;
const databaseRequire = createRequire(
  new URL('../../../packages/database/package.json', import.meta.url),
);
const { PGlite } = databaseRequire('@electric-sql/pglite');
const { drizzle } = databaseRequire('drizzle-orm/pglite');
const { and, eq } = databaseRequire('drizzle-orm');
const schema = await import('../../../packages/database/dist/index.js');

const { WorkspaceMembershipGuard } = await import(
  '../dist/common/guards/workspace-membership.guard.js'
);
const { BoardAccessService } = await import(
  '../dist/common/board-access/board-access.service.js'
);
const { boardVisibleTo } = await import(
  '../dist/common/board-access/board-visibility.js'
);
const { WORKSPACE_ACCESS_KEY } = await import(
  '../dist/common/decorators/workspace-access.decorator.js'
);
const { WorkspacesService } = await import(
  '../dist/modules/workspaces/services/workspaces.service.js'
);
const { WorkspacesRepository } = await import(
  '../dist/modules/workspaces/repositories/workspaces.repository.js'
);
const { WorkspaceMembersRepository } = await import(
  '../dist/modules/workspaces/repositories/workspace-members.repository.js'
);
const { InvitationsRepository } = await import(
  '../dist/modules/workspaces/repositories/invitations.repository.js'
);
const { WorkspacePolicy } = await import(
  '../dist/modules/workspaces/policies/workspace.policy.js'
);

const database = new PGlite();
const db = drizzle(database);
const noopEvents = {
  publishWorkspaceCreated: () => {},
  publishWorkspaceUpdated: () => {},
  publishWorkspaceArchived: () => {},
  publishWorkspaceDeleted: () => {},
  publishWorkspaceTransferred: () => {},
  publishMemberAdded: () => {},
  publishMemberRoleChanged: () => {},
  publishMemberRemoved: () => {},
  publishInvitationCreated: () => {},
  publishInvitationAccepted: () => {},
};

const workspacesRepo = new WorkspacesRepository(db);
const membersRepo = new WorkspaceMembersRepository(db);
const invitationsRepo = new InvitationsRepository(db);
const boardAccess = new BoardAccessService(db);
const service = new WorkspacesService(
  db,
  workspacesRepo,
  membersRepo,
  invitationsRepo,
  new WorkspacePolicy(),
  noopEvents,
);

function makeGuard(minimumRole) {
  const reflector = {
    getAllAndOverride: (key) =>
      key === WORKSPACE_ACCESS_KEY ? { minimumRole } : undefined,
  };
  const moduleRef = { get: () => undefined };
  return new WorkspaceMembershipGuard(reflector, moduleRef, db);
}

function makeContext(workspaceId, userId) {
  const request = { params: { workspaceId }, user: { id: userId } };
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => undefined,
    getClass: () => undefined,
  };
}

const migrations = new URL(
  '../../../packages/database/src/migrations/',
  import.meta.url,
);

const failures = [];
async function check(name, fn) {
  try {
    await fn();
  } catch (err) {
    failures.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function expectWorkspaceError(fn, expectedCode) {
  try {
    await fn();
  } catch (err) {
    const body = typeof err?.getResponse === 'function' ? err.getResponse() : null;
    assert.equal(body?.code, expectedCode, `Expected ${expectedCode}, got ${JSON.stringify(body)} (${err?.message})`);
    return;
  }
  assert.fail(`Expected ${expectedCode} but call resolved`);
}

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
  const ownerA = randomUUID();
  const editorA = randomUUID();
  const viewerA = randomUUID();
  const suspendedA = randomUUID();
  const pendingA = randomUUID();
  const removedNonDeletedA = randomUUID();
  const softDeletedActiveA = randomUUID();
  const ownerB = randomUUID();

  await db.insert(schema.users).values([
    { id: ownerA, email: 'owner-a@example.test', displayName: 'Owner A', passwordHash: 'x', emailVerifiedAt: now },
    { id: editorA, email: 'editor-a@example.test', displayName: 'Editor A', passwordHash: 'x', emailVerifiedAt: now },
    { id: viewerA, email: 'viewer-a@example.test', displayName: 'Viewer A', passwordHash: 'x', emailVerifiedAt: now },
    { id: suspendedA, email: 'suspended-a@example.test', displayName: 'Suspended A', passwordHash: 'x', emailVerifiedAt: now },
    { id: pendingA, email: 'pending-a@example.test', displayName: 'Pending A', passwordHash: 'x', emailVerifiedAt: now },
    { id: removedNonDeletedA, email: 'removed-a@example.test', displayName: 'Removed A', passwordHash: 'x', emailVerifiedAt: now },
    { id: softDeletedActiveA, email: 'deleted-a@example.test', displayName: 'Deleted A', passwordHash: 'x', emailVerifiedAt: now },
    { id: ownerB, email: 'owner-b@example.test', displayName: 'Owner B', passwordHash: 'x', emailVerifiedAt: now },
  ]);

  const wsA = await service.create(ownerA, { name: 'Workspace A', slug: 'ws-a' });
  await service.create(ownerB, { name: 'Workspace B', slug: 'ws-b' });

  await db.insert(schema.workspaceMembers).values([
    { workspaceId: wsA.id, userId: editorA, role: 'EDITOR', status: 'ACTIVE', joinedAt: now, deletedAt: null },
    { workspaceId: wsA.id, userId: viewerA, role: 'VIEWER', status: 'ACTIVE', joinedAt: now, deletedAt: null },
    { workspaceId: wsA.id, userId: suspendedA, role: 'ADMIN', status: 'SUSPENDED', joinedAt: now, deletedAt: null },
    { workspaceId: wsA.id, userId: pendingA, role: 'ADMIN', status: 'PENDING', joinedAt: null, deletedAt: null },
    { workspaceId: wsA.id, userId: removedNonDeletedA, role: 'ADMIN', status: 'REMOVED', joinedAt: now, deletedAt: null },
    { workspaceId: wsA.id, userId: softDeletedActiveA, role: 'ADMIN', status: 'ACTIVE', joinedAt: now, deletedAt: now },
  ]);

  // 1. Active, non-deleted member with required role retains access
  await check('active editor passes guard(EDITOR)', async () => {
    const allowed = await makeGuard('EDITOR').canActivate(makeContext(wsA.id, editorA));
    assert.equal(allowed, true);
  });
  await check('active editor returned by findByWorkspaceAndUser', async () => {
    const row = await membersRepo.findByWorkspaceAndUser(wsA.id, editorA);
    assert.ok(row && row.userId === editorA && row.status === 'ACTIVE');
  });
  await check('active editor accesses WorkspacesService.getById and getMembers', async () => {
    const ws = await service.getById(wsA.id, editorA);
    assert.equal(ws.id, wsA.id);
    const list = await service.getMembers(wsA.id, editorA);
    assert.ok(list.length >= 2);
  });
  await check('active owner updates workspace', async () => {
    const updated = await service.update(wsA.id, ownerA, { name: 'Workspace A Renamed' });
    assert.equal(updated.name, 'Workspace A Renamed');
  });

  // 2. Insufficient role receives existing denial behavior
  await check('active viewer denied by guard(EDITOR)', async () => {
    await assert.rejects(
      () => makeGuard('EDITOR').canActivate(makeContext(wsA.id, viewerA)),
      { message: 'Workspace access denied.' },
    );
  });
  await check('active viewer denied by WorkspacesService.update(ADMIN)', async () => {
    await expectWorkspaceError(
      () => service.update(wsA.id, viewerA, { name: 'Nope' }),
      'WORKSPACE.INSUFFICIENT_ROLE',
    );
  });

  // 3. Inactive memberships (SUSPENDED, PENDING, REMOVED with deletedAt=null)
  for (const [label, userId] of [
    ['SUSPENDED', suspendedA],
    ['PENDING', pendingA],
    ['REMOVED(deletedAt=null)', removedNonDeletedA],
  ]) {
    await check(`${label} denied by guard(VIEWER)`, async () => {
      await assert.rejects(
        () => makeGuard('VIEWER').canActivate(makeContext(wsA.id, userId)),
        { message: 'Workspace access denied.' },
      );
    });
    await check(`${label} excluded from findByWorkspaceAndUser`, async () => {
      const row = await membersRepo.findByWorkspaceAndUser(wsA.id, userId);
      assert.equal(row, undefined);
    });
    await check(`${label} denied by WorkspacesService.getById`, async () => {
      await expectWorkspaceError(
        () => service.getById(wsA.id, userId),
        'WORKSPACE.NOT_A_MEMBER',
      );
    });
    await check(`${label} denied by WorkspacesService.getMembers`, async () => {
      await expectWorkspaceError(
        () => service.getMembers(wsA.id, userId),
        'WORKSPACE.NOT_A_MEMBER',
      );
    });
  }

  // 4. Soft-deleted membership (status=ACTIVE, deletedAt!=null)
  await check('soft-deleted ACTIVE denied by guard(VIEWER)', async () => {
    await assert.rejects(
      () => makeGuard('VIEWER').canActivate(makeContext(wsA.id, softDeletedActiveA)),
      { message: 'Workspace access denied.' },
    );
  });
  await check('soft-deleted ACTIVE excluded from findByWorkspaceAndUser', async () => {
    const row = await membersRepo.findByWorkspaceAndUser(wsA.id, softDeletedActiveA);
    assert.equal(row, undefined);
  });
  await check('soft-deleted ACTIVE denied by WorkspacesService.getById', async () => {
    await expectWorkspaceError(
      () => service.getById(wsA.id, softDeletedActiveA),
      'WORKSPACE.NOT_A_MEMBER',
    );
  });
  await check('soft-deleted ACTIVE denied by WorkspacesService.getMembers', async () => {
    await expectWorkspaceError(
      () => service.getMembers(wsA.id, softDeletedActiveA),
      'WORKSPACE.NOT_A_MEMBER',
    );
  });

  // 5. Membership in a different workspace (ownerB accessing wsA)
  await check('different-workspace owner denied by guard(VIEWER)', async () => {
    await assert.rejects(
      () => makeGuard('VIEWER').canActivate(makeContext(wsA.id, ownerB)),
      { message: 'Workspace access denied.' },
    );
  });
  await check('different-workspace owner excluded from findByWorkspaceAndUser', async () => {
    const row = await membersRepo.findByWorkspaceAndUser(wsA.id, ownerB);
    assert.equal(row, undefined);
  });
  await check('different-workspace owner denied by WorkspacesService.getById', async () => {
    await expectWorkspaceError(
      () => service.getById(wsA.id, ownerB),
      'WORKSPACE.NOT_A_MEMBER',
    );
  });

  // 6. Board access, visibility, and board-grant eligibility
  const [openBoard, restrictedBoard] = await db
    .insert(schema.boards)
    .values([
      {
        workspaceId: wsA.id,
        name: 'Open Board',
        position: 0,
        accessUserIds: null,
      },
      {
        workspaceId: wsA.id,
        name: 'Restricted Board',
        position: 1,
        accessUserIds: [editorA],
      },
    ])
    .returning();

  await check('eligible active members retain board access and visibility rules', async () => {
    await boardAccess.require(openBoard.id, editorA, wsA.id);
    await boardAccess.require(restrictedBoard.id, editorA, wsA.id);
    await boardAccess.require(openBoard.id, viewerA, wsA.id);
    await assert.rejects(
      () => boardAccess.require(restrictedBoard.id, viewerA, wsA.id),
      { message: 'Board access denied.' },
    );
    await boardAccess.require(restrictedBoard.id, ownerA, wsA.id, true);
    await assert.rejects(
      () => boardAccess.require(restrictedBoard.id, editorA, wsA.id, true),
      { message: 'Board access denied.' },
    );
    const visibleToEditor = await db
      .select({ id: schema.boards.id })
      .from(schema.boards)
      .where(
        and(
          eq(schema.boards.workspaceId, wsA.id),
          boardVisibleTo(editorA, schema.boards.id),
        ),
      );
    assert.equal(visibleToEditor.length, 2);

    await boardAccess.set(restrictedBoard.id, ownerA, wsA.id, [
      editorA,
      viewerA,
    ]);
    const [updated] = await db
      .select({ accessUserIds: schema.boards.accessUserIds })
      .from(schema.boards)
      .where(eq(schema.boards.id, restrictedBoard.id))
      .limit(1);
    assert.deepEqual(updated?.accessUserIds, [editorA, viewerA]);
    await boardAccess.require(restrictedBoard.id, viewerA, wsA.id);
  });

  await check('soft-deleted ACTIVE member denied board access and visibility', async () => {
    await assert.rejects(
      () => boardAccess.require(openBoard.id, softDeletedActiveA, wsA.id),
      { message: 'Board access denied.' },
    );
    await assert.rejects(
      () =>
        boardAccess.require(restrictedBoard.id, softDeletedActiveA, wsA.id, true),
      { message: 'Board access denied.' },
    );
    const visible = await db
      .select({ id: schema.boards.id })
      .from(schema.boards)
      .where(
        and(
          eq(schema.boards.workspaceId, wsA.id),
          boardVisibleTo(softDeletedActiveA, schema.boards.id),
        ),
      );
    assert.equal(visible.length, 0);
  });

  for (const [label, userId] of [
    ['SUSPENDED', suspendedA],
    ['PENDING', pendingA],
    ['REMOVED(deletedAt=null)', removedNonDeletedA],
    ['other-workspace owner', ownerB],
  ]) {
    await check(`${label} denied board access`, async () => {
      await assert.rejects(
        () => boardAccess.require(openBoard.id, userId, wsA.id),
        { message: 'Board access denied.' },
      );
    });
  }

  for (const [label, targetId] of [
    ['soft-deleted ACTIVE', softDeletedActiveA],
    ['SUSPENDED', suspendedA],
    ['other-workspace owner', ownerB],
  ]) {
    await check(`${label} ineligible for board grant and access list unchanged`, async () => {
      await assert.rejects(
        () =>
          boardAccess.set(restrictedBoard.id, ownerA, wsA.id, [
            editorA,
            targetId,
          ]),
        { message: 'Select active members of this workspace only.' },
      );
      const [after] = await db
        .select({ accessUserIds: schema.boards.accessUserIds })
        .from(schema.boards)
        .where(eq(schema.boards.id, restrictedBoard.id))
        .limit(1);
      assert.deepEqual(after?.accessUserIds, [editorA, viewerA]);
    });
  }

  await check('soft-deleted ACTIVE member cannot call boardAccess.set', async () => {
    await assert.rejects(
      () =>
        boardAccess.set(restrictedBoard.id, softDeletedActiveA, wsA.id, [
          editorA,
        ]),
      { message: 'Board access denied.' },
    );
    const [after] = await db
      .select({ accessUserIds: schema.boards.accessUserIds })
      .from(schema.boards)
      .where(eq(schema.boards.id, restrictedBoard.id))
      .limit(1);
    assert.deepEqual(after?.accessUserIds, [editorA, viewerA]);
  });

  // 7. Preserved administration flows on non-deleted inactive member (suspendedA)
  await check('admin can changeMemberRole on SUSPENDED non-deleted member', async () => {
    const updated = await service.changeMemberRole(wsA.id, ownerA, suspendedA, 'VIEWER');
    assert.equal(updated.role, 'VIEWER');
  });
  await check('SUSPENDED member cannot receive ownership transfer', async () => {
    await expectWorkspaceError(
      () => service.transferOwnership(wsA.id, ownerA, suspendedA),
      'WORKSPACE.NOT_A_MEMBER',
    );
  });
  await check('admin can removeMember on SUSPENDED non-deleted member, and second remove fails', async () => {
    await service.removeMember(wsA.id, ownerA, suspendedA);
    await expectWorkspaceError(
      () => service.removeMember(wsA.id, ownerA, suspendedA),
      'WORKSPACE.MEMBERSHIP_NOT_FOUND',
    );
  });

  if (failures.length > 0) {
    console.error(`Membership auth regression failed (${failures.length} checks):`);
    for (const f of failures) console.error(` - ${f}`);
    process.exitCode = 1;
  } else {
    console.log(
      'Workspace membership auth regression passed: active/role/inactive/soft-deleted/cross-workspace checks and preserved admin lookups verified.',
    );
  }
} finally {
  await database.close();
}
