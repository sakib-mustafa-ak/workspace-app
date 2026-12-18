import {
  and,
  eq,
  focusSessions,
  inArray,
  isNull,
  sql,
  taskTimeEntries,
  users,
  type DbExecutor,
} from '@repo/database';

export type FocusSessionRow = typeof focusSessions.$inferSelect;

export async function lockUserTimers(
  tx: DbExecutor,
  userId: string,
): Promise<void> {
  await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .for('update');
}

export async function findActiveFocusSession(
  tx: DbExecutor,
  userId: string,
): Promise<FocusSessionRow | undefined> {
  const [session] = await tx
    .select()
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, userId),
        inArray(focusSessions.status, ['RUNNING', 'PAUSED']),
      ),
    )
    .limit(1);
  return session;
}

export function computeUpdatedElapsed(
  session: FocusSessionRow,
  now: Date,
): number {
  if (session.status !== 'RUNNING' || !session.phaseStartedAt) {
    return session.elapsedPhaseSeconds;
  }
  const phaseLimit =
    session.phase === 'WORK'
      ? session.workDurationSeconds
      : session.breakDurationSeconds;
  const deltaSeconds = Math.max(
    0,
    Math.floor((now.getTime() - session.phaseStartedAt.getTime()) / 1000),
  );
  return Math.min(phaseLimit, session.elapsedPhaseSeconds + deltaSeconds);
}

export function computeCappedWorkEnd(
  session: FocusSessionRow,
  now: Date,
): Date {
  if (session.phase !== 'WORK' || !session.phaseStartedAt) {
    return now;
  }
  const remainingWorkSeconds = Math.max(
    0,
    session.workDurationSeconds - session.elapsedPhaseSeconds,
  );
  const cappedWorkEnd = new Date(
    session.phaseStartedAt.getTime() + remainingWorkSeconds * 1000,
  );
  return now.getTime() > cappedWorkEnd.getTime() ? cappedWorkEnd : now;
}

export async function closeOpenFocusTimeEntries(
  tx: DbExecutor,
  userId: string,
  session: FocusSessionRow,
  now: Date,
): Promise<void> {
  const endDate = computeCappedWorkEnd(session, now);
  const endIso = endDate.toISOString();
  await tx
    .update(taskTimeEntries)
    .set({
      endedAt: sql`GREATEST(${endIso}::timestamptz, ${taskTimeEntries.startedAt})`,
    })
    .where(
      and(eq(taskTimeEntries.userId, userId), isNull(taskTimeEntries.endedAt)),
    );
}

export async function cancelActiveFocusSessionOnTx(
  tx: DbExecutor,
  userId: string,
  session: FocusSessionRow,
  now: Date,
): Promise<void> {
  await closeOpenFocusTimeEntries(tx, userId, session, now);
  const elapsedPhaseSeconds = computeUpdatedElapsed(session, now);
  await tx
    .update(focusSessions)
    .set({
      status: 'CANCELLED',
      elapsedPhaseSeconds,
      phaseStartedAt: null,
      revision: session.revision + 1,
      endedAt: now,
      updatedAt: now,
    })
    .where(eq(focusSessions.id, session.id));
}
