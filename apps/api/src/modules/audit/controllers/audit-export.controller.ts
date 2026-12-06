import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { WorkspaceAccess } from '../../../common/decorators/workspace-access.decorator';
import { AuditService } from '../services/audit.service';
import {
  buildExportPayload,
  type ExportFormat,
  type ExportPayload,
} from '../utils/export-serializer';

@ApiTags('Audit')
@ApiBearerAuth()
@WorkspaceAccess('ADMIN', { param: 'workspaceId' })
@Controller({ path: 'workspaces/:workspaceId/audit', version: '1' })
export class AuditExportController {
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  @Get('export')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Export the full workspace audit log',
  })
  public async exportAudit(
    @Param('workspaceId') workspaceId: string,
    @Query('format') format: string = 'json',
  ): Promise<ExportPayload> {
    const effectiveFormat: ExportFormat = format === 'csv' ? 'csv' : 'json';
    const rows = await this.audit.exportWorkspace(workspaceId);
    return buildExportPayload(rows, effectiveFormat);
  }
}
