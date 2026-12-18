'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  useCallback,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';

import {
  getMe,
  login as apiLogin,
  register as apiRegister,
  logout as apiLogout,
  storeUser,
  type User,
} from '@/lib/auth';
import { clearCredentials, sessionRevision } from '@/lib/session-credentials';
import { AuthSession, resolvePostLoginRoute } from '@/lib/auth-session';
import { dispatchFocusLogout, focusTimerApi } from '@/lib/focus-timer';
import { workspacesApi } from '@/lib/workspaces';

const session = new AuthSession({
  loadUser: getMe,
  getAccessToken: () => localStorage.getItem('accessToken'),
  persistUser: storeUser,
  clearCredentials: () => clearCredentials(false),
  getSessionRevision: sessionRevision,
});
const serverSnapshot = { user: null, loading: true, error: null };

type AuthContextType = {
  user: User | null;
  loading: boolean;
  error: string | null;
  loginRedirectPath: string | null;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, name: string) => Promise<void>;
  logout: () => Promise<void>;
  endLocalSession: (redirectTo?: string) => void;
  refreshUser: () => Promise<void>;
};

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const { user, loading, error } = useSyncExternalStore(session.subscribe, session.getSnapshot, () => serverSnapshot);
  const [signingOut, setSigningOut] = useState(false);
  const [loginRedirectPath, setLoginRedirectPath] = useState<string | null>(null);
  const router = useRouter();

  useEffect(() => {
    if (user) setLoginRedirectPath(null);
  }, [user]);

  useEffect(() => {
    void session.initialize();
    const onInvalid = () => session.clear();
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea === localStorage && (event.key === 'authSessionId' || (event.key === 'accessToken' && event.newValue === null) || event.key === null)) void session.credentialsChanged();
    };
    window.addEventListener('auth:session-invalid', onInvalid);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('auth:session-invalid', onInvalid);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      setLoginRedirectPath(null);
      const res = await apiLogin(email, password);
      session.accept(res.user);

      const destination = await resolvePostLoginRoute(res.user, () =>
        workspacesApi.list(),
      );
      router.push(destination);
    },
    [router],
  );

  const refreshUser = session.refresh;

  const register = useCallback(
    async (email: string, password: string, name: string) => {
      setLoginRedirectPath(null);
      const res = await apiRegister(email, password, name);
      session.accept(res.user);
      const destination = await resolvePostLoginRoute(res.user, () =>
        workspacesApi.list(),
      );
      router.push(destination);
    },
    [router],
  );

  const endLocalSession = useCallback(
    (redirectTo = '/auth/login') => {
      dispatchFocusLogout();
      setLoginRedirectPath(redirectTo);
      session.clear();
      router.replace(redirectTo);
    },
    [router],
  );

  const logout = useCallback(async () => {
    if (signingOut) return;
    setSigningOut(true);
    setLoginRedirectPath('/auth/login');
    try {
      if (typeof window !== 'undefined' && window.localStorage.getItem('accessToken')) {
        const signal =
          typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(1500)
            : undefined;
        void focusTimerApi.pause({ signal }).catch(() => {});
      }
      dispatchFocusLogout();
      const pending = apiLogout().catch(() => {});
      session.clear();
      router.push('/auth/login');
      await pending;
    } finally {
      setSigningOut(false);
    }
  }, [router, signingOut]);

  return (
    <AuthContext.Provider value={{ user, loading, error, loginRedirectPath, login, register, logout, endLocalSession, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
