import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  Camera,
  ClipboardList,
  Clock,
  Coffee,
  Delete,
  Edit3,
  Eye,
  EyeOff,
  KeyRound,
  LogIn,
  LogOut,
  MapPin,
  Plus,
  Receipt,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatDurationMinutes, formatTimePht, toPhtDateString } from '../lib/format';
import { compressProofImage } from '../lib/imageProof';
import { KioskPayslipsTab } from './KioskPayslipsTab';
import { NotificationBanner } from './NotificationBanner';
import { PunchCameraModal } from './PunchCameraModal';
import { ThemeToggle } from './ThemeToggle';
import type {
  AttendanceLog,
  CorrectionField,
  Holiday,
  LeaveRequest,
  LeaveType,
  OvertimeRequest,
  PhotoPolicy,
  PunchAction,
  ShiftSchedule,
  TimeCorrectionRequest,
} from '../../server/types';

interface KioskRequestsPayload {
  leaves: LeaveRequest[];
  overtimes: OvertimeRequest[];
  corrections: TimeCorrectionRequest[];
}

interface KioskSchedulePayload {
  week_start: string;
  week_end: string;
  today: string;
  schedules: ShiftSchedule[];
  holidays: Holiday[];
  approved_leaves: Array<{
    id: number;
    leave_type: string;
    start_date: string;
    end_date: string;
    days: number;
  }>;
}

function formatShiftTime12(hhmm: string): string {
  if (!hhmm || !hhmm.includes(':')) return '';
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const hr12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${hr12}:00 ${suffix}` : `${hr12}:${String(m).padStart(2, '0')} ${suffix}`;
}

function scheduleBadgeClasses(color: string, isRestDay: number): string {
  if (isRestDay) {
    return 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]';
  }
  switch (color) {
    case 'ok':
      return 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ok)]';
    case 'accent':
      return 'border-[var(--accent)]/25 bg-[var(--accent-soft)] text-[var(--accent)]';
    case 'warn':
      return 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]';
    default:
      return 'border-[var(--info-border)] bg-[var(--info-soft)] text-[var(--info)]';
  }
}

interface KioskBranch {
  id: number;
  name: string;
  business_name: string;
  address: string;
}

interface KioskEmployee {
  id: number;
  employee_code: string;
  full_name: string;
  branch_id?: number | null;
  branch_name?: string;
  department: string;
  position: string;
  shift_start: string;
  shift_end: string;
  time_in: string | null;
  break_out: string | null;
  break_in: string | null;
  time_out: string | null;
  today_status: string | null;
}

interface VerifiedSession {
  employee: {
    id: number;
    employee_code: string;
    full_name: string;
    branch_id?: number | null;
    branch_name?: string;
    department: string;
    position: string;
    shift_start: string;
    shift_end: string;
    vl_credits: number;
    sl_credits: number;
    sil_credits: number;
  };
  pin: string;
  today: string;
  photo_policy?: PhotoPolicy;
  today_log: AttendanceLog | null;
  allowed_actions: PunchAction[];
}

const REMEMBERED_USER_KEY = 'flow_hris_remembered_user';
const DEFAULT_PHOTO_POLICY: PhotoPolicy = {
  time_in: true,
  break_out: true,
  break_in: true,
  time_out: true,
};

interface KioskDtrPayload {
  start: string;
  end: string;
  logs: AttendanceLog[];
  corrections: TimeCorrectionRequest[];
  overtime_requests?: OvertimeRequest[];
  policy?: {
    auto_deduct_break: boolean;
    require_approved_ot: boolean;
    allowed_break_minutes: number;
  };
}

interface KioskViewProps {
  onOpenAdminLogin: () => void;
  adminLoginOpen?: boolean;
}

function isoToPhtHHMM(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(Date.parse(iso) + 8 * 3600 * 1000);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(11, 16);
}

function formatDateWithWeekday(isoDate: string): { date: string; weekday: string } {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const weekday = dt.toLocaleDateString('en-PH', { weekday: 'short', timeZone: 'UTC' });
  return { date: isoDate, weekday };
}

function addIsoDays(isoDate: string, delta: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return isoDate;
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

function inclusiveDaysBetween(startIso: string, endIso: string): number {
  const s = Date.parse(`${startIso}T00:00:00Z`);
  const e = Date.parse(`${endIso}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return 0;
  return Math.round((e - s) / 86400000) + 1;
}

const CORRECTION_FIELD_LABELS: Record<CorrectionField, string> = {
  time_in: 'Time In',
  break_out: 'Break Out',
  break_in: 'Break In',
  time_out: 'Time Out',
  clear_time_out: 'Clear Accidental Time Out',
};

const IDLE_TIMEOUT_MS = 60_000;

