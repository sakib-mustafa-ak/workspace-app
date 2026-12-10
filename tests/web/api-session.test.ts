import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

process.env.NEXT_PUBLIC_API_URL = 'http://localhost:4000/api/v1';
const { api } = await import('../../apps/web/lib/api');
const { changePassword } = await import('../../apps/web/lib/auth');
const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;
const originalStorage = globalThis.localStorage;
let values: Map<string, string>;
let invalidations = 0;

beforeEach(() => {
  values = new Map([['accessToken', 'expired'], ['refreshToken', 'refresh-a'], ['authSessionId', 'session-a'], ['user', '{}']]);
  invalidations = 0;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { dispatchEvent: () => { invalidations++; } } });
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: originalStorage });
});
const json = (data: unknown, status = 200) => Response.json(data, { status });
const unauthorized = () => json({ message: 'Expired' }, 401);

describe('HTTP session handling', () => {
  it('shares one refresh across simultaneous JSON and upload requests', async () => {
    let refreshes = 0;
    globalThis.fetch = (async (url, options) => {
      if (String(url).endsWith('/auth/refresh')) {
        refreshes++; await Bun.sleep(10);
        return json({ success: true, data: { tokens: { accessToken: 'fresh', refreshToken: 'refresh-b' } } });
      }
      if (new Headers(options?.headers).get('Authorization') !== 'Bearer fresh') return unauthorized();
      if (options?.body instanceof FormData) expect(new Headers(options.headers).has('Content-Type')).toBe(false);
      return json({ success: true, data: { ok: true } });
    }) as typeof fetch;
    expect(await Promise.all([api.get('/tasks'), api.postFormData('/uploads', new FormData())])).toEqual([{ ok: true }, { ok: true }]);
    expect(refreshes).toBe(1);
    expect(invalidations).toBe(0);
  });

  it.each([503, 429])('preserves credentials when refresh returns %s', async (status) => {
    globalThis.fetch = (async (url) => String(url).endsWith('/auth/refresh') ? json({}, status) : unauthorized()) as typeof fetch;
    await expect(api.get('/tasks')).rejects.toMatchObject({ status });
    expect(values.get('refreshToken')).toBe('refresh-a');
    expect(invalidations).toBe(0);
  });

  it('preserves credentials when refresh loses the network', async () => {
    globalThis.fetch = (async (url) => { if (String(url).endsWith('/auth/refresh')) throw new TypeError('Offline'); return unauthorized(); }) as typeof fetch;
    await expect(api.get('/tasks')).rejects.toThrow('Offline');
    expect(values.get('refreshToken')).toBe('refresh-a');
    expect(invalidations).toBe(0);
  });

  it('clears the entire session on rejected refresh credentials', async () => {
    globalThis.fetch = (async () => unauthorized()) as typeof fetch;
    await expect(api.get('/tasks')).rejects.toMatchObject({ status: 401 });
    expect(values.size).toBe(0);
    expect(invalidations).toBe(1);
  });

  it('never repeats account A mutations under account B after a late 401', async () => {
    let release!: (response: Response) => void;
    let calls = 0;
    globalThis.fetch = (() => { calls++; return new Promise<Response>((resolve) => { release = resolve; }); }) as typeof fetch;
    const result = api.post('/tasks', { title: 'Private A task' });
    values.set('accessToken', 'account-b'); values.set('refreshToken', 'refresh-b'); values.set('authSessionId', 'session-b');
    release(unauthorized());
    await expect(result).rejects.toMatchObject({ status: 409, code: 'SESSION_CHANGED' });
    expect(calls).toBe(1);
    expect(values.get('accessToken')).toBe('account-b');
  });

  it('does not restore credentials after logout while refresh is pending', async () => {
    let release!: (response: Response) => void;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    globalThis.fetch = (async (url) => {
      if (String(url).endsWith('/auth/refresh')) { started(); return new Promise<Response>((resolve) => { release = resolve; }); }
      return unauthorized();
    }) as typeof fetch;
    const result = api.get('/tasks'); await ready;
    values.clear(); release(json({ accessToken: 'late', refreshToken: 'late-refresh' }));
    await expect(result).rejects.toMatchObject({ code: 'SESSION_CHANGED' });
    expect(values.size).toBe(0);
  });

  it('does not refresh an incorrect sign-in attempt', async () => {
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return unauthorized(); }) as typeof fetch;
    await expect(api.post('/auth/login', { email: 'test@example.test' })).rejects.toMatchObject({ status: 401 });
    expect(calls).toBe(1);
    expect(invalidations).toBe(0);
  });

  it('bounds hung requests with a timeout error without clearing credentials', async () => {
    globalThis.fetch = (async () => {
      const err = new Error('The operation timed out.');
      err.name = 'TimeoutError';
      throw err;
    }) as typeof fetch;
    await expect(api.get('/auth/me')).rejects.toMatchObject({
      status: 504,
      code: 'REQUEST_TIMEOUT',
    });
    expect(values.get('refreshToken')).toBe('refresh-a');
    expect(invalidations).toBe(0);
  });

  it('keeps credentials intact when change-password rejects wrong current password (400)', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return json(
        {
          success: false,
          message: 'Current password is incorrect.',
          error: { code: 'AUTH.INVALID_CURRENT_PASSWORD' },
        },
        400,
      );
    }) as typeof fetch;
    await expect(changePassword('wrong-password', 'StrongPass123!')).rejects.toMatchObject({
      status: 400,
      code: 'AUTH.INVALID_CURRENT_PASSWORD',
      message: 'Current password is incorrect.',
    });
    expect(calls).toBe(1);
    expect(values.get('accessToken')).toBe('expired');
    expect(values.get('refreshToken')).toBe('refresh-a');
    expect(invalidations).toBe(0);
  });

  it('keeps credentials intact when change-password is forbidden for impersonation (403)', async () => {
    globalThis.fetch = (async () =>
      json(
        {
          success: false,
          message: 'Impersonation sessions cannot change passwords.',
          error: { code: 'AUTH.FORBIDDEN' },
        },
        403,
      )) as typeof fetch;
    await expect(changePassword('OldPass123!', 'StrongPass123!')).rejects.toMatchObject({
      status: 403,
      code: 'AUTH.FORBIDDEN',
    });
    expect(values.get('refreshToken')).toBe('refresh-a');
    expect(invalidations).toBe(0);
  });

  it('unwraps change-password success payload with revoked sessions and reauth flag', async () => {
    let sentBody: unknown;
    globalThis.fetch = (async (_url, options) => {
      sentBody = JSON.parse(String(options?.body ?? '{}'));
      return json({
        success: true,
        message: 'Request successful.',
        data: { revokedSessionIds: ['sess-1', 'sess-2'], requiresReauthentication: true },
      });
    }) as typeof fetch;
    const result = await changePassword('CurrentPass1!', 'NewStrongPass1!');
    expect(sentBody).toEqual({
      currentPassword: 'CurrentPass1!',
      newPassword: 'NewStrongPass1!',
    });
    expect(result).toEqual({
      revokedSessionIds: ['sess-1', 'sess-2'],
      requiresReauthentication: true,
    });
  });
});
