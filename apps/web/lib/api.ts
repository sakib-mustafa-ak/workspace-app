import { clearCredentials, sessionRevision } from './session-credentials';

const API_ORIGIN = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
const isDev = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
const BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? (isDev ? `${API_ORIGIN}/api/v1` : 'MISSING_NEXT_PUBLIC_API_URL');

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
  }
}

const expireSession = clearCredentials;

let refreshPromise: Promise<string> | null = null;

async function refreshAccessToken(): Promise<string> {
  if (refreshPromise) return refreshPromise;
  const revision = sessionRevision();
  const refreshToken = localStorage.getItem('refreshToken');
  if (!refreshToken) {
    expireSession();
    throw new ApiError(401, 'SESSION_EXPIRED', 'Please sign in again.');
  }
  const pending = (async () => {
    const res = await fetch(`${BASE_URL}/auth/refresh`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }), signal: AbortSignal.timeout(20_000),
    });
    // A late response from a prior login/logout must not replace the new identity.
    if (sessionRevision() !== revision || localStorage.getItem('refreshToken') !== refreshToken) {
      throw new ApiError(409, 'SESSION_CHANGED', 'Your account changed. Retry this action.');
    }
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        expireSession();
        throw new ApiError(401, 'SESSION_EXPIRED', 'Please sign in again.');
      }
      throw new ApiError(res.status, 'REFRESH_UNAVAILABLE', 'Could not reach your account. Retry shortly.');
    }
    const json = await res.json();
    const payload = json && typeof json === 'object' && 'data' in json ? json.data : json;
    const accessToken = payload.tokens?.accessToken ?? payload.accessToken;
    const newRefresh = payload.tokens?.refreshToken ?? payload.refreshToken;
    if (typeof accessToken !== 'string' || !accessToken) {
      throw new ApiError(502, 'INVALID_REFRESH_RESPONSE', 'Could not refresh your account. Retry shortly.');
    }
    if (sessionRevision() !== revision || localStorage.getItem('refreshToken') !== refreshToken) {
      throw new ApiError(409, 'SESSION_CHANGED', 'Your account changed. Retry this action.');
    }
    localStorage.setItem('accessToken', accessToken);
    if (typeof newRefresh === 'string' && newRefresh) localStorage.setItem('refreshToken', newRefresh);
    return accessToken;
  })();
  refreshPromise = pending;
  try { return await pending; }
  finally { if (refreshPromise === pending) refreshPromise = null; }
}

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

function boundedSignal(signal?: AbortSignal | null): AbortSignal | undefined {
  if (typeof AbortSignal === 'undefined' || typeof AbortSignal.timeout !== 'function') {
    return signal ?? undefined;
  }
  const timeout = AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS);
  if (signal && typeof AbortSignal.any === 'function') {
    return AbortSignal.any([signal, timeout]);
  }
  return signal ?? timeout;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  if (BASE_URL === 'MISSING_NEXT_PUBLIC_API_URL') {
    throw new Error('NEXT_PUBLIC_API_URL is not set. Add your API URL to the deployment environment.');
  }
  const revision = typeof window !== 'undefined' ? sessionRevision() : null;
  const token = typeof window !== 'undefined' ? localStorage.getItem('accessToken') : null;
  const headers = new Headers(options.headers);
  if (!(options.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const send = () => {
    try {
      return fetch(`${BASE_URL}${path}`, {
        ...options,
        headers,
        signal: boundedSignal(options.signal),
      });
    } catch (err) {
      return Promise.reject(err);
    }
  };
  let res: Response;
  try {
    res = await send();
    const isCredentialEntry = path === '/auth/login' || path === '/auth/register';
    if (res.status === 401 && token && !isCredentialEntry) {
      if (sessionRevision() !== revision) throw new ApiError(409, 'SESSION_CHANGED', 'Your account changed. Retry this action.');
      const currentToken = localStorage.getItem('accessToken');
      if (!currentToken) throw new ApiError(401, 'SESSION_EXPIRED', 'Please sign in again.');
      const newToken = currentToken !== token ? currentToken : await refreshAccessToken();
      if (sessionRevision() !== revision) throw new ApiError(409, 'SESSION_CHANGED', 'Your account changed. Retry this action.');
      headers.set('Authorization', `Bearer ${newToken}`);
      res = await send();
      if (res.status === 401 && localStorage.getItem('accessToken') === newToken) expireSession();
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw new ApiError(504, 'REQUEST_TIMEOUT', 'Request timed out. Check your connection and try again.');
    }
    throw err;
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const err = body?.error ?? body;
    throw new ApiError(res.status, err.code || 'UNKNOWN', err.message || body?.message || 'An error occurred', err.details);
  }
  if (res.status === 204) return undefined as T;
  const json = await res.json();
  return json && typeof json === 'object' && 'data' in json && 'success' in json ? json.data as T : json as T;
}

export const api = {
  get: <T>(path: string, options?: RequestInit) => request<T>(path, options),
  post: <T>(path: string, body?: unknown, options?: RequestInit) => request<T>(path, { ...options, method: 'POST', body: body ? JSON.stringify(body) : undefined }),
  postFormData: <T>(path: string, body: FormData) => request<T>(path, { method: 'POST', body }),
  patch: <T>(path: string, body?: unknown) => request<T>(path, { method: 'PATCH', body: body ? JSON.stringify(body) : undefined }),
  put: <T>(path: string, body?: unknown) => request<T>(path, { method: 'PUT', body: body ? JSON.stringify(body) : undefined }),
  delete: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
};
