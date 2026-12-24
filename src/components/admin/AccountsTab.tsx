import { useEffect, useState, type FormEvent } from 'react';
import {
  Calculator,
  Check,
  Eye,
  EyeOff,
  History,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  Power,
  ShieldCheck,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { ConfirmDialog } from '../ConfirmDialog';
import { NotificationBanner } from '../NotificationBanner';
import { AuditLogPanel } from './AuditLogPanel';
import { DtrRecalculatePanel } from './DtrRecalculatePanel';
import {
  ADMIN_PERMISSION_META,
  ALL_ADMIN_PERMISSIONS,
  type AdminAccountRow,
  type AdminPermission,
  type AdminProfile,
  type AdminRole,
} from '../../../server/types';

interface AccountsTabProps {
  currentAdmin: AdminProfile;
  onCurrentAdminUpdated?: (admin: AdminProfile) => void;
}

const ROLE_PRESETS: Array<{ label: string; perms: AdminPermission[]; hint: string }> = [
  {
    label: 'Payroll',
    perms: ['dashboard', 'payroll', 'dtr', 'holidays'],
    hint: 'Overview, Payroll, DTR & Holidays',
  },
  {
    label: 'DTR',
    perms: ['dashboard', 'dtr', 'schedules', 'approvals'],
    hint: 'Overview, DTR, Schedules & Approvals',
  },
  {
    label: 'Owner',
    perms: [...ALL_ADMIN_PERMISSIONS],
    hint: 'All 8 operational tabs (no account admin)',
  },
];

const PERM_LABEL_MAP = new Map<AdminPermission, string>(
  ADMIN_PERMISSION_META.map((m) => [m.id, m.label])
);

export function AccountsTab({ currentAdmin, onCurrentAdminUpdated }: AccountsTabProps) {
  const [subTab, setSubTab] = useState<'accounts' | 'logs' | 'recalc'>('accounts');
  const [accounts, setAccounts] = useState<AdminAccountRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Create / Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<AdminAccountRow | null>(null);
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [role, setRole] = useState<AdminRole>('staff');
  const [permissions, setPermissions] = useState<AdminPermission[]>(['dashboard']);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  // Reset password modal state
  const [resetTarget, setResetTarget] = useState<AdminAccountRow | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [showResetPwd, setShowResetPwd] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState('');

  // Confirm dialogs
  const [toggleTarget, setToggleTarget] = useState<AdminAccountRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminAccountRow | null>(null);

  const loadAccounts = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{ accounts: AdminAccountRow[] }>('/api/admin/accounts', {
        auth: true,
      });
      setAccounts(res.accounts);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAccounts();
  }, []);

  const activeSuperAdminCount = accounts.filter(
    (a) => a.role === 'superadmin' && Boolean(a.is_active)
  ).length;

  const isProtectedSuper = (a: AdminAccountRow) =>
    a.id === currentAdmin.id ||
    (a.role === 'superadmin' && Boolean(a.is_active) && activeSuperAdminCount <= 1);

  const openCreateModal = () => {
    setEditing(null);
    setUsername('');
    setFullName('');
    setPassword('');
    setShowPassword(false);
    setRole('staff');
    setPermissions(['dashboard']);
    setFormError('');
    setModalOpen(true);
  };

  const openEditModal = (acc: AdminAccountRow) => {
    setEditing(acc);
    setUsername(acc.username);
    setFullName(acc.full_name);
    setPassword('');
    setShowPassword(false);
    setRole(acc.role);
    setPermissions(acc.role === 'superadmin' ? [...ALL_ADMIN_PERMISSIONS] : [...acc.permissions]);
    setFormError('');
    setModalOpen(true);
  };

  const togglePermission = (perm: AdminPermission) => {
    setPermissions((prev) =>
      prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm]
    );
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setFormError('');
    if (!fullName.trim()) {
      setFormError('Full name is required.');
      return;
    }
    if (!username.trim()) {
      setFormError('Username is required.');
      return;
    }
    if (!editing && password.length < 6) {
      setFormError('Password must be at least 6 characters.');
      return;
    }
    if (role === 'staff' && permissions.length === 0) {
      setFormError('Select at least one section for this account.');
      return;
    }

    const cleanUsername = username.trim().toLowerCase();
    setSaving(true);
    try {
      if (editing) {
        const res = await apiFetch<{ account: AdminAccountRow }>(
          `/api/admin/accounts/${editing.id}`,
          {
            method: 'PUT',
            auth: true,
            body: JSON.stringify({
              username: cleanUsername,
              full_name: fullName.trim(),
              role,
              permissions: role === 'superadmin' ? ALL_ADMIN_PERMISSIONS : permissions,
            }),
          }
        );
        setNotice(`Updated account "${res.account.username}".`);
        if (editing.id === currentAdmin.id && onCurrentAdminUpdated) {
          onCurrentAdminUpdated({
            id: res.account.id,
            username: res.account.username,
            fullName: res.account.full_name,
            role: res.account.role,
            permissions: res.account.permissions,
            isActive: Boolean(res.account.is_active),
          });
        }
      } else {
        await apiFetch<{ account: AdminAccountRow }>('/api/admin/accounts', {
          method: 'POST',
          auth: true,
          body: JSON.stringify({
            username: cleanUsername,
            full_name: fullName.trim(),
            password,
            role,
            permissions: role === 'superadmin' ? ALL_ADMIN_PERMISSIONS : permissions,
          }),
        });
        setNotice(`Created account "${cleanUsername}".`);
      }
      setModalOpen(false);
      await loadAccounts();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleResetPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!resetTarget || resetting) return;
    setResetError('');
    if (resetPassword.length < 6) {
      setResetError('New password must be at least 6 characters.');
      return;
    }
    setResetting(true);
    try {
      await apiFetch(`/api/admin/accounts/${resetTarget.id}/reset-password`, {
        method: 'POST',
        auth: true,
        body: JSON.stringify({ new_password: resetPassword }),
      });
      setNotice(`Password reset for "${resetTarget.username}".`);
      setResetTarget(null);
      setResetPassword('');
    } catch (err) {
      setResetError((err as Error).message);
    } finally {
      setResetting(false);
    }
  };

  const handleToggleActive = async () => {
    if (!toggleTarget) return;
    const nextActive = !toggleTarget.is_active;
    try {
      await apiFetch(`/api/admin/accounts/${toggleTarget.id}`, {
        method: 'PUT',
        auth: true,
        body: JSON.stringify({ is_active: nextActive }),
      });
      setNotice(
        `${nextActive ? 'Re-enabled' : 'Disabled'} account "${toggleTarget.username}".`
      );
      setToggleTarget(null);
      await loadAccounts();
    } catch (err) {
      setError((err as Error).message);
      setToggleTarget(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await apiFetch(`/api/admin/accounts/${deleteTarget.id}`, {
        method: 'DELETE',
        auth: true,
      });
      setNotice(`Deleted account "${deleteTarget.username}".`);
      setDeleteTarget(null);
      await loadAccounts();
    } catch (err) {
      setError((err as Error).message);
      setDeleteTarget(null);
    }
  };

  const initials = (name: string) =>
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((s) => s[0]?.toUpperCase() ?? '')
      .join('') || 'A';

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="hris-page-header flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-[var(--ink)]">Administrator</h2>
          <p className="text-sm text-[var(--ink-muted)]">
            Manage login accounts, tab permissions, and review the activity log
          </p>
        </div>
        {subTab === 'accounts' && (
          <button
            type="button"
            onClick={openCreateModal}
            className="hris-btn-primary inline-flex min-h-[44px] sm:min-h-0 items-center justify-center gap-2 px-4 py-2 text-sm"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add Account
          </button>
        )}
      </div>

      {/* Sub-tabs: Accounts | Activity Log */}
      <div
        role="tablist"
        aria-label="Administrator sections"
        className="inline-flex w-full rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-1 sm:w-auto"
      >
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'accounts'}
          onClick={() => setSubTab('accounts')}
          className={`inline-flex min-h-[40px] flex-1 sm:min-h-0 sm:flex-none items-center justify-center gap-2 rounded-lg px-4 py-1.5 text-sm font-semibold transition ${
            subTab === 'accounts'
              ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs ring-1 ring-[var(--border)]'
              : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
          }`}
        >
          <Users className="h-4 w-4" aria-hidden="true" />
          Accounts
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'logs'}
          onClick={() => setSubTab('logs')}
          className={`inline-flex min-h-[40px] flex-1 sm:min-h-0 sm:flex-none items-center justify-center gap-2 rounded-lg px-4 py-1.5 text-sm font-semibold transition ${
            subTab === 'logs'
              ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs ring-1 ring-[var(--border)]'
              : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
          }`}
        >
          <History className="h-4 w-4" aria-hidden="true" />
          Activity Log
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'recalc'}
          onClick={() => setSubTab('recalc')}
          className={`inline-flex min-h-[40px] flex-1 sm:min-h-0 sm:flex-none items-center justify-center gap-2 rounded-lg px-4 py-1.5 text-sm font-semibold transition ${
            subTab === 'recalc'
              ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs ring-1 ring-[var(--border)]'
              : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
          }`}
        >
          <Calculator className="h-4 w-4" aria-hidden="true" />
          Recalculate DTR
        </button>
      </div>

      {subTab === 'logs' ? (
        <AuditLogPanel />
      ) : subTab === 'recalc' ? (
        <DtrRecalculatePanel />
      ) : (
        <>

      {notice && (
        <NotificationBanner variant="success" message={notice} onDismiss={() => setNotice('')} />
      )}
      {error && (
        <NotificationBanner variant="error" message={error} onDismiss={() => setError('')} />
      )}

      {/* Summary strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="hris-panel p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
            Total Accounts
          </p>
          <p className="mt-1 font-mono text-2xl font-bold text-[var(--ink)]">{accounts.length}</p>
        </div>
        <div className="hris-panel p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
            Active
          </p>
          <p className="mt-1 font-mono text-2xl font-bold text-[var(--ok)]">
            {accounts.filter((a) => Boolean(a.is_active)).length}
          </p>
        </div>
        <div className="hris-panel p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
            Administrators
          </p>
          <p className="mt-1 font-mono text-2xl font-bold text-[var(--accent)]">
            {activeSuperAdminCount}
          </p>
        </div>
      </div>

      {/* Accounts list */}
      <div className="hris-panel overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-[var(--ink-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Loading accounts...
          </div>
        ) : accounts.length === 0 ? (
          <p className="py-12 text-center text-sm text-[var(--ink-muted)]">No admin accounts found.</p>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {accounts.map((acc) => {
              const isSelf = acc.id === currentAdmin.id;
              const locked = isProtectedSuper(acc);
              const active = Boolean(acc.is_active);
              return (
                <div
                  key={acc.id}
                  className="flex flex-col gap-4 p-4 transition-colors hover:bg-[var(--surface-hover)]/40 sm:p-5 lg:flex-row lg:items-center lg:justify-between"
                >
                  <div className="flex min-w-0 items-start gap-3.5">
                    <div
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border text-xs font-bold ${
                        acc.role === 'superadmin'
                          ? 'border-[var(--accent)]/25 bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
                      }`}
                    >
                      {initials(acc.full_name)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-semibold text-[var(--ink)]">{acc.full_name}</p>
                        {isSelf && (
                          <span className="rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--ink-secondary)]">
                            You
                          </span>
                        )}
                        <span
                          className={`rounded-md border px-1.5 py-0.5 text-[11px] font-semibold ${
                            acc.role === 'superadmin'
                              ? 'border-[var(--accent)]/25 bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--info-border)] bg-[var(--info-soft)] text-[var(--info)]'
                          }`}
                        >
                          {acc.role === 'superadmin' ? 'Administrator' : 'Staff'}
                        </span>
                        <span
                          className={`rounded-md border px-1.5 py-0.5 text-[11px] font-semibold ${
                            active
                              ? 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ok)]'
                              : 'border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]'
                          }`}
                        >
                          {active ? 'Active' : 'Disabled'}
                        </span>
                      </div>
                      <p className="mt-0.5 font-mono text-xs text-[var(--ink-muted)]">
                        @{acc.username}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {acc.role === 'superadmin' ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-[var(--accent)]/20 bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                            <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                            Full access + account management
                          </span>
                        ) : acc.permissions.length > 0 ? (
                          acc.permissions.map((perm) => (
                            <span
                              key={perm}
                              className="rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]"
                            >
                              {PERM_LABEL_MAP.get(perm) ?? perm}
                            </span>
                          ))
                        ) : (
                          <span className="text-xs text-[var(--danger)]">No sections assigned</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 sm:pl-14 lg:pl-0">
                    <button
                      type="button"
                      onClick={() => openEditModal(acc)}
                      className="hris-btn-secondary inline-flex min-h-[40px] sm:min-h-0 items-center gap-1.5 px-3 py-1.5 text-xs"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setResetTarget(acc);
                        setResetPassword('');
                        setShowResetPwd(false);
                        setResetError('');
                      }}
                      className="hris-btn-secondary inline-flex min-h-[40px] sm:min-h-0 items-center gap-1.5 px-3 py-1.5 text-xs"
                    >
                      <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                      Password
                    </button>
                    <button
                      type="button"
                      disabled={locked && active}
                      title={
                        locked && active
                          ? isSelf
                            ? 'You cannot disable your own account'
                            : 'At least one active Administrator is required'
                          : active
                            ? 'Disable account'
                            : 'Re-enable account'
                      }
                      onClick={() => setToggleTarget(acc)}
                      className="hris-btn-secondary inline-flex min-h-[40px] sm:min-h-0 items-center gap-1.5 px-3 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {active ? (
                        <>
                          <Power className="h-3.5 w-3.5 text-[var(--warn)]" aria-hidden="true" />
                          Disable
                        </>
                      ) : (
                        <>
                          <UserCheck className="h-3.5 w-3.5 text-[var(--ok)]" aria-hidden="true" />
                          Enable
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={locked}
                      title={
                        locked
                          ? isSelf
                            ? 'You cannot delete your own account'
                            : 'At least one active Administrator is required'
                          : 'Delete account'
                      }
                      onClick={() => setDeleteTarget(acc)}
                      aria-label={`Delete ${acc.username}`}
                      className="hris-btn-secondary inline-flex min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 items-center justify-center p-1.5 text-[var(--danger)] hover:border-[var(--danger-border)] hover:bg-[var(--danger-soft)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create / Edit Account Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="account-modal-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !saving) setModalOpen(false);
          }}
        >
          <div className="hris-panel kiosk-fade-up flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-[var(--border)] px-6 py-4">
              <div>
                <h3 id="account-modal-title" className="text-base font-semibold text-[var(--ink)]">
                  {editing ? `Edit Account · @${editing.username}` : 'Create Account'}
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  Choose what sections this account can see and use in the Admin Portal.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                disabled={saving}
                aria-label="Close dialog"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleSave} className="flex flex-1 flex-col overflow-y-auto">
              <div className="space-y-4 px-6 py-5">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="acc-username"
                      className="block text-xs font-semibold text-[var(--ink-secondary)]"
                    >
                      Username
                    </label>
                    <input
                      id="acc-username"
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="e.g. payroll1"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      required
                      className="hris-input mt-1 w-full px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="acc-fullname"
                      className="block text-xs font-semibold text-[var(--ink-secondary)]"
                    >
                      Full Name
                    </label>
                    <input
                      id="acc-fullname"
                      type="text"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="e.g. Maria Payroll"
                      required
                      className="hris-input mt-1 w-full px-3 py-2 text-sm"
                    />
                  </div>
                </div>

                {!editing && (
                  <div>
                    <label
                      htmlFor="acc-password"
                      className="block text-xs font-semibold text-[var(--ink-secondary)]"
                    >
                      Temporary Password
                    </label>
                    <div className="relative mt-1">
                      <input
                        id="acc-password"
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="At least 6 characters"
                        autoComplete="new-password"
                        required
                        minLength={6}
                        className="hris-input w-full py-2 pl-3 pr-10 text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-1 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                      >
                        {showPassword ? (
                          <EyeOff className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Eye className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>
                )}

                <div>
                  <p className="text-xs font-semibold text-[var(--ink-secondary)]">Account Type</p>
                  <div className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      disabled={Boolean(editing && isProtectedSuper(editing))}
                      onClick={() => setRole('staff')}
                      className={`rounded-xl border p-3 text-left transition ${
                        role === 'staff'
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border)] bg-[var(--surface-subtle)] hover:bg-[var(--surface-hover)]'
                      } disabled:cursor-not-allowed disabled:opacity-50`}
                    >
                      <p className="text-xs font-semibold text-[var(--ink)]">
                        Staff (Custom Sections)
                      </p>
                      <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                        Pick specific tabs like Payroll, DTR, or Owner view
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRole('superadmin');
                        setPermissions([...ALL_ADMIN_PERMISSIONS]);
                      }}
                      className={`rounded-xl border p-3 text-left transition ${
                        role === 'superadmin'
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border)] bg-[var(--surface-subtle)] hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      <p className="text-xs font-semibold text-[var(--ink)]">
                        Administrator (Full Access)
                      </p>
                      <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                        All tabs plus creating and managing accounts
                      </p>
                    </button>
                  </div>
                </div>

                {role === 'staff' ? (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-[var(--ink-secondary)]">
                        Allowed Sections ({permissions.length}/{ALL_ADMIN_PERMISSIONS.length})
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {ROLE_PRESETS.map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            title={preset.hint}
                            onClick={() => setPermissions([...preset.perms])}
                            className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ink-secondary)] transition hover:border-[var(--accent)]/40 hover:text-[var(--accent)]"
                          >
                            {preset.label}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => setPermissions([])}
                          className="rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] font-medium text-[var(--ink-muted)] transition hover:text-[var(--ink)]"
                        >
                          Clear
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {ADMIN_PERMISSION_META.map((meta) => {
                        const checked = permissions.includes(meta.id);
                        return (
                          <button
                            key={meta.id}
                            type="button"
                            role="checkbox"
                            aria-checked={checked}
                            onClick={() => togglePermission(meta.id)}
                            className={`flex items-start gap-2.5 rounded-xl border p-2.5 text-left transition ${
                              checked
                                ? 'border-[var(--accent)]/50 bg-[var(--accent-soft)]'
                                : 'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-hover)]'
                            }`}
                          >
                            <span
                              className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                checked
                                  ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                                  : 'border-[var(--border)] bg-[var(--canvas)]'
                              }`}
                            >
                              {checked && <Check className="h-3 w-3" aria-hidden="true" />}
                            </span>
                            <span className="min-w-0">
                              <span className="block text-xs font-semibold text-[var(--ink)]">
                                {meta.label}
                              </span>
                              <span className="block text-[11px] text-[var(--ink-muted)]">
                                {meta.description}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl border border-[var(--accent)]/25 bg-[var(--accent-soft)] px-4 py-3 text-xs text-[var(--ink-secondary)]">
                    Administrators automatically have access to all 8 operational tabs, System &amp;
                    Backup tools, and this Administrator accounts tab.
                  </div>
                )}

                {formError && (
                  <NotificationBanner
                    variant="error"
                    message={formError}
                    onDismiss={() => setFormError('')}
                  />
                )}
              </div>

              <div className="flex items-center justify-end gap-2.5 border-t border-[var(--border)] bg-[var(--surface-subtle)]/65 px-6 py-4">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  disabled={saving}
                  className="hris-btn-secondary px-4 py-2 text-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="hris-btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm"
                >
                  {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  {editing ? 'Save Changes' : 'Create Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reset Password Modal */}
      {resetTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-pwd-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !resetting) setResetTarget(null);
          }}
        >
          <div className="hris-panel kiosk-fade-up w-full max-w-md overflow-hidden shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-[var(--border)] px-6 py-4">
              <div>
                <h3 id="reset-pwd-title" className="text-base font-semibold text-[var(--ink)]">
                  Reset Password
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  Set a new password for @{resetTarget.username}. Active sessions on other devices
                  will be signed out.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                disabled={resetting}
                aria-label="Close dialog"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={handleResetPassword}>
              <div className="space-y-3 px-6 py-5">
                <div>
                  <label
                    htmlFor="reset-new-pwd"
                    className="block text-xs font-semibold text-[var(--ink-secondary)]"
                  >
                    New Password
                  </label>
                  <div className="relative mt-1">
                    <input
                      id="reset-new-pwd"
                      type={showResetPwd ? 'text' : 'password'}
                      value={resetPassword}
                      onChange={(e) => setResetPassword(e.target.value)}
                      placeholder="At least 6 characters"
                      autoComplete="new-password"
                      required
                      minLength={6}
                      autoFocus
                      className="hris-input w-full py-2 pl-3 pr-10 text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => setShowResetPwd((v) => !v)}
                      aria-label={showResetPwd ? 'Hide password' : 'Show password'}
                      className="absolute right-1 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                    >
                      {showResetPwd ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>
                {resetError && (
                  <NotificationBanner
                    variant="error"
                    message={resetError}
                    onDismiss={() => setResetError('')}
                  />
                )}
              </div>
              <div className="flex items-center justify-end gap-2.5 border-t border-[var(--border)] bg-[var(--surface-subtle)]/65 px-6 py-4">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  disabled={resetting}
                  className="hris-btn-secondary px-4 py-2 text-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={resetting}
                  className="hris-btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm"
                >
                  {resetting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  Update Password
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(toggleTarget)}
        title={toggleTarget?.is_active ? 'Disable Account?' : 'Re-enable Account?'}
        message={
          toggleTarget?.is_active
            ? `"${toggleTarget.full_name}" (@${toggleTarget.username}) will be signed out immediately and won't be able to log in until re-enabled.`
            : `"${toggleTarget?.full_name}" (@${toggleTarget?.username}) will be able to log in again with their assigned permissions.`
        }
        confirmLabel={toggleTarget?.is_active ? 'Disable Account' : 'Enable Account'}
        variant={toggleTarget?.is_active ? 'danger' : 'warning'}
        onConfirm={handleToggleActive}
        onCancel={() => setToggleTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete Account?"
        message={`Permanently delete "${deleteTarget?.full_name}" (@${deleteTarget?.username})? This cannot be undone.`}
        confirmLabel="Delete Account"
        variant="danger"
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
        </>
      )}
    </div>
  );
}
