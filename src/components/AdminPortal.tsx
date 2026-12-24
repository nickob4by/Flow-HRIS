import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Banknote,
  Building2,
  Calendar,
  CalendarDays,
  CheckCircle2,
  CheckSquare,
  Clock,
  KeyRound,
  LayoutDashboard,
  Lock,
  Menu,
  Settings,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatDurationMinutes, formatPeso, formatTimePht } from '../lib/format';
import { ThemeToggle } from './ThemeToggle';
import { NotificationBanner } from './NotificationBanner';
import { EmployeesTab } from './admin/EmployeesTab';
import { SchedulesTab } from './admin/SchedulesTab';
import { DtrTab } from './admin/DtrTab';
import { PayrollTab } from './admin/PayrollTab';
import { ApprovalsTab } from './admin/ApprovalsTab';
import { HolidaysTab } from './admin/HolidaysTab';
import { SettingsTab } from './admin/SettingsTab';
import { AccountsTab } from './admin/AccountsTab';
import {
  hasAdminPermission,
  type AdminPermission,
  type AdminProfile,
  type AttendanceLog,
  type Holiday,
} from '../../server/types';

type AdminTab = AdminPermission | 'administrator';

type RosterFilter = 'all' | 'on_shift' | 'late' | 'undertime' | 'not_in' | 'off';

interface RosterEntry {
  employee_id: number;
  employee_code: string;
  employee_name: string;
  department?: string;
  position?: string;
  shift_label: string;
  is_rest_day: boolean;
  leave_type: string | null;
  time_in: string | null;
  break_out: string | null;
  break_in: string | null;
  time_out: string | null;
  break_minutes: number;
  auto_break: boolean;
  regular_hours: number;
  overtime_hours: number;
  late_minutes: number;
  undertime_minutes: number;
  status: string;
}

interface DashboardException {
  id: string;
  kind: 'open_prev' | 'undertime' | 'late' | 'unapproved_ot' | 'auto_break';
  employee_id: number;
  employee_name: string;
  department?: string;
  position?: string;
  work_date: string;
  detail: string;
}

interface BranchSummary {
  id: number;
  name: string;
  business_name: string;
  address: string;
  active_employees: number;
  clocked_in: number;
  late_today: number;
  latest_run: {
    id: number;
    period_start: string;
    period_end: string;
    status: 'draft' | 'finalized';
    total_net: number;
    item_count: number;
    pending_count: number;
  } | null;
}

interface DashboardData {
  today: string;
  cutoff?: { start: string; end: string };
  nextHoliday?: Holiday | null;
  branchSummaries?: BranchSummary[];
  stats: {
    totalEmployees: number;
    clockedIn: number;
    onBreak: number;
    completedToday: number;
    lateToday: number;
    undertimeToday?: number;
    openPreviousDays?: number;
    exceptionsCount?: number;
    pendingRequests: number;
    latestPayrollNet: number;
  };
  todayLogs: AttendanceLog[];
  todayRoster?: RosterEntry[];
  exceptions?: DashboardException[];
}

interface AdminPortalProps {
  admin: AdminProfile;
  onAdminUpdated?: (admin: AdminProfile) => void;
  onLockToKiosk: () => void;
}

