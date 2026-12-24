import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ArrowRight, Eye, EyeOff, Loader2, ShieldCheck, X } from 'lucide-react';
import { apiFetch, setAdminToken } from '../lib/api';
import { NotificationBanner } from './NotificationBanner';
import type { AdminProfile } from '../../server/types';

interface AdminLoginModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: (admin: AdminProfile) => void;
}

export function AdminLoginModal({ open, onClose, onSuccess }: AdminLoginModalProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) {
      setUsername('');
      setPassword('');
      setShowPassword(false);
      setCapsLockOn(false);
      setError('');
      return;
    }

    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && !loading) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, loading, onClose]);

  if (!open) return null;

  const handleKeyEvent = (e: KeyboardEvent<HTMLInputElement>) => {
    setCapsLockOn(e.getModifierState('CapsLock'));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password.trim() || loading) return;
    setError('');
    setLoading(true);
    try {
      const data = await apiFetch<{
        token: string;
        admin: AdminProfile;
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: username.trim().toLowerCase(), password }),
      });
      setAdminToken(data.token);
      setUsername('');
      setPassword('');
      onSuccess(data.admin);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[3px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-login-title"
      aria-describedby="admin-login-desc"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !loading) onClose();
      }}
    >
      <div className="hris-panel kiosk-fade-up w-full max-w-[420px] overflow-hidden shadow-[0_24px_60px_-16px_rgba(17,17,19,0.28)]">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-6 pt-6 pb-5">
          <div className="flex items-start gap-3.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--accent)]/15 bg-[var(--accent-soft)] text-[var(--accent)]">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2
                id="admin-login-title"
                className="text-[17px] font-semibold tracking-[-0.02em] text-[var(--ink)] leading-snug"
              >
                Admin Portal
              </h2>
              <p
                id="admin-login-desc"
                className="mt-0.5 text-[13px] leading-relaxed text-[var(--ink-muted)]"
              >
                Sign in to manage employees, DTR, and payroll.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            aria-label="Close login dialog"
            className="inline-flex h-11 w-11 sm:h-8 sm:w-8 items-center justify-center rounded-lg text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-40"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit}>
          <div className="space-y-3.5 px-6 pb-6">
            <div>
              <label
                htmlFor="admin-login-username"
                className="block text-[13px] font-medium text-[var(--ink-secondary)]"
              >
                Username
              </label>
              <input
                id="admin-login-username"
                type="text"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  if (error) setError('');
                }}
                placeholder="Enter username"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                required
                autoFocus
                className="hris-input mt-1.5 w-full px-3.5 py-2.5 text-sm"
              />
            </div>

            <div>
              <label
                htmlFor="admin-login-password"
                className="block text-[13px] font-medium text-[var(--ink-secondary)]"
              >
                Password
              </label>
              <div className="relative mt-1.5">
                <input
                  id="admin-login-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error) setError('');
                  }}
                  onKeyUp={handleKeyEvent}
                  onKeyDown={handleKeyEvent}
                  placeholder="Enter password"
                  autoComplete="current-password"
                  required
                  className="hris-input w-full py-2.5 pl-3.5 pr-11 text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-1 top-1/2 inline-flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-md text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
              {capsLockOn && (
                <p className="mt-1.5 text-xs font-medium text-[var(--warn)]">
                  Caps Lock is on
                </p>
              )}
            </div>

            {error && (
              <NotificationBanner variant="error" message={error} onDismiss={() => setError('')} />
            )}
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-2.5 border-t border-[var(--border)] bg-[var(--surface-subtle)]/65 px-6 py-4">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="hris-btn-secondary px-4 py-2 text-sm"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || !password.trim()}
              className="hris-btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Signing in...
                </>
              ) : (
                <>
                  Unlock Admin
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
