jest.mock('@repo/database', () => {
  const actual = jest.requireActual<Record<string, unknown>>('@repo/database');
  return {
    ...actual,
    users: { id: 'users.id' },
    workspaceMembers: {
      workspaceId: 'workspaceMembers.workspaceId',
      userId: 'workspaceMembers.userId',
      role: 'workspaceMembers.role',
      status: 'workspaceMembers.status',
      deletedAt: 'workspaceMembers.deletedAt',
    },
    tasks: {
      id: 'tasks.id',
      boardId: 'tasks.boardId',
      workspaceId: 'tasks.workspaceId',
      deletedAt: 'tasks.deletedAt',
    },
    boards: {
      id: 'boards.id',
      workspaceId: 'boards.workspaceId',
      accessUserIds: 'boards.accessUserIds',
      deletedAt: 'boards.deletedAt',
    },
    accountPlugins: {
      id: 'accountPlugins.id',
      userId: 'accountPlugins.userId',
      key: 'accountPlugins.key',
      enabled: 'accountPlugins.enabled',
      settings: 'accountPlugins.settings',
    },
    focusSessions: {
      id: 'focusSessions.id',
      userId: 'focusSessions.userId',
      status: 'focusSessions.status',
    },
    taskTimeEntries: {
      id: 'taskTimeEntries.id',
      userId: 'taskTimeEntries.userId',
      startedAt: 'taskTimeEntries.startedAt',
      endedAt: 'taskTimeEntries.endedAt',
    },
    auditEvents: { id: 'auditEvents.id' },
  };
});

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { BoardAccessService } from '../../common/board-access/board-access.service';
import {
  DEFAULT_BREAK_MINUTES,
  DEFAULT_WORK_MINUTES,
  FocusTimerService,
} from './focus-timer.service';

type SelectPlan = { result: unknown[] };
type InsertCall = { table: unknown; values: unknown };
type UpdateCall = { table: unknown; values: unknown };

interface SelectChain {
  from: jest.Mock<SelectChain, []>;
  where: jest.Mock<SelectChain, []>;
  limit: jest.Mock<Promise<unknown[]>, []>;
  for: jest.Mock<Promise<unknown[]>, []>;
}

function createMockDb(options: {
  selects: unknown[][];
  insertReturns?: unknown[][];
  updateReturns?: unknown[][];
}) {
  const selectQueue = options.selects.map((result): SelectPlan => ({ result }));
  const insertQueue = [...(options.insertReturns ?? [])];
  const updateQueue = [...(options.updateReturns ?? [])];
  const inserts: InsertCall[] = [];
  const updates: UpdateCall[] = [];

  const makeSelectChain = (): SelectChain => {
    const plan = selectQueue.shift() ?? { result: [] };
    const chain: SelectChain = {
      from: jest.fn<SelectChain, []>(() => chain),
      where: jest.fn<SelectChain, []>(() => chain),
      limit: jest.fn<Promise<unknown[]>, []>(() =>
        Promise.resolve(plan.result),
      ),
      for: jest.fn<Promise<unknown[]>, []>(() => Promise.resolve(plan.result)),
    };
    return chain;
  };

  const tx = {
    select: jest.fn<SelectChain, []>(() => makeSelectChain()),
    insert: jest.fn((table: unknown) => ({
      values: jest.fn((values: unknown) => {
        inserts.push({ table, values });
        const result = insertQueue.shift() ?? [];
        return {
          onConflictDoNothing: jest.fn(() => Promise.resolve(undefined)),
          returning: jest.fn(() => Promise.resolve(result)),
        };
      }),
    })),
    update: jest.fn((table: unknown) => ({
      set: jest.fn((values: unknown) => {
        updates.push({ table, values });
        const result = updateQueue.shift() ?? [];
        return {
          where: jest.fn(() => {
            const thenable = Promise.resolve(result) as Promise<unknown[]> & {
              returning: () => Promise<unknown[]>;
            };
            thenable.returning = jest.fn(() => Promise.resolve(result));
            return thenable;
          }),
        };
      }),
    })),
  };

  const db = {
    select: jest.fn<SelectChain, []>(() => makeSelectChain()),
    transaction: jest.fn((fn: (executor: typeof tx) => Promise<unknown>) =>
      fn(tx),
    ),
  };

  return { db, tx, inserts, updates };
}

