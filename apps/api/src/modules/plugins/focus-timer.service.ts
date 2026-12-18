import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  accountPlugins,
  and,
  auditEvents,
  boards,
  DATABASE,
  eq,
  focusSessions,
  isNull,
  tasks,
  taskTimeEntries,
  workspaceMembers,
  type Db,
  type DbExecutor,
} from '@repo/database';
import { BoardAccessService } from '../../common/board-access/board-access.service';
import { canUseBoard } from '../../common/board-access/board-visibility';
import type {
  FocusRevisionDto,
  NextPhaseFocusDto,
  StartFocusDto,
  UpdateFocusPreferencesDto,
} from './focus-timer.dto';
import {
  cancelActiveFocusSessionOnTx,
  closeOpenFocusTimeEntries,
  computeUpdatedElapsed,
  findActiveFocusSession,
  lockUserTimers,
  type FocusSessionRow,
} from './focus-timer.lifecycle';

export const FOCUS_PLUGIN_KEY = 'focus-timer';
export const DEFAULT_WORK_MINUTES = 25;
export const DEFAULT_BREAK_MINUTES = 5;
export const MIN_WORK_MINUTES = 5;
export const MAX_WORK_MINUTES = 120;
export const MIN_BREAK_MINUTES = 1;
export const MAX_BREAK_MINUTES = 60;

const EDITOR_ROLES = new Set(['EDITOR', 'ADMIN', 'OWNER']);

export type FocusPhase = 'WORK' | 'BREAK';
export type FocusSessionStatus = 'RUNNING' | 'PAUSED';

export interface FocusPreferences {
  workMinutes: number;
  breakMinutes: number;
}

export interface FocusSessionView {
  id: string;
  workspaceId: string;
  taskId: string;
  phase: FocusPhase;
  status: FocusSessionStatus;
  workDurationSeconds: number;
  breakDurationSeconds: number;
  elapsedPhaseSeconds: number;
  phaseStartedAt: string | null;
  completedWorkCycles: number;
  revision: number;
}

export interface FocusTimerState {
  session: FocusSessionView | null;
  accessRevoked: boolean;
  enabled: boolean;
  serverNow: string;
  preferences: FocusPreferences;
  lastTransition?: 'completed' | 'skipped';
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidIntRange(
  value: unknown,
  min: number,
  max: number,
): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

function extractPreferences(settings: unknown): FocusPreferences {
  const record = isPlainRecord(settings) ? settings : {};
  return {
    workMinutes: isValidIntRange(
      record.workMinutes,
      MIN_WORK_MINUTES,
      MAX_WORK_MINUTES,
    )
      ? record.workMinutes
      : DEFAULT_WORK_MINUTES,
    breakMinutes: isValidIntRange(
      record.breakMinutes,
      MIN_BREAK_MINUTES,
      MAX_BREAK_MINUTES,
    )
      ? record.breakMinutes
      : DEFAULT_BREAK_MINUTES,
  };
}

function serializeSession(row: FocusSessionRow): FocusSessionView {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    taskId: row.taskId,
    phase: row.phase as FocusPhase,
    status: row.status as FocusSessionStatus,
    workDurationSeconds: row.workDurationSeconds,
    breakDurationSeconds: row.breakDurationSeconds,
    elapsedPhaseSeconds: row.elapsedPhaseSeconds,
    phaseStartedAt: row.phaseStartedAt
      ? row.phaseStartedAt.toISOString()
      : null,
    completedWorkCycles: row.completedWorkCycles,
    revision: row.revision,
  };
}

