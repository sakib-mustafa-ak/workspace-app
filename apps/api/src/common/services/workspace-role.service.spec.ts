import type { Db } from '@repo/database';
import { WorkspaceRoleService } from './workspace-role.service';

describe('WorkspaceRoleService', () => {
  function setup(role?: string) {
    const executor = {
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue(role ? [{ role }] : []),
          }),
        }),
      }),
    };
    const db = { select: jest.fn() };
    return {
      service: new WorkspaceRoleService(db as unknown as Db),
      db,
      executor,
    };
  }

  it.each(['EDITOR', 'ADMIN', 'OWNER'])(
    'allows an active %s through the transaction executor',
    async (role) => {
      const { service, db, executor } = setup(role);
      await expect(
        service.requireWorkspaceRole('ws', 'user', 'EDITOR', executor as never),
      ).resolves.toBeUndefined();
      expect(executor.select).toHaveBeenCalled();
      expect(db.select).not.toHaveBeenCalled();
    },
  );

  it.each(['VIEWER', undefined])(
    'rejects insufficient or missing active membership (%s)',
    async (role) => {
      const { service, executor } = setup(role);
      await expect(
        service.requireWorkspaceRole('ws', 'user', 'EDITOR', executor as never),
      ).rejects.toThrow('Insufficient workspace role');
    },
  );
});
