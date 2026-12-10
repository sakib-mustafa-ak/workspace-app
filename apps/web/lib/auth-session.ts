import type { User } from './auth';

type Snapshot = { user: User | null; loading: boolean; error: string | null };
type Dependencies = {
  loadUser: () => Promise<User>;
  getAccessToken: () => string | null;
  persistUser: (user: User) => void;
  clearCredentials: () => void;
  getSessionRevision?: () => string | null;
};

/** Only server responses enter this store; persisted profiles never grant access. */
export class AuthSession {
  private snapshot: Snapshot = { user: null, loading: true, error: null };
  private listeners = new Set<() => void>();
  private initialized = false;
  private generation = 0;
  private pending: Promise<void> | null = null;
  private revision: string | null | undefined;

  constructor(private readonly dependencies: Dependencies) {}

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(snapshot: Snapshot) {
    this.snapshot = snapshot;
    this.listeners.forEach((listener) => listener());
  }

  initialize = (): Promise<void> => {
    if (this.initialized) return this.pending ?? Promise.resolve();
    this.initialized = true;
    return this.refresh();
  };

  accept = (user: User) => {
    this.generation++;
    this.pending = null;
    this.initialized = true;
    this.dependencies.persistUser(user);
    this.revision = this.dependencies.getSessionRevision?.();
    this.publish({ user, loading: false, error: null });
  };

  clear = () => {
    this.generation++;
    this.pending = null;
    this.initialized = true;
    this.dependencies.clearCredentials();
    this.publish({ user: null, loading: false, error: null });
  };

  /** A storage event means the current in-memory identity must be revalidated. */
  credentialsChanged = () => {
    this.generation++;
    this.pending = null;
    this.publish({ user: null, loading: true, error: null });
    return this.refresh();
  };

  refresh = (): Promise<void> => {
    const revision = this.dependencies.getSessionRevision?.();
    if (revision !== this.revision) {
      this.revision = revision;
      this.generation++;
      this.pending = null;
      this.publish({ user: null, loading: true, error: null });
    }
    if (this.pending) return this.pending;
    const token = this.dependencies.getAccessToken();
    if (!token) {
      this.publish({ user: null, loading: false, error: null });
      return Promise.resolve();
    }
    const generation = ++this.generation;
    this.publish({ ...this.snapshot, loading: !this.snapshot.user, error: null });
    const pending = this.dependencies.loadUser().then((user) => {
      if (generation !== this.generation) return;
      if (revision !== this.dependencies.getSessionRevision?.()) {
        this.pending = null;
        void this.credentialsChanged();
        return;
      }
      this.dependencies.persistUser(user);
      this.revision = this.dependencies.getSessionRevision?.();
      this.publish({ user, loading: false, error: null });
    }).catch((error: unknown) => {
      if (generation !== this.generation) return;
      if (error && typeof error === 'object' && 'status' in error && (error.status === 401 || error.status === 403)) {
        this.clear();
      } else {
        this.publish({ ...this.snapshot, loading: false, error: 'Could not reach your account. Check your connection and retry.' });
      }
    }).finally(() => {
      if (generation === this.generation) this.pending = null;
    });
    this.pending = pending;
    return pending;
  };
}

export async function resolvePostLoginRoute(
  user: Pick<User, 'emailVerifiedAt'>,
  listWorkspaces: () => Promise<unknown[]>,
): Promise<'/auth/check-email' | '/onboarding' | '/dashboard'> {
  if (!user.emailVerifiedAt) {
    return '/auth/check-email';
  }
  try {
    const workspaces = await listWorkspaces();
    return workspaces.length === 0 ? '/onboarding' : '/dashboard';
  } catch {
    // Transient workspace-fetch errors must not misclassify an existing user as needing onboarding.
    return '/dashboard';
  }
}
