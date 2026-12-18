import { api } from './api';

export const FOCUS_TIMER_CHANNEL = 'workspace-focus-timer';
export const FOCUS_TIMER_STORAGE_KEY = 'workspace-focus-timer:sync';
export const FOCUS_TIMER_LOGOUT_EVENT = 'focus-timer:logout';

export const MIN_WORK_MINUTES = 5;
export const MAX_WORK_MINUTES = 120;
export const MIN_BREAK_MINUTES = 1;
export const MAX_BREAK_MINUTES = 60;

export type FocusPhase = 'WORK' | 'BREAK';
export type FocusSessionStatus = 'RUNNING' | 'PAUSED';

export type FocusPreferences = {
  workMinutes: number;
  breakMinutes: number;
};

export type FocusSession = {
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
};

export type FocusTimerStateResponse = {
  session: FocusSession | null;
  accessRevoked: boolean;
  enabled?: boolean;
  serverNow: string;
  preferences: FocusPreferences;
  lastTransition?: 'completed' | 'skipped';
};

export function computeServerOffsetMs(
  serverNowIso: string,
  clientNowMs = Date.now(),
): number {
  const parsed = Date.parse(serverNowIso);
  if (!Number.isFinite(parsed)) return 0;
  return parsed - clientNowMs;
}

export function computeRemainingSeconds(
  session: FocusSession,
  nowMs = Date.now(),
  serverOffsetMs = 0,
): number {
  const totalSeconds =
    session.phase === 'WORK'
      ? session.workDurationSeconds
      : session.breakDurationSeconds;

  if (session.status !== 'RUNNING' || !session.phaseStartedAt) {
    return Math.max(0, totalSeconds - session.elapsedPhaseSeconds);
  }

  const startedMs = Date.parse(session.phaseStartedAt);
  if (!Number.isFinite(startedMs)) {
    return Math.max(0, totalSeconds - session.elapsedPhaseSeconds);
  }

  const adjustedNowMs = nowMs + serverOffsetMs;
  const liveElapsedSeconds = Math.max(
    0,
    Math.floor((adjustedNowMs - startedMs) / 1000),
  );
  return Math.max(
    0,
    totalSeconds - (session.elapsedPhaseSeconds + liveElapsedSeconds),
  );
}

export function formatFocusDuration(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function broadcastFocusSync(type: 'state' | 'logout' = 'state'): void {
  const message = { type, ts: Date.now(), nonce: Math.random().toString(36).slice(2) };
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const channel = new BroadcastChannel(FOCUS_TIMER_CHANNEL);
      channel.postMessage(message);
      channel.close();
    } catch {
      // Ignore environments where BroadcastChannel is unavailable or restricted.
    }
  }
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      window.localStorage.setItem(FOCUS_TIMER_STORAGE_KEY, JSON.stringify(message));
    } catch {
      // Ignore storage quota / private mode errors.
    }
  }
}

export function dispatchFocusLogout(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(FOCUS_TIMER_LOGOUT_EVENT));
  }
  broadcastFocusSync('logout');
}

export function shouldApplyFocusState(
  current: FocusTimerStateResponse | null,
  incoming: FocusTimerStateResponse,
): boolean {
  if (!current?.session || !incoming.session) return true;
  if (current.session.id === incoming.session.id) {
    return incoming.session.revision >= current.session.revision;
  }
  const currentServerMs = Date.parse(current.serverNow);
  const incomingServerMs = Date.parse(incoming.serverNow);
  if (Number.isFinite(currentServerMs) && Number.isFinite(incomingServerMs)) {
    return incomingServerMs >= currentServerMs;
  }
  return true;
}

export function subscribeFocusSync(handlers: {
  onSync: () => void;
  onLogout: () => void;
}): () => void {
  const cleanups: Array<() => void> = [];
  const seenNonces = new Set<string>();

  const deliver = (type: string | undefined, nonce?: string) => {
    if (nonce) {
      if (seenNonces.has(nonce)) return;
      seenNonces.add(nonce);
      if (seenNonces.size > 50) {
        const first = seenNonces.values().next().value;
        if (first) seenNonces.delete(first);
      }
    }
    if (type === 'logout') handlers.onLogout();
    else handlers.onSync();
  };

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const channel = new BroadcastChannel(FOCUS_TIMER_CHANNEL);
      const onMessage = (event: MessageEvent<{ type?: string; nonce?: string }>) => {
        deliver(event.data?.type, event.data?.nonce);
      };
      channel.addEventListener('message', onMessage);
      cleanups.push(() => {
        channel.removeEventListener('message', onMessage);
        channel.close();
      });
    } catch {
      // Ignore unsupported BroadcastChannel environments.
    }
  }

  if (typeof window !== 'undefined') {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== FOCUS_TIMER_STORAGE_KEY || !event.newValue) return;
      try {
        const parsed = JSON.parse(event.newValue) as { type?: string; nonce?: string };
        deliver(parsed.type, parsed.nonce);
      } catch {
        handlers.onSync();
      }
    };
    const onLogoutEvent = () => handlers.onLogout();

    window.addEventListener('storage', onStorage);
    window.addEventListener(FOCUS_TIMER_LOGOUT_EVENT, onLogoutEvent);
    cleanups.push(() => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(FOCUS_TIMER_LOGOUT_EVENT, onLogoutEvent);
    });
  }

  if (typeof document !== 'undefined') {
    const onVisibility = () => {
      if (!document.hidden) handlers.onSync();
    };
    document.addEventListener('visibilitychange', onVisibility);
    cleanups.push(() => {
      document.removeEventListener('visibilitychange', onVisibility);
    });
  }

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}

export const focusTimerApi = {
  current: (options?: { signal?: AbortSignal }) =>
    api.get<FocusTimerStateResponse>('/plugins/focus/current', options),
  updatePreferences: (data: FocusPreferences) =>
    api.put<{ preferences: FocusPreferences }>('/plugins/focus/preferences', data),
  start: (data: {
    workspaceId: string;
    taskId: string;
    workMinutes?: number;
    breakMinutes?: number;
  }) => api.post<FocusTimerStateResponse>('/plugins/focus/start', data),
  pause: (options?: { signal?: AbortSignal; expectedRevision?: number }) =>
    api.post<FocusTimerStateResponse>(
      '/plugins/focus/pause',
      options?.expectedRevision !== undefined
        ? { expectedRevision: options.expectedRevision }
        : undefined,
      options?.signal ? { signal: options.signal } : undefined,
    ),
  resume: (expected?: { expectedRevision?: number }) =>
    api.post<FocusTimerStateResponse>('/plugins/focus/resume', expected ?? {}),
  nextPhase: (expected?: {
    expectedRevision?: number;
    sessionId?: string;
    expectedPhase?: FocusPhase;
    expectedCompletedWorkCycles?: number;
    expectedStatus?: FocusSessionStatus;
  }) => api.post<FocusTimerStateResponse>('/plugins/focus/next-phase', expected ?? {}),
  stop: (expected?: { expectedRevision?: number }) =>
    api.post<FocusTimerStateResponse>('/plugins/focus/stop', expected ?? {}),
};