describe('FocusTimerService', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const workspaceId = '22222222-2222-4222-8222-222222222222';
  const boardId = '33333333-3333-4333-8333-333333333333';
  const taskId = '44444444-4444-4444-8444-444444444444';
  const sessionId = '55555555-5555-4555-8555-555555555555';

  let access: { require: jest.Mock };

  beforeEach(() => {
    access = {
      require: jest.fn().mockResolvedValue({
        board: { id: boardId, workspaceId },
        role: 'EDITOR',
      }),
    };
  });

  it('rejects out-of-range focus preferences', async () => {
    const { db } = createMockDb({ selects: [] });
    const service = new FocusTimerService(
      db as never,
      access as unknown as BoardAccessService,
    );

    await expect(
      service.updatePreferences(userId, { workMinutes: 4, breakMinutes: 5 }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.updatePreferences(userId, { workMinutes: 25, breakMinutes: 61 }),
    ).rejects.toThrow(BadRequestException);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('saves valid preferences into accountPlugins.settings', async () => {
    const { db, updates } = createMockDb({
      selects: [
        [{ id: userId }],
        [
          {
            id: 'plugin-1',
            userId,
            key: 'focus-timer',
            settings: { theme: 'dark' },
          },
        ],
      ],
    });
    const service = new FocusTimerService(
      db as never,
      access as unknown as BoardAccessService,
    );

    const res = await service.updatePreferences(userId, {
      workMinutes: 50,
      breakMinutes: 10,
    });

    expect(res).toEqual({
      preferences: { workMinutes: 50, breakMinutes: 10 },
    });
    expect(updates[0].values).toMatchObject({
      settings: { theme: 'dark', workMinutes: 50, breakMinutes: 10 },
    });
  });

  it('forbids start when focus-timer add-on is disabled', async () => {
    const { db } = createMockDb({
      selects: [
        [{ id: taskId, boardId }],
        [{ id: userId }],
        [{ id: 'plugin-1', enabled: false, settings: null }],
      ],
    });
    const service = new FocusTimerService(
      db as never,
      access as unknown as BoardAccessService,
    );

    await expect(
      service.start(userId, { workspaceId, taskId }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('forbids start when user is only a VIEWER or missing task', async () => {
    const viewerMock = createMockDb({
      selects: [
        [{ id: taskId, boardId }],
        [{ id: userId }],
        [{ id: 'plugin-1', enabled: true, settings: null }],
        [{ role: 'VIEWER' }],
      ],
    });
    const viewerService = new FocusTimerService(
      viewerMock.db as never,
      access as unknown as BoardAccessService,
    );
    await expect(
      viewerService.start(userId, { workspaceId, taskId }),
    ).rejects.toThrow(ForbiddenException);

    const missingTaskMock = createMockDb({
      selects: [[]],
    });
    const missingTaskService = new FocusTimerService(
      missingTaskMock.db as never,
      access as unknown as BoardAccessService,
    );
    await expect(
      missingTaskService.start(userId, { workspaceId, taskId }),
    ).rejects.toThrow(NotFoundException);
  });

  it('rejects start with 409 when a manual task timer is running across any workspace', async () => {
    const { db } = createMockDb({
      selects: [
        [{ id: taskId, boardId }],
        [{ id: userId }],
        [{ id: 'plugin-1', enabled: true, settings: null }],
        [{ role: 'EDITOR' }],
        [{ id: taskId, boardId }],
        [{ id: boardId, workspaceId, accessUserIds: null }],
        [],
        [{ id: 'manual-entry-in-other-workspace' }],
      ],
    });
    const service = new FocusTimerService(
      db as never,
      access as unknown as BoardAccessService,
    );

    await expect(
      service.start(userId, { workspaceId, taskId }),
    ).rejects.toThrow(ConflictException);
    expect(access.require).toHaveBeenCalledWith(boardId, userId, workspaceId);
  });

  it('starts focus session, opens time entry, and writes ID-only audit event', async () => {
    const createdRow = {
      id: sessionId,
      userId,
      workspaceId,
      taskId,
      phase: 'WORK',
      status: 'RUNNING',
      workDurationSeconds: 1500,
      breakDurationSeconds: 300,
      elapsedPhaseSeconds: 0,
      phaseStartedAt: new Date('2026-12-10T01:00:00.000Z'),
      completedWorkCycles: 0,
      revision: 1,
      endedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const { db, inserts } = createMockDb({
      selects: [
        [{ id: taskId, boardId }],
        [{ id: userId }],
        [{ id: 'plugin-1', enabled: true, settings: null }],
        [{ role: 'ADMIN' }],
        [{ id: taskId, boardId }],
        [{ id: boardId, workspaceId, accessUserIds: null }],
        [],
        [],
      ],
      insertReturns: [[], [createdRow], [], []],
    });
    const service = new FocusTimerService(
      db as never,
      access as unknown as BoardAccessService,
    );

    const state = await service.start(userId, { workspaceId, taskId });

    expect(state.session).toMatchObject({
      id: sessionId,
      workspaceId,
      taskId,
      phase: 'WORK',
      status: 'RUNNING',
      workDurationSeconds: DEFAULT_WORK_MINUTES * 60,
      breakDurationSeconds: DEFAULT_BREAK_MINUTES * 60,
    });
    expect(state.preferences).toEqual({
      workMinutes: DEFAULT_WORK_MINUTES,
      breakMinutes: DEFAULT_BREAK_MINUTES,
    });
    const auditInsert = inserts.at(-1)?.values as Record<string, unknown>;
    expect(auditInsert.action).toBe('plugin.focus.started');
    expect(auditInsert.metadata).toEqual({
      taskId,
      focusSessionId: sessionId,
      workDurationSeconds: 1500,
      breakDurationSeconds: 300,
    });
  });

  it('caps expired WORK elapsed time at workDurationSeconds on pause', async () => {
    const startedAt = new Date(Date.now() - 40 * 60 * 1000);
    const activeRow = {
      id: sessionId,
      userId,
      workspaceId,
      taskId,
      phase: 'WORK',
      status: 'RUNNING',
      workDurationSeconds: 1500,
      breakDurationSeconds: 300,
      elapsedPhaseSeconds: 0,
      phaseStartedAt: startedAt,
      completedWorkCycles: 0,
      revision: 1,
      endedAt: null,
      createdAt: startedAt,
      updatedAt: startedAt,
    };
    const pausedRow = {
      ...activeRow,
      status: 'PAUSED',
      elapsedPhaseSeconds: 1500,
      phaseStartedAt: null,
    };
    const { db, updates } = createMockDb({
      selects: [
        [{ id: userId }],
        [{ id: 'plugin-1', enabled: true, settings: null }],
        [activeRow],
      ],
      updateReturns: [[], [pausedRow]],
    });
    const service = new FocusTimerService(
      db as never,
      access as unknown as BoardAccessService,
    );

    const state = await service.pause(userId);
    expect(state.session?.status).toBe('PAUSED');
    expect(state.session?.elapsedPhaseSeconds).toBe(1500);
    expect(updates[1].values).toMatchObject({
      status: 'PAUSED',
      elapsedPhaseSeconds: 1500,
      phaseStartedAt: null,
    });
  });

  it('auto-cancels session on current() and resume() when board access is revoked without leaking names', async () => {
    const pausedRow = {
      id: sessionId,
      userId,
      workspaceId,
      taskId,
      phase: 'WORK',
      status: 'PAUSED',
      workDurationSeconds: 1500,
      breakDurationSeconds: 300,
      elapsedPhaseSeconds: 120,
      phaseStartedAt: null,
      completedWorkCycles: 0,
      revision: 1,
      endedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    access.require.mockRejectedValue(
      new ForbiddenException('Board access denied.'),
    );

    const currentMock = createMockDb({
      selects: [
        [pausedRow],
        [{ id: taskId, boardId }],
        [{ id: userId }],
        [{ enabled: true, settings: { workMinutes: 30, breakMinutes: 10 } }],
        [pausedRow],
        [{ role: 'EDITOR' }],
        [{ id: taskId, boardId }],
        [{ id: boardId, workspaceId, accessUserIds: null }],
      ],
    });
    const currentService = new FocusTimerService(
      currentMock.db as never,
      access as unknown as BoardAccessService,
    );

    const currentRes = await currentService.current(userId);
    expect(currentRes).toMatchObject({
      session: null,
      accessRevoked: true,
      preferences: { workMinutes: 30, breakMinutes: 10 },
    });
    expect(JSON.stringify(currentRes)).not.toContain('Secret');

    const resumeMock = createMockDb({
      selects: [
        [pausedRow],
        [{ id: taskId, boardId }],
        [{ id: userId }],
        [{ id: 'plugin-1', enabled: true, settings: null }],
        [pausedRow],
        [{ role: 'EDITOR' }],
        [{ id: taskId, boardId }],
        [{ id: boardId, workspaceId, accessUserIds: null }],
      ],
    });
    const resumeService = new FocusTimerService(
      resumeMock.db as never,
      access as unknown as BoardAccessService,
    );
    const resumeRes = await resumeService.resume(userId);
    expect(resumeRes).toMatchObject({
      session: null,
      accessRevoked: true,
    });
  });

  it('does not open taskTimeEntries on resume during BREAK phase', async () => {
    const pausedBreak = {
      id: sessionId,
      userId,
      workspaceId,
      taskId,
      phase: 'BREAK',
      status: 'PAUSED',
      workDurationSeconds: 1500,
      breakDurationSeconds: 300,
      elapsedPhaseSeconds: 30,
      phaseStartedAt: null,
      completedWorkCycles: 1,
      revision: 1,
      endedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const runningBreak = {
      ...pausedBreak,
      status: 'RUNNING',
      phaseStartedAt: new Date(),
    };
    const { db, inserts } = createMockDb({
      selects: [
        [pausedBreak],
        [{ id: taskId, boardId }],
        [{ id: userId }],
        [{ id: 'plugin-1', enabled: true, settings: null }],
        [pausedBreak],
        [{ role: 'EDITOR' }],
        [{ id: taskId, boardId }],
        [{ id: boardId, workspaceId, accessUserIds: null }],
        [],
      ],
      updateReturns: [[runningBreak]],
    });
    const service = new FocusTimerService(
      db as never,
      access as unknown as BoardAccessService,
    );

    const res = await service.resume(userId);
    expect(res.session?.phase).toBe('BREAK');
    expect(res.session?.status).toBe('RUNNING');
    // Only lockPlugin's onConflictDoNothing insert occurred, no taskTimeEntries insert.
    expect(inserts).toHaveLength(1);
  });

  it('distinguishes skipped vs completed work phases, rejects stale phase transitions, and allows stop after revocation', async () => {
    const skippedWork = {
      id: sessionId,
      userId,
      workspaceId,
      taskId,
      phase: 'WORK',
      status: 'RUNNING',
      workDurationSeconds: 1500,
      breakDurationSeconds: 300,
      elapsedPhaseSeconds: 0,
      phaseStartedAt: new Date(Date.now() - 60_000),
      completedWorkCycles: 0,
      revision: 1,
      endedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const skippedBreak = {
      ...skippedWork,
      phase: 'BREAK',
      elapsedPhaseSeconds: 0,
      completedWorkCycles: 0,
    };
    const skipMock = createMockDb({
      selects: [
        [skippedWork],
        [{ id: taskId, boardId }],
        [{ id: userId }],
        [{ id: 'plugin-1', enabled: true, settings: null }],
        [skippedWork],
        [{ role: 'EDITOR' }],
        [{ id: taskId, boardId }],
        [{ id: boardId, workspaceId, accessUserIds: null }],
      ],
      updateReturns: [[], [skippedBreak]],
    });
    const skipService = new FocusTimerService(
      skipMock.db as never,
      access as unknown as BoardAccessService,
    );
    const skipRes = await skipService.nextPhase(userId, {
      sessionId,
      expectedPhase: 'WORK',
      expectedCompletedWorkCycles: 0,
      expectedStatus: 'RUNNING',
    });
    expect(skipRes.session?.phase).toBe('BREAK');
    expect(skipRes.session?.completedWorkCycles).toBe(0);
    expect(skipRes.lastTransition).toBe('skipped');

    const completedWork = {
      ...skippedWork,
      phaseStartedAt: new Date(Date.now() - 1600_000),
    };
    const completedBreak = {
      ...completedWork,
      phase: 'BREAK',
      elapsedPhaseSeconds: 0,
      completedWorkCycles: 1,
    };
    const completeMock = createMockDb({
      selects: [
        [completedWork],
        [{ id: taskId, boardId }],
        [{ id: userId }],
        [{ id: 'plugin-1', enabled: true, settings: null }],
        [completedWork],
        [{ role: 'EDITOR' }],
        [{ id: taskId, boardId }],
        [{ id: boardId, workspaceId, accessUserIds: null }],
      ],
      updateReturns: [[], [completedBreak]],
    });
    const completeService = new FocusTimerService(
      completeMock.db as never,
      access as unknown as BoardAccessService,
    );
    const completeRes = await completeService.nextPhase(userId, {
      sessionId,
      expectedPhase: 'WORK',
      expectedCompletedWorkCycles: 0,
      expectedStatus: 'RUNNING',
    });
    expect(completeRes.session?.phase).toBe('BREAK');
    expect(completeRes.session?.completedWorkCycles).toBe(1);
    expect(completeRes.lastTransition).toBe('completed');

    const staleMock = createMockDb({
      selects: [
        [skippedBreak],
        [{ id: taskId, boardId }],
        [{ id: userId }],
        [{ id: 'plugin-1', enabled: true, settings: null }],
        [skippedBreak],
      ],
    });
    const staleService = new FocusTimerService(
      staleMock.db as never,
      access as unknown as BoardAccessService,
    );
    await expect(
      staleService.nextPhase(userId, {
        sessionId,
        expectedPhase: 'WORK',
        expectedCompletedWorkCycles: 0,
      }),
    ).rejects.toThrow(ConflictException);

    // Pause rejects stale expectedRevision with 409 Conflict
    const stalePauseMock = createMockDb({
      selects: [
        [{ id: userId }],
        [{ id: 'plugin-1', enabled: true, settings: null }],
        [{ ...skippedWork, revision: 3 }],
      ],
    });
    const stalePauseService = new FocusTimerService(
      stalePauseMock.db as never,
      access as unknown as BoardAccessService,
    );
    await expect(
      stalePauseService.pause(userId, { expectedRevision: 2 }),
    ).rejects.toThrow(ConflictException);

    // Stop succeeds without checking BoardAccessService even if revoked.
    access.require.mockRejectedValue(new ForbiddenException('Revoked'));
    const stopMock = createMockDb({
      selects: [
        [{ id: userId }],
        [{ id: 'plugin-1', enabled: true, settings: null }],
        [skippedWork],
      ],
    });
    const stopService = new FocusTimerService(
      stopMock.db as never,
      access as unknown as BoardAccessService,
    );
    const stopRes = await stopService.stop(userId);
    expect(stopRes.session).toBeNull();
    expect(stopMock.updates).toHaveLength(2);
  });
});
