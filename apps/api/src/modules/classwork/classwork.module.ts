import { Module } from '@nestjs/common';
import { WorkspaceMembersRepository } from '../workspaces/repositories/workspace-members.repository';
import { WorkspacesRepository } from '../workspaces/repositories/workspaces.repository';
import { ClassworkController } from './classwork.controller';
import { ClassworkService } from './classwork.service';

@Module({
  controllers: [ClassworkController],
  providers: [
    ClassworkService,
    WorkspaceMembersRepository,
    WorkspacesRepository,
  ],
})
export class ClassworkModule {}
