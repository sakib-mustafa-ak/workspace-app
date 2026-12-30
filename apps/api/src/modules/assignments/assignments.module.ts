import { Module } from '@nestjs/common';
import { PluginProviderService } from '../plugins/plugin-provider.service';
import { WorkspaceMembersRepository } from '../workspaces/repositories/workspace-members.repository';
import { WorkspacesRepository } from '../workspaces/repositories/workspaces.repository';
import { AssignmentsController } from './assignments.controller';
import { AssignmentsService } from './assignments.service';
import { ASSIGNMENT_DRIVE_CLIENT, GoogleDriveClient } from './drive-client';

@Module({
  controllers: [AssignmentsController],
  providers: [
    PluginProviderService,
    WorkspaceMembersRepository,
    WorkspacesRepository,
    GoogleDriveClient,
    { provide: ASSIGNMENT_DRIVE_CLIENT, useExisting: GoogleDriveClient },
    AssignmentsService,
  ],
  exports: [AssignmentsService],
})
export class AssignmentsModule {}
