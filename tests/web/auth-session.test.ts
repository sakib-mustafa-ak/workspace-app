import { describe, expect, it } from 'bun:test';
import { AuthSession, resolvePostLoginRoute } from '../../apps/web/lib/auth-session';
import type { User } from '../../apps/web/lib/auth';

const user = { id: 'account-a', emailVerifiedAt: '2026-12-01' } as User;
function setup(loadUser = async () => user) {
  let token: string | null = 'test-session';
  let loads = 0;
  let cleared = 0;
  let revision: string | null = 'session-a';
  const saved: User[] = [];
  const session = new AuthSession({
    loadUser: async () => { loads++; return loadUser(); },
    getAccessToken: () => token,
    persistUser: (value) => saved.push(value),
    clearCredentials: () => { token = null; cleared++; },
    getSessionRevision: () => revision,
  });
  return { session, saved, loads: () => loads, cleared: () => cleared, setToken: (value: string | null) => { token = value; }, setRevision: (value: string | null) => { revision = value; } };
}

describe('persistent authentication session', () => {
  it('deduplicates initial validation and reuses it across navigation/mounts', async () => {
    const s = setup();
    await Promise.all([s.session.initialize(), s.session.initialize()]);
    await s.session.initialize();
    expect(s.loads()).toBe(1);
    expect(s.session.getSnapshot()).toMatchObject({ user, loading: false, error: null });
  });

  it('does not trust local profile data or request an account without a token', async () => {
    const s = setup(); s.setToken(null);
    await s.session.initialize();
    expect(s.loads()).toBe(0);
    expect(s.session.getSnapshot().user).toBeNull();
  });

  it('retains credentials on a transient failure and supports retry', async () => {
    let failed = true;
    const s = setup(async () => { if (failed) throw new TypeError('Network failed'); return user; });
    await s.session.initialize();
    expect(s.session.getSnapshot()).toMatchObject({ loading: false, user: null });
    expect(s.session.getSnapshot().error).toBeTruthy();
    expect(s.cleared()).toBe(0);
    failed = false; await s.session.refresh();
    expect(s.session.getSnapshot().user).toEqual(user);
  });

  it('keeps a validated account visible during refresh', async () => {
    let resolve!: (value: User) => void;
    const s = setup(() => new Promise<User>((done) => { resolve = done; }));
    s.session.accept(user);
    const refresh = s.session.refresh();
    expect(s.session.getSnapshot()).toMatchObject({ user, loading: false });
    resolve(user); await refresh;
  });

  it('cannot resurrect a logged-out account from an old request', async () => {
    let resolve!: (value: User) => void;
    const s = setup(() => new Promise<User>((done) => { resolve = done; }));
    const pending = s.session.initialize();
    s.session.clear(); resolve(user); await pending;
    expect(s.session.getSnapshot().user).toBeNull();
    expect(s.saved).toHaveLength(0);
  });

  it('cannot overwrite a newly signed-in account with an old account response', async () => {
    let resolve!: (value: User) => void;
    const s = setup(() => new Promise<User>((done) => { resolve = done; }));
    const pending = s.session.initialize();
    const other = { ...user, id: 'account-b' };
    s.session.accept(other); resolve(user); await pending;
    expect(s.session.getSnapshot().user?.id).toBe('account-b');
    expect(s.saved).toEqual([other]);
  });

  it.each([401, 403])('invalidates a rejected account (%s) rather than offering access', async (status) => {
    const s = setup(async () => { throw { status }; });
    await s.session.initialize();
    expect(s.session.getSnapshot()).toMatchObject({ user: null, loading: false, error: null });
    expect(s.cleared()).toBe(1);
  });

  it('hides the old account until changed credentials are validated', async () => {
    let resolve!: (value: User) => void;
    const s = setup(() => new Promise<User>((done) => { resolve = done; }));
    s.session.accept(user);
    const pending = s.session.credentialsChanged();
    expect(s.session.getSnapshot()).toMatchObject({ user: null, loading: true });
    resolve({ ...user, id: 'account-b' }); await pending;
    expect(s.session.getSnapshot().user?.id).toBe('account-b');
  });

  it('supersedes pending refresh when impersonation changes the session revision', async () => {
    const resolvers: Array<(value: User) => void> = [];
    const s = setup(() => new Promise<User>((done) => { resolvers.push(done); }));
    s.session.accept(user);
    const old = s.session.refresh();
    s.setRevision('impersonated-session');
    const next = s.session.refresh();
    expect(s.session.getSnapshot()).toMatchObject({ user: null, loading: true });
    resolvers[0](user); await old;
    const other = { ...user, id: 'impersonated-account' };
    resolvers[1](other); await next;
    expect(s.session.getSnapshot().user).toEqual(other);
  });

  it('routes post-login based on verification and workspace list without treating errors as empty', async () => {
    expect(
      await resolvePostLoginRoute({ emailVerifiedAt: null }, async () => [{ id: 'w1' }]),
    ).toBe('/auth/check-email');

    expect(
      await resolvePostLoginRoute({ emailVerifiedAt: '2026-12-01' }, async () => []),
    ).toBe('/onboarding');

    expect(
      await resolvePostLoginRoute({ emailVerifiedAt: '2026-12-01' }, async () => [{ id: 'w1' }]),
    ).toBe('/dashboard');

    // A failed workspace-list request must NOT redirect to /onboarding
    expect(
      await resolvePostLoginRoute({ emailVerifiedAt: '2026-12-01' }, async () => {
        throw new Error('503 Service Unavailable');
      }),
    ).toBe('/dashboard');
  });

  it('clears local credentials and user state without triggering a user reload', async () => {
    const s = setup();
    s.session.accept(user);
    s.session.clear();
    expect(s.cleared()).toBe(1);
    expect(s.loads()).toBe(0);
    expect(s.session.getSnapshot()).toEqual({ user: null, loading: false, error: null });
  });
});
