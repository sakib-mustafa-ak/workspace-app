'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Bell,
  BellOff,
  Loader2,
  Pause,
  Play,
  SkipForward,
  Square,
  Timer,
} from 'lucide-react';
import { ApiError } from '@/lib/api';
import { boardsApi, type Board } from '@/lib/boards';
import {
  broadcastFocusSync,
  computeRemainingSeconds,
  computeServerOffsetMs,
  focusTimerApi,
  formatFocusDuration,
  MAX_BREAK_MINUTES,
  MAX_WORK_MINUTES,
  MIN_BREAK_MINUTES,
  MIN_WORK_MINUTES,
  shouldApplyFocusState,
  subscribeFocusSync,
  type FocusSession,
  type FocusTimerStateResponse,
} from '@/lib/focus-timer';
import { tasksApi, type Task } from '@/lib/tasks';
import { workspacesApi, type Workspace } from '@/lib/workspaces';

export type FocusTimerWidgetProps = {
  workspaceId?: string;
  taskId?: string;
  taskTitle?: string;
  compact?: boolean;
  onSessionChange?: (session: FocusSession | null) => void;
};

const secondaryButtonClass =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-surface-700 bg-surface-900 px-3 py-2 text-xs font-medium text-surface-200 transition-colors hover:bg-surface-800 disabled:cursor-not-allowed disabled:opacity-40';
const primaryButtonClass =
  'gold-accent inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40';
const fieldClass =
  'mt-1 w-full min-w-0 rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 text-xs text-surface-200 focus:border-primary-500 focus:outline-none';

