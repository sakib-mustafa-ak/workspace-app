import { afterEach, describe, expect, it } from 'bun:test';
import {
  broadcastFocusSync,
  computeRemainingSeconds,
  computeServerOffsetMs,
  dispatchFocusLogout,
  FOCUS_TIMER_CHANNEL,
  FOCUS_TIMER_LOGOUT_EVENT,
  FOCUS_TIMER_STORAGE_KEY,
  formatFocusDuration,
  shouldApplyFocusState,
  subscribeFocusSync,
  type FocusSession,
  type FocusTimerStateResponse,
} from '../../apps/web/lib/focus-timer';

const baseSession: FocusSession = {
  id: 'session-1',
  workspaceId: 'ws-1',
  taskId: 'task-1',
  phase: 'WORK',
  status: 'RUNNING',
  workDurationSeconds: 1500,
  breakDurationSeconds: 300,
  elapsedPhaseSeconds: 0,
  phaseStartedAt: '2026-12-10T10:00:00.000Z',
  completedWorkCycles: 0,
  revision: 1,
};

describe('focus timer timestamp math and sync helpers', () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalBroadcastChannel = globalThis.BroadcastChannel;

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: originalWindow,
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: originalDocument,
    });
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      configurable: true,
      writable: true,
      value: originalBroadcastChannel,
    });
  });

  it('computes server clock offset and falls back to 0 on invalid timestamps', () => {
    const clientNow = Date.parse('2026-12-10T10:00:00.000Z');
    expect(computeServerOffsetMs('2026-12-10T10:00:05.000Z', clientNow)).toBe(5000);
    expect(computeServerOffsetMs('2026-12-10T09:59:57.000Z', clientNow)).toBe(-3000);
    expect(computeServerOffsetMs('not-a-date', clientNow)).toBe(0);
  });

  it('calculates remaining seconds from UTC timestamps across reload and clock skew', () => {
    const nowMs = Date.parse('2026-12-10T10:01:30.000Z');
    // 90 seconds elapsed + 60 seconds prior elapsed = 150 seconds total elapsed -> 1350 remaining.
    expect(
      computeRemainingSeconds(
        { ...baseSession, elapsedPhaseSeconds: 60 },
        nowMs,
        0,
      ),
    ).toBe(1350);

    // Server clock is 10s ahead of client clock -> 100s elapsed -> 1400 remaining.
    expect(
      computeRemainingSeconds(baseSession, nowMs, 10_000),
    ).toBe(1400);

    // Clamps at 0 when expired.
    expect(
      computeRemainingSeconds(
        baseSession,
        Date.parse('2026-12-10T10:40:00.000Z'),
        0,
      ),
    ).toBe(0);
  });

  it('freezes remaining seconds when paused and uses break duration in BREAK phase', () => {
    const paused: FocusSession = {
      ...baseSession,
      status: 'PAUSED',
      phaseStartedAt: null,
      elapsedPhaseSeconds: 320,
    };
    expect(
      computeRemainingSeconds(
        paused,
        Date.parse('2026-12-10T12:00:00.000Z'),
        0,
      ),
    ).toBe(1180);

    const breakRunning: FocusSession = {
      ...baseSession,
      phase: 'BREAK',
      elapsedPhaseSeconds: 0,
      phaseStartedAt: '2026-12-10T10:00:00.000Z',
    };
    expect(
      computeRemainingSeconds(
        breakRunning,
        Date.parse('2026-12-10T10:02:00.000Z'),
        0,
      ),
    ).toBe(180);
  });

  it('formats durations as MM:SS', () => {
    expect(formatFocusDuration(0)).toBe('00:00');
    expect(formatFocusDuration(-5)).toBe('00:00');
    expect(formatFocusDuration(65)).toBe('01:05');
    expect(formatFocusDuration(1500)).toBe('25:00');
    expect(formatFocusDuration(7200)).toBe('120:00');
  });

  it('syncs across tabs via BroadcastChannel, storage, visibilitychange, and logout events', () => {
    const windowListeners = new Map<string, Set<(event: unknown) => void>>();
    const docListeners = new Map<string, Set<() => void>>();
    const channels: Array<{
      name: string;
      listeners: Set<(e: { data: unknown }) => void>;
      closed: boolean;
    }> = [];
    const storageMap = new Map<string, string>();

    class FakeBroadcastChannel {
      listeners = new Set<(e: { data: unknown }) => void>();
      closed = false;
      constructor(public name: string) {
        channels.push(this);
      }
      addEventListener(_type: string, fn: (e: { data: unknown }) => void) {
        this.listeners.add(fn);
      }
      removeEventListener(_type: string, fn: (e: { data: unknown }) => void) {
        this.listeners.delete(fn);
      }
      postMessage(data: unknown) {
        for (const ch of channels) {
          if (ch !== this && !ch.closed && ch.name === this.name) {
            for (const fn of ch.listeners) fn({ data });
          }
        }
      }
      close() {
        this.closed = true;
      }
    }

    Object.defineProperty(globalThis, 'BroadcastChannel', {
      configurable: true,
      writable: true,
      value: FakeBroadcastChannel as unknown as typeof BroadcastChannel,
    });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        localStorage: {
          setItem: (k: string, v: string) => storageMap.set(k, v),
          getItem: (k: string) => storageMap.get(k) ?? null,
        },
        addEventListener: (type: string, fn: (event: unknown) => void) => {
          if (!windowListeners.has(type)) windowListeners.set(type, new Set());
          windowListeners.get(type)!.add(fn);
        },
        removeEventListener: (type: string, fn: (event: unknown) => void) => {
          windowListeners.get(type)?.delete(fn);
        },
        dispatchEvent: (event: { type: string }) => {
          for (const fn of windowListeners.get(event.type) ?? []) fn(event);
          return true;
        },
      } as unknown as Window & typeof globalThis,
    });

    let docHidden = false;
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        get hidden() {
          return docHidden;
        },
        addEventListener: (type: string, fn: () => void) => {
          if (!docListeners.has(type)) docListeners.set(type, new Set());
          docListeners.get(type)!.add(fn);
        },
        removeEventListener: (type: string, fn: () => void) => {
          docListeners.get(type)?.delete(fn);
        },
      } as unknown as Document,
    });

    let syncCount = 0;
    let logoutCount = 0;
    const unsubscribe = subscribeFocusSync({
      onSync: () => {
        syncCount += 1;
      },
      onLogout: () => {
        logoutCount += 1;
      },
    });

    expect(channels[0]?.name).toBe(FOCUS_TIMER_CHANNEL);

    // BroadcastChannel sync
    broadcastFocusSync('state');
    expect(syncCount).toBe(1);
    expect(storageMap.has(FOCUS_TIMER_STORAGE_KEY)).toBe(true);

    // Storage event sync
    for (const fn of windowListeners.get('storage') ?? []) {
      fn({
        key: FOCUS_TIMER_STORAGE_KEY,
        newValue: JSON.stringify({ type: 'state' }),
      });
    }
    expect(syncCount).toBe(2);

    // Visibility change sync only when visible
    docHidden = true;
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    expect(syncCount).toBe(2);
    docHidden = false;
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    expect(syncCount).toBe(3);

    // Logout event triggers onLogout locally and across tabs
    dispatchFocusLogout();
    expect(logoutCount).toBe(2);

    // Same-nonce BroadcastChannel + storage event is deduplicated to 1 sync
    const syncBeforeDup = syncCount;
    const dupMsg = { type: 'state', ts: Date.now(), nonce: 'dup-nonce-1' };
    channels[0]?.postMessage(dupMsg);
    for (const fn of windowListeners.get('storage') ?? []) {
      fn({ key: FOCUS_TIMER_STORAGE_KEY, newValue: JSON.stringify(dupMsg) });
    }
    expect(syncCount).toBe(syncBeforeDup + 1);

    // Cleanup removes all listeners and closes BroadcastChannel
    unsubscribe();
    expect(channels[0]?.closed).toBe(true);
    expect(windowListeners.get(FOCUS_TIMER_LOGOUT_EVENT)?.size ?? 0).toBe(0);
    expect(docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
  });

  it('rejects stale focus session revisions for the same session', () => {
    const rev2: FocusTimerStateResponse = {
      session: { ...baseSession, revision: 2 },
      accessRevoked: false,
      enabled: true,
      serverNow: '2026-12-10T10:00:10.000Z',
      preferences: { workMinutes: 25, breakMinutes: 5 },
    };
    const rev1: FocusTimerStateResponse = {
      ...rev2,
      session: { ...baseSession, revision: 1 },
      serverNow: '2026-12-10T10:00:05.000Z',
    };
    const rev3: FocusTimerStateResponse = {
      ...rev2,
      session: { ...baseSession, revision: 3 },
      serverNow: '2026-12-10T10:00:15.000Z',
    };

    expect(shouldApplyFocusState(rev2, rev1)).toBe(false);
    expect(shouldApplyFocusState(rev2, rev2)).toBe(true);
    expect(shouldApplyFocusState(rev2, rev3)).toBe(true);
  });
});
