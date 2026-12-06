import 'reflect-metadata';
import { WORKSPACE_ACCESS_KEY } from '../../../common/decorators/workspace-access.decorator';
import { AuditService } from '../services/audit.service';
import { AuditExportController } from './audit-export.controller';

describe('subscription-free audit export', () => {
  const audit = { exportWorkspace: jest.fn().mockResolvedValue([]) };
  const controller = new AuditExportController(
    audit as unknown as AuditService,
  );

  it('keeps workspace-admin authorization at the controller boundary', () => {
    expect(
      Reflect.getMetadata(WORKSPACE_ACCESS_KEY, AuditExportController),
    ).toEqual({ minimumRole: 'ADMIN', param: 'workspaceId' });
  });

  it.each(['csv', 'json'])(
    'exports %s without a subscription dependency',
    async (format) => {
      const result = await controller.exportAudit('workspace', format);
      expect(audit.exportWorkspace).toHaveBeenCalledWith('workspace');
      expect(result.fileName).toMatch(new RegExp(`\\.${format}$`));
      expect(result.contentType).toBe(
        format === 'csv' ? 'text/csv' : 'application/json',
      );
    },
  );
});
