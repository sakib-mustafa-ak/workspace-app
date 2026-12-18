import { Module } from '@nestjs/common';
import { BoardsRepository } from '../boards/repositories/boards.repository';
import { TasksRepository } from '../tasks/repositories/tasks.repository';
import { SearchController } from './controllers/search.controller';
import { SearchWorkspacesRepository } from './repositories/search-workspaces.repository';
import { SearchService } from './services/search.service';

@Module({
  controllers: [SearchController],
  providers: [
    SearchService,
    SearchWorkspacesRepository,
    BoardsRepository,
    TasksRepository,
  ],
  exports: [SearchService],
})
export class SearchModule {}
