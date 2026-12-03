import { useState, type FormEvent } from 'react';
import { Lock, X } from 'lucide-react';
import { apiFetch, setAdminToken } from '../lib/api';
import { NotificationBanner } from './NotificationBanner';

interface AdminLoginModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: (admin: { username: string; fullName: string }) => void;
}

export function AdminLoginModal({ open, onClose, onSuccess }: AdminLoginModalProps) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await apiFetch<{
        token: string;
        admin: { username: string; fullName: string };
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      setAdminToken(data.token);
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-login-title"
    >
      <div className="hris-panel w-full max-w-md p-6 shadow-2xl">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
              <Lock className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 id="admin-login-title" className="text-base font-bold text-[var(--ink)]">
                HR & Payroll Admin Login
              </h2>
              <p className="text-xs text-[var(--ink-muted)]">
                Protected access for Employees, DTR, and Payroll
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close login modal"
            className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="admin-login-password"
              className="block text-xs font-semibold text-[var(--ink-secondary)]"
            >
              Password
            </label>
            <input
              id="admin-login-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter admin password"
              required
              autoFocus
              className="hris-input mt-1.5 w-full px-3.5 py-2.5 text-sm"
            />
          </div>

          {error && (
            <NotificationBanner variant="error" message={error} onDismiss={() => setError('')} />
          )}

          <p className="rounded-lg bg-[var(--surface-subtle)] px-3 py-2 text-xs text-[var(--ink-muted)]">
            Default admin password:{' '}
            <span className="font-mono font-semibold text-[var(--ink)]">admin123</span>
          </p>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="hris-btn-secondary px-4 py-2 text-sm"
            >
              Cancel
            </button>
            <button type="submit" disabled={loading} className="hris-btn-primary px-5 py-2 text-sm">
              {loading ? 'Signing in...' : 'Unlock Admin'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
