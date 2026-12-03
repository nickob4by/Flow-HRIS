import { useEffect, useRef, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import {
  Banknote,
  Building2,
  Check,
  Copy,
  Database,
  Download,
  Edit2,
  KeyRound,
  Plus,
  RotateCcw,
  Save,
  Server,
  Shield,
  Store,
  Trash2,
  Upload,
  Wifi,
  X,
} from 'lucide-react';
import { apiFetch, getAdminToken, setAdminToken } from '../../lib/api';
import { computePayPeriodRange, describePayCycle, WEEKDAY_NAMES } from '../../lib/format';
import { ConfirmDialog } from '../ConfirmDialog';
import { NotificationBanner } from '../NotificationBanner';
import type { CompanySettings, Department, PayFrequency } from '../../../server/types';

type SettingsSection = 'company' | 'payroll' | 'departments' | 'security' | 'system';

interface SystemInfo {
  local_url: string;
  lan_url: string;
  lan_ip: string | null;
  port: number;
  db_size_bytes: number;
  backup_count: number;
  last_backup: { name: string; mtime: string; size: number } | null;
  backup_dir: string;
}

export function SettingsTab() {
  const [section, setSection] = useState<SettingsSection>('company');
  const [sectionDir, setSectionDir] = useState<'forward' | 'backward'>('forward');
  const sectionOrder: SettingsSection[] = ['company', 'payroll', 'departments', 'security', 'system'];
  const switchSection = (next: SettingsSection) => {
    if (next === section) return;
    setSectionDir(sectionOrder.indexOf(next) >= sectionOrder.indexOf(section) ? 'forward' : 'backward');
    setSection(next);
    setSavedMsg('');
  };
  const [settings, setSettings] = useState<CompanySettings | null>(null);
  const [savedMsg, setSavedMsg] = useState('');

  // Departments state
  const [departments, setDepartments] = useState<Department[]>([]);
  const [newDeptName, setNewDeptName] = useState('');
  const [editingDeptId, setEditingDeptId] = useState<number | null>(null);
  const [editingDeptName, setEditingDeptName] = useState('');
  const [deptMsg, setDeptMsg] = useState('');
  const [deptErr, setDeptErr] = useState('');
  const [deleteDeptTarget, setDeleteDeptTarget] = useState<Department | null>(null);

  // Security state
  const [curPwd, setCurPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [pwdMsg, setPwdMsg] = useState('');
  const [pwdErr, setPwdErr] = useState('');

  // System & Backup state
  const [sysInfo, setSysInfo] = useState<SystemInfo | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restorePwd, setRestorePwd] = useState('');
  const [confirmRestoreOpen, setConfirmRestoreOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);
  const [resetPwd, setResetPwd] = useState('');
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [sysMsg, setSysMsg] = useState('');
  const [sysErr, setSysErr] = useState('');

  const loadDepartments = async () => {
    const res = await apiFetch<{ departments: Department[] }>('/api/admin/departments', {
      auth: true,
    });
    setDepartments(res.departments);
  };

  const loadSystemInfo = async () => {
    try {
      const info = await apiFetch<SystemInfo>('/api/admin/system/info', { auth: true });
      setSysInfo(info);
      const dataUrl = await QRCode.toDataURL(info.lan_url, {
        width: 176,
        margin: 1,
        color: { dark: '#141416', light: '#FFFFFF' },
      });
      setQrDataUrl(dataUrl);
    } catch {
      // ignore if offline
    }
  };

  useEffect(() => {
    apiFetch<{ settings: CompanySettings }>('/api/admin/settings', { auth: true }).then((d) =>
      setSettings(d.settings)
    );
    loadDepartments();
    loadSystemInfo();
  }, []);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSavedMsg('');
    const res = await apiFetch<{ settings: CompanySettings }>('/api/admin/settings', {
      method: 'PUT',
      auth: true,
      body: JSON.stringify(settings),
    });
    setSettings(res.settings);
    setSavedMsg('Settings saved successfully.');
  };

  const handleAddDepartment = async (e: FormEvent) => {
    e.preventDefault();
    if (!newDeptName.trim()) return;
    setDeptErr('');
    setDeptMsg('');
    try {
      await apiFetch('/api/admin/departments', {
        method: 'POST',
        auth: true,
        body: JSON.stringify({ name: newDeptName.trim() }),
      });
      setNewDeptName('');
      setDeptMsg('Department added.');
      await loadDepartments();
    } catch (err) {
      setDeptErr((err as Error).message);
    }
  };

  const handleRenameDepartment = async (id: number) => {
    if (!editingDeptName.trim()) return;
    setDeptErr('');
    setDeptMsg('');
    try {
      await apiFetch(`/api/admin/departments/${id}`, {
        method: 'PUT',
        auth: true,
        body: JSON.stringify({ name: editingDeptName.trim() }),
      });
      setEditingDeptId(null);
      setEditingDeptName('');
      setDeptMsg('Department renamed and assigned employees updated.');
      await loadDepartments();
    } catch (err) {
      setDeptErr((err as Error).message);
    }
  };

  const handleDeleteDepartment = (dept: Department) => {
    setDeptErr('');
    setDeptMsg('');
    setDeleteDeptTarget(dept);
  };

  const confirmDeleteDepartment = async () => {
    if (!deleteDeptTarget) return;
    const dept = deleteDeptTarget;
    setDeleteDeptTarget(null);
    try {
      await apiFetch(`/api/admin/departments/${dept.id}`, { method: 'DELETE', auth: true });
      setDeptMsg(`Deleted "${dept.name}".`);
      await loadDepartments();
    } catch (err) {
      setDeptErr((err as Error).message);
    }
  };

  const handlePasswordChange = async (e: FormEvent) => {
    e.preventDefault();
    setPwdMsg('');
    setPwdErr('');
    try {
      const res = await apiFetch<{ message: string }>('/api/auth/change-password', {
        method: 'POST',
        auth: true,
        body: JSON.stringify({ current_password: curPwd, new_password: newPwd }),
      });
      setPwdMsg(res.message);
      setCurPwd('');
      setNewPwd('');
    } catch (err) {
      setPwdErr((err as Error).message);
    }
  };

  const handleCopyUrl = async () => {
    if (!sysInfo) return;
    try {
      await navigator.clipboard.writeText(sysInfo.lan_url);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // clipboard fallback
    }
  };

  const handleDownloadBackup = async () => {
    setDownloadingBackup(true);
    setSysErr('');
    try {
      const token = getAdminToken();
      const res = await fetch('/api/admin/system/backup', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Failed to download backup.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `flow-hris-backup-${new Date().toISOString().slice(0, 10)}.db`;
      a.click();
      URL.revokeObjectURL(url);
      setSysMsg('Database backup downloaded.');
    } catch (err) {
      setSysErr((err as Error).message);
    } finally {
      setDownloadingBackup(false);
    }
  };

  const confirmRestoreBackup = async () => {
    if (!restoreFile) return;
    setConfirmRestoreOpen(false);
    setRestoring(true);
    setSysMsg('');
    setSysErr('');
    try {
      const token = getAdminToken();
      const buffer = await restoreFile.arrayBuffer();
      const res = await fetch('/api/admin/system/restore', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          'X-Admin-Password': restorePwd,
        },
        body: buffer,
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? `Restore failed (${res.status})`);
      }
      setSysMsg(data.message ?? 'Database restored. Reloading...');
      setRestoreFile(null);
      setRestorePwd('');
      if (restoreInputRef.current) restoreInputRef.current.value = '';
      setAdminToken(null);
      window.setTimeout(() => window.location.reload(), 1600);
    } catch (err) {
      setSysErr((err as Error).message);
    } finally {
      setRestoring(false);
    }
  };

  const confirmResetDemo = async () => {
    setConfirmResetOpen(false);
    setResetting(true);
    setSysMsg('');
    setSysErr('');
    try {
      const res = await apiFetch<{ message: string }>('/api/admin/system/reset-demo', {
        method: 'POST',
        auth: true,
        body: JSON.stringify({ password: resetPwd }),
      });
      setSysMsg(res.message);
      setResetPwd('');
      await loadSystemInfo();
    } catch (err) {
      setSysErr((err as Error).message);
    } finally {
      setResetting(false);
    }
  };

  if (!settings) {
    return <p className="text-sm text-[var(--ink-muted)]">Loading settings...</p>;
  }

  const tabs: Array<{ id: SettingsSection; label: string; icon: typeof Store; badge?: number }> = [
    { id: 'company', label: 'Company', icon: Store },
    { id: 'payroll', label: 'Payroll & Rules', icon: Banknote },
    { id: 'departments', label: 'Departments', icon: Building2, badge: departments.length },
    { id: 'security', label: 'Security', icon: Shield },
    { id: 'system', label: 'System & Backup', icon: Server },
  ];

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div className="hris-page-header">
        <h2 className="text-xl font-bold tracking-tight text-[var(--ink)]">Settings</h2>
        <p className="text-sm text-[var(--ink-muted)]">
          Manage company details, payroll rules, departments, and admin security
        </p>
      </div>

      {/* Sub-category navigation bar */}
      <div
        role="tablist"
        aria-label="Settings categories"
        className="inline-flex flex-wrap gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-1"
      >
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = section === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => switchSection(t.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                active
                  ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs ring-1 ring-[var(--border)]'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
              }`}
            >
              <Icon
                className={`h-3.5 w-3.5 ${active ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'}`}
                aria-hidden="true"
              />
              <span>{t.label}</span>
              {t.badge !== undefined && (
                <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-muted)]">
                  {t.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 1. COMPANY PROFILE */}
      <div
        key={section}
        className={sectionDir === 'forward' ? 'tab-enter-right' : 'tab-enter-left'}
      >
        {section === 'company' && (
        <form onSubmit={handleSave} className="hris-panel space-y-5 p-6">
          <div>
            <h3 className="text-sm font-bold text-[var(--ink)]">Company Profile</h3>
            <p className="text-xs text-[var(--ink-muted)]">
              Displayed on the Kiosk station, printable payslips, and exported shift schedules
            </p>
          </div>

          {savedMsg && (
            <NotificationBanner
              variant="success"
              message={savedMsg}
              onDismiss={() => setSavedMsg('')}
            />
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Company Name
              </label>
              <input
                value={settings.company_name}
                onChange={(e) => setSettings({ ...settings, company_name: e.target.value })}
                className="hris-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Company TIN
              </label>
              <input
                value={settings.company_tin}
                onChange={(e) => setSettings({ ...settings, company_tin: e.target.value })}
                className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Company Address
              </label>
              <input
                value={settings.company_address}
                onChange={(e) => setSettings({ ...settings, company_address: e.target.value })}
                className="hris-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="flex justify-end border-t border-[var(--border)] pt-4">
            <button
              type="submit"
              className="hris-btn-primary inline-flex items-center gap-2 px-5 py-2.5 text-sm"
            >
              <Save className="h-4 w-4" aria-hidden="true" />
              Save Company Info
            </button>
          </div>
        </form>
      )}

      {/* 2. PAYROLL & TIMEKEEPING RULES */}
      {section === 'payroll' && (
        <form onSubmit={handleSave} className="hris-panel space-y-5 p-6">
          <div>
            <h3 className="text-sm font-bold text-[var(--ink)]">
              Payroll &amp; Philippine DOLE Rules
            </h3>
            <p className="text-xs text-[var(--ink-muted)]">
              Configure pay frequency, grace period, break duration, OT/Night Diff/Holiday multipliers, and statutory deductions
            </p>
          </div>

          {savedMsg && (
            <NotificationBanner
              variant="success"
              message={savedMsg}
              onDismiss={() => setSavedMsg('')}
            />
          )}

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Pay Frequency
              </label>
              <select
                value={settings.pay_frequency}
                onChange={(e) =>
                  setSettings({ ...settings, pay_frequency: e.target.value as PayFrequency })
                }
                className="hris-input mt-1 w-full px-3 py-2 text-sm"
              >
                <option value="semi-monthly">Semi-Monthly (2x / month)</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </select>
            </div>

            {settings.pay_frequency === 'weekly' && (
              <div>
                <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                  Week Starts On
                </label>
                <select
                  value={settings.week_start_day ?? 1}
                  onChange={(e) =>
                    setSettings({ ...settings, week_start_day: Number(e.target.value) })
                  }
                  className="hris-input mt-1 w-full px-3 py-2 text-sm"
                >
                  {WEEKDAY_NAMES.map((dayName, idx) => (
                    <option key={dayName} value={idx}>
                      {dayName}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {settings.pay_frequency === 'monthly' && (
              <div>
                <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                  Monthly Cutoff Start Day
                </label>
                <select
                  value={settings.monthly_cutoff_start_day ?? 1}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      monthly_cutoff_start_day: Number(e.target.value),
                    })
                  }
                  className="hris-input mt-1 w-full px-3 py-2 text-sm"
                >
                  <option value={1}>1st – End of Month</option>
                  <option value={26}>26th – 25th</option>
                  <option value={21}>21st – 20th</option>
                  <option value={16}>16th – 15th</option>
                  <option value={11}>11th – 10th</option>
                  <option value={6}>6th – 5th</option>
                </select>
              </div>
            )}

            {settings.pay_frequency === 'semi-monthly' && (
              <div className="col-span-2 sm:col-span-2">
                <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                  Semi-Monthly Cutoff Split
                </label>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  {[
                    { label: '1st–15th / 16th–End', s: 1, e: 15 },
                    { label: '11th–25th / 26th–10th', s: 11, e: 25 },
                    { label: '6th–20th / 21st–5th', s: 6, e: 20 },
                  ].map((p) => {
                    const active =
                      (settings.semi_cutoff_1_start ?? 1) === p.s &&
                      (settings.semi_cutoff_1_end ?? 15) === p.e;
                    return (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() =>
                          setSettings({
                            ...settings,
                            semi_cutoff_1_start: p.s,
                            semi_cutoff_1_end: p.e,
                          })
                        }
                        className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                  <div className="flex items-center gap-1.5 text-xs text-[var(--ink-muted)]">
                    <span>Custom:</span>
                    <input
                      type="number"
                      min={1}
                      max={27}
                      aria-label="1st cutoff start day"
                      value={settings.semi_cutoff_1_start || ''}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          semi_cutoff_1_start: e.target.value === '' ? 0 : Number(e.target.value),
                        })
                      }
                      onBlur={() =>
                        setSettings({
                          ...settings,
                          semi_cutoff_1_start: Math.min(
                            27,
                            Math.max(1, Math.round(settings.semi_cutoff_1_start || 1))
                          ),
                        })
                      }
                      className="hris-input w-14 px-2 py-1 text-center font-mono text-xs"
                    />
                    <span>–</span>
                    <input
                      type="number"
                      min={2}
                      max={28}
                      aria-label="1st cutoff end day"
                      value={settings.semi_cutoff_1_end || ''}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          semi_cutoff_1_end: e.target.value === '' ? 0 : Number(e.target.value),
                        })
                      }
                      onBlur={() => {
                        const start = Math.min(27, Math.max(1, settings.semi_cutoff_1_start || 1));
                        setSettings({
                          ...settings,
                          semi_cutoff_1_end: Math.min(
                            28,
                            Math.max(start + 1, Math.round(settings.semi_cutoff_1_end || 15))
                          ),
                        });
                      }}
                      className="hris-input w-14 px-2 py-1 text-center font-mono text-xs"
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="col-span-2 sm:col-span-3 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)]/70 px-3.5 py-2 text-xs text-[var(--ink-secondary)]">
              <span className="font-semibold text-[var(--ink)]">{describePayCycle(settings)}</span>
              {' · '}Current cycle:{' '}
              <span className="font-mono font-semibold text-[var(--ink)]">
                {computePayPeriodRange(settings, 'current').start} →{' '}
                {computePayPeriodRange(settings, 'current').end}
              </span>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Standard Hrs / Day
              </label>
              <input
                type="number"
                step="0.5"
                value={settings.standard_hours_per_day}
                onChange={(e) =>
                  setSettings({ ...settings, standard_hours_per_day: Number(e.target.value) })
                }
                className="hris-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Late Grace (mins)
              </label>
              <input
                type="number"
                value={settings.late_grace_minutes}
                onChange={(e) =>
                  setSettings({ ...settings, late_grace_minutes: Number(e.target.value) })
                }
                className="hris-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Allowed Break (mins)
              </label>
              <input
                type="number"
                value={settings.allowed_break_minutes}
                onChange={(e) =>
                  setSettings({ ...settings, allowed_break_minutes: Number(e.target.value) })
                }
                className="hris-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                OT Multiplier{' '}
                <span className="font-normal text-[var(--ink-muted)]">(1.25 = 125%)</span>
              </label>
              <input
                type="number"
                step="0.05"
                value={settings.overtime_multiplier}
                onChange={(e) =>
                  setSettings({ ...settings, overtime_multiplier: Number(e.target.value) })
                }
                className="hris-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Night Diff Rate{' '}
                <span className="font-normal text-[var(--ink-muted)]">(0.10 = 10%)</span>
              </label>
              <input
                type="number"
                step="0.01"
                value={settings.night_diff_rate}
                onChange={(e) =>
                  setSettings({ ...settings, night_diff_rate: Number(e.target.value) })
                }
                className="hris-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Regular Holiday{' '}
                <span className="font-normal text-[var(--ink-muted)]">(2.0 = 200%)</span>
              </label>
              <input
                type="number"
                step="0.1"
                value={settings.regular_holiday_multiplier}
                onChange={(e) =>
                  setSettings({ ...settings, regular_holiday_multiplier: Number(e.target.value) })
                }
                className="hris-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Special Holiday{' '}
                <span className="font-normal text-[var(--ink-muted)]">(1.3 = 130%)</span>
              </label>
              <input
                type="number"
                step="0.1"
                value={settings.special_holiday_multiplier}
                onChange={(e) =>
                  setSettings({ ...settings, special_holiday_multiplier: Number(e.target.value) })
                }
                className="hris-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
          </div>

          <hr className="border-[var(--border)]" />

          <div>
            <p className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              Attendance &amp; Overtime Enforcement
            </p>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {[
                {
                  key: 'auto_deduct_break' as const,
                  label: 'Auto-Deduct Meal Break (5h+ shift)',
                  desc: `Deducts ${settings.allowed_break_minutes}m if staff skip Break Out / In`,
                },
                {
                  key: 'require_approved_ot' as const,
                  label: 'Require HR-Approved Overtime',
                  desc: 'Only pays OT hours backed by an approved OT request',
                },
              ].map((item) => {
                const enabled = Boolean(settings[item.key]);
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    onClick={() =>
                      setSettings({ ...settings, [item.key]: enabled ? 0 : 1 })
                    }
                    className={`flex items-start justify-between gap-3 rounded-lg border px-3.5 py-3 text-left transition ${
                      enabled
                        ? 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ink)]'
                        : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[var(--ink)]">{item.label}</p>
                      <p className="mt-0.5 text-xs text-[var(--ink-muted)]">{item.desc}</p>
                    </div>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-xs font-bold uppercase ${
                        enabled
                          ? 'bg-[var(--ok)] text-white'
                          : 'bg-[var(--border)] text-[var(--ink-muted)]'
                      }`}
                    >
                      {enabled ? 'ON' : 'OFF'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <hr className="border-[var(--border)]" />

          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)] mb-2.5">
              Philippine Statutory Deductions
            </p>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 text-sm">
              {[
                { key: 'deduct_sss' as const, label: 'SSS (2025)' },
                { key: 'deduct_philhealth' as const, label: 'PhilHealth (5%)' },
                { key: 'deduct_pagibig' as const, label: 'Pag-IBIG (HDMF)' },
                { key: 'deduct_withholding_tax' as const, label: 'BIR TRAIN Tax' },
              ].map((item) => {
                const enabled = Boolean(settings[item.key]);
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    onClick={() =>
                      setSettings({ ...settings, [item.key]: enabled ? 0 : 1 })
                    }
                    className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition ${
                      enabled
                        ? 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ink)]'
                        : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]'
                    }`}
                  >
                    <span className="text-xs font-semibold">{item.label}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                        enabled
                          ? 'bg-[var(--ok)] text-white'
                          : 'bg-[var(--border)] text-[var(--ink-muted)]'
                      }`}
                    >
                      {enabled ? 'ON' : 'OFF'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex justify-end border-t border-[var(--border)] pt-4">
            <button
              type="submit"
              className="hris-btn-primary inline-flex items-center gap-2 px-5 py-2.5 text-sm"
            >
              <Save className="h-4 w-4" aria-hidden="true" />
              Save Payroll Rules
            </button>
          </div>
        </form>
      )}

      {/* 3. DEPARTMENTS */}
      {section === 'departments' && (
        <div className="hris-panel space-y-4 p-6">
          <div>
            <h3 className="text-sm font-bold text-[var(--ink)]">Departments</h3>
            <p className="text-xs text-[var(--ink-muted)]">
              Add, rename (auto-updates assigned staff), or delete departments used across Employees, Schedules, and Payroll
            </p>
          </div>

          {deptMsg && (
            <NotificationBanner
              variant="success"
              message={deptMsg}
              onDismiss={() => setDeptMsg('')}
            />
          )}
          {deptErr && (
            <NotificationBanner
              variant="error"
              message={deptErr}
              onDismiss={() => setDeptErr('')}
            />
          )}

          <form onSubmit={handleAddDepartment} className="flex gap-2">
            <input
              type="text"
              required
              value={newDeptName}
              onChange={(e) => setNewDeptName(e.target.value)}
              placeholder="New department name (e.g. Security, Marketing)"
              className="hris-input flex-1 px-3 py-2 text-sm"
            />
            <button
              type="submit"
              className="hris-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add
            </button>
          </form>

          <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
            {departments.map((dept) => {
              const isEditing = editingDeptId === dept.id;
              const count = dept.employee_count ?? 0;
              return (
                <div
                  key={dept.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm"
                >
                  {isEditing ? (
                    <div className="flex flex-1 items-center gap-2">
                      <input
                        type="text"
                        value={editingDeptName}
                        onChange={(e) => setEditingDeptName(e.target.value)}
                        autoFocus
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleRenameDepartment(dept.id);
                          } else if (e.key === 'Escape') {
                            setEditingDeptId(null);
                          }
                        }}
                        className="hris-input flex-1 px-2.5 py-1.5 text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => handleRenameDepartment(dept.id)}
                        aria-label="Save department name"
                        className="rounded-lg border border-[var(--ok-border)] bg-[var(--ok-soft)] p-1.5 text-[var(--ok)] hover:brightness-95"
                      >
                        <Check className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingDeptId(null)}
                        aria-label="Cancel rename"
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--ink-muted)] hover:text-[var(--ink)]"
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="font-semibold text-[var(--ink)] truncate">{dept.name}</span>
                        <span className="rounded bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-muted)]">
                          {count} staff
                        </span>
                      </div>
                      <div className="flex flex-none items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingDeptId(dept.id);
                            setEditingDeptName(dept.name);
                            setDeptErr('');
                            setDeptMsg('');
                          }}
                          aria-label={`Rename ${dept.name}`}
                          className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                        >
                          <Edit2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteDepartment(dept)}
                          aria-label={`Delete ${dept.name}`}
                          className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 4. SECURITY */}
      {section === 'security' && (
        <form onSubmit={handlePasswordChange} className="hris-panel space-y-4 p-6">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            <div>
              <h3 className="text-sm font-bold text-[var(--ink)]">Admin Password</h3>
              <p className="text-xs text-[var(--ink-muted)]">
                Update the password used to unlock the HR &amp; Payroll Admin Portal from Kiosk mode
              </p>
            </div>
          </div>

          {pwdMsg && (
            <NotificationBanner
              variant="success"
              message={pwdMsg}
              onDismiss={() => setPwdMsg('')}
            />
          )}
          {pwdErr && (
            <NotificationBanner
              variant="error"
              message={pwdErr}
              onDismiss={() => setPwdErr('')}
            />
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Current Password
              </label>
              <input
                type="password"
                required
                placeholder="Enter current password"
                value={curPwd}
                onChange={(e) => setCurPwd(e.target.value)}
                className="hris-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                New Password
              </label>
              <input
                type="password"
                required
                placeholder="Minimum 6 characters"
                value={newPwd}
                onChange={(e) => setNewPwd(e.target.value)}
                className="hris-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="flex justify-end border-t border-[var(--border)] pt-4">
            <button type="submit" className="hris-btn-primary px-5 py-2 text-sm">
              Update Password
            </button>
          </div>
        </form>
      )}

      {/* 5. SYSTEM, LAN QR CODE, BACKUP & PRODUCTION RESET */}
      {section === 'system' && (
        <div className="space-y-5">
          {sysMsg && (
            <NotificationBanner
              variant="success"
              message={sysMsg}
              onDismiss={() => setSysMsg('')}
            />
          )}
          {sysErr && (
            <NotificationBanner
              variant="error"
              message={sysErr}
              onDismiss={() => setSysErr('')}
            />
          )}

          {/* Office Wi-Fi Access + QR Code */}
          <div className="hris-panel p-6">
            <div className="flex flex-col justify-between gap-6 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1 space-y-3">
                <div className="flex items-center gap-2">
                  <Wifi className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                  <h3 className="text-sm font-bold text-[var(--ink)]">
                    Office Wi-Fi Access (LAN)
                  </h3>
                </div>
                <p className="text-xs leading-relaxed text-[var(--ink-muted)]">
                  Scan the QR code with any phone or open the URL below on a manager&apos;s laptop
                  connected to the same office Wi-Fi network.
                </p>

                <div className="flex flex-wrap items-center gap-2">
                  <code className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 font-mono text-sm font-semibold text-[var(--ink)]">
                    {sysInfo?.lan_url ?? 'http://localhost:3001'}
                  </code>
                  <button
                    type="button"
                    onClick={handleCopyUrl}
                    className="hris-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs"
                  >
                    {copiedUrl ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[var(--ok)]" aria-hidden="true" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        Copy URL
                      </>
                    )}
                  </button>
                </div>

                <p className="text-xs text-[var(--ink-muted)]">
                  This PC:{' '}
                  <span className="font-mono text-[var(--ink-secondary)]">
                    {sysInfo?.local_url ?? 'http://localhost:3001'}
                  </span>
                </p>
              </div>

              {/* High-contrast QR Code (always crisp white background for camera scanning) */}
              <div className="flex shrink-0 flex-col items-center">
                <div className="rounded-xl border border-[var(--border)] bg-white p-2.5 shadow-xs">
                  {qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt={`QR code for ${sysInfo?.lan_url ?? 'FLOW HRIS'}`}
                      className="h-36 w-36"
                    />
                  ) : (
                    <div className="flex h-36 w-36 items-center justify-center text-xs text-neutral-500">
                      Generating QR...
                    </div>
                  )}
                </div>
                <span className="mt-1.5 text-xs font-medium text-[var(--ink-muted)]">
                  Scan to open on Wi-Fi
                </span>
              </div>
            </div>
          </div>

          {/* Automatic Local Database Backups */}
          <div className="hris-panel space-y-4 p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Database className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                  <h3 className="text-sm font-bold text-[var(--ink)]">
                    Local SQLite Backups
                  </h3>
                </div>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  Automatic daily snapshots are saved locally (keeps last 14 days)
                </p>
              </div>

              <button
                type="button"
                disabled={downloadingBackup}
                onClick={handleDownloadBackup}
                className="hris-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                {downloadingBackup ? 'Preparing...' : 'Download Backup (.db)'}
              </button>
            </div>

            {sysInfo && (
              <div className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3.5 text-xs sm:grid-cols-3">
                <div>
                  <span className="text-[var(--ink-muted)]">Database Size</span>
                  <p className="mt-0.5 font-mono font-semibold text-[var(--ink)]">
                    {(sysInfo.db_size_bytes / 1024).toFixed(1)} KB
                  </p>
                </div>
                <div>
                  <span className="text-[var(--ink-muted)]">Saved Snapshots</span>
                  <p className="mt-0.5 font-mono font-semibold text-[var(--ink)]">
                    {sysInfo.backup_count} files
                  </p>
                </div>
                <div>
                  <span className="text-[var(--ink-muted)]">Latest Auto-Backup</span>
                  <p className="mt-0.5 truncate font-mono font-semibold text-[var(--ink)]">
                    {sysInfo.last_backup?.name ?? 'Pending'}
                  </p>
                </div>
              </div>
            )}

            {/* Import / Restore Backup */}
            <div className="border-t border-[var(--border)] pt-4 space-y-3">
              <div>
                <div className="flex items-center gap-2">
                  <Upload className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                  <h4 className="text-xs font-bold uppercase tracking-wide text-[var(--ink-secondary)]">
                    Restore from Backup (.db)
                  </h4>
                </div>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  Upload a previously downloaded <span className="font-mono">.db</span> file to
                  restore all employees, DTR logs, schedules, and payroll runs. A pre-restore
                  safety snapshot is saved automatically first.
                </p>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!restoreFile || !restorePwd.trim()) return;
                  setConfirmRestoreOpen(true);
                }}
                className="grid grid-cols-1 gap-3 sm:grid-cols-12 sm:items-end"
              >
                <div className="sm:col-span-5">
                  <label
                    htmlFor="sys-restore-file"
                    className="block text-xs font-semibold text-[var(--ink-secondary)]"
                  >
                    Backup File (.db)
                  </label>
                  <input
                    ref={restoreInputRef}
                    id="sys-restore-file"
                    type="file"
                    accept=".db,application/x-sqlite3,application/octet-stream"
                    onChange={(e) => setRestoreFile(e.target.files?.[0] ?? null)}
                    className="hris-input mt-1 block w-full px-2.5 py-1.5 text-xs file:mr-2.5 file:rounded-md file:border-0 file:bg-[var(--surface-subtle)] file:px-2.5 file:py-1 file:text-xs file:font-semibold file:text-[var(--ink)] hover:file:bg-[var(--surface-hover)]"
                  />
                </div>
                <div className="sm:col-span-4">
                  <label
                    htmlFor="sys-restore-pwd"
                    className="block text-xs font-semibold text-[var(--ink-secondary)]"
                  >
                    Confirm Admin Password
                  </label>
                  <input
                    id="sys-restore-pwd"
                    type="password"
                    value={restorePwd}
                    onChange={(e) => setRestorePwd(e.target.value)}
                    placeholder="Admin password"
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  />
                </div>
                <div className="sm:col-span-3">
                  <button
                    type="submit"
                    disabled={restoring || !restoreFile || !restorePwd.trim()}
                    className="hris-btn-primary inline-flex w-full items-center justify-center gap-1.5 px-3.5 py-2 text-xs"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    {restoring ? 'Restoring...' : 'Restore Backup'}
                  </button>
                </div>
              </form>
            </div>
          </div>

          {/* Production Reset (Clear Demo Data) */}
          <div className="hris-panel space-y-4 border-[var(--danger-border)] p-6">
            <div>
              <div className="flex items-center gap-2">
                <RotateCcw className="h-4 w-4 text-[var(--danger)]" aria-hidden="true" />
                <h3 className="text-sm font-bold text-[var(--danger)]">
                  Reset for Production (Clear Demo Data)
                </h3>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
                Use this when your client approves the system and you&apos;re ready to onboard real
                staff. Clears all employees, DTR logs, leave/OT/correction requests, schedules, and
                payroll runs. <strong>Keeps</strong> your Company Profile, Payroll Rules,
                Departments, Shift Presets, 2026 PH Holidays, and Admin Password — and saves an
                automatic safety backup first.
              </p>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!resetPwd.trim()) return;
                setConfirmResetOpen(true);
              }}
              className="flex flex-wrap items-end gap-3"
            >
              <div className="min-w-[220px] flex-1">
                <label
                  htmlFor="sys-reset-pwd"
                  className="block text-xs font-semibold text-[var(--ink-secondary)]"
                >
                  Confirm Admin Password
                </label>
                <input
                  id="sys-reset-pwd"
                  type="password"
                  required
                  value={resetPwd}
                  onChange={(e) => setResetPwd(e.target.value)}
                  placeholder="Enter admin password to enable reset"
                  className="hris-input mt-1 w-full px-3 py-2 text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={resetting || !resetPwd.trim()}
                className="rounded-[0.625rem] bg-[var(--danger)] px-4 py-2 text-sm font-semibold text-white transition hover:brightness-95 disabled:opacity-45"
              >
                {resetting ? 'Resetting...' : 'Reset to Blank State'}
              </button>
            </form>
          </div>
        </div>
      )}
      </div>

      <ConfirmDialog
        open={confirmRestoreOpen}
        variant="danger"
        title="Restore Database from Backup?"
        message={
          restoreFile
            ? `Replace the current live database with "${restoreFile.name}" (${(restoreFile.size / 1024).toFixed(1)} KB)? A safety snapshot of your current database will be saved in backups/ first, and you will be asked to sign in again.`
            : ''
        }
        confirmLabel="Yes, Restore Backup"
        loading={restoring}
        onConfirm={confirmRestoreBackup}
        onCancel={() => setConfirmRestoreOpen(false)}
      />

      <ConfirmDialog
        open={confirmResetOpen}
        variant="danger"
        title="Reset All Demo & Operational Data?"
        message="This will permanently delete all employees, DTR logs, requests, schedules, and payroll runs so you can start fresh. A pre-reset safety backup will be saved in backups/ automatically."
        confirmLabel="Yes, Reset to Blank State"
        loading={resetting}
        onConfirm={confirmResetDemo}
        onCancel={() => setConfirmResetOpen(false)}
      />

      <ConfirmDialog
        open={Boolean(deleteDeptTarget)}
        variant="danger"
        title="Delete Department?"
        message={
          deleteDeptTarget
            ? `Delete department "${deleteDeptTarget.name}"? This cannot be undone.`
            : ''
        }
        confirmLabel="Delete Department"
        onConfirm={confirmDeleteDepartment}
        onCancel={() => setDeleteDeptTarget(null)}
      />
    </div>
  );
}