export function AdminPortal({ admin, onAdminUpdated, onLockToKiosk }: AdminPortalProps) {
  const isSuperAdmin = admin.role === 'superadmin';
  const canAccessTab = (id: AdminTab): boolean =>
    id === 'administrator' ? isSuperAdmin : hasAdminPermission(admin, id);

  const tabOrder: AdminTab[] = [
    'dashboard',
    'employees',
    'schedules',
    'dtr',
    'payroll',
    'approvals',
    'holidays',
    'administrator',
    'settings',
  ];
  const allowedTabOrder = tabOrder.filter(canAccessTab);
  const firstAllowedTab: AdminTab = allowedTabOrder[0] ?? 'dashboard';

  const [tab, setTab] = useState<AdminTab>(firstAllowedTab);
  const [tabDir, setTabDir] = useState<'down' | 'up'>('down');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [dash, setDash] = useState<DashboardData | null>(null);
  const [fallbackPendingCount, setFallbackPendingCount] = useState(0);
  const [overviewBranchId, setOverviewBranchId] = useState<number | 'all'>('all');
  const [payrollBranchTarget, setPayrollBranchTarget] = useState<number | null>(null);
  const [rosterFilter, setRosterFilter] = useState<RosterFilter>('all');
  const [dtrFocus, setDtrFocus] = useState<{ employeeId: number; workDate: string } | null>(null);
  const sidebarBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [sidebarPill, setSidebarPill] = useState<{ top: number; height: number } | null>(null);

  // Self password modal (so staff without Settings access can still change their own password)
  const [pwdModalOpen, setPwdModalOpen] = useState(false);
  const [curPwd, setCurPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [pwdSaving, setPwdSaving] = useState(false);
  const [pwdMsg, setPwdMsg] = useState('');
  const [pwdErr, setPwdErr] = useState('');

  useEffect(() => {
    if (!canAccessTab(tab) && allowedTabOrder.length > 0) {
      setTab(allowedTabOrder[0]);
    }
  }, [admin.id, admin.role, admin.permissions.join(',')]);

  const switchTab = (next: AdminTab) => {
    if (next === tab || !canAccessTab(next)) return;
    setTabDir(tabOrder.indexOf(next) >= tabOrder.indexOf(tab) ? 'down' : 'up');
    setTab(next);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  useLayoutEffect(() => {
    const el = sidebarBtnRefs.current[tab];
    if (el) {
      setSidebarPill({ top: el.offsetTop, height: el.offsetHeight });
    }
  }, [tab, allowedTabOrder.join(',')]);

  const openDtrFor = (employeeId: number, workDate: string) => {
    if (!canAccessTab('dtr')) return;
    setDtrFocus({ employeeId, workDate });
    switchTab('dtr');
  };

  const openPayrollForBranch = (branchId: number) => {
    if (!canAccessTab('payroll')) return;
    setPayrollBranchTarget(branchId);
    switchTab('payroll');
  };

  const refreshDash = (branchOverride: number | 'all' = overviewBranchId) => {
    if (canAccessTab('dashboard')) {
      const url =
        branchOverride === 'all'
          ? '/api/admin/dashboard'
          : `/api/admin/dashboard?branch_id=${branchOverride}`;
      apiFetch<DashboardData>(url, { auth: true })
        .then(setDash)
        .catch(() => {});
    } else if (canAccessTab('approvals')) {
      apiFetch<{
        leaves: Array<{ status: string }>;
        overtimes: Array<{ status: string }>;
        corrections: Array<{ status: string }>;
      }>('/api/admin/requests', { auth: true })
        .then((res) => {
          const total =
            res.leaves.filter((r) => r.status === 'pending').length +
            res.overtimes.filter((r) => r.status === 'pending').length +
            res.corrections.filter((r) => r.status === 'pending').length;
          setFallbackPendingCount(total);
        })
        .catch(() => {});
    }
  };

  useEffect(() => {
    refreshDash(overviewBranchId);
  }, [tab, overviewBranchId, admin.id, admin.role, admin.permissions.join(',')]);

  const handleSelfPasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pwdSaving) return;
    setPwdMsg('');
    setPwdErr('');
    if (newPwd.length < 6) {
      setPwdErr('New password must be at least 6 characters.');
      return;
    }
    setPwdSaving(true);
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
    } finally {
      setPwdSaving(false);
    }
  };

  const pendingCount = canAccessTab('dashboard')
    ? (dash?.stats.pendingRequests ?? 0)
    : fallbackPendingCount;

  const allNavItems: Array<{
    id: AdminTab;
    label: string;
    icon: typeof LayoutDashboard;
    badge?: number;
  }> = [
    { id: 'dashboard', label: 'Overview', icon: LayoutDashboard },
    { id: 'employees', label: 'Employees', icon: Users },
    { id: 'schedules', label: 'Schedules', icon: CalendarDays },
    { id: 'dtr', label: 'DTR & Attendance', icon: Clock },
    { id: 'payroll', label: 'Payroll', icon: Banknote },
    { id: 'approvals', label: 'Approvals', icon: CheckSquare, badge: pendingCount },
    { id: 'holidays', label: 'Holidays', icon: Calendar },
    { id: 'administrator', label: 'Administrator', icon: ShieldCheck },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const navItems = allNavItems.filter((item) => canAccessTab(item.id));

  const todayRoster = dash?.todayRoster ?? [];
  const filteredRoster = todayRoster.filter((r) => {
    if (rosterFilter === 'all') return true;
    if (rosterFilter === 'on_shift') return r.status === 'Clocked In' || r.status === 'On Break';
    if (rosterFilter === 'late') return r.late_minutes > 0;
    if (rosterFilter === 'undertime') return r.undertime_minutes > 0;
    if (rosterFilter === 'not_in') return r.status === 'Not In Yet';
    if (rosterFilter === 'off') return r.status === 'Rest Day' || r.status === 'On Leave';
    return true;
  });

  const exceptions = dash?.exceptions ?? [];
  const exceptionsCount = dash?.stats.exceptionsCount ?? exceptions.length;

  const rosterStatusBadge = (status: string) => {
    if (status === 'Present')
      return 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ok)]';
    if (status === 'Clocked In')
      return 'border-[var(--info-border)] bg-[var(--info-soft)] text-[var(--info)]';
    if (status === 'On Break' || status === 'Late')
      return 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]';
    return 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]';
  };

  const exceptionBadge = (kind: DashboardException['kind']) => {
    if (kind === 'open_prev' || kind === 'undertime') {
      return {
        label: kind === 'open_prev' ? 'Open Punch' : 'Undertime',
        cls: 'border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]',
      };
    }
    if (kind === 'late') {
      return {
        label: 'Late',
        cls: 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]',
      };
    }
    if (kind === 'unapproved_ot') {
      return {
        label: 'Unapproved OT',
        cls: 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]',
      };
    }
    return {
      label: 'Auto Break',
      cls: 'border-[var(--info-border)] bg-[var(--info-soft)] text-[var(--info)]',
    };
  };

  return (
    <div className="flex min-h-screen bg-[var(--canvas)] text-[var(--ink)]">
      {/* Sidebar */}
      <aside className="no-print sticky top-0 hidden h-screen w-60 flex-none flex-col border-r border-[var(--border)] bg-[var(--sidebar)] md:flex">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" aria-hidden="true" />
            <div>
              <p className="text-sm font-bold tracking-tight text-[var(--ink)]">FLOW HRIS</p>
              <p className="text-[11px] text-[var(--ink-muted)]">PH Payroll &amp; DTR</p>
            </div>
          </div>
          <ThemeToggle compact />
        </div>

        <nav className="relative flex-1 space-y-0.5 p-3 overflow-y-auto">
          {sidebarPill && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-3 right-3 rounded-lg bg-[var(--surface)] shadow-xs ring-1 ring-[var(--border)] transition-[transform,height] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
              style={{
                top: 0,
                transform: `translate3d(0, ${sidebarPill.top}px, 0)`,
                height: `${sidebarPill.height}px`,
              }}
            />
          )}
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                ref={(node) => {
                  sidebarBtnRefs.current[item.id] = node;
                }}
                type="button"
                onClick={() => switchTab(item.id)}
                className={`relative z-10 flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm transition-colors duration-150 ${
                  active
                    ? 'text-[var(--ink)] font-semibold'
                    : 'font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]/70 hover:text-[var(--ink)]'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={`h-4 w-4 transition-colors duration-150 ${
                      active ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'
                    }`}
                    aria-hidden="true"
                  />
                  {item.label}
                </span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span className="rounded-full bg-[var(--accent)] px-1.5 py-0.5 font-mono text-[11px] font-bold leading-none text-[var(--accent-ink)]">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[var(--border)] p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-[var(--ink)]">{admin.fullName}</p>
              <p className="truncate font-mono text-[11px] text-[var(--ink-muted)]">
                @{admin.username} · {isSuperAdmin ? 'Admin' : 'Staff'}
              </p>
            </div>
            <button
              type="button"
              title="Change my password"
              aria-label="Change my password"
              onClick={() => {
                setPwdMsg('');
                setPwdErr('');
                setCurPwd('');
                setNewPwd('');
                setPwdModalOpen(true);
              }}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <button
            type="button"
            onClick={onLockToKiosk}
            className="hris-btn-primary flex w-full items-center justify-center gap-2 py-2 text-xs"
          >
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            Lock to Kiosk
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex flex-1 flex-col min-w-0">
        {/* Sticky Mobile Top Bar + Slide-Over Navigation Drawer */}
        <div className="no-print sticky top-0 z-30 md:hidden">
          <header className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)]/95 px-3 py-2 backdrop-blur-md">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open navigation menu"
                aria-expanded={mobileMenuOpen}
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--ink)] transition hover:bg-[var(--surface-hover)]"
              >
                <Menu className="h-5 w-5" aria-hidden="true" />
              </button>
              <div className="min-w-0">
                <p className="truncate text-sm font-bold text-[var(--ink)]">
                  {navItems.find((n) => n.id === tab)?.label ?? 'FLOW HRIS'}
                </p>
                <p className="truncate text-[11px] text-[var(--ink-muted)]">FLOW HRIS</p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <ThemeToggle compact />
              <button
                type="button"
                onClick={onLockToKiosk}
                className="hris-btn-primary inline-flex min-h-[44px] items-center gap-1.5 px-3 py-2 text-xs"
              >
                <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                Kiosk
              </button>
            </div>
          </header>
        </div>

        {/* Mobile Slide-Over Navigation Drawer */}
        {mobileMenuOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Admin Navigation"
            onClick={(e) => {
              if (e.target === e.currentTarget) setMobileMenuOpen(false);
            }}
            className="no-print fixed inset-0 z-50 flex bg-black/60 backdrop-blur-xs md:hidden"
          >
            <div className="flex h-full w-72 max-w-[85vw] flex-col border-r border-[var(--border)] bg-[var(--sidebar)] shadow-2xl">
              <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
                <div className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" aria-hidden="true" />
                  <span className="text-sm font-bold text-[var(--ink)]">FLOW HRIS</span>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close navigation menu"
                  className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>
              <nav className="flex-1 space-y-1 overflow-y-auto p-3" aria-label="Admin sections">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const active = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        switchTab(item.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-semibold transition ${
                        active
                          ? 'bg-[var(--surface)] text-[var(--ink)] ring-1 ring-[var(--border)]'
                          : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
                      }`}
                    >
                      <span className="flex items-center gap-3">
                        <Icon
                          className={`h-4 w-4 ${active ? 'text-[var(--accent)]' : ''}`}
                          aria-hidden="true"
                        />
                        {item.label}
                      </span>
                      {item.badge !== undefined && item.badge > 0 && (
                        <span className="rounded-full bg-[var(--accent)] px-2 py-0.5 font-mono text-xs font-bold text-[var(--accent-ink)]">
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
              <div className="border-t border-[var(--border)] p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-[var(--ink)]">
                      {admin.fullName}
                    </p>
                    <p className="truncate font-mono text-[11px] text-[var(--ink-muted)]">
                      @{admin.username} · {isSuperAdmin ? 'Admin' : 'Staff'}
                    </p>
                  </div>
                  <button
                    type="button"
                    title="Change my password"
                    aria-label="Change my password"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      setPwdMsg('');
                      setPwdErr('');
                      setCurPwd('');
                      setNewPwd('');
                      setPwdModalOpen(true);
                    }}
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                  >
                    <KeyRound className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onLockToKiosk();
                  }}
                  className="hris-btn-primary flex min-h-[44px] w-full items-center justify-center gap-2 py-2.5 text-xs"
                >
                  <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  Lock to Kiosk
                </button>
              </div>
            </div>
          </div>
        )}

        <main className="mx-auto flex-1 p-5 sm:p-8 max-w-7xl w-full">
          <div key={tab} className={tabDir === 'down' ? 'tab-enter-down' : 'tab-enter-up'}>
            {tab === 'dashboard' && canAccessTab('dashboard') && (
            <div className="space-y-6">
              {/* Header + Cutoff & Holiday Context Strip */}
              <div className="hris-page-header flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h1 className="text-2xl font-bold tracking-tight text-[var(--ink)]">
                    Operations Overview
                  </h1>
                  <p className="mt-0.5 text-sm text-[var(--ink-muted)]">
                    Live attendance ledger &amp; exceptions for{' '}
                    <span className="whitespace-nowrap font-mono">{dash?.today ?? 'today'} (PHT)</span>
                  </p>
                </div>

                {dash?.cutoff && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 font-mono text-[var(--ink-secondary)]">
                      <CalendarDays className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                      Cutoff {dash.cutoff.start} → {dash.cutoff.end}
                    </span>
                    {dash.nextHoliday && (
                      <button
                        type="button"
                        onClick={() => switchTab('holidays')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)]"
                      >
                        <Calendar className="h-3.5 w-3.5 text-[var(--warn)]" aria-hidden="true" />
                        <span>
                          Next:{' '}
                          <strong className="text-[var(--ink)]">{dash.nextHoliday.name}</strong> (
                          <span className="font-mono">{dash.nextHoliday.holiday_date}</span> ·{' '}
                          {dash.nextHoliday.holiday_type === 'regular' ? '200%' : '130%'})
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Branch Filter Bar */}
              {(dash?.branchSummaries?.length ?? 0) > 0 && (
                <div
                  role="tablist"
                  aria-label="Filter overview by branch"
                  className="inline-flex flex-wrap gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-1.5"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={overviewBranchId === 'all'}
                    onClick={() => setOverviewBranchId('all')}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      overviewBranchId === 'all'
                        ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs ring-1 ring-[var(--border)]'
                        : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <span>All Branches</span>
                    <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                      {dash?.branchSummaries?.length ?? 0}
                    </span>
                  </button>
                  {dash?.branchSummaries?.map((br) => {
                    const active = overviewBranchId === br.id;
                    const pendingAdj =
                      br.latest_run?.status === 'draft' ? br.latest_run.pending_count : 0;
                    return (
                      <button
                        key={br.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setOverviewBranchId(br.id)}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                          active
                            ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs ring-1 ring-[var(--border)]'
                            : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                        }`}
                      >
                        <Building2 className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                        <span>{br.name}</span>
                        {pendingAdj > 0 && (
                          <span className="rounded-full bg-[var(--warn-soft)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--warn)]">
                            {pendingAdj}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Actionable Horizontal Ledger Strip */}
              <div className="hris-panel grid grid-cols-2 divide-y divide-[var(--border)] sm:grid-cols-4 sm:divide-x sm:divide-y-0 overflow-hidden">
                <button
                  type="button"
                  onClick={() => switchTab('employees')}
                  className="group p-5 text-left transition hover:bg-[var(--surface-hover)]"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-medium text-[var(--ink-muted)]">Active Staff</p>
                    <ArrowRight className="h-3.5 w-3.5 text-[var(--ink-muted)] opacity-0 transition group-hover:opacity-100" />
                  </div>
                  <p className="mt-1.5 font-mono text-2xl font-bold text-[var(--ink)] tabular-nums">
                    {dash?.stats.totalEmployees ?? 0}
                  </p>
                  <p className="mt-1 text-xs text-[var(--ink-muted)]">
                    {dash?.stats.clockedIn ?? 0} in · {dash?.stats.onBreak ?? 0} on break ·{' '}
                    {dash?.stats.completedToday ?? 0} done
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => switchTab('dtr')}
                  className="group p-5 text-left transition hover:bg-[var(--surface-hover)]"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-medium text-[var(--ink-muted)]">
                      Cutoff Exceptions
                    </p>
                    <ArrowRight className="h-3.5 w-3.5 text-[var(--ink-muted)] opacity-0 transition group-hover:opacity-100" />
                  </div>
                  <p
                    className={`mt-1.5 font-mono text-2xl font-bold tabular-nums ${
                      exceptionsCount > 0 ? 'text-[var(--danger)]' : 'text-[var(--ink)]'
                    }`}
                  >
                    {exceptionsCount}
                  </p>
                  <p className="mt-1 text-xs text-[var(--ink-muted)]">
                    {dash?.stats.lateToday ?? 0} late · {dash?.stats.undertimeToday ?? 0} UT today
                    {(dash?.stats.openPreviousDays ?? 0) > 0
                      ? ` · ${dash?.stats.openPreviousDays} open prev`
                      : ''}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => switchTab('approvals')}
                  className="group p-5 text-left transition hover:bg-[var(--surface-hover)]"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-medium text-[var(--ink-muted)]">Pending Approvals</p>
                    <ArrowRight className="h-3.5 w-3.5 text-[var(--ink-muted)] opacity-0 transition group-hover:opacity-100" />
                  </div>
                  <p
                    className={`mt-1.5 font-mono text-2xl font-bold tabular-nums ${
                      pendingCount > 0 ? 'text-[var(--warn)]' : 'text-[var(--ink)]'
                    }`}
                  >
                    {pendingCount}
                  </p>
                  <p className="mt-1 text-xs text-[var(--ink-muted)]">
                    DTR, Leave &amp; OT queue
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => switchTab('payroll')}
                  className="group p-5 text-left transition hover:bg-[var(--surface-hover)]"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-medium text-[var(--ink-muted)]">Latest Net Payroll</p>
                    <ArrowRight className="h-3.5 w-3.5 text-[var(--ink-muted)] opacity-0 transition group-hover:opacity-100" />
                  </div>
                  <p className="mt-1.5 font-mono text-2xl font-bold text-[var(--ok)] tabular-nums">
                    {formatPeso(dash?.stats.latestPayrollNet ?? 0)}
                  </p>
                  <p className="mt-1 text-xs text-[var(--ink-muted)]">
                    {overviewBranchId === 'all' ? 'Combined latest runs' : 'Branch latest cutoff'}
                  </p>
                </button>
              </div>

              {/* Branch Payroll & Staff Status Grid (shown on All Branches) */}
              {overviewBranchId === 'all' && (dash?.branchSummaries?.length ?? 0) > 0 && (
                <div className="space-y-2.5">
                  <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                    <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)] whitespace-nowrap">
                      Branch Payroll Status
                    </h2>
                    <span className="text-xs text-[var(--ink-muted)]">
                      Click a branch to filter Overview or jump directly into its Payroll tab
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {dash?.branchSummaries?.map((br) => {
                      const lr = br.latest_run;
                      const adjustedCount = lr ? lr.item_count - lr.pending_count : 0;
                      return (
                        <div
                          key={br.id}
                          className="hris-panel flex flex-col justify-between gap-3 p-4"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => setOverviewBranchId(br.id)}
                              className="text-left group min-w-0"
                            >
                              {br.business_name && (
                                <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--accent)] truncate">
                                  {br.business_name}
                                </p>
                              )}
                              <p className="text-sm font-bold text-[var(--ink)] group-hover:text-[var(--accent)] truncate">
                                {br.name}
                              </p>
                              <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                                {br.active_employees} staff · {br.clocked_in} on shift
                                {br.late_today > 0 ? ` · ${br.late_today} late` : ''}
                              </p>
                            </button>
                            {lr ? (
                              <span
                                className={`shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase ${
                                  lr.status === 'finalized'
                                    ? 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ok)]'
                                    : lr.pending_count > 0
                                      ? 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]'
                                      : 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ok)]'
                                }`}
                              >
                                {lr.status === 'finalized'
                                  ? 'Finalized'
                                  : lr.pending_count > 0
                                    ? `Draft · ${adjustedCount}/${lr.item_count}`
                                    : 'Ready to Finalize'}
                              </span>
                            ) : (
                              <span className="shrink-0 rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[10px] font-semibold uppercase text-[var(--ink-muted)]">
                                No Run Yet
                              </span>
                            )}
                          </div>

                          <div className="flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-xs">
                            <div>
                              <p className="text-[11px] text-[var(--ink-muted)]">
                                {lr ? `${lr.period_start} → ${lr.period_end}` : 'Latest Net Payout'}
                              </p>
                              <p className="font-mono text-sm font-bold text-[var(--ok)]">
                                {formatPeso(lr?.total_net ?? 0)}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => openPayrollForBranch(br.id)}
                              className="hris-btn-secondary inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold"
                            >
                              Open Payroll
                              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 2-Column Operations Grid: Today's Live Roster + Needs Attention Feed */}
              <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
                {/* LEFT: Today's Live Roster (Scheduled vs Actual) */}
                <div className="hris-panel overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
                    <div>
                      <h2 className="text-sm font-bold text-[var(--ink)]">
                        Today&apos;s Live Roster ({filteredRoster.length})
                      </h2>
                      <p className="text-xs text-[var(--ink-muted)]">
                        Scheduled shift vs. actual punches, tardiness, and undertime
                      </p>
                    </div>
                    <div className="inline-flex flex-wrap gap-1">
                      {(
                        [
                          { id: 'all', label: 'All' },
                          { id: 'on_shift', label: 'On Shift' },
                          { id: 'late', label: 'Late' },
                          { id: 'undertime', label: 'Undertime' },
                          { id: 'not_in', label: 'Not In Yet' },
                          { id: 'off', label: 'Rest / Leave' },
                        ] as Array<{ id: RosterFilter; label: string }>
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setRosterFilter(f.id)}
                          className={`min-h-[44px] sm:min-h-0 rounded-md px-3 py-2 sm:px-2.5 sm:py-1 text-xs font-semibold transition ${
                            rosterFilter === f.id
                              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {filteredRoster.length === 0 ? (
                    <p className="px-5 py-10 text-sm text-[var(--ink-muted)]">
                      No staff match the selected filter for today.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)] text-xs font-semibold text-[var(--ink-muted)]">
                          <tr>
                            <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Employee</th>
                            <th className="px-3 py-2.5 whitespace-nowrap">Shift</th>
                            <th className="px-3 py-2.5 whitespace-nowrap">In / Out</th>
                            <th className="px-3 py-2.5 text-right whitespace-nowrap">Break</th>
                            <th className="py-2.5 pl-3 pr-5 whitespace-nowrap">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]">
                          {filteredRoster.map((r) => (
                            <tr key={r.employee_id} className="hover:bg-[var(--surface-hover)]">
                              <td className="py-3 pl-5 pr-3">
                                <p className="font-semibold text-[var(--ink)]">
                                  {r.employee_name}
                                </p>
                                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                                  <span className="text-[var(--ink-muted)]">{r.position || r.department}</span>
                                  {r.late_minutes > 0 && (
                                    <span className="font-semibold text-[var(--warn)]">
                                      Late {formatDurationMinutes(r.late_minutes)}
                                    </span>
                                  )}
                                  {r.undertime_minutes > 0 && (
                                    <span className="font-semibold text-[var(--danger)]">
                                      UT {formatDurationMinutes(r.undertime_minutes)}
                                    </span>
                                  )}
                                  {r.auto_break && (
                                    <span className="font-medium text-[var(--info)]">
                                      Auto {formatDurationMinutes(r.break_minutes)} break
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-3 font-mono text-xs text-[var(--ink-muted)] whitespace-nowrap">
                                {r.shift_label}
                              </td>
                              <td className="px-3 py-3 font-mono text-xs text-[var(--ink-secondary)] whitespace-nowrap">
                                {r.time_in ? (
                                  <>
                                    <span>{formatTimePht(r.time_in)}</span>
                                    <span className="mx-1 text-[var(--ink-muted)]">→</span>
                                    <span>{formatTimePht(r.time_out)}</span>
                                  </>
                                ) : (
                                  <span className="text-[var(--ink-muted)]">—</span>
                                )}
                              </td>
                              <td className="px-3 py-3 text-right font-mono text-xs text-[var(--ink-muted)] whitespace-nowrap">
                                {r.break_minutes > 0
                                  ? r.auto_break
                                    ? `Auto ${r.break_minutes}m`
                                    : `${r.break_minutes}m`
                                  : r.break_out && !r.break_in
                                    ? 'On break'
                                    : '—'}
                              </td>
                              <td className="py-3 pl-3 pr-5 whitespace-nowrap">
                                <span
                                  className={`inline-flex rounded-md border px-2 py-0.5 text-xs font-semibold ${rosterStatusBadge(
                                    r.status
                                  )}`}
                                >
                                  {r.status}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* RIGHT: Needs Attention Exceptions Feed */}
                <aside className="hris-panel overflow-hidden">
                  <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-5 py-3.5">
                    <div className="flex items-center gap-2">
                      <AlertTriangle
                        className={`h-4 w-4 ${
                          exceptions.length > 0 ? 'text-[var(--warn)]' : 'text-[var(--ink-muted)]'
                        }`}
                        aria-hidden="true"
                      />
                      <h2 className="text-sm font-bold text-[var(--ink)]">
                        Needs Attention ({exceptionsCount})
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => switchTab('dtr')}
                      className="inline-flex min-h-[44px] sm:min-h-0 items-center px-2 text-xs font-semibold text-[var(--accent)] hover:underline"
                    >
                      Review DTR →
                    </button>
                  </div>

                  {exceptions.length === 0 ? (
                    <div className="flex flex-col items-center justify-center px-5 py-10 text-center">
                      <CheckCircle2
                        className="h-7 w-7 text-[var(--ok)]"
                        aria-hidden="true"
                      />
                      <p className="mt-2 text-sm font-semibold text-[var(--ink)]">
                        All clear for this cutoff
                      </p>
                      <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                        No late arrivals, undertime, missing punches, or unapproved OT flagged.
                      </p>
                    </div>
                  ) : (
                    <div className="max-h-[460px] divide-y divide-[var(--border)] overflow-y-auto">
                      {exceptions.map((ex) => {
                        const badge = exceptionBadge(ex.kind);
                        return (
                          <button
                            key={ex.id}
                            type="button"
                            onClick={() => openDtrFor(ex.employee_id, ex.work_date)}
                            className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left transition hover:bg-[var(--surface-hover)]"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-xs font-bold text-[var(--ink)]">
                                {ex.employee_name}
                              </p>
                              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                                {ex.detail}
                              </p>
                              <p className="mt-0.5 font-mono text-xs text-[var(--ink-muted)]">
                                {ex.work_date} · {ex.position || ex.department}
                              </p>
                            </div>
                            <span
                              className={`shrink-0 rounded-md border px-2 py-0.5 text-xs font-semibold ${badge.cls}`}
                            >
                              {badge.label}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </aside>
              </div>
            </div>
          )}

          {tab === 'employees' && canAccessTab('employees') && <EmployeesTab />}
          {tab === 'schedules' && canAccessTab('schedules') && <SchedulesTab />}
          {tab === 'dtr' && canAccessTab('dtr') && (
            <DtrTab focusTarget={dtrFocus} onFocusConsumed={() => setDtrFocus(null)} />
          )}
          {tab === 'payroll' && canAccessTab('payroll') && (
            <PayrollTab
              initialBranchId={payrollBranchTarget}
              onInitialBranchConsumed={() => setPayrollBranchTarget(null)}
            />
          )}
          {tab === 'approvals' && canAccessTab('approvals') && (
            <ApprovalsTab onDecision={refreshDash} />
          )}
          {tab === 'holidays' && canAccessTab('holidays') && <HolidaysTab />}
          {tab === 'settings' && canAccessTab('settings') && (
            <SettingsTab isSuperAdmin={isSuperAdmin} />
          )}
          {tab === 'administrator' && isSuperAdmin && (
            <AccountsTab currentAdmin={admin} onCurrentAdminUpdated={onAdminUpdated} />
          )}
          </div>
        </main>
      </div>

      {/* Self-service Change Password modal */}
      {pwdModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="self-pwd-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !pwdSaving) setPwdModalOpen(false);
          }}
        >
          <div className="hris-panel kiosk-fade-up w-full max-w-md overflow-hidden shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-[var(--border)] px-6 py-4">
              <div>
                <h3 id="self-pwd-title" className="text-base font-semibold text-[var(--ink)]">
                  Change My Password
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  Signed in as @{admin.username}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPwdModalOpen(false)}
                disabled={pwdSaving}
                aria-label="Close dialog"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={handleSelfPasswordChange}>
              <div className="space-y-3 px-6 py-5">
                <div>
                  <label
                    htmlFor="self-cur-pwd"
                    className="block text-xs font-semibold text-[var(--ink-secondary)]"
                  >
                    Current Password
                  </label>
                  <input
                    id="self-cur-pwd"
                    type="password"
                    value={curPwd}
                    onChange={(e) => setCurPwd(e.target.value)}
                    autoComplete="current-password"
                    required
                    autoFocus
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label
                    htmlFor="self-new-pwd"
                    className="block text-xs font-semibold text-[var(--ink-secondary)]"
                  >
                    New Password
                  </label>
                  <input
                    id="self-new-pwd"
                    type="password"
                    value={newPwd}
                    onChange={(e) => setNewPwd(e.target.value)}
                    placeholder="At least 6 characters"
                    autoComplete="new-password"
                    required
                    minLength={6}
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  />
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
              </div>
              <div className="flex items-center justify-end gap-2.5 border-t border-[var(--border)] bg-[var(--surface-subtle)]/65 px-6 py-4">
                <button
                  type="button"
                  onClick={() => setPwdModalOpen(false)}
                  disabled={pwdSaving}
                  className="hris-btn-secondary px-4 py-2 text-sm"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={pwdSaving}
                  className="hris-btn-primary px-4 py-2 text-sm"
                >
                  {pwdSaving ? 'Updating...' : 'Update Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
