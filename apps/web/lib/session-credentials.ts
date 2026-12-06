export function sessionRevision(): string | null {
  return localStorage.getItem('authSessionId');
}

export function beginSession() {
  localStorage.setItem('authSessionId', crypto.randomUUID());
}

export function clearCredentials(notify = true) {
  localStorage.removeItem('accessToken');
  localStorage.removeItem('refreshToken');
  localStorage.removeItem('user');
  localStorage.removeItem('authSessionId');
  if (notify) window.dispatchEvent(new Event('auth:session-invalid'));
}
