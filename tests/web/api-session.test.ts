import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

process.env.NEXT_PUBLIC_API_URL = 'http://localhost:4000/api/v1';
const { api } = await import('../../apps/web/lib/api');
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
});