export function KioskView({ onOpenAdminLogin, adminLoginOpen = false }: KioskViewProps) {
  const [now, setNow] = useState(() => new Date());
  const [companyName, setCompanyName] = useState('FLOW Lounge & Bar');
  const [branches, setBranches] = useState<KioskBranch[]>([]);
  const [selectedBranchId, setSelectedBranchId] = useState<number | null>(null);
  const [searchAllBranches, setSearchAllBranches] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const rememberedAppliedRef = useRef(false);
  const [photoPolicy, setPhotoPolicy] = useState<PhotoPolicy>(DEFAULT_PHOTO_POLICY);
  const [serverTimeOffsetMs, setServerTimeOffsetMs] = useState(0);
  const [employees, setEmployees] = useState<KioskEmployee[]>([]);

  // Live camera punch modal state
  const [cameraAction, setCameraAction] = useState<PunchAction | null>(null);
  const [cameraSubmitError, setCameraSubmitError] = useState('');
  const [previewObjectUrl, setPreviewObjectUrl] = useState<string | null>(null);

  // Spotlight search state
  const [search, setSearch] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const searchWrapRef = useRef<HTMLDivElement>(null);

  // FLIP glide refs for smooth GPU-composited clock transition
  const clockFaceRef = useRef<HTMLDivElement>(null);
  const prevClockRectRef = useRef<DOMRect | null>(null);

  // Selected employee & PIN state
  const [selectedEmp, setSelectedEmp] = useState<KioskEmployee | null>(null);
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState('');
  const [verifying, setVerifying] = useState(false);

  // Verified session state
  const [session, setSession] = useState<VerifiedSession | null>(null);
  const [sessionTab, setSessionTab] = useState<
    'punch' | 'schedule' | 'dtr' | 'payslips' | 'requests' | 'status' | 'pin'
  >('punch');
  const [sessionTabDir, setSessionTabDir] = useState<'forward' | 'backward'>('forward');
  const kioskTabOrder = ['punch', 'schedule', 'dtr', 'payslips', 'requests', 'status', 'pin'] as const;
  const kioskTabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [kioskPill, setKioskPill] = useState<{ left: number; width: number } | null>(null);

  const switchSessionTab = (
    next: 'punch' | 'schedule' | 'dtr' | 'payslips' | 'requests' | 'status' | 'pin'
  ) => {
    if (next === sessionTab) return;
    const prevIdx = kioskTabOrder.indexOf(sessionTab);
    const nextIdx = kioskTabOrder.indexOf(next);
    setSessionTabDir(nextIdx >= prevIdx ? 'forward' : 'backward');
    setSessionTab(next);
  };

  useLayoutEffect(() => {
    if (!session) return;
    const el = kioskTabRefs.current[sessionTab];
    if (el) {
      setKioskPill({ left: el.offsetLeft, width: el.offsetWidth });
    }
  }, [session, sessionTab]);

  // Employee "My Requests" status tracking state
  const [myRequests, setMyRequests] = useState<KioskRequestsPayload | null>(null);
  const [myReqLoading, setMyReqLoading] = useState(false);
  const [myReqStatusFilter, setMyReqStatusFilter] = useState<
    'all' | 'pending' | 'approved' | 'rejected'
  >('all');
  const [myReqKindFilter, setMyReqKindFilter] = useState<
    'all' | 'leave' | 'overtime' | 'correction'
  >('all');
  const [cancellingKey, setCancellingKey] = useState<string | null>(null);
  const [myReqNotice, setMyReqNotice] = useState('');
  const [myReqError, setMyReqError] = useState('');
  const [editReqModal, setEditReqModal] = useState<{
    kind: 'leave' | 'overtime' | 'correction';
    id: number;
    leave_type: LeaveType;
    start_date: string;
    end_date: string;
    work_date: string;
    hours: string;
    field: CorrectionField;
    requested_time: string;
    reason: string;
    proof_image: string;
  } | null>(null);
  const [editReqSaving, setEditReqSaving] = useState(false);
  const [editReqError, setEditReqError] = useState('');
  const [editProofLoading, setEditProofLoading] = useState(false);
  const [editDragActive, setEditDragActive] = useState(false);
  const editProofInputRef = useRef<HTMLInputElement | null>(null);
  const [previewProofUrl, setPreviewProofUrl] = useState<string | null>(null);
  const [punchMessage, setPunchMessage] = useState('');
  const [punchAlerts, setPunchAlerts] = useState<string[]>([]);
  const [punchError, setPunchError] = useState('');
  const [punching, setPunching] = useState(false);
  const [confirmTimeOut, setConfirmTimeOut] = useState(false);

  // Employee "My Schedule" state
  const [schedWeek, setSchedWeek] = useState<'current' | 'next'>('current');
  const [schedData, setSchedData] = useState<KioskSchedulePayload | null>(null);
  const [schedLoading, setSchedLoading] = useState(false);

  // Employee "My DTR" state
  const [dtrRange, setDtrRange] = useState<'cutoff' | '30d'>('cutoff');
  const [dtrData, setDtrData] = useState<KioskDtrPayload | null>(null);
  const [dtrLoading, setDtrLoading] = useState(false);

  // Pre-filled Time Correction Modal state
  const [corrTargetLog, setCorrTargetLog] = useState<AttendanceLog | null>(null);
  const [corrModalOpen, setCorrModalOpen] = useState(false);
  const [corrDate, setCorrDate] = useState(() => toPhtDateString());
  const [corrField, setCorrField] = useState<CorrectionField>('time_out');
  const [corrTime, setCorrTime] = useState('18:00');
  const [corrReason, setCorrReason] = useState('');
  const [corrProof, setCorrProof] = useState('');
  const [corrProofName, setCorrProofName] = useState('');
  const [corrProofKb, setCorrProofKb] = useState<number | null>(null);
  const [corrProofLoading, setCorrProofLoading] = useState(false);
  const [corrDragActive, setCorrDragActive] = useState(false);
  const corrProofInputRef = useRef<HTMLInputElement | null>(null);
  const [corrSubmitting, setCorrSubmitting] = useState(false);
  const [corrError, setCorrError] = useState('');
  const [dtrNotice, setDtrNotice] = useState('');

  // Pre-filled Overtime Request Modal state (from My DTR / Time Out)
  const [otTargetLog, setOtTargetLog] = useState<AttendanceLog | null>(null);
  const [otModalOpen, setOtModalOpen] = useState(false);
  const [otClaimHours, setOtClaimHours] = useState('');
  const [otReason, setOtReason] = useState('');
  const [otSubmitting, setOtSubmitting] = useState(false);
  const [otError, setOtError] = useState('');

  // Leave request form state
  const [leaveType, setLeaveType] = useState<LeaveType>('VL');
  const [startDate, setStartDate] = useState(() => toPhtDateString());
  const [endDate, setEndDate] = useState(() => toPhtDateString());
  const [reqReason, setReqReason] = useState('');
  const [reqMessage, setReqMessage] = useState('');
  const [reqError, setReqError] = useState('');
  const [reqSubmitting, setReqSubmitting] = useState(false);

  // Employee Change PIN state
  const [curPinInput, setCurPinInput] = useState('');
  const [newPinInput, setNewPinInput] = useState('');
  const [confirmPinInput, setConfirmPinInput] = useState('');
  const [showCurPin, setShowCurPin] = useState(false);
  const [showNewPin, setShowNewPin] = useState(false);
  const [showConfirmPin, setShowConfirmPin] = useState(false);
  const [changePinMsg, setChangePinMsg] = useState('');
  const [changePinErr, setChangePinErr] = useState('');
  const [changingPin, setChangingPin] = useState(false);

  const isEngaged = Boolean(selectedEmp || session);

  const loadRoster = useCallback(async () => {
    try {
      const data = await apiFetch<{
        company_name: string;
        server_time?: string;
        photo_policy?: PhotoPolicy;
        branches?: KioskBranch[];
        employees: KioskEmployee[];
      }>('/api/kiosk/employees');
      setCompanyName(data.company_name);
      if (data.server_time) {
        const srvMs = Date.parse(data.server_time);
        if (Number.isFinite(srvMs)) {
          setServerTimeOffsetMs(srvMs - Date.now());
        }
      }
      if (data.photo_policy) {
        setPhotoPolicy(data.photo_policy);
      }
      const nextBranches = data.branches ?? [];
      setBranches(nextBranches);
      setEmployees(data.employees);

      // Initialize branch from URL (?branch=id-or-name), saved device preference, or first branch
      if (nextBranches.length > 0) {
        setSelectedBranchId((prev) => {
          if (prev && nextBranches.some((b) => b.id === prev)) return prev;
          const urlParam = new URLSearchParams(window.location.search).get('branch')?.trim();
          if (urlParam) {
            const byId = nextBranches.find((b) => String(b.id) === urlParam);
            if (byId) return byId.id;
            const slug = urlParam.toLowerCase();
            const byName = nextBranches.find(
              (b) =>
                b.name.toLowerCase() === slug ||
                b.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') === slug
            );
            if (byName) return byName.id;
          }
          try {
            const raw = window.localStorage.getItem(REMEMBERED_USER_KEY);
            if (raw) {
              const saved = JSON.parse(raw) as { branchId?: number; employeeId?: number };
              if (saved.branchId && nextBranches.some((b) => b.id === saved.branchId)) {
                return saved.branchId;
              }
            }
          } catch {
            // ignore storage errors
          }
          return nextBranches[0].id;
        });
      }

      // Auto-select remembered employee once on initial load (jumps straight to PIN pad)
      if (!rememberedAppliedRef.current) {
        rememberedAppliedRef.current = true;
        try {
          const raw = window.localStorage.getItem(REMEMBERED_USER_KEY);
          if (raw) {
            const saved = JSON.parse(raw) as { branchId?: number; employeeId?: number };
            if (saved.employeeId) {
              const match = data.employees.find((e) => e.id === saved.employeeId);
              if (match) {
                setSelectedEmp(match);
                setRememberMe(true);
              }
            }
          }
        } catch {
          // ignore storage errors
        }
      }
    } catch {
      // keep previous roster if offline briefly
    }
  }, []);

  useEffect(() => {
    loadRoster();
    const clockId = window.setInterval(() => setNow(new Date()), 1000);
    const refreshId = window.setInterval(loadRoster, 20000);
    return () => {
      window.clearInterval(clockId);
      window.clearInterval(refreshId);
    };
  }, [loadRoster]);

  const captureClockRect = useCallback(() => {
    if (clockFaceRef.current) {
      prevClockRectRef.current = clockFaceRef.current.getBoundingClientRect();
    }
  }, []);

  useLayoutEffect(() => {
    const el = clockFaceRef.current;
    const prev = prevClockRectRef.current;
    prevClockRectRef.current = null;
    if (!el || !prev) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const next = el.getBoundingClientRect();
    const dx = prev.left + prev.width / 2 - (next.left + next.width / 2);
    const dy = prev.top + prev.height / 2 - (next.top + next.height / 2);
    const scale = Math.max(0.35, Math.min(2.8, prev.width / Math.max(next.width, 1)));

    el.style.transition = 'none';
    el.style.transformOrigin = 'center center';
    el.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`;

    // Force layout flush so the browser commits the inverted transform
    el.getBoundingClientRect();

    el.style.transition = 'transform 440ms cubic-bezier(0.22, 1, 0.36, 1)';
    el.style.transform = 'translate3d(0, 0, 0) scale(1)';

    const cleanup = () => {
      el.style.transition = '';
      el.style.transform = '';
      el.style.transformOrigin = '';
    };
    el.addEventListener('transitionend', cleanup, { once: true });
    return () => el.removeEventListener('transitionend', cleanup);
  }, [isEngaged]);

  const resetKiosk = useCallback(() => {
    captureClockRect();
    setSelectedEmp(null);
    setPin('');
    setPinError('');
    setSession(null);
    setSessionTab('punch');
    setPunchMessage('');
    setPunchAlerts([]);
    setPunchError('');
    setConfirmTimeOut(false);
    setCameraAction(null);
    setCameraSubmitError('');
    setSearch('');
    setDropdownOpen(false);
    setDtrData(null);
    setDtrNotice('');
    setCorrModalOpen(false);
    setCorrTargetLog(null);
    setOtModalOpen(false);
    setOtTargetLog(null);
    setReqMessage('');
    setReqError('');
    setCurPinInput('');
    setNewPinInput('');
    setConfirmPinInput('');
    setShowCurPin(false);
    setShowNewPin(false);
    setShowConfirmPin(false);
    setChangePinMsg('');
    setChangePinErr('');
    loadRoster();
  }, [captureClockRect, loadRoster]);

  // 60-second inactivity auto-reset when an employee is active
  useEffect(() => {
    if (!isEngaged) return;
    let timer = window.setTimeout(resetKiosk, IDLE_TIMEOUT_MS);
    const bump = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(resetKiosk, IDLE_TIMEOUT_MS);
    };
    window.addEventListener('pointerdown', bump);
    window.addEventListener('keydown', bump);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', bump);
      window.removeEventListener('keydown', bump);
    };
  }, [isEngaged, resetKiosk]);

  // Close search dropdown on outside click
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  const selectedBranch = useMemo(
    () => branches.find((b) => b.id === selectedBranchId) ?? null,
    [branches, selectedBranchId]
  );

  const branchScopedEmployees = useMemo(() => {
    if (searchAllBranches || !selectedBranchId || branches.length <= 1) {
      return employees;
    }
    return employees.filter((e) => e.branch_id === selectedBranchId);
  }, [employees, searchAllBranches, selectedBranchId, branches.length]);

  const filteredEmployees = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = !q
      ? branchScopedEmployees
      : branchScopedEmployees.filter(
          (e) =>
            e.full_name.toLowerCase().includes(q) ||
            e.employee_code.toLowerCase().includes(q) ||
            e.position.toLowerCase().includes(q) ||
            (e.branch_name ?? '').toLowerCase().includes(q)
        );
    return list.slice(0, 8);
  }, [branchScopedEmployees, search]);

  useEffect(() => {
    setHighlightedIdx(0);
  }, [search, selectedBranchId, searchAllBranches]);

  const liveCounts = useMemo(() => {
    const scope =
      selectedBranchId && branches.length > 1
        ? employees.filter((e) => e.branch_id === selectedBranchId)
        : employees;
    const onShift = scope.filter(
      (e) => e.today_status === 'Clocked In' || e.today_status === 'On Break'
    ).length;
    return { onShift, total: scope.length };
  }, [employees, selectedBranchId, branches.length]);

  const timeParts = now
    .toLocaleTimeString('en-PH', {
      timeZone: 'Asia/Manila',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    })
    .split(' ');
  const clockMain = timeParts[0] ?? '';
  const clockMeridiem = timeParts[1] ?? '';

  const dateString = now.toLocaleDateString('en-PH', {
    timeZone: 'Asia/Manila',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });

  const handleSelectEmployee = (emp: KioskEmployee) => {
    captureClockRect();
    setSelectedEmp(emp);
    setDropdownOpen(false);
    setSearch('');
    setPin('');
    setPinError('');
    try {
      const raw = window.localStorage.getItem(REMEMBERED_USER_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as { employeeId?: number };
        setRememberMe(saved.employeeId === emp.id);
      } else {
        setRememberMe(false);
      }
    } catch {
      setRememberMe(false);
    }
  };

  const handleToggleRememberMe = (checked: boolean) => {
    setRememberMe(checked);
    try {
      if (checked && selectedEmp) {
        window.localStorage.setItem(
          REMEMBERED_USER_KEY,
          JSON.stringify({
            branchId: selectedBranchId ?? selectedEmp.branch_id ?? null,
            employeeId: selectedEmp.id,
          })
        );
      } else {
        window.localStorage.removeItem(REMEMBERED_USER_KEY);
      }
    } catch {
      // ignore storage errors
    }
  };

  const handleVerifyPin = useCallback(
    async (pinValue: string) => {
      if (!selectedEmp || pinValue.length < 4) return;
      setVerifying(true);
      setPinError('');
      try {
        const res = await apiFetch<
          Omit<VerifiedSession, 'pin'> & { server_time?: string; photo_policy?: PhotoPolicy }
        >('/api/kiosk/verify', {
          method: 'POST',
          body: JSON.stringify({ employee_id: selectedEmp.id, pin: pinValue }),
        });
        if (res.server_time) {
          const srvMs = Date.parse(res.server_time);
          if (Number.isFinite(srvMs)) setServerTimeOffsetMs(srvMs - Date.now());
        }
        if (res.photo_policy) {
          setPhotoPolicy(res.photo_policy);
        }
        if (rememberMe) {
          try {
            window.localStorage.setItem(
              REMEMBERED_USER_KEY,
              JSON.stringify({
                branchId: selectedBranchId ?? selectedEmp.branch_id ?? null,
                employeeId: selectedEmp.id,
              })
            );
          } catch {
            // ignore
          }
        }
        setSession({ ...res, pin: pinValue });
      } catch (err) {
        setPinError((err as Error).message);
        setPin('');
      } finally {
        setVerifying(false);
      }
    },
    [selectedEmp, rememberMe, selectedBranchId]
  );

  const appendDigit = useCallback(
    (digit: string) => {
      if (verifying) return;
      setPin((prev) => {
        if (prev.length >= 4) return prev;
        const next = prev + digit;
        if (next.length === 4) {
          void handleVerifyPin(next);
        }
        return next;
      });
    },
    [verifying, handleVerifyPin]
  );

  // Physical keyboard support for PIN pad
  useEffect(() => {
    if (!selectedEmp || session || adminLoginOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          target.closest('[role="dialog"][aria-modal="true"]'))
      ) {
        return;
      }
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        appendDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        setPin((p) => p.slice(0, -1));
      } else if (e.key === 'Escape') {
        e.preventDefault();
        resetKiosk();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedEmp, session, adminLoginOpen, appendDigit, resetKiosk]);

  // Load verified employee's DTR
  const loadMyDtr = useCallback(
    async (range: 'cutoff' | '30d' = dtrRange) => {
      if (!session) return;
      setDtrLoading(true);
      try {
        const res = await apiFetch<KioskDtrPayload>('/api/kiosk/dtr', {
          method: 'POST',
          body: JSON.stringify({
            employee_id: session.employee.id,
            pin: session.pin,
            range,
          }),
        });
        setDtrData(res);
      } finally {
        setDtrLoading(false);
      }
    },
    [session, dtrRange]
  );

  const loadMyRequests = useCallback(async () => {
    if (!session) return;
    setMyReqLoading(true);
    try {
      const data = await apiFetch<KioskRequestsPayload>('/api/kiosk/requests', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: session.employee.id,
          pin: session.pin,
        }),
      });
      setMyRequests(data);
    } catch {
      // ignore transient error
    } finally {
      setMyReqLoading(false);
    }
  }, [session]);

  useEffect(() => {
    if (session) {
      loadMyRequests();
    } else {
      setMyRequests(null);
      setMyReqNotice('');
      setMyReqError('');
    }
  }, [session, loadMyRequests]);

  useEffect(() => {
    if (session && sessionTab === 'status') {
      loadMyRequests();
    }
  }, [session, sessionTab, loadMyRequests]);

  const openEditMyRequest = (kind: 'leave' | 'overtime' | 'correction', id: number) => {
    if (!myRequests) return;
    setEditReqError('');
    if (kind === 'leave') {
      const l = myRequests.leaves.find((x) => x.id === id);
      if (!l) return;
      setEditReqModal({
        kind: 'leave',
        id: l.id,
        leave_type: l.leave_type,
        start_date: l.start_date,
        end_date: l.end_date,
        work_date: l.start_date,
        hours: '1',
        field: 'time_out',
        requested_time: '18:00',
        reason: l.reason,
        proof_image: '',
      });
    } else if (kind === 'overtime') {
      const o = myRequests.overtimes.find((x) => x.id === id);
      if (!o) return;
      setEditReqModal({
        kind: 'overtime',
        id: o.id,
        leave_type: 'VL',
        start_date: o.work_date,
        end_date: o.work_date,
        work_date: o.work_date,
        hours: String(o.hours),
        field: 'time_out',
        requested_time: '18:00',
        reason: o.reason,
        proof_image: '',
      });
    } else {
      const c = myRequests.corrections.find((x) => x.id === id);
      if (!c) return;
      setEditReqModal({
        kind: 'correction',
        id: c.id,
        leave_type: 'VL',
        start_date: c.work_date,
        end_date: c.work_date,
        work_date: c.work_date,
        hours: '1',
        field: c.field,
        requested_time: c.requested_time || '18:00',
        reason: c.reason,
        proof_image: c.proof_image ?? '',
      });
    }
  };

  const handleSelectEditProof = async (file: File | null) => {
    if (!file || !editReqModal) return;
    setEditProofLoading(true);
    setEditReqError('');
    try {
      const { dataUrl } = await compressProofImage(file);
      setEditReqModal((prev) => (prev ? { ...prev, proof_image: dataUrl } : prev));
    } catch (err) {
      setEditReqError((err as Error).message);
    } finally {
      setEditProofLoading(false);
      if (editProofInputRef.current) editProofInputRef.current.value = '';
    }
  };

  const handleSaveEditMyRequest = async (e: FormEvent) => {
    e.preventDefault();
    if (!session || !editReqModal) return;
    if (editReqModal.kind === 'correction' && !editReqModal.proof_image) {
      setEditReqError('Please attach a proof photo before saving.');
      return;
    }
    setEditReqSaving(true);
    setEditReqError('');
    try {
      const res = await apiFetch<{ message: string }>('/api/kiosk/requests/update', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: session.employee.id,
          pin: session.pin,
          kind: editReqModal.kind,
          id: editReqModal.id,
          leave_type: editReqModal.leave_type,
          start_date: editReqModal.start_date,
          end_date: editReqModal.end_date,
          work_date: editReqModal.work_date,
          hours: Number(editReqModal.hours),
          field: editReqModal.field,
          requested_time:
            editReqModal.field === 'clear_time_out' ? '' : editReqModal.requested_time,
          reason: editReqModal.reason.trim(),
          ...(editReqModal.kind === 'correction'
            ? { proof_image: editReqModal.proof_image }
            : {}),
        }),
      });
      setEditReqModal(null);
      setMyReqNotice(res.message);
      await loadMyRequests();
    } catch (err) {
      setEditReqError((err as Error).message);
    } finally {
      setEditReqSaving(false);
    }
  };

  const handleCancelMyRequest = async (
    kind: 'leave' | 'overtime' | 'correction',
    id: number
  ) => {
    if (!session) return;
    const key = `${kind}-${id}`;
    setCancellingKey(key);
    setMyReqError('');
    setMyReqNotice('');
    try {
      const res = await apiFetch<{ message: string }>('/api/kiosk/requests/cancel', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: session.employee.id,
          pin: session.pin,
          kind,
          id,
        }),
      });
      setMyReqNotice(res.message);
      await loadMyRequests();
    } catch (err) {
      setMyReqError((err as Error).message);
    } finally {
      setCancellingKey(null);
    }
  };

  const unifiedRequests = useMemo(() => {
    if (!myRequests) return [];
    const fieldLabel: Record<string, string> = {
      time_in: 'Time In',
      break_out: 'Break Out',
      break_in: 'Break In',
      time_out: 'Time Out',
      clear_time_out: 'Clear Time Out',
    };
    const items: Array<{
      key: string;
      id: number;
      kind: 'leave' | 'overtime' | 'correction';
      title: string;
      dateLabel: string;
      detail: string;
      reason: string;
      proofImage?: string;
      status: 'pending' | 'approved' | 'rejected';
      createdAt: string;
    }> = [
      ...myRequests.leaves.map((l) => ({
        key: `leave-${l.id}`,
        id: l.id,
        kind: 'leave' as const,
        title: `${l.leave_type} Leave`,
        dateLabel: l.start_date === l.end_date ? l.start_date : `${l.start_date} → ${l.end_date}`,
        detail: `${l.days} ${l.days === 1 ? 'day' : 'days'}`,
        reason: l.reason,
        status: l.status,
        createdAt: l.created_at,
      })),
      ...myRequests.overtimes.map((o) => ({
        key: `overtime-${o.id}`,
        id: o.id,
        kind: 'overtime' as const,
        title: 'Overtime Claim',
        dateLabel: o.work_date,
        detail: `+${o.hours}h OT`,
        reason: o.reason,
        status: o.status,
        createdAt: o.created_at,
      })),
      ...myRequests.corrections.map((c) => ({
        key: `correction-${c.id}`,
        id: c.id,
        kind: 'correction' as const,
        title: `DTR ${fieldLabel[c.field] ?? c.field}`,
        dateLabel: c.work_date,
        detail: c.field === 'clear_time_out' ? 'Clear punch' : c.requested_time,
        reason: c.reason,
        proofImage: c.proof_image || '',
        status: c.status,
        createdAt: c.created_at,
      })),
    ];

    const statusRank = (s: string) => (s === 'pending' ? 0 : 1);
    return items.sort(
      (a, b) => statusRank(a.status) - statusRank(b.status) || b.createdAt.localeCompare(a.createdAt)
    );
  }, [myRequests]);

  const myReqCounts = useMemo(() => {
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    for (const r of unifiedRequests) {
      if (r.status === 'pending') pending += 1;
      else if (r.status === 'approved') approved += 1;
      else if (r.status === 'rejected') rejected += 1;
    }
    return { all: unifiedRequests.length, pending, approved, rejected };
  }, [unifiedRequests]);

  const filteredUnifiedRequests = useMemo(
    () =>
      unifiedRequests.filter((r) => {
        if (myReqStatusFilter !== 'all' && r.status !== myReqStatusFilter) return false;
        if (myReqKindFilter !== 'all' && r.kind !== myReqKindFilter) return false;
        return true;
      }),
    [unifiedRequests, myReqStatusFilter, myReqKindFilter]
  );

  const loadMySchedule = useCallback(
    async (week: 'current' | 'next') => {
      if (!session) return;
      setSchedLoading(true);
      try {
        const data = await apiFetch<KioskSchedulePayload>('/api/kiosk/schedule', {
          method: 'POST',
          body: JSON.stringify({
            employee_id: session.employee.id,
            pin: session.pin,
            week,
          }),
        });
        setSchedData(data);
      } catch {
        // ignore transient error
      } finally {
        setSchedLoading(false);
      }
    },
    [session]
  );

  useEffect(() => {
    if (session && sessionTab === 'schedule') {
      loadMySchedule(schedWeek);
    }
  }, [session, sessionTab, schedWeek, loadMySchedule]);

  useEffect(() => {
    if (session && sessionTab === 'dtr') {
      loadMyDtr(dtrRange);
    }
  }, [session, sessionTab, dtrRange, loadMyDtr]);

  const activePhotoPolicy = session?.photo_policy ?? photoPolicy;

  const handlePunch = async (action: PunchAction, proofImage?: string) => {
    if (!session) return;
    setPunching(true);
    setPunchError('');
    setCameraSubmitError('');
    setPunchMessage('');
    setPunchAlerts([]);
    setConfirmTimeOut(false);
    try {
      const res = await apiFetch<{
        message: string;
        log: AttendanceLog;
        allowed_actions: PunchAction[];
        alerts?: string[];
      }>('/api/kiosk/punch', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: session.employee.id,
          pin: session.pin,
          action,
          branch_id: selectedBranchId ?? session.employee.branch_id ?? null,
          ...(proofImage ? { proof_image: proofImage } : {}),
        }),
      });
      setSession((prev) =>
        prev
          ? { ...prev, today_log: res.log, allowed_actions: res.allowed_actions }
          : null
      );
      setCameraAction(null);
      setPunchMessage(res.message);
      setPunchAlerts(res.alerts ?? []);
      loadRoster();
    } catch (err) {
      const msg = (err as Error).message;
      if (cameraAction) {
        setCameraSubmitError(msg);
      } else {
        setPunchError(msg);
      }
    } finally {
      setPunching(false);
    }
  };

  const triggerPunchAction = (action: PunchAction) => {
    setPunchError('');
    setCameraSubmitError('');
    if (activePhotoPolicy[action]) {
      setCameraAction(action);
      return;
    }
    if (action === 'time_out') {
      setConfirmTimeOut(true);
      return;
    }
    void handlePunch(action);
  };

  const closeProofLightbox = () => {
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      setPreviewObjectUrl(null);
    }
    setPreviewProofUrl(null);
  };

  const openMyPunchPhoto = async (workDate: string, action: PunchAction) => {
    if (!session) return;
    try {
      const res = await fetch('/api/kiosk/punch-photo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employee_id: session.employee.id,
          pin: session.pin,
          work_date: workDate,
          action,
        }),
      });
      if (!res.ok) return;
      const blob = await res.blob();
      if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
      const url = URL.createObjectURL(blob);
      setPreviewObjectUrl(url);
      setPreviewProofUrl(url);
    } catch {
      // ignore transient photo fetch error
    }
  };

  // Open pre-filled Time Correction modal for a specific DTR row (or missed day)
  const openCorrectionModal = (log: AttendanceLog | null) => {
    setCorrTargetLog(log);
    setCorrDate(log ? log.work_date : toPhtDateString());
    if (log) {
      const defaultField: CorrectionField = !log.time_out ? 'time_out' : 'time_in';
      setCorrField(defaultField);
      const seeded =
        defaultField === 'time_in'
          ? isoToPhtHHMM(log.time_in) || '09:00'
          : isoToPhtHHMM(log.time_out) || '18:00';
      setCorrTime(seeded);
    } else {
      setCorrField('time_in');
      setCorrTime('09:00');
    }
    setCorrReason('');
    setCorrProof('');
    setCorrProofName('');
    setCorrProofKb(null);
    setCorrProofLoading(false);
    if (corrProofInputRef.current) corrProofInputRef.current.value = '';
    setCorrError('');
    setCorrModalOpen(true);
  };

  const handleSelectCorrProof = async (file: File | null) => {
    if (!file) return;
    setCorrProofLoading(true);
    setCorrError('');
    try {
      const { dataUrl, approxKb } = await compressProofImage(file);
      setCorrProof(dataUrl);
      setCorrProofName(file.name);
      setCorrProofKb(approxKb);
    } catch (err) {
      setCorrError((err as Error).message);
    } finally {
      setCorrProofLoading(false);
      if (corrProofInputRef.current) corrProofInputRef.current.value = '';
    }
  };

  const handleCorrectionFieldChange = (nextField: CorrectionField) => {
    setCorrField(nextField);
    if (!corrTargetLog || nextField === 'clear_time_out') return;
    const map: Record<Exclude<CorrectionField, 'clear_time_out'>, string | null> = {
      time_in: corrTargetLog.time_in,
      break_out: corrTargetLog.break_out,
      break_in: corrTargetLog.break_in,
      time_out: corrTargetLog.time_out,
    };
    const existing = isoToPhtHHMM(map[nextField]);
    if (existing) setCorrTime(existing);
  };

  const handleSubmitCorrection = async (e: FormEvent) => {
    e.preventDefault();
    if (!session) return;
    if (!corrProof) {
      setCorrError('Please attach a proof photo before submitting.');
      return;
    }
    setCorrSubmitting(true);
    setCorrError('');
    try {
      const res = await apiFetch<{ message: string }>('/api/kiosk/time-correction', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: session.employee.id,
          pin: session.pin,
          work_date: corrDate,
          field: corrField,
          requested_time: corrField === 'clear_time_out' ? '' : corrTime,
          reason: corrReason.trim(),
          proof_image: corrProof,
        }),
      });
      setCorrModalOpen(false);
      setDtrNotice(res.message);
      await loadMyDtr(dtrRange);
      loadMyRequests();
    } catch (err) {
      setCorrError((err as Error).message);
    } finally {
      setCorrSubmitting(false);
    }
  };

  const openOtModal = (log: AttendanceLog) => {
    const maxOt = Math.round(log.overtime_hours * 100) / 100;
    if (maxOt < 0.25) return;
    setOtTargetLog(log);
    setOtClaimHours(String(maxOt));
    setOtReason('');
    setOtError('');
    setOtModalOpen(true);
  };

  const handleSubmitOt = async (e: FormEvent) => {
    e.preventDefault();
    if (!session || !otTargetLog) return;
    const maxOt = Math.round(otTargetLog.overtime_hours * 100) / 100;
    const claimed = Math.round(Number(otClaimHours) * 100) / 100;
    if (!Number.isFinite(claimed) || claimed < 0.25 || claimed > maxOt) {
      setOtError(`Enter overtime hours between 0.25 and ${maxOt}.`);
      return;
    }
    setOtSubmitting(true);
    setOtError('');
    try {
      const res = await apiFetch<{ message: string }>('/api/kiosk/overtime', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: session.employee.id,
          pin: session.pin,
          work_date: otTargetLog.work_date,
          hours: claimed,
          reason: otReason.trim(),
        }),
      });
      setOtModalOpen(false);
      setOtTargetLog(null);
      setDtrNotice(res.message);
      setPunchAlerts((prev) => prev.filter((m) => !m.toLowerCase().includes('overtime')));
      if (sessionTab !== 'dtr') {
        switchSessionTab('dtr');
      } else {
        await loadMyDtr(dtrRange);
      }
      loadMyRequests();
    } catch (err) {
      setOtError((err as Error).message);
    } finally {
      setOtSubmitting(false);
    }
  };

  const getLeaveCreditCap = (type: LeaveType): number => {
    if (!session) return 30;
    if (type === 'VL') return Math.floor(session.employee.vl_credits);
    if (type === 'SL') return Math.floor(session.employee.sl_credits);
    if (type === 'SIL') return Math.floor(session.employee.sil_credits);
    if (type === 'Solo Parent' || type === 'Paternity') return 7;
    return 30;
  };

  const leaveCreditCap = getLeaveCreditCap(leaveType);
  const maxLeaveEndDate =
    leaveCreditCap > 0 ? addIsoDays(startDate, leaveCreditCap - 1) : startDate;
  const computedLeaveDays = inclusiveDaysBetween(startDate, endDate);

  const handleLeaveTypeChange = (nextType: LeaveType) => {
    setLeaveType(nextType);
    const nextCap = getLeaveCreditCap(nextType);
    const nextMaxEnd = nextCap > 0 ? addIsoDays(startDate, nextCap - 1) : startDate;
    if (endDate > nextMaxEnd) setEndDate(nextMaxEnd);
    if (endDate < startDate) setEndDate(startDate);
  };

  const handleLeaveStartChange = (nextStart: string) => {
    setStartDate(nextStart);
    const nextMaxEnd = leaveCreditCap > 0 ? addIsoDays(nextStart, leaveCreditCap - 1) : nextStart;
    if (endDate < nextStart) {
      setEndDate(nextStart);
    } else if (endDate > nextMaxEnd) {
      setEndDate(nextMaxEnd);
    }
  };

  const handleSubmitLeave = async (e: FormEvent) => {
    e.preventDefault();
    if (!session) return;
    setReqError('');
    setReqMessage('');

    if (leaveCreditCap <= 0) {
      setReqError(
        `No remaining ${leaveType} credits. Choose Unpaid or Emergency leave instead.`
      );
      return;
    }
    if (endDate < startDate || computedLeaveDays <= 0) {
      setReqError('End date cannot be earlier than start date.');
      return;
    }
    if (computedLeaveDays > leaveCreditCap) {
      setReqError(
        `Selected range (${computedLeaveDays} days) exceeds your available ${leaveType} credits (${leaveCreditCap}).`
      );
      return;
    }

    setReqSubmitting(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/kiosk/leave', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: session.employee.id,
          pin: session.pin,
          leave_type: leaveType,
          start_date: startDate,
          end_date: endDate,
          days: computedLeaveDays,
          reason: reqReason.trim(),
        }),
      });
      setReqMessage(res.message);
      setReqReason('');
      loadMyRequests();
    } catch (err) {
      setReqError((err as Error).message);
    } finally {
      setReqSubmitting(false);
    }
  };

  const handleChangePin = async (e: FormEvent) => {
    e.preventDefault();
    if (!session) return;
    setChangePinMsg('');
    setChangePinErr('');

    if (!/^\d{4}$/.test(newPinInput)) {
      setChangePinErr('New PIN must be exactly 4 numeric digits.');
      return;
    }
    if (newPinInput !== confirmPinInput) {
      setChangePinErr('New PIN and confirmation do not match.');
      return;
    }

    setChangingPin(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/kiosk/change-pin', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: session.employee.id,
          current_pin: curPinInput,
          new_pin: newPinInput,
        }),
      });
      setSession((prev) => (prev ? { ...prev, pin: newPinInput } : null));
      setChangePinMsg(res.message);
      setCurPinInput('');
      setNewPinInput('');
      setConfirmPinInput('');
      setShowCurPin(false);
      setShowNewPin(false);
      setShowConfirmPin(false);
    } catch (err) {
      setChangePinErr((err as Error).message);
    } finally {
      setChangingPin(false);
    }
  };

  // Map latest correction request per work_date for quick row badges in My DTR
  const correctionsByDate = useMemo(() => {
    const map = new Map<string, TimeCorrectionRequest[]>();
    if (!dtrData) return map;
    for (const c of dtrData.corrections) {
      const arr = map.get(c.work_date) ?? [];
      arr.push(c);
      map.set(c.work_date, arr);
    }
    return map;
  }, [dtrData]);

  const dtrTotals = useMemo(() => {
    if (!dtrData) return { days: 0, reg: 0, ot: 0, late: 0 };
    return dtrData.logs.reduce(
      (acc, l) => ({
        days: acc.days + 1,
        reg: acc.reg + l.regular_hours,
        ot: acc.ot + l.overtime_hours,
        late: acc.late + l.late_minutes,
      }),
      { days: 0, reg: 0, ot: 0, late: 0 }
    );
  }, [dtrData]);

  const statusBadgeClass = (status: string | null) => {
    if (status === 'Present')
      return 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ok)]';
    if (status === 'Late')
      return 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]';
    if (status === 'Clocked In')
      return 'border-[var(--info-border)] bg-[var(--info-soft)] text-[var(--info)]';
    if (status === 'On Break')
      return 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]';
    return 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]';
  };

  const activeEmployee = session?.employee ?? selectedEmp;

  return (
    <div className="flex min-h-screen flex-col bg-[var(--canvas)] text-[var(--ink)]">
      {/* Minimal Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)]/92 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-3.5 sm:px-8">
          <div className="flex items-center gap-2.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" aria-hidden="true" />
            <span className="text-sm font-bold tracking-tight text-[var(--ink)]">
              {companyName}
            </span>
            <span className="hidden text-xs text-[var(--ink-muted)] sm:inline">
              · Attendance Kiosk
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="hidden items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-1 text-xs font-medium text-[var(--ink-secondary)] tabular-nums sm:inline-flex">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--ok)]" aria-hidden="true" />
              {liveCounts.onShift} on shift
            </span>
            <ThemeToggle compact />
            <button
              type="button"
              onClick={onOpenAdminLogin}
              className="hris-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
              Admin Portal
            </button>
          </div>
        </div>
      </header>

      {/* Main Stage — Smooth transition between Centered Spotlight & Split Workspace */}
      <main className="mx-auto flex w-full max-w-6xl flex-1 items-center justify-center px-5 py-8 sm:px-8">
        <div
          className={`w-full ${
            isEngaged
              ? 'grid grid-cols-1 items-start gap-6 lg:grid-cols-[310px_minmax(0,1fr)]'
              : 'mx-auto flex max-w-4xl flex-col items-center text-center'
          }`}
        >
          {/* CLOCK COLUMN — Centered Hero when idle, FLIP-glides to left side when engaged */}
          <section
            aria-label="Live Philippine Standard Time clock"
            className={`w-full rounded-xl border transition-[background-color,border-color] duration-300 ease-out ${
              isEngaged
                ? 'border-[var(--border)] bg-[var(--surface)] p-3.5 sm:p-5 lg:p-6 text-left'
                : 'border-transparent bg-transparent py-4 text-center'
            }`}
          >
            <div
              ref={clockFaceRef}
              className={`${isEngaged ? 'hidden lg:inline-block' : 'inline-block'} will-change-transform`}
            >
              <div
                className={`flex items-baseline gap-3 sm:gap-4 ${
                  isEngaged ? 'justify-start' : 'justify-center'
                }`}
              >
                <time
                  dateTime={now.toISOString()}
                  className={`font-bold tracking-tight tabular-nums leading-none text-[var(--ink)] whitespace-nowrap ${
                    isEngaged
                      ? 'text-4xl sm:text-5xl'
                      : 'text-6xl sm:text-8xl md:text-[7.5rem] lg:text-[9rem]'
                  }`}
                >
                  {clockMain}
                </time>
                <span
                  className={`font-bold uppercase tracking-wide text-[var(--accent)] ${
                    isEngaged ? 'text-lg sm:text-xl' : 'text-2xl sm:text-4xl md:text-5xl'
                  }`}
                >
                  {clockMeridiem}
                </span>
              </div>

              <p
                className={`mt-4 font-medium text-[var(--ink-secondary)] ${
                  isEngaged ? 'text-sm' : 'text-lg sm:text-xl'
                }`}
              >
                {dateString}
              </p>
              <p className="mt-1 text-xs text-[var(--ink-muted)]">Philippine Standard Time (PHT)</p>
            </div>

            {/* Spotlight Search Bar — Only shown in Idle Centered state */}
            {!isEngaged && (
              <div ref={searchWrapRef} className="relative mx-auto mt-10 w-full max-w-md text-left">
                {/* Branch Selector (multi-branch support + QR/URL pre-selection) */}
                {branches.length > 0 && (
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="kiosk-branch-select"
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ink-secondary)]"
                    >
                      <MapPin className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                      Branch
                    </label>
                    {branches.length > 1 ? (
                      <select
                        id="kiosk-branch-select"
                        value={selectedBranchId ?? ''}
                        onChange={(e) => {
                          setSelectedBranchId(Number(e.target.value));
                          setSearchAllBranches(false);
                          setSearch('');
                          setDropdownOpen(false);
                        }}
                        className="hris-input rounded-xl px-3 py-1.5 text-xs font-semibold"
                      >
                        {branches.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1 text-xs font-semibold text-[var(--ink)]">
                        {branches[0].name}
                      </span>
                    )}
                  </div>
                )}

                <label htmlFor="kiosk-spotlight-search" className="sr-only">
                  Search your name or employee code
                </label>
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-[var(--ink-muted)]"
                    aria-hidden="true"
                  />
                  <input
                    id="kiosk-spotlight-search"
                    type="text"
                    role="combobox"
                    aria-expanded={dropdownOpen && search.trim().length > 0}
                    aria-controls="kiosk-employee-listbox"
                    aria-autocomplete="list"
                    autoComplete="off"
                    value={search}
                    onFocus={() => {
                      if (search.trim().length > 0) setDropdownOpen(true);
                    }}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSearch(val);
                      setDropdownOpen(val.trim().length > 0);
                    }}
                    onKeyDown={(e) => {
                      const hasQuery = search.trim().length > 0;
                      if (!hasQuery) return;
                      if (!dropdownOpen && (e.key === 'ArrowDown' || e.key === 'Enter')) {
                        setDropdownOpen(true);
                        return;
                      }
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setHighlightedIdx((i) =>
                          Math.min(i + 1, Math.max(filteredEmployees.length - 1, 0))
                        );
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setHighlightedIdx((i) => Math.max(i - 1, 0));
                      } else if (e.key === 'Enter' && filteredEmployees[highlightedIdx]) {
                        e.preventDefault();
                        handleSelectEmployee(filteredEmployees[highlightedIdx]);
                      } else if (e.key === 'Escape') {
                        setDropdownOpen(false);
                      }
                    }}
                    placeholder="Search name or code..."
                    className="hris-input w-full rounded-2xl py-4 pl-12 pr-10 text-base shadow-sm"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearch('');
                        setDropdownOpen(false);
                      }}
                      aria-label="Clear search"
                      className="absolute right-3.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </div>

                {/* Live Spotlight Dropdown — only shown after typing */}
                {dropdownOpen && search.trim().length > 0 && (
                  <div
                    id="kiosk-employee-listbox"
                    role="listbox"
                    aria-label="Matching employees"
                    className="hris-panel kiosk-fade-up absolute left-0 right-0 z-30 mt-2 max-h-72 overflow-y-auto divide-y divide-[var(--border)] shadow-xl"
                  >
                    {filteredEmployees.length === 0 ? (
                      <p className="px-4 py-6 text-center text-xs text-[var(--ink-muted)]">
                        No matching employee found.
                      </p>
                    ) : (
                      filteredEmployees.map((emp, idx) => (
                        <button
                          key={emp.id}
                          type="button"
                          role="option"
                          aria-selected={idx === highlightedIdx}
                          onMouseEnter={() => setHighlightedIdx(idx)}
                          onClick={() => handleSelectEmployee(emp)}
                          className={`flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition ${
                            idx === highlightedIdx
                              ? 'bg-[var(--accent-soft)]'
                              : 'hover:bg-[var(--surface-hover)]'
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-[var(--ink)]">
                              {emp.full_name}
                            </p>
                            <p className="truncate text-xs text-[var(--ink-muted)]">
                              {emp.position} · {emp.employee_code}
                              {emp.branch_name && searchAllBranches ? ` · ${emp.branch_name}` : ''} · Shift {emp.shift_start}–
                              {emp.shift_end}
                            </p>
                          </div>
                          <span
                            className={`shrink-0 rounded-md border px-2 py-0.5 text-xs font-semibold ${statusBadgeClass(
                              emp.today_status
                            )}`}
                          >
                            {emp.today_status ?? 'Not in'}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                )}

                <div className="mt-3 flex flex-col items-center gap-1.5 text-center">
                  <p className="text-xs text-[var(--ink-muted)]">
                    Select your name to clock in, check your DTR, view payslips, or file a request
                  </p>
                  {branches.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setSearchAllBranches((v) => !v)}
                      className="inline-flex min-h-[44px] sm:min-h-0 items-center text-xs font-semibold text-[var(--accent)] hover:underline"
                    >
                      {searchAllBranches
                        ? `Showing all branches · Back to ${selectedBranch?.name ?? 'branch'}`
                        : 'Covering another branch? Search all branches'}
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Compact Mobile Identity Bar (<lg) when engaged */}
            {isEngaged && activeEmployee && (
              <div className="kiosk-fade-up flex items-center justify-between gap-3 lg:hidden">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <p className="truncate text-sm font-bold text-[var(--ink)]">
                      {activeEmployee.full_name}
                    </p>
                    <span className="shrink-0 font-mono text-xs font-bold text-[var(--accent)] tabular-nums">
                      {clockMain} {clockMeridiem}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-xs text-[var(--ink-muted)]">
                    {activeEmployee.position} · Shift {activeEmployee.shift_start}–{activeEmployee.shift_end}
                    {selectedBranch ? ` · ${selectedBranch.name}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={resetKiosk}
                  className="hris-btn-secondary inline-flex shrink-0 items-center gap-1.5 px-3 py-2 text-xs"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Switch
                </button>
              </div>
            )}

            {/* Side-Docked Employee Identity & Switch Button when engaged (lg+) */}
            {isEngaged && activeEmployee && (
              <div className="kiosk-fade-up mt-6 hidden space-y-4 border-t border-[var(--border)] pt-5 lg:block">
                <div>
                  <p className="text-xs font-medium text-[var(--ink-muted)]">Active Employee</p>
                  <p className="mt-0.5 text-base font-bold text-[var(--ink)]">
                    {activeEmployee.full_name}
                  </p>
                  <p className="text-xs text-[var(--ink-muted)]">
                    {activeEmployee.position} · {activeEmployee.employee_code}
                  </p>
                  <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-[var(--ink-secondary)] tabular-nums">
                    <Clock className="h-3.5 w-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
                    Shift {activeEmployee.shift_start} – {activeEmployee.shift_end}
                  </p>
                  {selectedBranch && (
                    <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-[var(--ink-secondary)]">
                      <MapPin className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                      <span>
                        {selectedBranch.name}
                        {activeEmployee.branch_id &&
                        activeEmployee.branch_id !== selectedBranch.id
                          ? ' (Covering)'
                          : ''}
                      </span>
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  onClick={resetKiosk}
                  className="hris-btn-secondary flex w-full items-center justify-center gap-2 py-2.5 text-xs"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Switch Employee
                </button>

                <p className="text-center text-xs text-[var(--ink-muted)]">
                  Auto-locks after 60s of inactivity
                </p>
              </div>
            )}
          </section>

          {/* RIGHT WORKSPACE — Appears smoothly once employee is selected */}
          {isEngaged && (
            <section className="hris-panel kiosk-panel-enter w-full overflow-hidden">
              {/* PHASE A: 4-Digit PIN Pad */}
              {selectedEmp && !session && (
                <div className="mx-auto max-w-sm px-6 py-8">
                  <div className="text-center">
                    <h2 className="text-lg font-bold tracking-tight text-[var(--ink)]">
                      Enter your 4-digit PIN
                    </h2>
                    <p className="mt-1 text-xs text-[var(--ink-muted)]">
                      Unlock Time In/Out, My DTR, and requests for {selectedEmp.full_name}
                    </p>
                  </div>

                  {/* PIN Dots */}
                  <div
                    className="mt-6 flex items-center justify-center gap-3.5"
                    aria-label={`${pin.length} of 4 PIN digits entered`}
                  >
                    {[0, 1, 2, 3].map((i) => (
                      <span
                        key={i}
                        className={`h-3.5 w-3.5 rounded-full border transition-all duration-150 ${
                          pin.length > i
                            ? 'scale-110 border-[var(--accent)] bg-[var(--accent)]'
                            : 'border-[var(--border-strong)] bg-[var(--surface-subtle)]'
                        }`}
                      />
                    ))}
                  </div>

                  {pinError && (
                    <NotificationBanner
                      variant="error"
                      message={pinError}
                      onDismiss={() => setPinError('')}
                      className="mt-4"
                    />
                  )}

                  {/* Numeric Keypad */}
                  <div className="mt-6 grid grid-cols-3 gap-2.5">
                    {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                      <button
                        key={digit}
                        type="button"
                        disabled={verifying}
                        onClick={() => appendDigit(digit)}
                        className="hris-btn-secondary h-14 text-lg font-bold tabular-nums active:scale-95"
                      >
                        {digit}
                      </button>
                    ))}
                    <button
                      type="button"
                      disabled={verifying || pin.length === 0}
                      onClick={() => setPin('')}
                      className="hris-btn-secondary h-14 text-xs font-semibold text-[var(--ink-muted)] disabled:opacity-40"
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      disabled={verifying}
                      onClick={() => appendDigit('0')}
                      className="hris-btn-secondary h-14 text-lg font-bold tabular-nums active:scale-95"
                    >
                      0
                    </button>
                    <button
                      type="button"
                      disabled={verifying || pin.length === 0}
                      onClick={() => setPin((p) => p.slice(0, -1))}
                      aria-label="Backspace"
                      className="hris-btn-secondary flex h-14 items-center justify-center disabled:opacity-40"
                    >
                      <Delete className="h-5 w-5" aria-hidden="true" />
                    </button>
                  </div>

                  <label className="mt-4 flex cursor-pointer items-center justify-center gap-2 text-xs text-[var(--ink-secondary)]">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => handleToggleRememberMe(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-[var(--border-strong)] accent-[var(--accent)]"
                    />
                    <span>Remember me on this phone (PIN still required)</span>
                  </label>

                  <p className="mt-2.5 text-center text-xs text-[var(--ink-muted)]">
                    {verifying ? 'Verifying PIN...' : 'You can also type digits on the keyboard'}
                  </p>
                </div>
              )}

              {/* PHASE B: Verified Employee Workspace */}
              {session && (
                <div className="kiosk-fade-up">
                  {/* Mobile Tab Grid (<lg) — Time In/Out full-width primary + 3×2 secondary grid */}
                  <div className="border-b border-[var(--border)] bg-[var(--surface-subtle)] p-2.5 lg:hidden">
                    <div
                      role="tablist"
                      aria-label="Employee kiosk sections"
                      className="grid grid-cols-3 gap-1.5"
                    >
                      {[
                        { id: 'punch' as const, label: 'Time In/Out', icon: LogIn, fullWidth: true },
                        { id: 'schedule' as const, label: 'Schedule', icon: CalendarDays },
                        { id: 'dtr' as const, label: 'My DTR', icon: CalendarClock },
                        { id: 'payslips' as const, label: 'Payslips', icon: Receipt },
                        { id: 'requests' as const, label: 'Leave', icon: CalendarPlus },
                        {
                          id: 'status' as const,
                          label: 'Requests',
                          icon: ClipboardList,
                          badge: myReqCounts.pending,
                        },
                        { id: 'pin' as const, label: 'PIN', icon: KeyRound },
                      ].map((t) => {
                        const Icon = t.icon;
                        const active = sessionTab === t.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => switchSessionTab(t.id)}
                            className={`relative flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-semibold transition ${
                              'fullWidth' in t && t.fullWidth ? 'col-span-3' : ''
                            } ${
                              active
                                ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs ring-1 ring-[var(--border)]'
                                : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
                            }`}
                          >
                            <Icon
                              className={`h-3.5 w-3.5 shrink-0 ${
                                active ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'
                              }`}
                              aria-hidden="true"
                            />
                            <span className="truncate">{t.label}</span>
                            {'badge' in t && (t.badge ?? 0) > 0 && (
                              <span className="rounded-full bg-[var(--accent)] px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-[var(--accent-ink)]">
                                {t.badge}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Desktop Workspace Sub-Navigation (Single-Row with Pinned Done Action, lg+) */}
                  <div className="hidden items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface-subtle)] px-4 py-2.5 lg:flex">
                    <div className="min-w-0 flex-1 overflow-x-auto">
                      <div
                        role="tablist"
                        aria-label="Employee kiosk sections"
                        className="relative inline-flex flex-nowrap items-center gap-0.5"
                      >
                        {kioskPill && (
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute top-0 bottom-0 rounded-lg bg-[var(--surface)] shadow-xs ring-1 ring-[var(--border)] transition-[transform,width] duration-220 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
                            style={{
                              transform: `translate3d(${kioskPill.left}px, 0, 0)`,
                              width: `${kioskPill.width}px`,
                            }}
                          />
                        )}
                        {[
                          { id: 'punch' as const, label: 'Time In/Out', icon: LogIn },
                          { id: 'schedule' as const, label: 'Schedule', icon: CalendarDays },
                          { id: 'dtr' as const, label: 'My DTR', icon: CalendarClock },
                          { id: 'payslips' as const, label: 'Payslips', icon: Receipt },
                          { id: 'requests' as const, label: 'Leave', icon: CalendarPlus },
                          {
                            id: 'status' as const,
                            label: 'Requests',
                            icon: ClipboardList,
                            badge: myReqCounts.pending,
                          },
                          { id: 'pin' as const, label: 'PIN', icon: KeyRound },
                        ].map((t) => {
                          const Icon = t.icon;
                          const active = sessionTab === t.id;
                          return (
                            <button
                              key={t.id}
                              ref={(node) => {
                                kioskTabRefs.current[t.id] = node;
                              }}
                              type="button"
                              role="tab"
                              aria-selected={active}
                              onClick={() => switchSessionTab(t.id)}
                              className={`relative z-10 inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors duration-150 ${
                                active
                                  ? 'text-[var(--ink)]'
                                  : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                              }`}
                            >
                              <Icon
                                className={`h-3.5 w-3.5 transition-colors duration-150 ${
                                  active ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'
                                }`}
                                aria-hidden="true"
                              />
                              {t.label}
                              {'badge' in t && (t.badge ?? 0) > 0 && (
                                <span className="rounded-full bg-[var(--accent)] px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-[var(--accent-ink)]">
                                  {t.badge}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="shrink-0 border-l border-[var(--border)] pl-3">
                      <button
                        type="button"
                        onClick={resetKiosk}
                        className="hris-btn-secondary px-3 py-1.5 text-xs"
                      >
                        Done
                      </button>
                    </div>
                  </div>

                  {/* TAB 1: TIME IN / OUT */}
                  {sessionTab === 'punch' && (
                    <div
                      key="tab-punch"
                      className={`space-y-5 p-4 sm:p-6 ${
                        sessionTabDir === 'forward' ? 'tab-enter-right' : 'tab-enter-left'
                      }`}
                    >
                      {/* Today's Punch Timeline */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h2 className="text-base font-bold text-[var(--ink)]">
                            Today&apos;s Attendance
                          </h2>
                          <p className="text-xs text-[var(--ink-muted)] tabular-nums">
                            {session.today}
                          </p>
                        </div>
                        <span
                          className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${statusBadgeClass(
                            session.today_log?.status ?? null
                          )}`}
                        >
                          {session.today_log?.status ?? 'Not clocked in'}
                        </span>
                      </div>

                      <div className="grid grid-cols-3 divide-x divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]">
                        <div className="p-3.5">
                          <div className="flex items-center justify-between gap-1">
                            <p className="text-xs text-[var(--ink-muted)]">Time In</p>
                            {session.today_log?.time_in_photo && (
                              <button
                                type="button"
                                onClick={() => openMyPunchPhoto(session.today, 'time_in')}
                                className="rounded p-0.5 text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                                title="View Time In photo"
                              >
                                <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                          <p className="mt-1 font-mono text-sm font-bold text-[var(--ink)]">
                            {formatTimePht(session.today_log?.time_in ?? null)}
                          </p>
                        </div>
                        <div className="p-3.5">
                          <div className="flex items-center justify-between gap-1">
                            <p className="text-xs text-[var(--ink-muted)]">Break</p>
                            <div className="flex items-center gap-0.5">
                              {session.today_log?.break_out_photo && (
                                <button
                                  type="button"
                                  onClick={() => openMyPunchPhoto(session.today, 'break_out')}
                                  className="rounded p-0.5 text-[var(--warn)] hover:bg-[var(--warn-soft)]"
                                  title="View Break Out photo"
                                >
                                  <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                              )}
                              {session.today_log?.break_in_photo && (
                                <button
                                  type="button"
                                  onClick={() => openMyPunchPhoto(session.today, 'break_in')}
                                  className="rounded p-0.5 text-[var(--info)] hover:bg-[var(--info-soft)]"
                                  title="View Break In photo"
                                >
                                  <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          </div>
                          <p className="mt-1 font-mono text-sm font-bold text-[var(--ink)]">
                            {session.today_log?.break_out
                              ? session.today_log.break_in
                                ? `${session.today_log.break_minutes}m`
                                : `Out ${formatTimePht(session.today_log.break_out)}`
                              : session.today_log && session.today_log.break_minutes > 0
                                ? `${session.today_log.break_minutes}m (Auto)`
                                : '—'}
                          </p>
                        </div>
                        <div className="p-3.5">
                          <div className="flex items-center justify-between gap-1">
                            <p className="text-xs text-[var(--ink-muted)]">Time Out</p>
                            {session.today_log?.time_out_photo && (
                              <button
                                type="button"
                                onClick={() => openMyPunchPhoto(session.today, 'time_out')}
                                className="rounded p-0.5 text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                                title="View Time Out photo"
                              >
                                <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                          <p className="mt-1 font-mono text-sm font-bold text-[var(--ink)]">
                            {formatTimePht(session.today_log?.time_out ?? null)}
                          </p>
                        </div>
                      </div>

                      {punchMessage && (
                        <NotificationBanner
                          variant="success"
                          message={punchMessage}
                          onDismiss={() => setPunchMessage('')}
                        />
                      )}

                      {punchAlerts.length > 0 && (
                        <NotificationBanner
                          variant="warning"
                          title="Attendance Notice"
                          items={punchAlerts}
                          action={
                            punchAlerts.some((m) => m.toLowerCase().includes('overtime')) &&
                            session.today_log &&
                            session.today_log.overtime_hours > 0
                              ? {
                                  label: 'Request Overtime now →',
                                  onClick: () => openOtModal(session.today_log!),
                                }
                              : undefined
                          }
                          onDismiss={() => setPunchAlerts([])}
                        />
                      )}

                      {punchError && (
                        <NotificationBanner
                          variant="error"
                          message={punchError}
                          onDismiss={() => setPunchError('')}
                        />
                      )}

                      {/* 2-Step Time Out Confirmation */}
                      {confirmTimeOut ? (
                        <div className="rounded-xl border border-[var(--warn-border)] bg-[var(--warn-soft)] p-4">
                          <div className="flex items-start gap-2.5">
                            <AlertTriangle
                              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warn)]"
                              aria-hidden="true"
                            />
                            <div className="flex-1">
                              <p className="text-sm font-bold text-[var(--ink)]">
                                Confirm End of Shift (Time Out)?
                              </p>
                              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                                Time Out ends your shift for today. If you are just taking a meal
                                break, choose Break Out instead.
                              </p>
                              <div className="mt-3 flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  disabled={punching}
                                  onClick={() => handlePunch('time_out')}
                                  className="hris-btn-primary px-4 py-2 text-xs"
                                >
                                  {punching ? 'Recording...' : 'Yes, Time Out Now'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmTimeOut(false)}
                                  className="hris-btn-secondary px-4 py-2 text-xs"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      ) : session.allowed_actions.length === 0 ? (
                        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-4 text-center">
                          <p className="text-sm font-semibold text-[var(--ink)]">
                            Shift completed for today
                          </p>
                          <p className="mt-1 text-xs text-[var(--ink-muted)]">
                            Need to fix a punch? Open{' '}
                            <button
                              type="button"
                              onClick={() => setSessionTab('dtr')}
                              className="font-semibold text-[var(--accent)] hover:underline"
                            >
                              My DTR
                            </button>{' '}
                            to request an edit.
                          </p>
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          {session.allowed_actions.includes('time_in') && (
                            <button
                              type="button"
                              disabled={punching}
                              onClick={() => triggerPunchAction('time_in')}
                              className="hris-btn-primary sm:col-span-2 flex items-center justify-center gap-2.5 py-4 text-base"
                            >
                              {activePhotoPolicy.time_in ? (
                                <Camera className="h-5 w-5" aria-hidden="true" />
                              ) : (
                                <LogIn className="h-5 w-5" aria-hidden="true" />
                              )}
                              {punching ? 'Recording Time In...' : 'Time In'}
                            </button>
                          )}

                          {session.allowed_actions.includes('break_out') && (
                            <button
                              type="button"
                              disabled={punching}
                              onClick={() => triggerPunchAction('break_out')}
                              className="hris-btn-secondary flex items-center justify-center gap-2 py-4 text-sm font-bold"
                            >
                              <Coffee className="h-4 w-4 text-[var(--warn)]" aria-hidden="true" />
                              Break Out
                              {activePhotoPolicy.break_out && (
                                <Camera className="h-3.5 w-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
                              )}
                            </button>
                          )}

                          {session.allowed_actions.includes('break_in') && (
                            <button
                              type="button"
                              disabled={punching}
                              onClick={() => triggerPunchAction('break_in')}
                              className="hris-btn-primary sm:col-span-2 flex items-center justify-center gap-2.5 py-4 text-base"
                            >
                              {activePhotoPolicy.break_in ? (
                                <Camera className="h-5 w-5" aria-hidden="true" />
                              ) : (
                                <Coffee className="h-5 w-5" aria-hidden="true" />
                              )}
                              {punching ? 'Resuming Shift...' : 'Break In (Resume Shift)'}
                            </button>
                          )}

                          {session.allowed_actions.includes('time_out') && (
                            <button
                              type="button"
                              disabled={punching}
                              onClick={() => triggerPunchAction('time_out')}
                              className="hris-btn-primary flex items-center justify-center gap-2 py-4 text-sm font-bold"
                            >
                              <LogOut className="h-4 w-4" aria-hidden="true" />
                              Time Out
                              {activePhotoPolicy.time_out && (
                                <Camera className="h-3.5 w-3.5 opacity-85" aria-hidden="true" />
                              )}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* TAB 2: MY WEEKLY SCHEDULE (Horizontal 7-Day Strip) */}
                  {sessionTab === 'schedule' && (
                    <div
                      key="tab-schedule"
                      className={`space-y-4 p-4 sm:p-6 ${
                        sessionTabDir === 'forward' ? 'tab-enter-right' : 'tab-enter-left'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h2 className="text-base font-bold text-[var(--ink)]">
                            My Weekly Schedule
                          </h2>
                          <p className="text-xs text-[var(--ink-muted)] tabular-nums">
                            {schedData ? (
                              <>
                                {schedData.week_start} to {schedData.week_end}
                                {' · '}
                                {schedData.schedules.filter((s) => !s.is_rest_day).length} shift
                                {schedData.schedules.filter((s) => !s.is_rest_day).length === 1 ? '' : 's'}
                                {schedData.schedules.some((s) => s.is_rest_day) &&
                                  ` · ${schedData.schedules.filter((s) => s.is_rest_day).length} rest day`}
                              </>
                            ) : (
                              'Loading week...'
                            )}
                          </p>
                        </div>

                        <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-0.5 text-xs font-semibold">
                          <button
                            type="button"
                            onClick={() => setSchedWeek('current')}
                            className={`rounded-md px-3 py-1.5 transition ${
                              schedWeek === 'current'
                                ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs'
                                : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                            }`}
                          >
                            This Week
                          </button>
                          <button
                            type="button"
                            onClick={() => setSchedWeek('next')}
                            className={`rounded-md px-3 py-1.5 transition ${
                              schedWeek === 'next'
                                ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs'
                                : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                            }`}
                          >
                            Next Week
                          </button>
                        </div>
                      </div>

                      {schedLoading && !schedData ? (
                        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/50 px-4 py-12 text-center text-xs text-[var(--ink-muted)]">
                          Loading your schedule...
                        </div>
                      ) : schedData ? (
                        <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                          <div className="grid min-w-[650px] grid-cols-7 divide-x divide-[var(--border)]">
                            {Array.from({ length: 7 }, (_, idx) => {
                              const [sy, sm, sd] = schedData.week_start.split('-').map(Number);
                              const dt = new Date(Date.UTC(sy, sm - 1, sd + idx));
                              const iso = dt.toISOString().slice(0, 10);
                              const dayName = dt.toLocaleDateString('en-US', {
                                weekday: 'short',
                                timeZone: 'UTC',
                              });
                              const monthShort = dt.toLocaleDateString('en-US', {
                                month: 'short',
                                timeZone: 'UTC',
                              });
                              const dayNum = dt.getUTCDate();
                              const isToday = iso === schedData.today;
                              const sched = schedData.schedules.find((s) => s.work_date === iso);
                              const holiday = schedData.holidays.find((h) => h.holiday_date === iso);
                              const leave = schedData.approved_leaves.find(
                                (l) => l.start_date <= iso && l.end_date >= iso
                              );

                              return (
                                <div
                                  key={iso}
                                  className={`flex min-h-[164px] flex-col ${
                                    isToday ? 'bg-[var(--accent-soft)]/35' : ''
                                  }`}
                                >
                                  {/* Day Column Header */}
                                  <div
                                    className={`border-b border-[var(--border)] px-2.5 py-2.5 text-center ${
                                      isToday
                                        ? 'bg-[var(--accent-soft)]/70'
                                        : 'bg-[var(--surface-subtle)]/55'
                                    }`}
                                  >
                                    <div className="flex items-center justify-center gap-1">
                                      <span
                                        className={`text-[11px] font-bold uppercase tracking-wide ${
                                          isToday ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'
                                        }`}
                                      >
                                        {dayName}
                                      </span>
                                      {isToday && (
                                        <span
                                          className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
                                          title="Today"
                                        />
                                      )}
                                    </div>
                                    <p className="mt-0.5 font-mono text-sm font-bold text-[var(--ink)] tabular-nums">
                                      {monthShort} {dayNum}
                                    </p>
                                  </div>

                                  {/* Day Body */}
                                  <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
                                    {sched ? (
                                      <div
                                        className={`rounded-lg border px-2 py-2 text-center ${scheduleBadgeClasses(
                                          sched.color,
                                          sched.is_rest_day
                                        )}`}
                                      >
                                        <p className="text-xs font-bold leading-tight">
                                          {sched.label}
                                        </p>
                                        {!sched.is_rest_day && sched.shift_start && sched.shift_end ? (
                                          <p className="mt-1 font-mono text-[11px] leading-tight opacity-85">
                                            {formatShiftTime12(sched.shift_start).replace(':00 ', '')}
                                            {' – '}
                                            {formatShiftTime12(sched.shift_end).replace(':00 ', '')}
                                          </p>
                                        ) : (
                                          <p className="mt-1 text-[10px] opacity-80">Day Off</p>
                                        )}
                                      </div>
                                    ) : (
                                      <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-[var(--border)] px-2 py-3 text-center">
                                        <span className="text-[11px] text-[var(--ink-muted)]">
                                          Not set
                                        </span>
                                      </div>
                                    )}

                                    {(holiday || leave) && (
                                      <div className="space-y-1">
                                        {holiday && (
                                          <div
                                            title={`${holiday.name} (${holiday.holiday_type === 'regular' ? '200%' : '130%'})`}
                                            className="truncate rounded-md border border-[var(--warn-border)] bg-[var(--warn-soft)] px-1.5 py-0.5 text-center text-[10px] font-semibold text-[var(--warn)]"
                                          >
                                            {holiday.name}
                                          </div>
                                        )}
                                        {leave && (
                                          <div className="rounded-md border border-[var(--ok-border)] bg-[var(--ok-soft)] px-1.5 py-0.5 text-center text-[10px] font-semibold text-[var(--ok)]">
                                            {leave.leave_type} Leave
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ) : null}

                      <p className="text-xs text-[var(--ink-muted)]">
                        Need a shift change or swap? Please coordinate directly with your manager so they can update the schedule.
                      </p>
                    </div>
                  )}

                  {/* TAB 3: MY DTR (with easy per-row Request Edit) */}
                  {sessionTab === 'dtr' && (
                    <div
                      key="tab-dtr"
                      className={
                        sessionTabDir === 'forward' ? 'tab-enter-right' : 'tab-enter-left'
                      }
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
                        <div className="flex items-center gap-1.5">
                          {(
                            [
                              { id: 'cutoff', label: 'Current Cutoff' },
                              { id: '30d', label: 'Last 30 Days' },
                            ] as const
                          ).map((r) => (
                            <button
                              key={r.id}
                              type="button"
                              onClick={() => setDtrRange(r.id)}
                              className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                                dtrRange === r.id
                                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                  : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
                              }`}
                            >
                              {r.label}
                            </button>
                          ))}
                        </div>

                        <button
                          type="button"
                          onClick={() => openCorrectionModal(null)}
                          className="hris-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          Missed Day
                        </button>
                      </div>

                      {/* Quick 4-stat summary strip */}
                      <div className="grid grid-cols-4 divide-x divide-[var(--border)] border-b border-[var(--border)] bg-[var(--surface-subtle)] text-center">
                        <div className="py-2.5">
                          <p className="text-xs text-[var(--ink-muted)]">Days</p>
                          <p className="text-sm font-bold tabular-nums text-[var(--ink)]">
                            {dtrTotals.days}
                          </p>
                        </div>
                        <div className="py-2.5">
                          <p className="text-xs text-[var(--ink-muted)]">Regular</p>
                          <p className="text-sm font-bold tabular-nums text-[var(--ink)]">
                            {dtrTotals.reg.toFixed(1)}h
                          </p>
                        </div>
                        <div className="py-2.5">
                          <p className="text-xs text-[var(--ink-muted)]">OT</p>
                          <p className="text-sm font-bold tabular-nums text-[var(--ok)]">
                            {dtrTotals.ot.toFixed(1)}h
                          </p>
                        </div>
                        <div className="py-2.5">
                          <p className="text-xs text-[var(--ink-muted)]">Late</p>
                          <p
                            className={`text-sm font-bold tabular-nums ${
                              dtrTotals.late > 0 ? 'text-[var(--danger)]' : 'text-[var(--ink)]'
                            }`}
                          >
                            {dtrTotals.late}m
                          </p>
                        </div>
                      </div>

                      {dtrNotice && (
                        <div className="mx-5 my-3">
                          <NotificationBanner
                            variant="success"
                            message={dtrNotice}
                            onDismiss={() => setDtrNotice('')}
                          />
                        </div>
                      )}

                      <div className="max-h-[46vh] overflow-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--surface-subtle)] font-semibold text-[var(--ink-muted)]">
                            <tr>
                              <th className="py-2.5 pl-5 pr-2 whitespace-nowrap">Date</th>
                              <th className="px-2 py-2.5 whitespace-nowrap">In</th>
                              <th className="px-2 py-2.5 whitespace-nowrap">Out</th>
                              <th className="px-2 py-2.5 text-right whitespace-nowrap">Hrs</th>
                              <th className="px-2 py-2.5 whitespace-nowrap">Status</th>
                              <th className="py-2.5 pl-2 pr-5 text-right whitespace-nowrap">
                                Actions
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border)]">
                            {dtrLoading ? (
                              <tr>
                                <td
                                  colSpan={6}
                                  className="px-5 py-10 text-center text-[var(--ink-muted)]"
                                >
                                  Loading your DTR...
                                </td>
                              </tr>
                            ) : !dtrData || dtrData.logs.length === 0 ? (
                              <tr>
                                <td
                                  colSpan={6}
                                  className="px-5 py-10 text-center text-[var(--ink-muted)]"
                                >
                                  No attendance records found for this period.
                                </td>
                              </tr>
                            ) : (
                              dtrData.logs.map((log) => {
                                const { date, weekday } = formatDateWithWeekday(log.work_date);
                                const dayCorrs = correctionsByDate.get(log.work_date) ?? [];
                                const latestCorr = dayCorrs[0];
                                const autoBreak = !log.break_out && log.break_minutes > 0;
                                const dayOtReqs = (dtrData.overtime_requests ?? []).filter(
                                  (r) => r.work_date === log.work_date
                                );
                                const hasApprovedOt = dayOtReqs.some((r) => r.status === 'approved');
                                const hasPendingOt = dayOtReqs.some((r) => r.status === 'pending');
                                const hasRejectedOt =
                                  !hasApprovedOt &&
                                  !hasPendingOt &&
                                  dayOtReqs.some((r) => r.status === 'rejected');
                                const canRequestOt =
                                  log.overtime_hours >= 0.25 &&
                                  !hasApprovedOt &&
                                  !hasPendingOt;
                                return (
                                  <tr key={log.id} className="hover:bg-[var(--surface-hover)]">
                                    <td className="py-2.5 pl-5 pr-2 whitespace-nowrap">
                                      <div className="flex items-center gap-1.5 font-mono">
                                        <span className="font-semibold text-[var(--ink)]">
                                          {date}
                                        </span>
                                        <span className="text-[var(--ink-muted)]">{weekday}</span>
                                      </div>
                                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                                        {autoBreak && (
                                          <span className="text-xs font-medium text-[var(--warn)]">
                                            Auto break ({formatDurationMinutes(log.break_minutes)})
                                          </span>
                                        )}
                                        {log.undertime_minutes > 0 && (
                                          <span className="text-xs font-medium text-[var(--danger)]">
                                            Undertime ({formatDurationMinutes(log.undertime_minutes)})
                                          </span>
                                        )}
                                        {hasApprovedOt && (
                                          <span className="text-xs font-medium text-[var(--ok)]">
                                            OT approved
                                          </span>
                                        )}
                                        {hasPendingOt && (
                                          <span className="text-xs font-medium text-[var(--warn)]">
                                            OT pending HR
                                          </span>
                                        )}
                                        {hasRejectedOt && (
                                          <span className="text-xs font-medium text-[var(--danger)]">
                                            OT rejected
                                          </span>
                                        )}
                                        {latestCorr && (
                                          <span
                                            className={`text-xs font-medium ${
                                              latestCorr.status === 'pending'
                                                ? 'text-[var(--warn)]'
                                                : latestCorr.status === 'approved'
                                                  ? 'text-[var(--ok)]'
                                                  : 'text-[var(--danger)]'
                                            }`}
                                          >
                                            Edit {latestCorr.status} (
                                            {CORRECTION_FIELD_LABELS[latestCorr.field]})
                                          </span>
                                        )}
                                      </div>
                                    </td>
                                    <td className="px-2 py-2.5 font-mono text-[var(--ink-secondary)] whitespace-nowrap">
                                      <span className="inline-flex items-center gap-1">
                                        {formatTimePht(log.time_in)}
                                        {log.time_in_photo && (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              openMyPunchPhoto(log.work_date, 'time_in')
                                            }
                                            className="rounded p-0.5 text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                                            title="View Time In photo"
                                          >
                                            <Camera className="h-3 w-3" aria-hidden="true" />
                                          </button>
                                        )}
                                      </span>
                                    </td>
                                    <td className="px-2 py-2.5 font-mono text-[var(--ink-secondary)] whitespace-nowrap">
                                      <span className="inline-flex items-center gap-1">
                                        {formatTimePht(log.time_out)}
                                        {log.time_out_photo && (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              openMyPunchPhoto(log.work_date, 'time_out')
                                            }
                                            className="rounded p-0.5 text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                                            title="View Time Out photo"
                                          >
                                            <Camera className="h-3 w-3" aria-hidden="true" />
                                          </button>
                                        )}
                                      </span>
                                    </td>
                                    <td className="px-2 py-2.5 text-right font-mono font-semibold text-[var(--ink)] whitespace-nowrap">
                                      {log.regular_hours}h
                                      {log.overtime_hours > 0 && (
                                        <span
                                          className={`ml-1 ${
                                            hasApprovedOt
                                              ? 'text-[var(--ok)]'
                                              : 'text-[var(--warn)]'
                                          }`}
                                        >
                                          +{log.overtime_hours}h
                                        </span>
                                      )}
                                    </td>
                                    <td className="px-2 py-2.5 whitespace-nowrap">
                                      <span
                                        className={`inline-flex rounded-md border px-2 py-0.5 font-semibold ${statusBadgeClass(
                                          log.status
                                        )}`}
                                      >
                                        {log.status}
                                      </span>
                                    </td>
                                    <td className="py-2.5 pl-2 pr-5 text-right whitespace-nowrap">
                                      <div className="inline-flex items-center justify-end gap-1.5">
                                        {canRequestOt && (
                                          <button
                                            type="button"
                                            onClick={() => openOtModal(log)}
                                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--warn-border)] bg-[var(--warn-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--warn)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                                          >
                                            <Clock className="h-3 w-3" aria-hidden="true" />
                                            Request OT
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => openCorrectionModal(log)}
                                          className="hris-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-xs"
                                        >
                                          <Edit3 className="h-3 w-3" aria-hidden="true" />
                                          Edit
                                        </button>
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* TAB: MY PAYSLIPS */}
                  {sessionTab === 'payslips' && (
                    <KioskPayslipsTab
                      employeeId={session.employee.id}
                      pin={session.pin}
                      tabDir={sessionTabDir}
                    />
                  )}

                  {/* TAB 3: LEAVE REQUESTS */}
                  {sessionTab === 'requests' && (
                    <div
                      key="tab-requests"
                      className={`space-y-4 p-4 sm:p-6 ${
                        sessionTabDir === 'forward' ? 'tab-enter-right' : 'tab-enter-left'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h2 className="text-base font-bold text-[var(--ink)]">Leave Request</h2>
                          <p className="text-xs text-[var(--ink-muted)]">
                            Submit Vacation, Sick, SIL, or Emergency leave for HR approval
                          </p>
                        </div>

                        <div className="flex gap-3 text-xs tabular-nums text-[var(--ink-muted)]">
                          <span>
                            VL <strong className="text-[var(--ink)]">{session.employee.vl_credits}</strong>
                          </span>
                          <span>
                            SL <strong className="text-[var(--ink)]">{session.employee.sl_credits}</strong>
                          </span>
                          <span>
                            SIL <strong className="text-[var(--ink)]">{session.employee.sil_credits}</strong>
                          </span>
                        </div>
                      </div>

                      {reqMessage && (
                        <NotificationBanner
                          variant="success"
                          message={reqMessage}
                          onDismiss={() => setReqMessage('')}
                        />
                      )}
                      {reqError && (
                        <NotificationBanner
                          variant="error"
                          message={reqError}
                          onDismiss={() => setReqError('')}
                        />
                      )}

                      <form onSubmit={handleSubmitLeave} className="space-y-4">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <div>
                            <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                              Leave Type
                            </label>
                            <select
                              value={leaveType}
                              onChange={(e) => handleLeaveTypeChange(e.target.value as LeaveType)}
                              className="hris-input mt-1 w-full px-3 py-2 text-sm"
                            >
                              <option value="VL">Vacation Leave (VL)</option>
                              <option value="SL">Sick Leave (SL)</option>
                              <option value="SIL">Service Incentive Leave (SIL)</option>
                              <option value="Solo Parent">Solo Parent Leave (R.A. 8972 · up to 7d)</option>
                              <option value="Paternity">Paternity Leave (R.A. 8187 · up to 7d)</option>
                              <option value="Emergency">Emergency Leave</option>
                              <option value="Unpaid">Unpaid Leave</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                              Start Date
                            </label>
                            <input
                              type="date"
                              required
                              value={startDate}
                              onChange={(e) => handleLeaveStartChange(e.target.value)}
                              className="hris-input mt-1 w-full px-3 py-2 text-sm"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                              End Date{' '}
                              <span className="font-normal text-[var(--ink-muted)] tabular-nums">
                                ({computedLeaveDays}{' '}
                                {computedLeaveDays === 1 ? 'day' : 'days'}
                                {leaveType === 'VL' || leaveType === 'SL' || leaveType === 'SIL'
                                  ? ` · max ${leaveCreditCap}`
                                  : ''}
                                )
                              </span>
                            </label>
                            <input
                              type="date"
                              required
                              min={startDate}
                              max={maxLeaveEndDate}
                              value={endDate}
                              onChange={(e) => setEndDate(e.target.value)}
                              className="hris-input mt-1 w-full px-3 py-2 text-sm"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                            Reason
                          </label>
                          <input
                            required
                            value={reqReason}
                            onChange={(e) => setReqReason(e.target.value)}
                            placeholder="Brief reason for leave..."
                            className="hris-input mt-1 w-full px-3 py-2 text-sm"
                          />
                        </div>

                        <div className="flex justify-end">
                          <button
                            type="submit"
                            disabled={reqSubmitting}
                            className="hris-btn-primary w-full px-5 py-2.5 text-sm sm:w-auto sm:py-2"
                          >
                            {reqSubmitting ? 'Submitting...' : 'Submit for HR Approval'}
                          </button>
                        </div>
                      </form>
                    </div>
                  )}

                  {/* TAB 5: MY REQUESTS STATUS */}
                  {sessionTab === 'status' && (
                    <div
                      key="tab-status"
                      className={`space-y-4 p-4 sm:p-6 ${
                        sessionTabDir === 'forward' ? 'tab-enter-right' : 'tab-enter-left'
                      }`}
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                          <h2 className="text-base font-bold text-[var(--ink)]">My Requests</h2>
                          <p className="text-xs text-[var(--ink-muted)]">
                            Track approval status for your leave, overtime, and DTR correction filings
                          </p>
                        </div>

                        <select
                          value={myReqKindFilter}
                          onChange={(e) =>
                            setMyReqKindFilter(
                              e.target.value as 'all' | 'leave' | 'overtime' | 'correction'
                            )
                          }
                          aria-label="Filter requests by type"
                          className="hris-input w-full px-3 py-1.5 text-xs sm:w-auto"
                        >
                          <option value="all">All Types</option>
                          <option value="leave">Leave</option>
                          <option value="overtime">Overtime</option>
                          <option value="correction">DTR Correction</option>
                        </select>
                      </div>

                      {/* Status Filter Pills (balanced 2×2 grid on mobile, inline flex on sm+) */}
                      <div className="grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap sm:items-center">
                        {(
                          [
                            { id: 'all', label: 'All', count: myReqCounts.all },
                            { id: 'pending', label: 'Pending', count: myReqCounts.pending },
                            { id: 'approved', label: 'Approved', count: myReqCounts.approved },
                            { id: 'rejected', label: 'Rejected', count: myReqCounts.rejected },
                          ] as const
                        ).map((pill) => {
                          const active = myReqStatusFilter === pill.id;
                          return (
                            <button
                              key={pill.id}
                              type="button"
                              onClick={() => setMyReqStatusFilter(pill.id)}
                              className={`inline-flex min-h-[44px] sm:min-h-0 items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                                active
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
                              }`}
                            >
                              {pill.label}
                              <span className="font-mono text-[11px] opacity-80">{pill.count}</span>
                            </button>
                          );
                        })}
                      </div>

                      {myReqNotice && (
                        <NotificationBanner
                          variant="success"
                          message={myReqNotice}
                          onDismiss={() => setMyReqNotice('')}
                        />
                      )}
                      {myReqError && (
                        <NotificationBanner
                          variant="error"
                          message={myReqError}
                          onDismiss={() => setMyReqError('')}
                        />
                      )}

                      {myReqLoading && !myRequests ? (
                        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/50 px-4 py-10 text-center text-xs text-[var(--ink-muted)]">
                          Loading your requests...
                        </div>
                      ) : filteredUnifiedRequests.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-subtle)]/40 px-6 py-10 text-center space-y-3">
                          <p className="text-sm font-semibold text-[var(--ink)]">
                            {unifiedRequests.length === 0
                              ? 'No requests submitted yet'
                              : 'No requests match this filter'}
                          </p>
                          <p className="text-xs text-[var(--ink-muted)]">
                            {unifiedRequests.length === 0
                              ? 'Your leave, overtime, and DTR correction filings will appear here once submitted.'
                              : 'Try switching back to All to view your full request history.'}
                          </p>
                          {unifiedRequests.length === 0 && (
                            <div className="flex justify-center gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => switchSessionTab('requests')}
                                className="hris-btn-secondary px-3.5 py-1.5 text-xs"
                              >
                                File a Leave
                              </button>
                              <button
                                type="button"
                                onClick={() => switchSessionTab('dtr')}
                                className="hris-btn-secondary px-3.5 py-1.5 text-xs"
                              >
                                Open My DTR
                              </button>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="divide-y divide-[var(--border)] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                          {filteredUnifiedRequests.map((item) => {
                            const statusBadge =
                              item.status === 'approved'
                                ? 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ok)]'
                                : item.status === 'rejected'
                                  ? 'border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]'
                                  : 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]';
                            const kindBadge =
                              item.kind === 'leave'
                                ? 'bg-[var(--info-soft)] text-[var(--info)]'
                                : item.kind === 'overtime'
                                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                  : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]';
                            const isCancelling = cancellingKey === item.key;

                            return (
                              <div
                                key={item.key}
                                className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between"
                              >
                                <div className="min-w-0 flex-1 space-y-2">
                                  {/* Row 1: Type badge + Status badge (mobile puts status cleanly on right) */}
                                  <div className="flex items-center justify-between gap-2 sm:justify-start">
                                    <span
                                      className={`inline-flex whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-semibold ${kindBadge}`}
                                    >
                                      {item.title}
                                    </span>
                                    <span
                                      className={`inline-flex rounded-md border px-2.5 py-0.5 text-xs font-semibold capitalize sm:hidden ${statusBadge}`}
                                    >
                                      {item.status}
                                    </span>
                                    <div className="hidden items-center gap-1.5 sm:flex">
                                      <span className="whitespace-nowrap font-mono text-xs font-semibold text-[var(--ink)]">
                                        {item.dateLabel}
                                      </span>
                                      <span className="font-mono text-xs text-[var(--ink-muted)]">
                                        · {item.detail}
                                      </span>
                                    </div>
                                  </div>

                                  {/* Mobile Date + Detail line (never crushed or mid-date wrapped) */}
                                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs sm:hidden">
                                    <span className="whitespace-nowrap font-mono font-semibold text-[var(--ink)]">
                                      {item.dateLabel}
                                    </span>
                                    <span className="font-mono text-[var(--ink-muted)]">
                                      · {item.detail}
                                    </span>
                                  </div>

                                  {item.reason && (
                                    <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
                                      {item.reason}
                                    </p>
                                  )}

                                  {item.proofImage && (
                                    <button
                                      type="button"
                                      onClick={() => setPreviewProofUrl(item.proofImage!)}
                                      className="inline-flex min-h-[44px] sm:min-h-0 items-center gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-1.5 pr-3 text-xs font-medium text-[var(--ink-secondary)] transition hover:border-[var(--accent)]/40 hover:text-[var(--ink)]"
                                    >
                                      <img
                                        src={item.proofImage}
                                        alt="Attached proof"
                                        className="h-8 w-8 shrink-0 rounded object-cover"
                                      />
                                      <span className="whitespace-nowrap">View proof photo</span>
                                    </button>
                                  )}
                                </div>

                                <div className="flex shrink-0 items-center gap-2">
                                  <span
                                    className={`hidden rounded-md border px-2.5 py-1 text-xs font-semibold capitalize sm:inline-flex ${statusBadge}`}
                                  >
                                    {item.status}
                                  </span>
                                  {item.status === 'pending' && (
                                    <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:items-center">
                                      <button
                                        type="button"
                                        onClick={() => openEditMyRequest(item.kind, item.id)}
                                        className="hris-btn-secondary inline-flex min-h-[44px] sm:min-h-0 items-center justify-center gap-1.5 px-3 py-1.5 text-xs"
                                      >
                                        <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                                        Edit
                                      </button>
                                      <button
                                        type="button"
                                        disabled={isCancelling}
                                        onClick={() => handleCancelMyRequest(item.kind, item.id)}
                                        className="inline-flex min-h-[44px] sm:min-h-0 items-center justify-center rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--danger)] transition hover:brightness-95 disabled:opacity-50"
                                      >
                                        {isCancelling ? 'Cancelling...' : 'Cancel'}
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* TAB 4: CHANGE KIOSK PIN */}
                  {sessionTab === 'pin' && (
                    <div
                      key="tab-pin"
                      className={`space-y-4 p-4 sm:p-6 ${
                        sessionTabDir === 'forward' ? 'tab-enter-right' : 'tab-enter-left'
                      }`}
                    >
                      <div>
                        <h2 className="text-base font-bold text-[var(--ink)]">
                          Change Kiosk PIN
                        </h2>
                        <p className="text-xs text-[var(--ink-muted)]">
                          Update your 4-digit numeric PIN used to unlock Time In/Out and My DTR
                        </p>
                      </div>

                      {changePinMsg && (
                        <NotificationBanner
                          variant="success"
                          message={changePinMsg}
                          onDismiss={() => setChangePinMsg('')}
                        />
                      )}
                      {changePinErr && (
                        <NotificationBanner
                          variant="error"
                          message={changePinErr}
                          onDismiss={() => setChangePinErr('')}
                        />
                      )}

                      <form onSubmit={handleChangePin} className="space-y-4">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <div>
                            <label
                              htmlFor="kiosk-cur-pin"
                              className="block text-xs font-semibold text-[var(--ink-secondary)]"
                            >
                              Current PIN
                            </label>
                            <div className="relative mt-1">
                              <input
                                id="kiosk-cur-pin"
                                type={showCurPin ? 'text' : 'password'}
                                inputMode="numeric"
                                maxLength={4}
                                required
                                autoComplete="off"
                                value={curPinInput}
                                onChange={(e) =>
                                  setCurPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))
                                }
                                className="hris-input w-full py-2 pl-3 pr-9 font-mono text-sm tracking-widest"
                              />
                              <button
                                type="button"
                                onClick={() => setShowCurPin((v) => !v)}
                                aria-label={showCurPin ? 'Hide current PIN' : 'Show current PIN'}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--ink-muted)] hover:text-[var(--ink)]"
                              >
                                {showCurPin ? (
                                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                                ) : (
                                  <Eye className="h-4 w-4" aria-hidden="true" />
                                )}
                              </button>
                            </div>
                          </div>
                          <div>
                            <label
                              htmlFor="kiosk-new-pin"
                              className="block text-xs font-semibold text-[var(--ink-secondary)]"
                            >
                              New 4-Digit PIN
                            </label>
                            <div className="relative mt-1">
                              <input
                                id="kiosk-new-pin"
                                type={showNewPin ? 'text' : 'password'}
                                inputMode="numeric"
                                maxLength={4}
                                required
                                autoComplete="new-password"
                                value={newPinInput}
                                onChange={(e) =>
                                  setNewPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))
                                }
                                className="hris-input w-full py-2 pl-3 pr-9 font-mono text-sm tracking-widest"
                              />
                              <button
                                type="button"
                                onClick={() => setShowNewPin((v) => !v)}
                                aria-label={showNewPin ? 'Hide new PIN' : 'Show new PIN'}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--ink-muted)] hover:text-[var(--ink)]"
                              >
                                {showNewPin ? (
                                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                                ) : (
                                  <Eye className="h-4 w-4" aria-hidden="true" />
                                )}
                              </button>
                            </div>
                          </div>
                          <div>
                            <label
                              htmlFor="kiosk-confirm-pin"
                              className="block text-xs font-semibold text-[var(--ink-secondary)]"
                            >
                              Confirm New PIN
                            </label>
                            <div className="relative mt-1">
                              <input
                                id="kiosk-confirm-pin"
                                type={showConfirmPin ? 'text' : 'password'}
                                inputMode="numeric"
                                maxLength={4}
                                required
                                autoComplete="new-password"
                                value={confirmPinInput}
                                onChange={(e) =>
                                  setConfirmPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))
                                }
                                className="hris-input w-full py-2 pl-3 pr-9 font-mono text-sm tracking-widest"
                              />
                              <button
                                type="button"
                                onClick={() => setShowConfirmPin((v) => !v)}
                                aria-label={
                                  showConfirmPin ? 'Hide confirm PIN' : 'Show confirm PIN'
                                }
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--ink-muted)] hover:text-[var(--ink)]"
                              >
                                {showConfirmPin ? (
                                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                                ) : (
                                  <Eye className="h-4 w-4" aria-hidden="true" />
                                )}
                              </button>
                            </div>
                          </div>
                        </div>

                        <div className="flex justify-end">
                          <button
                            type="submit"
                            disabled={changingPin}
                            className="hris-btn-primary inline-flex items-center gap-2 px-5 py-2 text-sm"
                          >
                            <KeyRound className="h-4 w-4" aria-hidden="true" />
                            {changingPin ? 'Updating PIN...' : 'Update PIN'}
                          </button>
                        </div>
                      </form>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      </main>

      {/* Edit Pending Request Modal */}
      {editReqModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-kiosk-req-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[3px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !editReqSaving) setEditReqModal(null);
          }}
        >
          <div className="hris-panel kiosk-fade-up w-full max-w-md overflow-hidden shadow-[0_24px_60px_-16px_rgba(17,17,19,0.28)]">
            <div className="flex items-start justify-between border-b border-[var(--border)] px-6 pt-5 pb-4">
              <div>
                <h3
                  id="edit-kiosk-req-title"
                  className="text-base font-semibold tracking-[-0.02em] text-[var(--ink)]"
                >
                  Edit Pending{' '}
                  {editReqModal.kind === 'leave'
                    ? 'Leave Request'
                    : editReqModal.kind === 'overtime'
                      ? 'Overtime Claim'
                      : 'DTR Correction'}
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  Update the date, details, or reason before HR reviews it.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditReqModal(null)}
                disabled={editReqSaving}
                aria-label="Close edit request modal"
                className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleSaveEditMyRequest}>
              <div className="space-y-3.5 p-6">
                {editReqError && (
                  <NotificationBanner
                    variant="error"
                    message={editReqError}
                    onDismiss={() => setEditReqError('')}
                  />
                )}

                {editReqModal.kind === 'leave' && (
                  <>
                    <div>
                      <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                        Leave Type
                      </label>
                      <select
                        value={editReqModal.leave_type}
                        onChange={(e) =>
                          setEditReqModal({
                            ...editReqModal,
                            leave_type: e.target.value as LeaveType,
                          })
                        }
                        className="hris-input mt-1 w-full px-3 py-2 text-sm"
                      >
                        <option value="VL">Vacation Leave (VL)</option>
                        <option value="SL">Sick Leave (SL)</option>
                        <option value="SIL">Service Incentive Leave (SIL)</option>
                        <option value="Solo Parent">Solo Parent Leave (R.A. 8972 · up to 7d)</option>
                        <option value="Paternity">Paternity Leave (R.A. 8187 · up to 7d)</option>
                        <option value="Emergency">Emergency Leave</option>
                        <option value="Unpaid">Unpaid Leave</option>
                      </select>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                          Start Date
                        </label>
                        <input
                          type="date"
                          required
                          value={editReqModal.start_date}
                          onChange={(e) => {
                            const nextStart = e.target.value;
                            setEditReqModal({
                              ...editReqModal,
                              start_date: nextStart,
                              end_date:
                                editReqModal.end_date < nextStart
                                  ? nextStart
                                  : editReqModal.end_date,
                            });
                          }}
                          className="hris-input mt-1 w-full px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                          End Date
                        </label>
                        <input
                          type="date"
                          required
                          min={editReqModal.start_date}
                          value={editReqModal.end_date}
                          onChange={(e) =>
                            setEditReqModal({ ...editReqModal, end_date: e.target.value })
                          }
                          className="hris-input mt-1 w-full px-3 py-2 text-sm"
                        />
                      </div>
                    </div>
                  </>
                )}

                {editReqModal.kind === 'overtime' && (
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                        Work Date
                      </label>
                      <input
                        type="date"
                        required
                        value={editReqModal.work_date}
                        onChange={(e) =>
                          setEditReqModal({ ...editReqModal, work_date: e.target.value })
                        }
                        className="hris-input mt-1 w-full px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                        Overtime Hours
                      </label>
                      <input
                        type="number"
                        min={0.25}
                        step={0.01}
                        required
                        value={editReqModal.hours}
                        onChange={(e) =>
                          setEditReqModal({ ...editReqModal, hours: e.target.value })
                        }
                        className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
                      />
                    </div>
                  </div>
                )}

                {editReqModal.kind === 'correction' && (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                          Work Date
                        </label>
                        <input
                          type="date"
                          required
                          value={editReqModal.work_date}
                          onChange={(e) =>
                            setEditReqModal({ ...editReqModal, work_date: e.target.value })
                          }
                          className="hris-input mt-1 w-full px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                          Correction Type
                        </label>
                        <select
                          value={editReqModal.field}
                          onChange={(e) =>
                            setEditReqModal({
                              ...editReqModal,
                              field: e.target.value as CorrectionField,
                            })
                          }
                          className="hris-input mt-1 w-full px-3 py-2 text-sm"
                        >
                          <option value="time_in">Time In</option>
                          <option value="break_out">Break Out</option>
                          <option value="break_in">Break In</option>
                          <option value="time_out">Time Out</option>
                          <option value="clear_time_out">Clear Time Out</option>
                        </select>
                      </div>
                    </div>
                    {editReqModal.field !== 'clear_time_out' && (
                      <div>
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                          Requested Time
                        </label>
                        <input
                          type="time"
                          required
                          value={editReqModal.requested_time}
                          onChange={(e) =>
                            setEditReqModal({ ...editReqModal, requested_time: e.target.value })
                          }
                          className="hris-input mt-1 w-full px-3 py-2 text-sm"
                        />
                      </div>
                    )}
                    <div>
                      <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                        Proof Photo <span className="text-[var(--danger)]">*</span>
                      </label>
                      <input
                        ref={editProofInputRef}
                        type="file"
                        accept="image/*"
                        onChange={(e) => void handleSelectEditProof(e.target.files?.[0] ?? null)}
                        className="sr-only"
                      />
                      {editReqModal.proof_image ? (
                        <div
                          onDragEnter={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditDragActive(true);
                          }}
                          onDragOver={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            if (!editDragActive) setEditDragActive(true);
                          }}
                          onDragLeave={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                              setEditDragActive(false);
                            }
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditDragActive(false);
                            if (!editProofLoading) {
                              void handleSelectEditProof(e.dataTransfer.files?.[0] ?? null);
                            }
                          }}
                          className={`mt-1.5 flex items-center gap-3 rounded-xl border p-2.5 transition ${
                            editDragActive
                              ? 'border-dashed border-[var(--accent)] bg-[var(--accent-soft)]'
                              : 'border-[var(--border)] bg-[var(--surface-subtle)]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => setPreviewProofUrl(editReqModal.proof_image)}
                            className="shrink-0 overflow-hidden rounded-lg border border-[var(--border)]"
                            title="Preview proof photo"
                          >
                            <img
                              src={editReqModal.proof_image}
                              alt="Proof preview"
                              className="h-14 w-14 object-cover"
                            />
                          </button>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-[var(--ink)]">
                              {editDragActive ? 'Drop photo to replace' : 'Proof photo attached'}
                            </p>
                            <p className="text-[11px] text-[var(--ink-muted)]">
                              Click thumbnail to preview, or drag a new photo here to replace.
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={editProofLoading}
                            onClick={() => editProofInputRef.current?.click()}
                            className="hris-btn-secondary inline-flex shrink-0 items-center gap-1.5 px-2.5 py-1.5 text-xs"
                          >
                            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                            {editProofLoading ? 'Loading...' : 'Replace'}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={editProofLoading}
                          onClick={() => editProofInputRef.current?.click()}
                          onDragEnter={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditDragActive(true);
                          }}
                          onDragOver={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            if (!editDragActive) setEditDragActive(true);
                          }}
                          onDragLeave={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                              setEditDragActive(false);
                            }
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditDragActive(false);
                            if (!editProofLoading) {
                              void handleSelectEditProof(e.dataTransfer.files?.[0] ?? null);
                            }
                          }}
                          className={`mt-1.5 flex w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed px-4 py-4 text-center text-xs font-semibold transition disabled:opacity-50 ${
                            editDragActive
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:border-[var(--accent)] hover:text-[var(--ink)]'
                          }`}
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <Camera className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                            {editProofLoading
                              ? 'Processing photo...'
                              : editDragActive
                                ? 'Drop proof photo here'
                                : 'Drag & drop or click to upload'}
                          </span>
                        </button>
                      )}
                    </div>
                  </>
                )}

                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                    Reason
                  </label>
                  <textarea
                    required
                    rows={3}
                    value={editReqModal.reason}
                    onChange={(e) => setEditReqModal({ ...editReqModal, reason: e.target.value })}
                    placeholder="Enter reason..."
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--surface-subtle)]/65 px-6 py-3.5">
                <button
                  type="button"
                  onClick={() => setEditReqModal(null)}
                  disabled={editReqSaving}
                  className="hris-btn-secondary px-4 py-2 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    editReqSaving ||
                    editProofLoading ||
                    !editReqModal.reason.trim() ||
                    (editReqModal.kind === 'correction' && !editReqModal.proof_image)
                  }
                  className="hris-btn-primary px-4 py-2 text-xs"
                >
                  {editReqSaving ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Pre-filled DTR Time Correction Request Modal */}
      {corrModalOpen && session && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="kiosk-corr-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
        >
          <div className="hris-panel w-full max-w-md p-6 shadow-2xl">
            <div className="flex items-start justify-between border-b border-[var(--border)] pb-3">
              <div>
                <h3 id="kiosk-corr-title" className="text-base font-bold text-[var(--ink)]">
                  Request DTR Time Edit
                </h3>
                <p className="text-xs text-[var(--ink-muted)]">
                  {session.employee.full_name} · Sent to HR for approval
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCorrModalOpen(false)}
                aria-label="Close time edit modal"
                className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {corrTargetLog && (
              <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-2.5 text-center font-mono text-xs">
                <div>
                  <span className="block font-sans text-[var(--ink-muted)]">Recorded In</span>
                  <strong className="text-[var(--ink)]">{formatTimePht(corrTargetLog.time_in)}</strong>
                </div>
                <div>
                  <span className="block font-sans text-[var(--ink-muted)]">Break</span>
                  <strong className="text-[var(--ink)]">
                    {corrTargetLog.break_out ? `${corrTargetLog.break_minutes}m` : '—'}
                  </strong>
                </div>
                <div>
                  <span className="block font-sans text-[var(--ink-muted)]">Recorded Out</span>
                  <strong className="text-[var(--ink)]">
                    {formatTimePht(corrTargetLog.time_out)}
                  </strong>
                </div>
              </div>
            )}

            {corrError && (
              <NotificationBanner
                variant="error"
                message={corrError}
                onDismiss={() => setCorrError('')}
                className="mt-3"
              />
            )}

            <form onSubmit={handleSubmitCorrection} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                    Work Date
                  </label>
                  <input
                    type="date"
                    required
                    value={corrDate}
                    onChange={(e) => setCorrDate(e.target.value)}
                    readOnly={Boolean(corrTargetLog)}
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                    Punch to Edit
                  </label>
                  <select
                    value={corrField}
                    onChange={(e) =>
                      handleCorrectionFieldChange(e.target.value as CorrectionField)
                    }
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  >
                    <option value="time_in">Time In</option>
                    <option value="break_out">Break Out</option>
                    <option value="break_in">Break In</option>
                    <option value="time_out">Time Out</option>
                    <option value="clear_time_out">Clear Accidental Time Out</option>
                  </select>
                </div>
              </div>

              {corrField !== 'clear_time_out' && (
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                    Requested Correct Time (PHT)
                  </label>
                  <input
                    type="time"
                    required
                    value={corrTime}
                    onChange={(e) => setCorrTime(e.target.value)}
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                  Reason (required)
                </label>
                <input
                  required
                  value={corrReason}
                  onChange={(e) => setCorrReason(e.target.value)}
                  placeholder="e.g. Forgot to punch out after closing shift"
                  className="hris-input mt-1 w-full px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                  Proof Photo <span className="text-[var(--danger)]">*</span>
                </label>
                <input
                  ref={corrProofInputRef}
                  type="file"
                  accept="image/*"
                  onChange={(e) => void handleSelectCorrProof(e.target.files?.[0] ?? null)}
                  className="sr-only"
                />
                {corrProof ? (
                  <div
                    onDragEnter={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setCorrDragActive(true);
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!corrDragActive) setCorrDragActive(true);
                    }}
                    onDragLeave={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        setCorrDragActive(false);
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setCorrDragActive(false);
                      if (!corrProofLoading) {
                        void handleSelectCorrProof(e.dataTransfer.files?.[0] ?? null);
                      }
                    }}
                    className={`mt-1.5 flex items-center gap-3 rounded-xl border p-2.5 transition ${
                      corrDragActive
                        ? 'border-dashed border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border)] bg-[var(--surface-subtle)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setPreviewProofUrl(corrProof)}
                      className="shrink-0 overflow-hidden rounded-lg border border-[var(--border)]"
                      title="Preview proof photo"
                    >
                      <img
                        src={corrProof}
                        alt="Proof preview"
                        className="h-14 w-14 object-cover"
                      />
                    </button>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold text-[var(--ink)]">
                        {corrDragActive ? 'Drop photo to replace' : corrProofName || 'Proof photo'}
                      </p>
                      <p className="text-[11px] text-[var(--ink-muted)]">
                        {corrProofKb ? `Ready (~${corrProofKb} KB)` : 'Ready to attach'} · drag a new photo to replace
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={corrProofLoading}
                        onClick={() => corrProofInputRef.current?.click()}
                        className="hris-btn-secondary px-2.5 py-1.5 text-xs"
                      >
                        Replace
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCorrProof('');
                          setCorrProofName('');
                          setCorrProofKb(null);
                        }}
                        aria-label="Remove proof photo"
                        className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] p-1.5 text-[var(--danger)] transition hover:brightness-95"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={corrProofLoading}
                    onClick={() => corrProofInputRef.current?.click()}
                    onDragEnter={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setCorrDragActive(true);
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!corrDragActive) setCorrDragActive(true);
                    }}
                    onDragLeave={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        setCorrDragActive(false);
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setCorrDragActive(false);
                      if (!corrProofLoading) {
                        void handleSelectCorrProof(e.dataTransfer.files?.[0] ?? null);
                      }
                    }}
                    className={`mt-1.5 flex w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed px-4 py-4 text-center transition disabled:opacity-50 ${
                      corrDragActive
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border)] bg-[var(--surface-subtle)] hover:border-[var(--accent)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ink)]">
                      <Camera className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                      {corrProofLoading
                        ? 'Processing photo...'
                        : corrDragActive
                          ? 'Drop proof photo here'
                          : 'Drag & drop or click to upload'}
                    </span>
                    <span className="text-[11px] text-[var(--ink-muted)]">
                      Take a photo, pick from gallery, or drop an image (screenshot, shift photo, or manager note)
                    </span>
                  </button>
                )}
              </div>

              <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
                <button
                  type="button"
                  onClick={() => setCorrModalOpen(false)}
                  className="hris-btn-secondary px-4 py-2 text-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={corrSubmitting || corrProofLoading || !corrProof || !corrReason.trim()}
                  className="hris-btn-primary px-5 py-2 text-sm"
                >
                  {corrSubmitting ? 'Sending...' : 'Submit Edit Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Pre-filled Overtime Request Modal (from My DTR / Time Out) */}
      {otModalOpen && otTargetLog && session && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="kiosk-ot-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
        >
          <div className="hris-panel w-full max-w-md p-6 shadow-2xl">
            <div className="flex items-start justify-between border-b border-[var(--border)] pb-3">
              <div>
                <h3 id="kiosk-ot-title" className="text-base font-bold text-[var(--ink)]">
                  Request Overtime Approval
                </h3>
                <p className="text-xs text-[var(--ink-muted)]">
                  {session.employee.full_name} ·{' '}
                  <span className="font-mono">{otTargetLog.work_date}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOtModalOpen(false)}
                aria-label="Close overtime request modal"
                className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-2.5 text-center font-mono text-xs">
              <div>
                <span className="block font-sans text-[var(--ink-muted)]">Time In</span>
                <strong className="text-[var(--ink)]">{formatTimePht(otTargetLog.time_in)}</strong>
              </div>
              <div>
                <span className="block font-sans text-[var(--ink-muted)]">Time Out</span>
                <strong className="text-[var(--ink)]">{formatTimePht(otTargetLog.time_out)}</strong>
              </div>
              <div>
                <span className="block font-sans text-[var(--ink-muted)]">Logged OT</span>
                <strong className="text-[var(--warn)]">+{otTargetLog.overtime_hours}h</strong>
              </div>
            </div>

            {otError && (
              <NotificationBanner
                variant="error"
                message={otError}
                onDismiss={() => setOtError('')}
                className="mt-3"
              />
            )}

            <form onSubmit={handleSubmitOt} className="mt-4 space-y-3.5">
              <div>
                <label
                  htmlFor="kiosk-ot-hours"
                  className="block text-xs font-semibold text-[var(--ink-secondary)]"
                >
                  Overtime Hours to Claim{' '}
                  <span className="font-normal text-[var(--ink-muted)]">
                    (min 0.25h · max {Math.round(otTargetLog.overtime_hours * 100) / 100}h)
                  </span>
                </label>
                <input
                  id="kiosk-ot-hours"
                  type="number"
                  min="0.25"
                  max={Math.round(otTargetLog.overtime_hours * 100) / 100}
                  step="0.01"
                  required
                  value={otClaimHours}
                  onChange={(e) => setOtClaimHours(e.target.value)}
                  className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
                />
              </div>

              <div>
                <label
                  htmlFor="kiosk-ot-reason"
                  className="block text-xs font-semibold text-[var(--ink-secondary)]"
                >
                  Reason (required)
                </label>
                <input
                  id="kiosk-ot-reason"
                  required
                  autoFocus
                  value={otReason}
                  onChange={(e) => setOtReason(e.target.value)}
                  placeholder="e.g. Extended closing rush / inventory count"
                  className="hris-input mt-1 w-full px-3 py-2 text-sm"
                />
              </div>

              <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
                <button
                  type="button"
                  onClick={() => setOtModalOpen(false)}
                  className="hris-btn-secondary px-4 py-2 text-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={otSubmitting}
                  className="hris-btn-primary px-5 py-2 text-sm"
                >
                  {otSubmitting ? 'Sending...' : 'Submit OT Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Live Camera Punch Proof Modal */}
      {session && (
        <PunchCameraModal
          open={Boolean(cameraAction)}
          action={cameraAction}
          employeeName={session.employee.full_name}
          branchName={selectedBranch?.name ?? session.employee.branch_name ?? ''}
          serverTimeOffsetMs={serverTimeOffsetMs}
          submitting={punching}
          submitError={cameraSubmitError}
          onClose={() => {
            setCameraAction(null);
            setCameraSubmitError('');
          }}
          onConfirm={(proofDataUrl) => {
            if (cameraAction) {
              return handlePunch(cameraAction, proofDataUrl);
            }
          }}
          onOpenTimeCorrection={() => {
            switchSessionTab('dtr');
            openCorrectionModal(session.today_log);
          }}
        />
      )}

      {/* Proof Photo Lightbox */}
      {previewProofUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Proof photo preview"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeProofLightbox();
          }}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        >
          <div className="relative max-h-[90vh] max-w-3xl overflow-hidden rounded-2xl border border-white/15 bg-[var(--surface)] shadow-2xl">
            <button
              type="button"
              onClick={closeProofLightbox}
              aria-label="Close proof preview"
              className="absolute right-3 top-3 z-10 rounded-full bg-black/65 p-2 text-white transition hover:bg-black/85"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
            <img
              src={previewProofUrl}
              alt="Attendance proof photo"
              className="max-h-[85vh] w-auto max-w-full object-contain"
            />
          </div>
        </div>
      )}
    </div>
  );
}
