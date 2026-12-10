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
const schema = await import('../../../packages/database/dist/index.js');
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
const published = [];
const events = {
  publishWorkspaceCreated: (p) => published.push({ type: 'workspace.created', p }),
  publishWorkspaceUpdated: (p) => published.push({ type: 'workspace.updated', p }),
  publishWorkspaceArchived: (p) => published.push({ type: 'workspace.archived', p }),
  publishWorkspaceDeleted: (p) => published.push({ type: 'workspace.deleted', p }),
  publishMemberAdded: (p) => published.push({ type: 'member.added', p }),
  publishMemberRoleChanged: (p) => published.push({ type: 'member.role_changed', p }),
  publishMemberRemoved: (p) => published.push({ type: 'member.removed', p }),
  publishInvitationCreated: (p) => published.push({ type: 'invitation.created', p }),
  publishInvitationAccepted: (p) => published.push({ type: 'invitation.accepted', p }),
};

const service = new WorkspacesService(
  db,
  new WorkspacesRepository(db),
  new WorkspaceMembersRepository(db),
  new InvitationsRepository(db),
  new WorkspacePolicy(),
  events,
);

const migrations = new URL(
  '../../../packages/database/src/migrations/',
  import.meta.url,
);

try {
  const journal = JSON.parse(
    await readFile(new URL('meta/_journal.json', migrations), 'utf8'),
  );
  for (const entry of journal.entries) {
    await database.exec(
      await readFile(new URL(`${entry.tag}.sql`, migrations), 'utf8'),
    );
  }

  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const invitee = randomUUID();
  const unverified = randomUUID();
  const wrongUser = randomUUID();

  await db.insert(schema.users).values([
    {
      id: ownerA,
      email: 'owner-a@example.test',
      displayName: 'Owner A',
      passwordHash: 'test-only',
      emailVerifiedAt: new Date(),
    },
    {
      id: ownerB,
      email: 'owner-b@example.test',
      displayName: 'Owner B',
      passwordHash: 'test-only',
      emailVerifiedAt: new Date(),
    },
    {
      id: invitee,
      email: 'invitee@example.test',
      displayName: 'Invitee',
      passwordHash: 'test-only',
      emailVerifiedAt: new Date(),
    },
    {
      id: unverified,
      email: 'unverified@example.test',
      displayName: 'Unverified',
      passwordHash: 'test-only',
      emailVerifiedAt: null,
    },
    {
      id: wrongUser,
      email: 'wrong@example.test',
      displayName: 'Wrong User',
      passwordHash: 'test-only',
      emailVerifiedAt: new Date(),
    },
  ]);

  const wsA = await service.create(ownerA, { name: 'Workspace A', slug: 'ws-a' });
  const wsB = await service.create(ownerB, { name: 'Workspace B', slug: 'ws-b' });

  // 1. Cross-workspace revocation must fail and leave Workspace B's invitation intact
  const invB = await service.createInvitation(wsB.id, ownerB, {
    email: 'invitee@example.test',
    role: 'EDITOR',
  });
  const [invBRow] = await db
    .select()
    .from(schema.invitations)
    .where(schema.eq(schema.invitations.selector, invB.selector));

  await assert.rejects(
    service.revokeInvitation(wsA.id, invBRow.id, ownerA),
    (err) => err.getStatus?.() === 404,
  );
  const [stillPendingB] = await db
    .select()
    .from(schema.invitations)
    .where(schema.eq(schema.invitations.id, invBRow.id));
  assert.equal(stillPendingB.status, 'PENDING');

  // Revoking own workspace invitation succeeds, and accepting it fails with 410
  await service.revokeInvitation(wsB.id, invBRow.id, ownerB);
  await assert.rejects(
    service.acceptInvitation(invB.selector, invB.verifier, invitee),
    (err) => err.getStatus?.() === 410,
  );

  // 2. Unverified and wrong-recipient rejections
  const invUnverified = await service.createInvitation(wsA.id, ownerA, {
    email: 'unverified@example.test',
    role: 'VIEWER',
  });
  const eventsBeforeDenial = published.length;
  await assert.rejects(
    service.acceptInvitation(invUnverified.selector, invUnverified.verifier, unverified),
    (err) => err.getStatus?.() === 403,
  );
  await assert.rejects(
    service.acceptInvitation(invUnverified.selector, invUnverified.verifier, wrongUser),
    (err) => err.getStatus?.() === 403,
  );
  assert.equal(published.length, eventsBeforeDenial);

  // 3. Expired invitation fails with 410
  const invExpired = await service.createInvitation(wsA.id, ownerA, {
    email: 'wrong@example.test',
    role: 'VIEWER',
  });
  await db
    .update(schema.invitations)
    .set({ expiresAt: new Date(Date.now() - 60_000) })
    .where(schema.eq(schema.invitations.selector, invExpired.selector));
  await assert.rejects(
    service.acceptInvitation(invExpired.selector, invExpired.verifier, wrongUser),
    (err) => err.getStatus?.() === 410,
  );

  // 4. Normalized email match + concurrent acceptance
  const invConcurrent = await service.createInvitation(wsA.id, ownerA, {
    email: '  Invitee@Example.TEST ',
    role: 'EDITOR',
  });
  const eventsBeforeConcurrent = published.length;
  const results = await Promise.allSettled([
    service.acceptInvitation(invConcurrent.selector, invConcurrent.verifier, invitee),
    service.acceptInvitation(invConcurrent.selector, invConcurrent.verifier, invitee),
  ]);
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.getStatus?.(), 409);

  const memberships = await db
    .select()
    .from(schema.workspaceMembers)
    .where(
      schema.and(
        schema.eq(schema.workspaceMembers.workspaceId, wsA.id),
        schema.eq(schema.workspaceMembers.userId, invitee),
      ),
    );
  assert.equal(memberships.length, 1);
  const newEvents = published.slice(eventsBeforeConcurrent);
  assert.deepEqual(
    newEvents.map((e) => e.type),
    ['invitation.accepted', 'member.added'],
  );

  // 5. Rollback test: force membership insert failure inside tx and verify invitation stays PENDING with zero events
  const invRollback = await service.createInvitation(wsB.id, ownerB, {
    email: 'invitee@example.test',
    role: 'EDITOR',
  });
  await database.exec(`
    CREATE OR REPLACE FUNCTION fail_member_insert() RETURNS trigger AS $$
    BEGIN
      IF NEW.workspace_id = '${wsB.id}' THEN
        RAISE EXCEPTION 'forced membership rollback';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER trg_fail_member_insert
    BEFORE INSERT ON workspace_members
    FOR EACH ROW EXECUTE FUNCTION fail_member_insert();
  `);
  const eventsBeforeRollback = published.length;
  await assert.rejects(
    service.acceptInvitation(invRollback.selector, invRollback.verifier, invitee),
    (err) => err?.cause?.message === 'forced membership rollback',
  );
  assert.equal(published.length, eventsBeforeRollback);
  const [rolledBackInv] = await db
    .select()
    .from(schema.invitations)
    .where(schema.eq(schema.invitations.selector, invRollback.selector));
  assert.equal(rolledBackInv.status, 'PENDING');
  assert.equal(rolledBackInv.acceptedById, null);

  console.log(
    'Invitations integration passed: workspace-scoped revocation, verified+normalized email check, expiry/revocation/reuse, concurrency, and transactional rollback with post-commit events.',
  );
} finally {
  await database.close();
}