@Injectable()
export class FocusTimerService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(BoardAccessService) private readonly access: BoardAccessService,
  ) {}

  private async lockUserTimers(tx: DbExecutor, userId: string): Promise<void> {
    return lockUserTimers(tx, userId);
  }

  private async lockPlugin(tx: DbExecutor, userId: string) {
    await tx
      .insert(accountPlugins)
      .values({ userId, key: FOCUS_PLUGIN_KEY })
      .onConflictDoNothing();
    const [row] = await tx
      .select()
      .from(accountPlugins)
      .where(
        and(
          eq(accountPlugins.userId, userId),
          eq(accountPlugins.key, FOCUS_PLUGIN_KEY),
        ),
      )
      .for('update');
    if (!row) {
      throw new Error('Failed to load focus timer plugin settings.');
    }
    return row;
  }

  private async findActiveSession(
    tx: DbExecutor,
    userId: string,
  ): Promise<FocusSessionRow | undefined> {
    return findActiveFocusSession(tx, userId);
  }

  private async checkBoardAccessOutsideTx(
    userId: string,
    workspaceId: string,
    taskId: string,
    throwOnFailure: boolean,
  ): Promise<boolean> {
    const [task] = await this.db
      .select({ id: tasks.id, boardId: tasks.boardId })
      .from(tasks)
      .where(
        and(
          eq(tasks.id, taskId),
          eq(tasks.workspaceId, workspaceId),
          isNull(tasks.deletedAt),
        ),
      )
      .limit(1);

    if (!task) {
      if (throwOnFailure) {
        throw new NotFoundException('Task not found.');
      }
      return false;
    }

    try {
      await this.access.require(task.boardId, userId, workspaceId);
      return true;
    } catch (error) {
      if (throwOnFailure) throw error;
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  }

  private async verifyTaskAccessOnTx(
    tx: DbExecutor,
    userId: string,
    workspaceId: string,
    taskId: string,
    throwOnFailure: boolean,
  ): Promise<boolean> {
    const [member] = await tx
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId),
          eq(workspaceMembers.status, 'ACTIVE'),
          isNull(workspaceMembers.deletedAt),
        ),
      )
      .limit(1);

    if (!member || !EDITOR_ROLES.has(member.role)) {
      if (throwOnFailure) {
        throw new ForbiddenException(
          'An active editor role is required to use the focus timer.',
        );
      }
      return false;
    }

    const [task] = await tx
      .select({ id: tasks.id, boardId: tasks.boardId })
      .from(tasks)
      .where(
        and(
          eq(tasks.id, taskId),
          eq(tasks.workspaceId, workspaceId),
          isNull(tasks.deletedAt),
        ),
      )
      .limit(1);

    if (!task) {
      if (throwOnFailure) {
        throw new NotFoundException('Task not found.');
      }
      return false;
    }

    const [board] = await tx
      .select({
        id: boards.id,
        workspaceId: boards.workspaceId,
        accessUserIds: boards.accessUserIds,
      })
      .from(boards)
      .where(and(eq(boards.id, task.boardId), isNull(boards.deletedAt)))
      .limit(1);

    if (
      !board ||
      board.workspaceId !== workspaceId ||
      !canUseBoard(member.role, userId, board.accessUserIds)
    ) {
      if (throwOnFailure) {
        throw new ForbiddenException('Board access denied.');
      }
      return false;
    }

    return true;
  }

  private computeUpdatedElapsed(session: FocusSessionRow, now: Date): number {
    return computeUpdatedElapsed(session, now);
  }

  private async closeOpenTimeEntries(
    tx: DbExecutor,
    userId: string,
    session: FocusSessionRow,
    now: Date,
  ): Promise<void> {
    return closeOpenFocusTimeEntries(tx, userId, session, now);
  }

  private async cancelSessionOnRevocation(
    tx: DbExecutor,
    userId: string,
    session: FocusSessionRow,
    now: Date,
  ): Promise<void> {
    return cancelActiveFocusSessionOnTx(tx, userId, session, now);
  }

  private async assertNoRunningTimeEntry(
    tx: DbExecutor,
    userId: string,
    message: string,
  ): Promise<void> {
    const [runningEntry] = await tx
      .select({ id: taskTimeEntries.id })
      .from(taskTimeEntries)
      .where(
        and(
          eq(taskTimeEntries.userId, userId),
          isNull(taskTimeEntries.endedAt),
        ),
      )
      .limit(1);
    if (runningEntry) {
      throw new ConflictException(message);
    }
  }

  async current(userId: string): Promise<FocusTimerState> {
    const preSession = await this.findActiveSession(this.db, userId);
    const preAccessOk = preSession
      ? await this.checkBoardAccessOutsideTx(
          userId,
          preSession.workspaceId,
          preSession.taskId,
          false,
        )
      : true;

    return this.db.transaction(async (tx) => {
      const now = new Date();
      await this.lockUserTimers(tx, userId);
      const [plugin] = await tx
        .select({
          enabled: accountPlugins.enabled,
          settings: accountPlugins.settings,
        })
        .from(accountPlugins)
        .where(
          and(
            eq(accountPlugins.userId, userId),
            eq(accountPlugins.key, FOCUS_PLUGIN_KEY),
          ),
        )
        .limit(1);

      const preferences = extractPreferences(plugin?.settings);
      const enabled = Boolean(plugin?.enabled);

      const session = await this.findActiveSession(tx, userId);
      if (!session) {
        return {
          session: null,
          accessRevoked: false,
          enabled,
          serverNow: now.toISOString(),
          preferences,
        };
      }

      const validAccess =
        (preSession?.id === session.id ? preAccessOk : true) &&
        (await this.verifyTaskAccessOnTx(
          tx,
          userId,
          session.workspaceId,
          session.taskId,
          false,
        ));

      if (!validAccess) {
        await this.cancelSessionOnRevocation(tx, userId, session, now);
        return {
          session: null,
          accessRevoked: true,
          enabled,
          serverNow: now.toISOString(),
          preferences,
        };
      }

      if (!enabled) {
        await this.cancelSessionOnRevocation(tx, userId, session, now);
        return {
          session: null,
          accessRevoked: false,
          enabled: false,
          serverNow: now.toISOString(),
          preferences,
        };
      }

      return {
        session: serializeSession(session),
        accessRevoked: false,
        enabled: true,
        serverNow: now.toISOString(),
        preferences,
      };
    });
  }

  async updatePreferences(
    userId: string,
    dto: UpdateFocusPreferencesDto,
  ): Promise<{ preferences: FocusPreferences }> {
    if (
      !isValidIntRange(dto.workMinutes, MIN_WORK_MINUTES, MAX_WORK_MINUTES) ||
      !isValidIntRange(dto.breakMinutes, MIN_BREAK_MINUTES, MAX_BREAK_MINUTES)
    ) {
      throw new BadRequestException(
        'Work duration must be 5-120 minutes and break duration 1-60 minutes.',
      );
    }

    return this.db.transaction(async (tx) => {
      await this.lockUserTimers(tx, userId);
      const plugin = await this.lockPlugin(tx, userId);
      const nextPreferences: FocusPreferences = {
        workMinutes: dto.workMinutes,
        breakMinutes: dto.breakMinutes,
      };
      const existingSettings = isPlainRecord(plugin.settings)
        ? plugin.settings
        : {};
      await tx
        .update(accountPlugins)
        .set({
          settings: {
            ...existingSettings,
            ...nextPreferences,
          },
          updatedAt: new Date(),
        })
        .where(eq(accountPlugins.id, plugin.id));

      return { preferences: nextPreferences };
    });
  }

  async start(userId: string, dto: StartFocusDto): Promise<FocusTimerState> {
    if (
      dto.workMinutes !== undefined &&
      !isValidIntRange(dto.workMinutes, MIN_WORK_MINUTES, MAX_WORK_MINUTES)
    ) {
      throw new BadRequestException('Work duration must be 5-120 minutes.');
    }
    if (
      dto.breakMinutes !== undefined &&
      !isValidIntRange(dto.breakMinutes, MIN_BREAK_MINUTES, MAX_BREAK_MINUTES)
    ) {
      throw new BadRequestException('Break duration must be 1-60 minutes.');
    }

    await this.checkBoardAccessOutsideTx(
      userId,
      dto.workspaceId,
      dto.taskId,
      true,
    );

    return this.db.transaction(async (tx) => {
      await this.lockUserTimers(tx, userId);
      const plugin = await this.lockPlugin(tx, userId);
      if (!plugin.enabled) {
        throw new ForbiddenException('Focus timer is disabled.');
      }

      await this.verifyTaskAccessOnTx(
        tx,
        userId,
        dto.workspaceId,
        dto.taskId,
        true,
      );

      const existingFocus = await this.findActiveSession(tx, userId);
      if (existingFocus) {
        throw new ConflictException(
          'Stop your active focus session before starting a new one.',
        );
      }

      await this.assertNoRunningTimeEntry(
        tx,
        userId,
        'Stop your running task timer before starting a focus session.',
      );

      const preferences = extractPreferences(plugin.settings);
      const workMinutes = dto.workMinutes ?? preferences.workMinutes;
      const breakMinutes = dto.breakMinutes ?? preferences.breakMinutes;
      const workDurationSeconds = workMinutes * 60;
      const breakDurationSeconds = breakMinutes * 60;
      const now = new Date();

      const [session] = await tx
        .insert(focusSessions)
        .values({
          userId,
          workspaceId: dto.workspaceId,
          taskId: dto.taskId,
          phase: 'WORK',
          status: 'RUNNING',
          workDurationSeconds,
          breakDurationSeconds,
          elapsedPhaseSeconds: 0,
          phaseStartedAt: now,
          completedWorkCycles: 0,
        })
        .returning();

      if (!session) {
        throw new Error('Failed to create focus session.');
      }

      await tx.insert(taskTimeEntries).values({
        workspaceId: dto.workspaceId,
        taskId: dto.taskId,
        userId,
        startedAt: now,
      });

      await tx.insert(auditEvents).values({
        workspaceId: dto.workspaceId,
        userId,
        action: 'plugin.focus.started',
        resourceType: 'focus_session',
        resourceId: session.id,
        metadata: {
          taskId: dto.taskId,
          focusSessionId: session.id,
          workDurationSeconds,
          breakDurationSeconds,
        },
      });

      return {
        session: serializeSession(session),
        accessRevoked: false,
        enabled: true,
        serverNow: now.toISOString(),
        preferences,
      };
    });
  }

  async pause(
    userId: string,
    dto?: FocusRevisionDto,
  ): Promise<FocusTimerState> {
    return this.db.transaction(async (tx) => {
      await this.lockUserTimers(tx, userId);
      const plugin = await this.lockPlugin(tx, userId);
      const preferences = extractPreferences(plugin.settings);
      const session = await this.findActiveSession(tx, userId);
      if (!session) {
        throw new NotFoundException('No active focus session.');
      }
      if (
        dto?.expectedRevision !== undefined &&
        session.revision !== dto.expectedRevision
      ) {
        throw new ConflictException(
          'Focus timer changed in another tab. Refreshing latest state.',
        );
      }
      if (session.status !== 'RUNNING') {
        throw new ConflictException('Focus session is not running.');
      }

      const now = new Date();
      const elapsedPhaseSeconds = this.computeUpdatedElapsed(session, now);
      await this.closeOpenTimeEntries(tx, userId, session, now);

      const [updated] = await tx
        .update(focusSessions)
        .set({
          status: 'PAUSED',
          elapsedPhaseSeconds,
          phaseStartedAt: null,
          revision: session.revision + 1,
          updatedAt: now,
        })
        .where(eq(focusSessions.id, session.id))
        .returning();

      if (!updated) {
        throw new Error('Failed to pause focus session.');
      }

      return {
        session: serializeSession(updated),
        accessRevoked: false,
        enabled: plugin.enabled,
        serverNow: now.toISOString(),
        preferences,
      };
    });
  }

  async resume(
    userId: string,
    dto?: FocusRevisionDto,
  ): Promise<FocusTimerState> {
    const preSession = await this.findActiveSession(this.db, userId);
    const preAccessOk = preSession
      ? await this.checkBoardAccessOutsideTx(
          userId,
          preSession.workspaceId,
          preSession.taskId,
          false,
        )
      : true;

    return this.db.transaction(async (tx) => {
      await this.lockUserTimers(tx, userId);
      const plugin = await this.lockPlugin(tx, userId);
      const preferences = extractPreferences(plugin.settings);
      const session = await this.findActiveSession(tx, userId);
      if (!session) {
        throw new NotFoundException('No active focus session.');
      }
      if (
        dto?.expectedRevision !== undefined &&
        session.revision !== dto.expectedRevision
      ) {
        throw new ConflictException(
          'Focus timer changed in another tab. Refreshing latest state.',
        );
      }
      if (session.status !== 'PAUSED') {
        throw new ConflictException('Focus session is not paused.');
      }
      if (!plugin.enabled) {
        throw new ForbiddenException('Focus timer is disabled.');
      }

      const now = new Date();
      const validAccess =
        (preSession?.id === session.id ? preAccessOk : true) &&
        (await this.verifyTaskAccessOnTx(
          tx,
          userId,
          session.workspaceId,
          session.taskId,
          false,
        ));

      if (!validAccess) {
        await this.cancelSessionOnRevocation(tx, userId, session, now);
        return {
          session: null,
          accessRevoked: true,
          enabled: plugin.enabled,
          serverNow: now.toISOString(),
          preferences,
        };
      }

      await this.assertNoRunningTimeEntry(
        tx,
        userId,
        'Stop your running task timer before resuming your focus session.',
      );

      const [updated] = await tx
        .update(focusSessions)
        .set({
          status: 'RUNNING',
          phaseStartedAt: now,
          revision: session.revision + 1,
          updatedAt: now,
        })
        .where(eq(focusSessions.id, session.id))
        .returning();

      if (!updated) {
        throw new Error('Failed to resume focus session.');
      }

      if (session.phase === 'WORK') {
        await tx.insert(taskTimeEntries).values({
          workspaceId: session.workspaceId,
          taskId: session.taskId,
          userId,
          startedAt: now,
        });
      }

      return {
        session: serializeSession(updated),
        accessRevoked: false,
        enabled: true,
        serverNow: now.toISOString(),
        preferences,
      };
    });
  }

  async nextPhase(
    userId: string,
    dto?: NextPhaseFocusDto,
  ): Promise<FocusTimerState> {
    const preSession = await this.findActiveSession(this.db, userId);
    const preAccessOk = preSession
      ? await this.checkBoardAccessOutsideTx(
          userId,
          preSession.workspaceId,
          preSession.taskId,
          false,
        )
      : true;

    return this.db.transaction(async (tx) => {
      await this.lockUserTimers(tx, userId);
      const plugin = await this.lockPlugin(tx, userId);
      const preferences = extractPreferences(plugin.settings);
      const session = await this.findActiveSession(tx, userId);
      if (!session) {
        throw new NotFoundException('No active focus session.');
      }
      if (!plugin.enabled) {
        throw new ForbiddenException('Focus timer is disabled.');
      }
      if (
        (dto?.expectedRevision !== undefined &&
          session.revision !== dto.expectedRevision) ||
        (dto?.sessionId && session.id !== dto.sessionId) ||
        (dto?.expectedPhase && session.phase !== dto.expectedPhase) ||
        (dto?.expectedCompletedWorkCycles !== undefined &&
          session.completedWorkCycles !== dto.expectedCompletedWorkCycles) ||
        (dto?.expectedStatus && session.status !== dto.expectedStatus)
      ) {
        throw new ConflictException(
          'Focus timer phase already changed. Refresh to sync.',
        );
      }

      const now = new Date();
      await this.closeOpenTimeEntries(tx, userId, session, now);

      const validAccess =
        (preSession?.id === session.id ? preAccessOk : true) &&
        (await this.verifyTaskAccessOnTx(
          tx,
          userId,
          session.workspaceId,
          session.taskId,
          false,
        ));
      if (!validAccess) {
        await this.cancelSessionOnRevocation(tx, userId, session, now);
        return {
          session: null,
          accessRevoked: true,
          enabled: plugin.enabled,
          serverNow: now.toISOString(),
          preferences,
        };
      }

      const elapsedPhaseSeconds = this.computeUpdatedElapsed(session, now);
      const completedWorkPhase =
        session.phase === 'WORK' &&
        elapsedPhaseSeconds >= session.workDurationSeconds;
      const completedBreakPhase =
        session.phase === 'BREAK' &&
        elapsedPhaseSeconds >= session.breakDurationSeconds;

      const nextPhase: FocusPhase = session.phase === 'WORK' ? 'BREAK' : 'WORK';
      const completedWorkCycles = completedWorkPhase
        ? session.completedWorkCycles + 1
        : session.completedWorkCycles;
      const isRunning = session.status === 'RUNNING';

      if (nextPhase === 'WORK' && isRunning) {
        await this.assertNoRunningTimeEntry(
          tx,
          userId,
          'Stop your running task timer before starting a work phase.',
        );
      }

      const [updated] = await tx
        .update(focusSessions)
        .set({
          phase: nextPhase,
          elapsedPhaseSeconds: 0,
          phaseStartedAt: isRunning ? now : null,
          completedWorkCycles,
          revision: session.revision + 1,
          updatedAt: now,
        })
        .where(eq(focusSessions.id, session.id))
        .returning();

      if (!updated) {
        throw new Error('Failed to advance focus phase.');
      }

      if (nextPhase === 'WORK' && isRunning) {
        await tx.insert(taskTimeEntries).values({
          workspaceId: session.workspaceId,
          taskId: session.taskId,
          userId,
          startedAt: now,
        });
      }

      return {
        session: serializeSession(updated),
        accessRevoked: false,
        enabled: true,
        serverNow: now.toISOString(),
        preferences,
        lastTransition:
          completedWorkPhase || completedBreakPhase ? 'completed' : 'skipped',
      };
    });
  }

  async stop(userId: string, dto?: FocusRevisionDto): Promise<FocusTimerState> {
    return this.db.transaction(async (tx) => {
      await this.lockUserTimers(tx, userId);
      const plugin = await this.lockPlugin(tx, userId);
      const preferences = extractPreferences(plugin.settings);
      const session = await this.findActiveSession(tx, userId);
      const now = new Date();

      if (session) {
        if (
          dto?.expectedRevision !== undefined &&
          session.revision !== dto.expectedRevision
        ) {
          throw new ConflictException(
            'Focus timer changed in another tab. Refreshing latest state.',
          );
        }
        await this.cancelSessionOnRevocation(tx, userId, session, now);
      }

      return {
        session: null,
        accessRevoked: false,
        enabled: plugin.enabled,
        serverNow: now.toISOString(),
        preferences,
      };
    });
  }
}
