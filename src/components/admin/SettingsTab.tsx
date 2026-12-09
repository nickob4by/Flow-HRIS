import { useEffect, useRef, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Banknote,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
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
import type { Branch, CompanySettings, Department, PayFrequency } from '../../../server/types';

type SettingsSection = 'company' | 'branches' | 'payroll' | 'departments' | 'security' | 'system';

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

function formatBackupTimestamp(mtime?: string): string {
  if (!mtime) return 'Waiting for first backup';
  const dt = new Date(mtime);
  if (Number.isNaN(dt.getTime())) return 'Saved recently';

  const dateKey = (d: Date) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Manila',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);

  const now = new Date();
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const timeStr = new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(dt);

  const targetKey = dateKey(dt);
  if (targetKey === dateKey(now)) return `Today, ${timeStr}`;
  if (targetKey === dateKey(yesterday)) return `Yesterday, ${timeStr}`;

  const dateStr = new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(dt);
  return `${dateStr}, ${timeStr}`;
}

export function SettingsTab() {
  const [section, setSection] = useState<SettingsSection>('company');
  const [sectionDir, setSectionDir] = useState<'forward' | 'backward'>('forward');
  const sectionOrder: SettingsSection[] = [
    'company',
    'branches',
    'payroll',
    'departments',
    'security',
    'system',
  ];
  const switchSection = (next: SettingsSection) => {
    if (next === section) return;
    setSectionDir(sectionOrder.indexOf(next) >= sectionOrder.indexOf(section) ? 'forward' : 'backward');
    setSection(next);
    setSavedMsg('');
  };
  const [settings, setSettings] = useState<CompanySettings | null>(null);
  const [savedMsg, setSavedMsg] = useState('');

  // Branches state
  const [branches, setBranches] = useState<Branch[]>([]);
  const [newBranchName, setNewBranchName] = useState('');
  const [newBranchBusiness, setNewBranchBusiness] = useState('');
  const [newBranchAddress, setNewBranchAddress] = useState('');
  const [newBranchTin, setNewBranchTin] = useState('');
  const [editingBranchId, setEditingBranchId] = useState<number | null>(null);
  const [editingBranchForm, setEditingBranchForm] = useState({
    name: '',
    business_name: '',
    address: '',
    tin: '',
  });
  const [branchMsg, setBranchMsg] = useState('');
  const [branchErr, setBranchErr] = useState('');
  const [deleteBranchTarget, setDeleteBranchTarget] = useState<Branch | null>(null);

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
  const [showRestorePanel, setShowRestorePanel] = useState(false);
  const [showDangerZone, setShowDangerZone] = useState(false);

  const loadBranches = async () => {
    const res = await apiFetch<{ branches: Branch[] }>('/api/admin/branches', {
      auth: true,
    });
    setBranches(res.branches);
  };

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
    loadBranches();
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
      setSysMsg('Backup copy saved to your computer.');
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

  const handleAddBranch = async (e: FormEvent) => {
    e.preventDefault();
    setBranchMsg('');
    setBranchErr('');
    if (!newBranchName.trim()) return;
    try {
      await apiFetch('/api/admin/branches', {
        method: 'POST',
        auth: true,
        body: JSON.stringify({
          name: newBranchName.trim(),
          business_name: newBranchBusiness.trim(),
          address: newBranchAddress.trim(),
          tin: newBranchTin.trim(),
        }),
      });
      setNewBranchName('');
      setNewBranchBusiness('');
      setNewBranchAddress('');
      setNewBranchTin('');
      setBranchMsg('Branch added.');
      await loadBranches();
    } catch (err) {
      setBranchErr((err as Error).message);
    }
  };

  const handleSaveBranch = async (id: number) => {
    setBranchMsg('');
    setBranchErr('');
    if (!editingBranchForm.name.trim()) return;
    try {
      await apiFetch(`/api/admin/branches/${id}`, {
        method: 'PUT',
        auth: true,
        body: JSON.stringify({
          name: editingBranchForm.name.trim(),
          business_name: editingBranchForm.business_name.trim(),
          address: editingBranchForm.address.trim(),
          tin: editingBranchForm.tin.trim(),
        }),
      });
      setEditingBranchId(null);
      setBranchMsg('Branch updated.');
      await loadBranches();
    } catch (err) {
      setBranchErr((err as Error).message);
    }
  };

  const confirmDeleteBranch = async () => {
    if (!deleteBranchTarget) return;
    const target = deleteBranchTarget;
    setDeleteBranchTarget(null);
    setBranchMsg('');
    setBranchErr('');
    try {
      await apiFetch(`/api/admin/branches/${target.id}`, { method: 'DELETE', auth: true });
      setBranchMsg(`Removed branch "${target.name}".`);
      await loadBranches();
    } catch (err) {
      setBranchErr((err as Error).message);
    }
  };

  if (!settings) {
    return <p className="text-sm text-[var(--ink-muted)]">Loading settings...</p>;
  }

  const tabs: Array<{ id: SettingsSection; label: string; icon: typeof Store; badge?: number }> = [
    { id: 'company', label: 'Company', icon: Store },
    { id: 'branches', label: 'Branches', icon: Building2, badge: branches.length },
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
            <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              Live Photo Proof Requirements
            </p>
            <p className="mb-2.5 text-xs text-[var(--ink-muted)]">
              Require employees to capture a live watermarked camera photo before recording each punch type.
            </p>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {[
                {
                  key: 'require_photo_time_in' as const,
                  label: 'Time In Photo',
                  desc: 'Require live selfie when starting a shift',
                },
                {
                  key: 'require_photo_break_out' as const,
                  label: 'Break Out Photo',
                  desc: 'Require live selfie when starting a break',
                },
                {
                  key: 'require_photo_break_in' as const,
                  label: 'Break In Photo',
                  desc: 'Require live selfie when returning from break',
                },
                {
                  key: 'require_photo_time_out' as const,
                  label: 'Time Out Photo',
                  desc: 'Require live selfie when ending a shift',
                },
              ].map((item) => {
                const enabled = Boolean(settings[item.key] ?? 1);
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
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)] mb-1">
              Constant Statutory Deductions (Company-Wide)
            </p>
            <p className="text-xs text-[var(--ink-muted)] mb-2.5">
              Master switches for PH statutory deductions. Individual employee eligibility is controlled per employee in the Employees tab or per Draft payroll run.
            </p>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 text-sm">
              {[
                { key: 'deduct_sss' as const, label: 'SSS (2025)' },
                { key: 'deduct_philhealth' as const, label: 'PhilHealth (5%)' },
                { key: 'deduct_pagibig' as const, label: 'Pag-IBIG (HDMF)' },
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

      {/* 2. BRANCHES & BUSINESSES */}
      {section === 'branches' && (
        <div
          key="branches"
          className={`hris-panel space-y-4 p-6 ${
            sectionDir === 'forward' ? 'hris-slide-left' : 'hris-slide-right'
          }`}
        >
          <div>
            <h3 className="text-base font-bold text-[var(--ink)]">Branches &amp; Businesses</h3>
            <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
              Organize employees, DTR logs, and separate Payroll runs per branch. Each branch&apos;s Business Name and Branch Name appear on printed payslips.
            </p>
          </div>

          {branchMsg && (
            <NotificationBanner
              variant="success"
              message={branchMsg}
              onDismiss={() => setBranchMsg('')}
            />
          )}
          {branchErr && (
            <NotificationBanner
              variant="error"
              message={branchErr}
              onDismiss={() => setBranchErr('')}
            />
          )}

          <form
            onSubmit={handleAddBranch}
            className="grid grid-cols-1 gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-3.5 sm:grid-cols-2"
          >
            <div>
              <label className="block text-[11px] font-semibold text-[var(--ink-secondary)]">
                Business / Company Name
              </label>
              <input
                type="text"
                value={newBranchBusiness}
                onChange={(e) => setNewBranchBusiness(e.target.value)}
                placeholder="e.g. Chantel Collections"
                className="hris-input mt-1 w-full px-3 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[var(--ink-secondary)]">
                Branch Name <span className="text-[var(--danger)]">*</span>
              </label>
              <input
                type="text"
                required
                value={newBranchName}
                onChange={(e) => setNewBranchName(e.target.value)}
                placeholder="e.g. Digos Branch"
                className="hris-input mt-1 w-full px-3 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[var(--ink-secondary)]">
                Address <span className="font-normal text-[var(--ink-muted)]">(optional)</span>
              </label>
              <input
                type="text"
                value={newBranchAddress}
                onChange={(e) => setNewBranchAddress(e.target.value)}
                placeholder="Branch address"
                className="hris-input mt-1 w-full px-3 py-1.5 text-sm"
              />
            </div>
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <label className="block text-[11px] font-semibold text-[var(--ink-secondary)]">
                  TIN <span className="font-normal text-[var(--ink-muted)]">(optional)</span>
                </label>
                <input
                  type="text"
                  value={newBranchTin}
                  onChange={(e) => setNewBranchTin(e.target.value)}
                  placeholder="000-000-000-000"
                  className="hris-input mt-1 w-full px-3 py-1.5 font-mono text-sm"
                />
              </div>
              <button
                type="submit"
                className="hris-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Add Branch
              </button>
            </div>
          </form>

          <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
            {branches.map((br) => {
              const isEditing = editingBranchId === br.id;
              const count = br.employee_count ?? 0;
              return (
                <div key={br.id} className="px-3.5 py-3 text-sm">
                  {isEditing ? (
                    <div className="space-y-2">
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <input
                          type="text"
                          value={editingBranchForm.business_name}
                          onChange={(e) =>
                            setEditingBranchForm({
                              ...editingBranchForm,
                              business_name: e.target.value,
                            })
                          }
                          placeholder="Business / Company Name"
                          className="hris-input px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type="text"
                          value={editingBranchForm.name}
                          onChange={(e) =>
                            setEditingBranchForm({
                              ...editingBranchForm,
                              name: e.target.value,
                            })
                          }
                          placeholder="Branch Name"
                          className="hris-input px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type="text"
                          value={editingBranchForm.address}
                          onChange={(e) =>
                            setEditingBranchForm({
                              ...editingBranchForm,
                              address: e.target.value,
                            })
                          }
                          placeholder="Address"
                          className="hris-input px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type="text"
                          value={editingBranchForm.tin}
                          onChange={(e) =>
                            setEditingBranchForm({
                              ...editingBranchForm,
                              tin: e.target.value,
                            })
                          }
                          placeholder="TIN"
                          className="hris-input px-2.5 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditingBranchId(null)}
                          className="hris-btn-secondary px-3 py-1.5 text-xs"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveBranch(br.id)}
                          className="hris-btn-primary inline-flex items-center gap-1 px-3 py-1.5 text-xs"
                        >
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          Save
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-[var(--ink)]">{br.name}</span>
                          {br.business_name && (
                            <span className="rounded bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                              {br.business_name}
                            </span>
                          )}
                          <span className="rounded bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-muted)]">
                            {count} staff
                          </span>
                        </div>
                        {(br.address || br.tin) && (
                          <p className="mt-0.5 text-xs text-[var(--ink-muted)] truncate">
                            {[br.address, br.tin ? `TIN: ${br.tin}` : ''].filter(Boolean).join(' · ')}
                          </p>
                        )}
                      </div>
                      <div className="flex flex-none items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingBranchId(br.id);
                            setEditingBranchForm({
                              name: br.name,
                              business_name: br.business_name ?? '',
                              address: br.address ?? '',
                              tin: br.tin ?? '',
                            });
                            setBranchErr('');
                            setBranchMsg('');
                          }}
                          aria-label={`Edit ${br.name}`}
                          className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                        >
                          <Edit2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteBranchTarget(br)}
                          aria-label={`Delete ${br.name}`}
                          className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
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

          {/* Open on Another Device (Wi-Fi + QR Code) */}
          <div className="hris-panel p-6">
            <div className="flex flex-col justify-between gap-6 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1 space-y-3">
                <div className="flex items-center gap-2">
                  <Wifi className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                  <h3 className="text-sm font-bold text-[var(--ink)]">
                    Open on Another Device
                  </h3>
                </div>
                <p className="text-xs leading-relaxed text-[var(--ink-muted)]">
                  Want to check attendance or payroll from your phone or another laptop? Connect
                  to the same office Wi-Fi, then scan the QR code or open the link below.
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
                        Copy Link
                      </>
                    )}
                  </button>
                </div>

                <p className="text-xs text-[var(--ink-muted)]">
                  Keep this computer turned on while other devices are connected.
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
                  Scan with phone camera
                </span>
              </div>
            </div>
          </div>

          {/* Data Backup & Safety */}
          <div className="hris-panel space-y-4 p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Database className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                  <h3 className="text-sm font-bold text-[var(--ink)]">
                    Data Backup &amp; Safety
                  </h3>
                </div>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  Your records are automatically backed up every day on this computer.
                </p>
              </div>

              <button
                type="button"
                disabled={downloadingBackup}
                onClick={handleDownloadBackup}
                className="hris-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                {downloadingBackup ? 'Preparing...' : 'Save a Backup Copy'}
              </button>
            </div>

            {sysInfo && (
              <div className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ok-border)] bg-[var(--ok-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--ok)]">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Auto-backup is ON
                  </span>
                  <span className="text-xs text-[var(--ink-muted)]">
                    Keeps the last 14 days on this computer
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-3 border-t border-[var(--border)] pt-3 text-xs sm:grid-cols-2">
                  <div>
                    <span className="text-[var(--ink-muted)]">Last saved</span>
                    <p className="mt-0.5 font-semibold text-[var(--ink)]">
                      {formatBackupTimestamp(sysInfo.last_backup?.mtime)}
                    </p>
                  </div>
                  <div>
                    <span className="text-[var(--ink-muted)]">Saved copies on this PC</span>
                    <p className="mt-0.5 font-semibold text-[var(--ink)]">
                      {sysInfo.backup_count === 1
                        ? '1 backup copy'
                        : `${sysInfo.backup_count} backup copies`}
                    </p>
                  </div>
                </div>
              </div>
            )}

            <p className="text-xs text-[var(--ink-muted)]">
              Tip: Click <strong className="font-semibold text-[var(--ink-secondary)]">Save a Backup Copy</strong>{' '}
              weekly and store the file on a USB drive or Google Drive in case this computer is
              ever damaged or replaced.
            </p>

            {/* Collapsible Restore Backup */}
            <div className="border-t border-[var(--border)] pt-3">
              <button
                type="button"
                aria-expanded={showRestorePanel}
                onClick={() => setShowRestorePanel((prev) => !prev)}
                className="flex w-full items-center justify-between gap-3 rounded-lg py-1.5 text-left transition-colors hover:text-[var(--ink)]"
              >
                <span className="flex items-center gap-2 text-xs font-semibold text-[var(--ink-secondary)]">
                  <Upload className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                  Need to restore from an older backup?
                </span>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-[var(--ink-muted)] transition-transform ${
                    showRestorePanel ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>

              {showRestorePanel && (
                <div className="mt-3 space-y-3 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-4">
                  <p className="text-xs leading-relaxed text-[var(--ink-muted)]">
                    Choose a backup file you previously saved to bring back employees, DTR logs,
                    schedules, and payroll records. A safety copy of your current data is saved
                    automatically first.
                  </p>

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
                        Backup File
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
                        Admin Password
                      </label>
                      <input
                        id="sys-restore-pwd"
                        type="password"
                        value={restorePwd}
                        onChange={(e) => setRestorePwd(e.target.value)}
                        placeholder="Enter password"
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
                        {restoring ? 'Restoring...' : 'Restore Data'}
                      </button>
                    </div>
                  </form>
                </div>
              )}
            </div>
          </div>

          {/* Collapsible Danger Zone (Start Fresh) */}
          <div className="hris-panel border-[var(--danger-border)] p-5">
            <button
              type="button"
              aria-expanded={showDangerZone}
              onClick={() => setShowDangerZone((prev) => !prev)}
              className="flex w-full items-center justify-between gap-3 text-left"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--danger)]" aria-hidden="true" />
                  <h3 className="text-sm font-bold text-[var(--danger)]">
                    Danger Zone — Clear Staff &amp; Attendance Data
                  </h3>
                </div>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  Only use this if you want to erase sample or test records and start fresh.
                </p>
              </div>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-[var(--ink-muted)] transition-transform ${
                  showDangerZone ? 'rotate-180' : ''
                }`}
                aria-hidden="true"
              />
            </button>

            {showDangerZone && (
              <div className="mt-4 space-y-4 border-t border-[var(--danger-border)] pt-4">
                <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                  <div className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3.5">
                    <p className="font-semibold text-[var(--danger)]">Will be cleared</p>
                    <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[var(--ink-secondary)]">
                      <li>All employees</li>
                      <li>Attendance &amp; DTR logs</li>
                      <li>Schedules &amp; shift assignments</li>
                      <li>Leave, OT, and correction requests</li>
                      <li>Payroll runs &amp; payslips</li>
                    </ul>
                  </div>
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3.5">
                    <p className="font-semibold text-[var(--ink)]">Will stay safe</p>
                    <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[var(--ink-secondary)]">
                      <li>Company profile &amp; logo</li>
                      <li>Payroll rules &amp; rates</li>
                      <li>Departments &amp; shift presets</li>
                      <li>PH holidays &amp; admin password</li>
                      <li>An automatic backup is saved first</li>
                    </ul>
                  </div>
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
                      placeholder="Enter admin password to unlock"
                      className="hris-input mt-1 w-full px-3 py-2 text-sm"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={resetting || !resetPwd.trim()}
                    className="inline-flex items-center gap-1.5 rounded-[0.625rem] bg-[var(--danger)] px-4 py-2 text-sm font-semibold text-white transition hover:brightness-95 disabled:opacity-45"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    {resetting ? 'Clearing...' : 'Clear Data & Start Fresh'}
                  </button>
                </form>
              </div>
            )}
          </div>
        </div>
      )}
      </div>

      <ConfirmDialog
        open={confirmRestoreOpen}
        variant="danger"
        title="Restore Data from Backup?"
        message={
          restoreFile
            ? `This will replace your current records with "${restoreFile.name}". A safety backup of your current data will be saved automatically first, and you will be asked to sign in again.`
            : ''
        }
        confirmLabel="Yes, Restore Data"
        loading={restoring}
        onConfirm={confirmRestoreBackup}
        onCancel={() => setConfirmRestoreOpen(false)}
      />

      <ConfirmDialog
        open={confirmResetOpen}
        variant="danger"
        title="Clear All Staff & Attendance Data?"
        message="This will remove all employees, DTR logs, requests, schedules, and payroll runs so you can start fresh. Your company settings, payroll rules, departments, holidays, and admin password will be kept, and a safety backup will be saved first."
        confirmLabel="Yes, Clear Data"
        loading={resetting}
        onConfirm={confirmResetDemo}
        onCancel={() => setConfirmResetOpen(false)}
      />

      <ConfirmDialog
        open={Boolean(deleteBranchTarget)}
        variant="danger"
        title={`Delete Branch "${deleteBranchTarget?.name ?? ''}"?`}
        message="Branches with assigned employees or existing payroll runs cannot be deleted. Reassign employees first if needed."
        confirmLabel="Delete Branch"
        onConfirm={confirmDeleteBranch}
        onCancel={() => setDeleteBranchTarget(null)}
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
