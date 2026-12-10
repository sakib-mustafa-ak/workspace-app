'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { ApiError, api } from '@/lib/api';
import { changePassword } from '@/lib/auth';
import { useAuth } from '@/contexts/auth-context';
import { Loader2, Laptop, RefreshCw, Shield } from 'lucide-react';
import { useToast } from '@/contexts/toast-context';

type Session = {
  id: string;
  deviceName: string | null;
  browser: string | null;
  ip: string | null;
  lastActiveAt: string;
  createdAt: string;
  isCurrent: boolean;
};

const PASSWORD_COMPLEXITY_RE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).+$/;

export function SecurityTab() {
  const { endLocalSession } = useAuth();
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [saving, setSaving] = useState(false);
  const [pwError, setPwError] = useState('');

  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState('');
  const [revoking, setRevoking] = useState<string | null>(null);
  const sessionsReqRef = useRef(0);
  const toast = useToast();

  const loadSessions = useCallback(async () => {
    const reqId = ++sessionsReqRef.current;
    setSessionsLoading(true);
    setSessionsError('');
    try {
      const list = await api.get<Session[]>('/auth/sessions');
      if (reqId === sessionsReqRef.current) setSessions(list);
    } catch (err: unknown) {
      if (reqId === sessionsReqRef.current) {
        setSessionsError(
          err instanceof Error ? err.message : 'Could not load active sessions. Please try again.',
        );
      }
    } finally {
      if (reqId === sessionsReqRef.current) setSessionsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
    const ref = sessionsReqRef;
    return () => {
      ref.current++;
    };
  }, [loadSessions]);

  async function handleChangePw(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setPwError('');

    if (!currentPw) {
      setPwError('Enter your current password.');
      return;
    }
    if (newPw !== confirmPw) {
      setPwError('Passwords do not match.');
      return;
    }
    if (newPw.length < 12) {
      setPwError('Password must be at least 12 characters.');
      return;
    }
    if (!PASSWORD_COMPLEXITY_RE.test(newPw)) {
      setPwError('Password must include lowercase, uppercase, a digit, and a symbol.');
      return;
    }

    setSaving(true);
    try {
      await changePassword(currentPw, newPw);
      setCurrentPw('');
      setNewPw('');
      setConfirmPw('');
      endLocalSession('/auth/login?passwordChanged=1');
    } catch (err: unknown) {
      if (err instanceof ApiError && err.code === 'AUTH.INVALID_CURRENT_PASSWORD') {
        setPwError(err.message || 'Current password is incorrect.');
      } else {
        setPwError(err instanceof Error ? err.message : 'Failed to change password.');
      }
    } finally {
      setSaving(false);
    }
  }

  async function revokeSession(id: string) {
    setRevoking(id);
    try {
      await api.delete(`/auth/sessions/${id}`);
      setSessions(prev => prev.filter(s => s.id !== id));
      toast.success('Session revoked');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to revoke session. Please try again.');
    } finally {
      setRevoking(null);
    }
  }

  const fieldClass =
    'mt-1.5 w-full rounded-lg border border-surface-800 bg-surface-950 px-4 py-2 text-sm text-surface-100 outline-none focus:border-primary-500/50';

  return (
    <div className="space-y-6">
      <Section title="Change password">
        <form onSubmit={handleChangePw} className="space-y-3" noValidate>
          {pwError && (
            <div
              id="security-pw-error"
              role="alert"
              className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-2 text-sm text-red-400"
            >
              {pwError}
            </div>
          )}
          <div>
            <label htmlFor="current-password" className="block text-xs font-medium text-surface-300">
              Current password
            </label>
            <input
              id="current-password"
              name="currentPassword"
              type="password"
              autoComplete="current-password"
              value={currentPw}
              onChange={e => setCurrentPw(e.target.value)}
              placeholder="Enter current password"
              aria-invalid={Boolean(pwError)}
              aria-describedby={pwError ? 'security-pw-error' : undefined}
              className={fieldClass}
              required
            />
          </div>
          <div>
            <label htmlFor="new-password" className="block text-xs font-medium text-surface-300">
              New password
            </label>
            <input
              id="new-password"
              name="newPassword"
              type="password"
              autoComplete="new-password"
              minLength={12}
              value={newPw}
              onChange={e => setNewPw(e.target.value)}
              placeholder="At least 12 characters"
              aria-invalid={Boolean(pwError)}
              aria-describedby={pwError ? 'security-pw-error new-password-hint' : 'new-password-hint'}
              className={fieldClass}
              required
            />
            <p id="new-password-hint" className="mt-1 text-xs text-surface-500">
              At least 12 characters with lowercase, uppercase, a digit, and a symbol.
            </p>
          </div>
          <div>
            <label htmlFor="confirm-new-password" className="block text-xs font-medium text-surface-300">
              Confirm new password
            </label>
            <input
              id="confirm-new-password"
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              value={confirmPw}
              onChange={e => setConfirmPw(e.target.value)}
              placeholder="Re-enter new password"
              aria-invalid={Boolean(pwError)}
              aria-describedby={pwError ? 'security-pw-error' : undefined}
              className={fieldClass}
              required
            />
          </div>
          <div className="flex justify-end">
            <button type="submit" disabled={saving} className="flex items-center gap-2 rounded-lg bg-primary-600 px-6 py-2 text-sm font-medium transition-colors hover:bg-primary-500 disabled:opacity-50">
              {saving && <Loader2 size={14} className="animate-spin" />}Change password
            </button>
          </div>
        </form>
      </Section>

      <Section
        title="Active sessions"
        action={
          <button
            type="button"
            onClick={() => void loadSessions()}
            disabled={sessionsLoading}
            aria-label="Refresh sessions"
            className="rounded-lg p-1.5 text-surface-400 transition-colors hover:bg-surface-800 hover:text-surface-200 disabled:opacity-50"
          >
            <RefreshCw size={14} className={sessionsLoading ? 'animate-spin' : ''} />
          </button>
        }
      >
        <div className="space-y-3">
          {sessionsLoading ? (
            <div role="status" className="flex items-center justify-center gap-2 py-6 text-sm text-surface-400">
              <Loader2 size={15} className="animate-spin" />
              Loading active sessions…
            </div>
          ) : sessionsError ? (
            <div role="alert" className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-400">
              <p>{sessionsError}</p>
              <button
                type="button"
                onClick={() => void loadSessions()}
                className="mt-2 text-xs font-medium text-primary-400 hover:underline"
              >
                Retry
              </button>
            </div>
          ) : sessions.length === 0 ? (
            <p className="py-4 text-center text-sm text-surface-500">No active sessions found.</p>
          ) : (
            sessions.map(s => (
              <div key={s.id} className="flex items-center justify-between gap-3 rounded-lg border border-surface-800 bg-surface-900/50 p-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Laptop size={16} className="shrink-0 text-surface-400" />
                    <span className="break-words text-sm font-medium text-surface-200">{s.deviceName || s.browser || 'Unknown device'}</span>
                    {s.isCurrent && <span className="shrink-0 rounded bg-primary-600/20 px-1.5 py-0.5 text-caption text-primary-400">Current</span>}
                  </div>
                  <p className="mt-0.5 break-all text-xs text-surface-500">
                    {s.ip ? `${s.ip} · ` : ''}
                    {new Date(s.lastActiveAt).toLocaleDateString()}
                  </p>
                </div>
                {!s.isCurrent && (
                  <button
                    type="button"
                    onClick={() => revokeSession(s.id)}
                    disabled={revoking === s.id}
                    className="shrink-0 rounded-lg px-3 py-1.5 text-xs text-red-400 transition-colors hover:bg-red-500/10 disabled:opacity-50"
                  >
                    {revoking === s.id ? 'Revoking...' : 'Revoke'}
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </Section>
    </div>
  );
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-surface-800 bg-surface-900/50 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-surface-300">
          <Shield size={14} className="text-surface-500" />
          {title}
        </h3>
        {action}
      </div>
      {children}
    </div>
  );
}
