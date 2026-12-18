import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { BoardsRepository } from '../../boards/repositories/boards.repository';
import { TasksRepository } from '../../tasks/repositories/tasks.repository';
import { MAX_SEARCH_OFFSET, SearchQueryDto } from '../dto/search-query.dto';
import { SearchWorkspacesRepository } from '../repositories/search-workspaces.repository';
import { SearchService } from './search.service';

describe('SearchService', () => {
  let service: SearchService;
  let workspacesRepo: jest.Mocked<SearchWorkspacesRepository>;
  let boardsRepo: jest.Mocked<BoardsRepository>;
  let tasksRepo: jest.Mocked<TasksRepository>;

  beforeEach(async () => {
    workspacesRepo = {
      searchAccessible: jest.fn(),
    } as unknown as jest.Mocked<SearchWorkspacesRepository>;
    boardsRepo = {
      searchAccessible: jest.fn(),
    } as unknown as jest.Mocked<BoardsRepository>;
    tasksRepo = {
      searchAccessible: jest.fn(),
    } as unknown as jest.Mocked<TasksRepository>;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SearchService,
        { provide: SearchWorkspacesRepository, useValue: workspacesRepo },
        { provide: BoardsRepository, useValue: boardsRepo },
        { provide: TasksRepository, useValue: tasksRepo },
      ],
    }).compile();

    service = module.get<SearchService>(SearchService);
  });

  it('returns quick-jump workspaces and boards for an empty query without searching tasks', async () => {
    workspacesRepo.searchAccessible.mockResolvedValue({
      items: [{ id: 'ws-1', name: 'Core Platform', slug: 'core-platform' }],
      total: 1,
    });
    boardsRepo.searchAccessible.mockResolvedValue({
      items: [
        {
          id: 'b-1',
          name: 'Roadmap',
          workspaceId: 'ws-1',
          workspaceName: 'Core Platform',
          status: 'ACTIVE',
        },
      ],
      total: 1,
    });

    const res = await service.searchGlobal('user-1', '   ');
    expect(res).toEqual({
      query: '',
      workspaces: [
        {
          id: 'ws-1',
          title: 'Core Platform',
          slug: 'core-platform',
          type: 'workspace',
        },
      ],
      boards: [
        {
          id: 'b-1',
          title: 'Roadmap',
          workspaceId: 'ws-1',
          workspaceName: 'Core Platform',
          status: 'ACTIVE',
          type: 'board',
        },
      ],
      tasks: [],
      counts: { workspaces: 1, boards: 1, tasks: 0, total: 2 },
      hasMore: false,
      limit: 10,
      offset: 0,
      maxOffset: MAX_SEARCH_OFFSET,
    });
    expect(tasksRepo.searchAccessible).not.toHaveBeenCalled();
  });

  it('returns mapped workspaces, boards, and tasks with safe context and counts', async () => {
    workspacesRepo.searchAccessible.mockResolvedValue({
      items: [{ id: 'ws-1', name: 'Frontend Team', slug: 'frontend-team' }],
      total: 1,
    });
    boardsRepo.searchAccessible.mockResolvedValue({
      items: [
        {
          id: 'b-1',
          name: 'Frontend Architecture',
          workspaceId: 'ws-1',
          workspaceName: 'Frontend Team',
          status: 'ACTIVE',
        },
      ],
      total: 3,
    });
    tasksRepo.searchAccessible.mockResolvedValue({
      items: [
        {
          id: 't-1',
          title: 'Fix login redirect',
          boardId: 'b-1',
          boardName: 'Frontend Architecture',
          workspaceId: 'ws-1',
          workspaceName: 'Frontend Team',
          status: 'IN_PROGRESS',
        },
      ],
      total: 1,
    });

    const res = await service.searchGlobal('user-1', 'login', {
      limit: 5,
      offset: 0,
    });
    expect(res.query).toBe('login');
    expect(res.workspaces).toEqual([
      {
        id: 'ws-1',
        title: 'Frontend Team',
        slug: 'frontend-team',
        type: 'workspace',
      },
    ]);
    expect(res.boards).toEqual([
      {
        id: 'b-1',
        title: 'Frontend Architecture',
        workspaceId: 'ws-1',
        workspaceName: 'Frontend Team',
        status: 'ACTIVE',
        type: 'board',
      },
    ]);
    expect(res.tasks).toEqual([
      {
        id: 't-1',
        title: 'Fix login redirect',
        boardId: 'b-1',
        boardName: 'Frontend Architecture',
        workspaceId: 'ws-1',
        workspaceName: 'Frontend Team',
        status: 'IN_PROGRESS',
        type: 'task',
      },
    ]);
    expect(res.counts).toEqual({
      workspaces: 1,
      boards: 3,
      tasks: 1,
      total: 5,
    });
    expect(res.hasMore).toBe(true);
    expect(res.limit).toBe(5);
    expect(res.offset).toBe(0);
    expect(workspacesRepo.searchAccessible).toHaveBeenCalledWith({
      userId: 'user-1',
      query: 'login',
      limit: 5,
      offset: 0,
    });
    expect(boardsRepo.searchAccessible).toHaveBeenCalledWith({
      userId: 'user-1',
      query: 'login',
      limit: 5,
      offset: 0,
    });
    expect(tasksRepo.searchAccessible).toHaveBeenCalledWith({
      userId: 'user-1',
      query: 'login',
      limit: 5,
      offset: 0,
    });
  });

  it('filters queried repositories by types and computes hasMore accurately', async () => {
    tasksRepo.searchAccessible.mockResolvedValue({
      items: [
        {
          id: 't-2',
          title: 'Deploy API',
          boardId: 'b-1',
          boardName: 'Release',
          workspaceId: 'ws-1',
          workspaceName: 'Ops',
          status: 'TODO',
        },
      ],
      total: 2,
    });

    const res = await service.searchGlobal('user-1', 'deploy', {
      limit: 1,
      offset: 1,
      types: ['tasks'],
    });

    expect(workspacesRepo.searchAccessible).not.toHaveBeenCalled();
    expect(boardsRepo.searchAccessible).not.toHaveBeenCalled();
    expect(res.counts).toEqual({
      workspaces: 0,
      boards: 0,
      tasks: 2,
      total: 2,
    });
    expect(res.hasMore).toBe(false);
  });

  it('returns empty arrays and zero counts when the user has no accessible resources', async () => {
    workspacesRepo.searchAccessible.mockResolvedValue({ items: [], total: 0 });
    boardsRepo.searchAccessible.mockResolvedValue({ items: [], total: 0 });
    tasksRepo.searchAccessible.mockResolvedValue({ items: [], total: 0 });

    const res = await service.searchGlobal('user-1', 'anything');
    expect(res.workspaces).toHaveLength(0);
    expect(res.boards).toHaveLength(0);
    expect(res.tasks).toHaveLength(0);
    expect(res.counts).toEqual({
      workspaces: 0,
      boards: 0,
      tasks: 0,
      total: 0,
    });
    expect(res.hasMore).toBe(false);
  });

  it('clamps excessive offset to MAX_SEARCH_OFFSET and rejects invalid offsets in DTO', async () => {
    workspacesRepo.searchAccessible.mockResolvedValue({ items: [], total: 0 });
    boardsRepo.searchAccessible.mockResolvedValue({ items: [], total: 0 });
    tasksRepo.searchAccessible.mockResolvedValue({ items: [], total: 0 });

    const res = await service.searchGlobal('user-1', 'alpha', {
      offset: 99999,
      limit: 10,
    });
    expect(res.offset).toBe(MAX_SEARCH_OFFSET);
    expect(workspacesRepo.searchAccessible).toHaveBeenCalledWith(
      expect.objectContaining({ offset: MAX_SEARCH_OFFSET }),
    );

    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    });
    const metadata = { type: 'query' as const, metatype: SearchQueryDto };
    await expect(
      pipe.transform({ offset: String(MAX_SEARCH_OFFSET + 1) }, metadata),
    ).rejects.toThrow(BadRequestException);
    await expect(pipe.transform({ offset: '10abc' }, metadata)).rejects.toThrow(
      BadRequestException,
    );

    const atCap = await service.searchGlobal('user-1', 'alpha', {
      offset: MAX_SEARCH_OFFSET,
      limit: 10,
    });
    expect(atCap.maxOffset).toBe(MAX_SEARCH_OFFSET);
    expect(atCap.hasMore).toBe(false);
  });
});
