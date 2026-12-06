import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

// This test uses a disposable, in-memory database. Never load deployment env files.
delete process.env.DATABASE_URL;
const databaseRequire = createRequire(new URL('../../packages/database/package.json', import.meta.url));
const { PGlite } = databaseRequire('@electric-sql/pglite');
const { drizzle } = databaseRequire('drizzle-orm/pglite');
const load = async (path: string, name: string) => (await import(`../../apps/api/dist/${path}.js`))[name];
const WorkspacesService = await load('modules/workspaces/services/workspaces.service', 'WorkspacesService');
const WorkspacesRepository = await load('modules/workspaces/repositories/workspaces.repository', 'WorkspacesRepository');
const WorkspaceMembersRepository = await load('modules/workspaces/repositories/workspace-members.repository', 'WorkspaceMembersRepository');
const InvitationsRepository = await load('modules/workspaces/repositories/invitations.repository', 'InvitationsRepository');
const WorkspacePolicy = await load('modules/workspaces/policies/workspace.policy', 'WorkspacePolicy');
const BoardsService = await load('modules/boards/services/boards.service', 'BoardsService');
const BoardsRepository = await load('modules/boards/repositories/boards.repository', 'BoardsRepository');
const BoardColumnsRepository = await load('modules/boards/repositories/board-columns.repository', 'BoardColumnsRepository');
const BoardPolicy = await load('modules/boards/policies/board.policy', 'BoardPolicy');
const TasksRepository = await load('modules/tasks/repositories/tasks.repository', 'TasksRepository');
const WorkspaceRoleService = await load('common/services/workspace-role.service', 'WorkspaceRoleService');
const database = new PGlite();
const db = drizzle(database);
const events = new Proxy({}, { get: () => () => {} });
const workspaces = new WorkspacesService(db, new WorkspacesRepository(db), new WorkspaceMembersRepository(db), new InvitationsRepository(db), new WorkspacePolicy(), events);
const boards = new BoardsService(db, new BoardsRepository(db), new BoardColumnsRepository(db), new BoardPolicy(), events, new TasksRepository(db));
const roles = new WorkspaceRoleService(db);
const migrations = new URL('../../packages/database/src/migrations/', import.meta.url);

try {
  const journal = JSON.parse(await readFile(new URL('meta/_journal.json', migrations), 'utf8'));
  for (const entry of journal.entries) await database.exec(await readFile(new URL(`${entry.tag}.sql`, migrations), 'utf8'));
  const people = Array.from({ length: 6 }, (_, i) => ({ id: randomUUID(), email: `member${i}@example.test` }));
  for (const person of people) await database.query('INSERT INTO users (id, email, display_name, password_hash, email_verified_at) VALUES ($1, $2, $3, $4, now())', [person.id, person.email, 'Test member', 'test-only']);
  const owner = people[0].id;
  const nextOwner = people[1].id;
  const first = await workspaces.create(owner, { name: 'First workspace', slug: 'first-workspace' });
  await workspaces.create(owner, { name: 'Second workspace', slug: 'second-workspace' });
  await workspaces.create(nextOwner, { name: 'Existing ownership', slug: 'existing-ownership' });
  assert.equal((await database.query('SELECT count(*)::int AS count FROM workspace_subscriptions')).rows[0].count, 0, 'No new subscription records');
  assert.equal((await database.query('SELECT count(*)::int AS count FROM workspaces WHERE owner_id=$1', [owner])).rows[0].count, 2);

  for (const person of people.slice(1)) {
    const token = await workspaces.createInvitation(first.id, owner, { email: person.email, role: 'EDITOR' });
    await workspaces.acceptInvitation(token.selector, token.verifier, person.id);
  }
  assert.equal((await database.query('SELECT count(*)::int AS count FROM workspace_members WHERE workspace_id=$1', [first.id])).rows[0].count, 6);
  const created = [];
  for (let i = 0; i < 4; i++) created.push(await boards.create(first.id, owner, { name: `Board ${i}` }));
  await boards.createFromTemplate(first.id, owner, { name: 'Template beyond old quota', template: 'SPRINT' });
  await boards.archive(created[0].id, owner);
  await boards.unarchive(created[0].id, owner);
  assert.equal((await database.query('SELECT count(*)::int AS count FROM boards WHERE workspace_id=$1', [first.id])).rows[0].count, 5);
  await workspaces.transferOwnership(first.id, owner, nextOwner);
  assert.equal((await database.query('SELECT owner_id FROM workspaces WHERE id=$1', [first.id])).rows[0].owner_id, nextOwner);

  await database.query("UPDATE workspace_members SET role='VIEWER' WHERE workspace_id=$1 AND user_id=$2", [first.id, people[2].id]);
  await assert.rejects(boards.create(first.id, people[2].id, { name: 'Denied' }), /EDITOR role/);
  await assert.rejects(roles.requireWorkspaceRole(first.id, people[2].id, 'EDITOR'), /Insufficient workspace role/);
  await database.query("UPDATE workspace_members SET status='REMOVED' WHERE workspace_id=$1 AND user_id=$2", [first.id, people[3].id]);
  await assert.rejects(roles.requireWorkspaceRole(first.id, people[3].id, 'EDITOR'), /Insufficient workspace role/);
  await assert.rejects(roles.requireWorkspaceRole(first.id, randomUUID(), 'EDITOR'), /Insufficient workspace role/);
  console.log('Subscription-free integration passed: second workspace, six members, five boards, template, archive/restore, ownership transfer, zero subscription rows, viewer/removed/outsider denial.');
} finally {
  await database.close();
}
