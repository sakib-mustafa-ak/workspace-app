import { Inject, Injectable } from '@nestjs/common';
import { BoardsRepository } from '../../boards/repositories/boards.repository';
import { TasksRepository } from '../../tasks/repositories/tasks.repository';
import {
  MAX_SEARCH_OFFSET,
  SEARCH_RESOURCE_TYPES,
  type SearchResourceType,
} from '../dto/search-query.dto';
import { SearchWorkspacesRepository } from '../repositories/search-workspaces.repository';

export interface SearchWorkspaceItem {
  id: string;
  title: string;
  slug: string;
  type: 'workspace';
}

export interface SearchBoardItem {
  id: string;
  title: string;
  workspaceId: string;
  workspaceName: string;
  status: string;
  type: 'board';
}

export interface SearchTaskItem {
  id: string;
  title: string;
  boardId: string;
  boardName: string;
  workspaceId: string;
  workspaceName: string;
  status: string;
  type: 'task';
}

export interface SearchGlobalOptions {
  limit?: number;
  offset?: number;
  types?: readonly SearchResourceType[];
}

export interface SearchGlobalResponse {
  query: string;
  workspaces: SearchWorkspaceItem[];
  boards: SearchBoardItem[];
  tasks: SearchTaskItem[];
  counts: {
    workspaces: number;
    boards: number;
    tasks: number;
    total: number;
  };
  hasMore: boolean;
  limit: number;
  offset: number;
  maxOffset: number;
}

@Injectable()
export class SearchService {
  constructor(
    @Inject(SearchWorkspacesRepository)
    private readonly workspacesRepo: SearchWorkspacesRepository,
    @Inject(BoardsRepository) private readonly boardsRepo: BoardsRepository,
    @Inject(TasksRepository) private readonly tasksRepo: TasksRepository,
  ) {}

  async searchGlobal(
    userId: string,
    query: string,
    options: SearchGlobalOptions = {},
  ): Promise<SearchGlobalResponse> {
    const cleanQuery = query?.trim() ?? '';
    const limit = Math.min(50, Math.max(1, options.limit ?? 10));
    const offset = Math.min(
      MAX_SEARCH_OFFSET,
      Math.max(0, options.offset ?? 0),
    );
    const activeTypes = new Set<SearchResourceType>(
      options.types && options.types.length > 0
        ? options.types
        : SEARCH_RESOURCE_TYPES,
    );

    const includeWorkspaces = activeTypes.has('workspaces');
    const includeBoards = activeTypes.has('boards');
    // Empty query returns quick-jump accessible workspaces & boards only.
    const includeTasks = activeTypes.has('tasks') && cleanQuery.length > 0;

    const [workspacesResult, boardsResult, tasksResult] = await Promise.all([
      includeWorkspaces
        ? this.workspacesRepo.searchAccessible({
            userId,
            query: cleanQuery,
            limit,
            offset,
          })
        : Promise.resolve({ items: [], total: 0 }),
      includeBoards
        ? this.boardsRepo.searchAccessible({
            userId,
            query: cleanQuery,
            limit,
            offset,
          })
        : Promise.resolve({ items: [], total: 0 }),
      includeTasks
        ? this.tasksRepo.searchAccessible({
            userId,
            query: cleanQuery,
            limit,
            offset,
          })
        : Promise.resolve({ items: [], total: 0 }),
    ]);

    const workspaces: SearchWorkspaceItem[] = workspacesResult.items.map(
      (w) => ({
        id: w.id,
        title: w.name,
        slug: w.slug,
        type: 'workspace',
      }),
    );

    const boards: SearchBoardItem[] = boardsResult.items.map((b) => ({
      id: b.id,
      title: b.name,
      workspaceId: b.workspaceId,
      workspaceName: b.workspaceName,
      status: b.status,
      type: 'board',
    }));

    const tasks: SearchTaskItem[] = tasksResult.items.map((t) => ({
      id: t.id,
      title: t.title,
      boardId: t.boardId,
      boardName: t.boardName,
      workspaceId: t.workspaceId,
      workspaceName: t.workspaceName,
      status: t.status,
      type: 'task',
    }));

    const counts = {
      workspaces: workspacesResult.total,
      boards: boardsResult.total,
      tasks: tasksResult.total,
      total: workspacesResult.total + boardsResult.total + tasksResult.total,
    };

    const canAdvanceOffset = offset + limit <= MAX_SEARCH_OFFSET;
    const hasMore =
      canAdvanceOffset &&
      ((includeWorkspaces && offset + workspaces.length < counts.workspaces) ||
        (includeBoards && offset + boards.length < counts.boards) ||
        (includeTasks && offset + tasks.length < counts.tasks));

    return {
      query: cleanQuery,
      workspaces,
      boards,
      tasks,
      counts,
      hasMore,
      limit,
      offset,
      maxOffset: MAX_SEARCH_OFFSET,
    };
  }
}