export function FocusTimerWidget({
  workspaceId: propWorkspaceId,
  taskId: propTaskId,
  taskTitle,
  compact = false,
  onSessionChange,
}: FocusTimerWidgetProps) {
  const [state, setState] = useState<FocusTimerStateResponse | null>(null);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [workMinutes, setWorkMinutes] = useState(25);
  const [breakMinutes, setBreakMinutes] = useState(5);

  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [boards, setBoards] = useState<Board[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState(
    propWorkspaceId ?? '',
  );
  const [selectedBoardId, setSelectedBoardId] = useState('');
  const [selectedTaskId, setSelectedTaskId] = useState(propTaskId ?? '');
  const [pickerLoading, setPickerLoading] = useState(false);

  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | 'unsupported'
  >('unsupported');
  const notifiedPhaseRef = useRef<string | null>(null);
  const sessionStatusRef = useRef<FocusSession | null>(null);
  const stateRef = useRef<FocusTimerStateResponse | null>(null);
  const refreshSeqRef = useRef(0);
  const refreshAbortRef = useRef<AbortController | null>(null);

  const hasFixedTask = Boolean(propWorkspaceId && propTaskId);

  const applyServerState = useCallback(
    (next: FocusTimerStateResponse, syncPrefs = false) => {
      if (!shouldApplyFocusState(stateRef.current, next)) {
        return;
      }
      const clientNow = Date.now();
      setServerOffsetMs(computeServerOffsetMs(next.serverNow, clientNow));
      setNowMs(clientNow);
      stateRef.current = next;
      setState(next);
      sessionStatusRef.current = next.session;
      onSessionChange?.(next.session);
      if (syncPrefs) {
        setWorkMinutes(next.preferences.workMinutes);
        setBreakMinutes(next.preferences.breakMinutes);
      }
      if (next.accessRevoked) {
        setNotice(
          'Your focus session was stopped because access to that task or board was removed.',
        );
      }
    },
    [onSessionChange],
  );

  const refresh = useCallback(
    async (syncPrefs = false) => {
      refreshAbortRef.current?.abort();
      const controller = new AbortController();
      refreshAbortRef.current = controller;
      const seq = ++refreshSeqRef.current;

      try {
        const next = await focusTimerApi.current({ signal: controller.signal });
        if (controller.signal.aborted || seq !== refreshSeqRef.current) {
          return;
        }
        applyServerState(next, syncPrefs);
        setError('');
      } catch (err) {
        if (
          controller.signal.aborted ||
          seq !== refreshSeqRef.current ||
          (err instanceof Error && err.name === 'AbortError')
        ) {
          return;
        }
        setError(
          err instanceof Error ? err.message : 'Could not load focus timer.',
        );
      } finally {
        if (!controller.signal.aborted && seq === refreshSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [applyServerState],
  );

  useEffect(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      setNotificationPermission(window.Notification.permission);
    }
  }, []);

  useEffect(() => {
    void refresh(true);
    const unsubscribe = subscribeFocusSync({
      onSync: () => {
        void refresh(false);
      },
      onLogout: () => {
        sessionStatusRef.current = null;
        notifiedPhaseRef.current = null;
        setState((prev) => (prev ? { ...prev, session: null } : prev));
        setError('');
        setNotice('');
        onSessionChange?.(null);
      },
    });
    return unsubscribe;
  }, [onSessionChange, refresh]);

  useEffect(() => {
    if (propWorkspaceId) setSelectedWorkspaceId(propWorkspaceId);
    if (propTaskId) setSelectedTaskId(propTaskId);
  }, [propWorkspaceId, propTaskId]);

  useEffect(() => {
    if (hasFixedTask) return;
    let active = true;
    setPickerLoading(true);
    workspacesApi
      .list()
      .then((list) => {
        if (!active) return;
        setWorkspaces(list);
        setSelectedWorkspaceId((current) => {
          if (current && list.some((w) => w.id === current)) return current;
          return list[0]?.id ?? '';
        });
      })
      .catch(() => {
        if (active) setWorkspaces([]);
      })
      .finally(() => {
        if (active) setPickerLoading(false);
      });
    return () => {
      active = false;
    };
  }, [hasFixedTask]);

  useEffect(() => {
    if (hasFixedTask || !selectedWorkspaceId) {
      if (!hasFixedTask) {
        setBoards([]);
        setSelectedBoardId('');
      }
      return;
    }
    let active = true;
    boardsApi
      .list(selectedWorkspaceId)
      .then((list) => {
        if (!active) return;
        setBoards(list);
        setSelectedBoardId((current) => {
          if (current && list.some((b) => b.id === current)) return current;
          return list[0]?.id ?? '';
        });
      })
      .catch(() => {
        if (active) {
          setBoards([]);
          setSelectedBoardId('');
        }
      });
    return () => {
      active = false;
    };
  }, [hasFixedTask, selectedWorkspaceId]);

  useEffect(() => {
    if (hasFixedTask || !selectedWorkspaceId || !selectedBoardId) {
      if (!hasFixedTask) {
        setTasks([]);
        setSelectedTaskId('');
      }
      return;
    }
    let active = true;
    tasksApi
      .listByBoard(selectedWorkspaceId, selectedBoardId)
      .then((list) => {
        if (!active) return;
        setTasks(list);
        setSelectedTaskId((current) => {
          if (current && list.some((t) => t.id === current)) return current;
          return list[0]?.id ?? '';
        });
      })
      .catch(() => {
        if (active) {
          setTasks([]);
          setSelectedTaskId('');
        }
      });
    return () => {
      active = false;
    };
  }, [hasFixedTask, selectedWorkspaceId, selectedBoardId]);

  const activeSession = state?.session ?? null;

  useEffect(() => {
    if (!activeSession || activeSession.status !== 'RUNNING') return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 250);
    return () => window.clearInterval(timer);
  }, [activeSession]);

  const remainingSeconds = activeSession
    ? computeRemainingSeconds(activeSession, nowMs, serverOffsetMs)
    : workMinutes * 60;

  useEffect(() => {
    if (
      !activeSession ||
      activeSession.status !== 'RUNNING' ||
      remainingSeconds > 0 ||
      notificationPermission !== 'granted' ||
      typeof window === 'undefined' ||
      !('Notification' in window)
    ) {
      return;
    }
    const phaseKey = `${activeSession.id}:${activeSession.phase}:${activeSession.completedWorkCycles}`;
    if (notifiedPhaseRef.current === phaseKey) return;
    notifiedPhaseRef.current = phaseKey;
    try {
      new window.Notification(
        activeSession.phase === 'WORK'
          ? 'Focus block complete'
          : 'Break complete',
        {
          body:
            activeSession.phase === 'WORK'
              ? 'Time for a break. Advance the focus timer when ready.'
              : 'Ready for your next focus block.',
        },
      );
    } catch {
      // Ignore notification delivery errors.
    }
  }, [activeSession, notificationPermission, remainingSeconds]);

  async function runAction(action: () => Promise<FocusTimerStateResponse>) {
    refreshAbortRef.current?.abort();
    refreshSeqRef.current += 1;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const next = await action();
      applyServerState(next, false);
      broadcastFocusSync('state');
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        await refresh(false);
        setNotice('Timer updated in another tab — synced latest state.');
      } else {
        setError(
          err instanceof Error ? err.message : 'Focus timer action failed.',
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSavePreferences(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await focusTimerApi.updatePreferences({
        workMinutes,
        breakMinutes,
      });
      setWorkMinutes(res.preferences.workMinutes);
      setBreakMinutes(res.preferences.breakMinutes);
      setState((prev) =>
        prev ? { ...prev, preferences: res.preferences } : prev,
      );
      setNotice('Focus preferences saved.');
      broadcastFocusSync('state');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not save preferences.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleEnableNotifications() {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    const permission = await window.Notification.requestPermission();
    setNotificationPermission(permission);
  }

  const targetWorkspaceId = propWorkspaceId ?? selectedWorkspaceId;
  const targetTaskId = propTaskId ?? selectedTaskId;
  const pluginEnabled = state?.enabled !== false;

  return (
    <section
      aria-label="Focus timer"
      className="min-w-0 space-y-4 rounded-xl border border-surface-800 bg-surface-900/60 p-4 text-surface-200"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Timer size={16} className="shrink-0 text-surface-400" />
          <h3 className="truncate text-sm font-semibold text-surface-100">
            Focus timer
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {activeSession && (
            <span
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                activeSession.phase === 'WORK'
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                  : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
              }`}
            >
              {activeSession.phase === 'WORK' ? 'Focus' : 'Break'} ·{' '}
              {activeSession.status === 'RUNNING' ? 'Running' : 'Paused'}
            </span>
          )}
          {notificationPermission !== 'unsupported' && (
            <button
              type="button"
              onClick={() => void handleEnableNotifications()}
              disabled={notificationPermission === 'granted'}
              className={secondaryButtonClass}
            >
              {notificationPermission === 'granted' ? (
                <>
                  <Bell size={13} />
                  Alerts on
                </>
              ) : notificationPermission === 'denied' ? (
                <>
                  <BellOff size={13} />
                  Alerts blocked
                </>
              ) : (
                <>
                  <Bell size={13} />
                  Enable alerts
                </>
              )}
            </button>
          )}
        </div>
      </header>

      {loading ? (
        <p
          role="status"
          className="flex items-center gap-2 text-xs text-surface-400"
        >
          <Loader2 size={14} className="animate-spin" />
          Loading focus timer…
        </p>
      ) : !pluginEnabled ? (
        <p className="rounded-lg border border-surface-800 bg-surface-950 p-3 text-xs text-surface-400">
          Enable the Focus timer add-on in Plugins to start focus sessions.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-3 rounded-lg border border-surface-800 bg-surface-950 px-4 py-3">
            <div>
              <p
                aria-live="off"
                className="font-mono text-3xl font-semibold tracking-tight tabular-nums text-surface-100"
              >
                {formatFocusDuration(remainingSeconds)}
              </p>
              <p className="mt-1 text-[11px] text-surface-400">
                {activeSession
                  ? activeSession.status === 'RUNNING' && remainingSeconds === 0
                    ? 'Phase complete — advance when ready'
                    : `Completed work cycles: ${activeSession.completedWorkCycles}`
                  : hasFixedTask
                    ? `Ready for ${taskTitle ?? 'this task'}`
                    : 'Choose an accessible task to start'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!activeSession ? (
                <button
                  type="button"
                  disabled={busy || !targetWorkspaceId || !targetTaskId}
                  onClick={() =>
                    void runAction(() =>
                      focusTimerApi.start({
                        workspaceId: targetWorkspaceId,
                        taskId: targetTaskId,
                        workMinutes,
                        breakMinutes,
                      }),
                    )
                  }
                  className={primaryButtonClass}
                >
                  <Play size={13} />
                  Start focus
                </button>
              ) : (
                <>
                  {activeSession.status === 'RUNNING' ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runAction(() =>
                          focusTimerApi.pause({
                            expectedRevision: activeSession.revision,
                          }),
                        )
                      }
                      className={secondaryButtonClass}
                    >
                      <Pause size={13} />
                      Pause
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runAction(() =>
                          focusTimerApi.resume({
                            expectedRevision: activeSession.revision,
                          }),
                        )
                      }
                      className={primaryButtonClass}
                    >
                      <Play size={13} />
                      Resume
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction(() =>
                        focusTimerApi.nextPhase({
                          expectedRevision: activeSession.revision,
                          sessionId: activeSession.id,
                          expectedPhase: activeSession.phase,
                          expectedCompletedWorkCycles:
                            activeSession.completedWorkCycles,
                          expectedStatus: activeSession.status,
                        }),
                      )
                    }
                    className={secondaryButtonClass}
                  >
                    <SkipForward size={13} />
                    {activeSession.phase === 'WORK'
                      ? remainingSeconds === 0
                        ? 'Start break'
                        : 'Skip to break'
                      : remainingSeconds === 0
                        ? 'Start work'
                        : 'Skip break'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction(() =>
                        focusTimerApi.stop({
                          expectedRevision: activeSession.revision,
                        }),
                      )
                    }
                    className={secondaryButtonClass}
                  >
                    <Square size={13} />
                    Stop
                  </button>
                </>
              )}
            </div>
          </div>

          {!activeSession && !hasFixedTask && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="block min-w-0 text-xs text-surface-400">
                Workspace
                <select
                  aria-label="Focus workspace"
                  disabled={busy || pickerLoading}
                  value={selectedWorkspaceId}
                  onChange={(event) => setSelectedWorkspaceId(event.target.value)}
                  className={fieldClass}
                >
                  <option value="">Select workspace</option>
                  {workspaces.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block min-w-0 text-xs text-surface-400">
                Board
                <select
                  aria-label="Focus board"
                  disabled={busy || !selectedWorkspaceId}
                  value={selectedBoardId}
                  onChange={(event) => setSelectedBoardId(event.target.value)}
                  className={fieldClass}
                >
                  <option value="">Select board</option>
                  {boards.map((board) => (
                    <option key={board.id} value={board.id}>
                      {board.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block min-w-0 text-xs text-surface-400">
                Task
                <select
                  aria-label="Focus task"
                  disabled={busy || !selectedBoardId}
                  value={selectedTaskId}
                  onChange={(event) => setSelectedTaskId(event.target.value)}
                  className={fieldClass}
                >
                  <option value="">Select task</option>
                  {tasks.map((task) => (
                    <option key={task.id} value={task.id}>
                      {task.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          {!compact && (
            <form
              onSubmit={(event) => void handleSavePreferences(event)}
              className="grid grid-cols-1 items-end gap-3 border-t border-surface-800 pt-3 sm:grid-cols-3"
            >
              <label className="block min-w-0 text-xs text-surface-400">
                Focus (minutes)
                <input
                  type="number"
                  min={MIN_WORK_MINUTES}
                  max={MAX_WORK_MINUTES}
                  value={workMinutes}
                  disabled={busy}
                  onChange={(event) =>
                    setWorkMinutes(Number(event.target.value) || MIN_WORK_MINUTES)
                  }
                  className={fieldClass}
                />
              </label>

              <label className="block min-w-0 text-xs text-surface-400">
                Break (minutes)
                <input
                  type="number"
                  min={MIN_BREAK_MINUTES}
                  max={MAX_BREAK_MINUTES}
                  value={breakMinutes}
                  disabled={busy}
                  onChange={(event) =>
                    setBreakMinutes(
                      Number(event.target.value) || MIN_BREAK_MINUTES,
                    )
                  }
                  className={fieldClass}
                />
              </label>

              <button
                type="submit"
                disabled={busy}
                className={secondaryButtonClass}
              >
                Save preferences
              </button>
            </form>
          )}
        </>
      )}

      {notice && (
        <p role="status" className="text-xs text-amber-300">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-red-400">
          {error}
        </p>
      )}
    </section>
  );
}
