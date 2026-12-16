import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Camera,
  Check,
  Download,
  MapPin,
  Search,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, getAdminToken } from '../../lib/api';
import { formatDurationMinutes, formatTimePht, toPhtDateString } from '../../lib/format';
import { downloadStyledExcel } from '../../lib/excelExport';
import { NotificationBanner } from '../NotificationBanner';
import type {
  AttendanceLog,
  Branch,
  Employee,
  LeaveRequest,
  OvertimeRequest,
  TimeCorrectionRequest,
} from '../../../server/types';

const CORRECTION_FIELD_LABELS: Record<TimeCorrectionRequest['field'], string> = {
  clear_time_out: 'Clear Accidental Time Out',
  time_in: 'Fix Time In',
  break_out: 'Fix Break Out',
  break_in: 'Fix Break In',
  time_out: 'Fix Time Out',
};

interface PendingRequestItem {
  uid: string;
  id: number;
  employeeId: number;
  kind: 'correction' | 'leave' | 'overtime';
  typeLabel: string;
  dateLabel: string;
  detail: string;
  reason: string;
  proofImage?: string;
  createdAt: string;
}

function formatDateWithWeekday(isoDate: string): { date: string; weekday: string } {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const weekday = dt.toLocaleDateString('en-PH', { weekday: 'short', timeZone: 'UTC' });
  return { date: isoDate, weekday };
}

type StatusFilter = 'all' | 'alerts' | 'Present' | 'Late' | 'open' | 'edited';

interface AttendancePolicy {
  auto_deduct_break: boolean;
  require_approved_ot: boolean;
  allowed_break_minutes: number;
}

interface ApprovedOtRow {
  employee_id: number;
  work_date: string;
  hours: number;
}

interface EmployeeDtrSummary {
  employee: Employee;
  logs: AttendanceLog[];
  daysWorked: number;
  regularHours: number;
  overtimeHours: number;
  nightDiffHours: number;
  lateMinutes: number;
  openCount: number;
  pendingRequests: PendingRequestItem[];
  pendingCorrectionCount: number;
  pendingLeaveCount: number;
  pendingOtCount: number;
  alertCount: number;
}

interface DtrTabProps {
  focusTarget?: { employeeId: number; workDate: string } | null;
  onFocusConsumed?: () => void;
}

export function DtrTab({ focusTarget, onFocusConsumed }: DtrTabProps = {}) {
  const [logs, setLogs] = useState<AttendanceLog[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchFilter, setBranchFilter] = useState<number | 'all'>('all');
  const [approvedOt, setApprovedOt] = useState<ApprovedOtRow[]>([]);
  const [pendingRequests, setPendingRequests] = useState<PendingRequestItem[]>([]);
  const [decidingUid, setDecidingUid] = useState<string | null>(null);
  const [alertNotice, setAlertNotice] = useState<{
    variant: 'success' | 'error';
    message: string;
  } | null>(null);
  const [proofPreview, setProofPreview] = useState<PendingRequestItem | null>(null);
  const [shiftPhotoLog, setShiftPhotoLog] = useState<AttendanceLog | null>(null);
  const [shiftPhotoUrls, setShiftPhotoUrls] = useState<Record<string, string>>({});
  const [shiftPhotosLoading, setShiftPhotosLoading] = useState(false);
  const [undertimeLog, setUndertimeLog] = useState<AttendanceLog | null>(null);
  const [utStatus, setUtStatus] = useState<'unreviewed' | 'approved' | 'unapproved'>('unreviewed');
  const [utLeaveType, setUtLeaveType] = useState<'VL' | 'SL' | 'SIL' | ''>('');
  const [utNote, setUtNote] = useState('');
  const [utSaving, setUtSaving] = useState(false);
  const [utError, setUtError] = useState('');

  const openUndertimeReview = (log: AttendanceLog) => {
    setUndertimeLog(log);
    setUtStatus(log.early_out_status ?? 'unreviewed');
    setUtLeaveType((log.undertime_leave_type as 'VL' | 'SL' | 'SIL' | null) ?? '');
    setUtNote(log.hr_discipline_note ?? '');
    setUtError('');
  };

  const saveUndertimeReview = async () => {
    if (!undertimeLog) return;
    setUtSaving(true);
    setUtError('');
    try {
      const data = await apiFetch<{
        log: AttendanceLog;
        credits?: { vl_credits: number; sl_credits: number; sil_credits: number };
      }>(`/api/admin/attendance/${undertimeLog.id}/undertime`, {
        method: 'PUT',
        auth: true,
        body: JSON.stringify({
          early_out_status: utStatus,
          charge_leave_type: utLeaveType || null,
          hr_discipline_note: utNote,
        }),
      });
      setLogs((prev) =>
        prev.map((l) => (l.id === undertimeLog.id ? { ...l, ...data.log } : l))
      );
      if (data.credits) {
        setEmployees((prev) =>
          prev.map((e) => (e.id === undertimeLog.employee_id ? { ...e, ...data.credits } : e))
        );
      }
      setAlertNotice({
        variant: 'success',
        message: utLeaveType
          ? `Early-out updated and ${Math.round((undertimeLog.undertime_minutes / 60) * 100) / 100}h undertime charged to ${utLeaveType}.`
          : 'Early-out review saved.',
      });
      setUndertimeLog(null);
    } catch (err) {
      setUtError((err as Error).message);
    } finally {
      setUtSaving(false);
    }
  };

  useEffect(() => {
    if (!shiftPhotoLog) {
      setShiftPhotoUrls((prev) => {
        Object.values(prev).forEach((u) => URL.revokeObjectURL(u));
        return {};
      });
      return;
    }

    let cancelled = false;
    const createdUrls: string[] = [];
    const token = getAdminToken();
    const entries: Array<[string, string | null | undefined]> = [
      ['time_in', shiftPhotoLog.time_in_photo],
      ['break_out', shiftPhotoLog.break_out_photo],
      ['break_in', shiftPhotoLog.break_in_photo],
      ['time_out', shiftPhotoLog.time_out_photo],
    ];

    setShiftPhotosLoading(true);
    Promise.all(
      entries.map(async ([slot, key]) => {
        if (!key) return [slot, ''] as const;
        try {
          const res = await fetch(`/api/admin/punch-photo?key=${encodeURIComponent(key)}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
          });
          if (!res.ok) return [slot, ''] as const;
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          createdUrls.push(url);
          return [slot, url] as const;
        } catch {
          return [slot, ''] as const;
        }
      })
    ).then((pairs) => {
      if (cancelled) {
        createdUrls.forEach((u) => URL.revokeObjectURL(u));
        return;
      }
      const next: Record<string, string> = {};
      for (const [slot, url] of pairs) {
        if (url) next[slot] = url;
      }
      setShiftPhotoUrls(next);
      setShiftPhotosLoading(false);
    });

    return () => {
      cancelled = true;
      createdUrls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [shiftPhotoLog]);
  const [policy, setPolicy] = useState<AttendancePolicy>({
    auto_deduct_break: true,
    require_approved_ot: true,
    allowed_break_minutes: 60,
  });
  const [start, setStart] = useState(() => toPhtDateString(new Date(Date.now() - 14 * 86400000)));
  const [end, setEnd] = useState(() => toPhtDateString());
  const [search, setSearch] = useState('');
  const [positionFilter, setPositionFilter] = useState('all');
  const [selectedEmpId, setSelectedEmpId] = useState<number | null>(
    () => focusTarget?.employeeId ?? null
  );
  const [highlightedDate, setHighlightedDate] = useState<string | null>(
    () => focusTarget?.workDate ?? null
  );
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [loading, setLoading] = useState(true);
  const highlightedRowRef = useRef<HTMLTableRowElement | null>(null);

  const applyPreset = (preset: 'today' | '7d' | 'cutoff' | 'month') => {
    const todayStr = toPhtDateString();
    const [y, m, d] = todayStr.split('-').map(Number);
    if (preset === 'today') {
      setStart(todayStr);
      setEnd(todayStr);
    } else if (preset === '7d') {
      setStart(toPhtDateString(new Date(Date.now() - 6 * 86400000)));
      setEnd(todayStr);
    } else if (preset === 'cutoff') {
      const mm = String(m).padStart(2, '0');
      if (d <= 15) {
        setStart(`${y}-${mm}-01`);
        setEnd(`${y}-${mm}-15`);
      } else {
        const lastDay = new Date(y, m, 0).getDate();
        setStart(`${y}-${mm}-16`);
        setEnd(`${y}-${mm}-${String(lastDay).padStart(2, '0')}`);
      }
    } else {
      const mm = String(m).padStart(2, '0');
      const lastDay = new Date(y, m, 0).getDate();
      setStart(`${y}-${mm}-01`);
      setEnd(`${y}-${mm}-${String(lastDay).padStart(2, '0')}`);
    }
  };

  const load = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (start) params.set('start', start);
      if (end) params.set('end', end);

      const [logsRes, empRes, reqRes, branchRes] = await Promise.all([
        apiFetch<{
          logs: AttendanceLog[];
          approved_ot?: ApprovedOtRow[];
          policy?: AttendancePolicy;
        }>(`/api/admin/attendance?${params.toString()}`, {
          auth: true,
        }),
        apiFetch<{ employees: Employee[] }>('/api/admin/employees', { auth: true }),
        apiFetch<{
          leaves: LeaveRequest[];
          overtimes: OvertimeRequest[];
          corrections: TimeCorrectionRequest[];
        }>('/api/admin/requests', { auth: true }),
        apiFetch<{ branches: Branch[] }>('/api/admin/branches', { auth: true }),
      ]);
      setLogs(logsRes.logs);
      setApprovedOt(logsRes.approved_ot ?? []);
      if (logsRes.policy) setPolicy(logsRes.policy);
      setEmployees(empRes.employees);
      setBranches(branchRes.branches);

      const pendingItems: PendingRequestItem[] = [
        ...(reqRes.corrections ?? [])
          .filter((c) => c.status === 'pending')
          .map((c) => ({
            uid: `corr-${c.id}`,
            id: c.id,
            employeeId: c.employee_id,
            kind: 'correction' as const,
            typeLabel: 'DTR Correction',
            dateLabel: c.work_date,
            detail: c.requested_time
              ? `${CORRECTION_FIELD_LABELS[c.field]} → ${c.requested_time} PHT`
              : CORRECTION_FIELD_LABELS[c.field],
            reason: c.reason,
            proofImage: c.proof_image || '',
            createdAt: c.created_at,
          })),
        ...(reqRes.leaves ?? [])
          .filter((l) => l.status === 'pending')
          .map((l) => ({
            uid: `leave-${l.id}`,
            id: l.id,
            employeeId: l.employee_id,
            kind: 'leave' as const,
            typeLabel: `Leave · ${l.leave_type}`,
            dateLabel:
              l.start_date === l.end_date ? l.start_date : `${l.start_date} → ${l.end_date}`,
            detail: `${l.days} ${l.days === 1 ? 'day' : 'days'}`,
            reason: l.reason,
            createdAt: l.created_at,
          })),
        ...(reqRes.overtimes ?? [])
          .filter((o) => o.status === 'pending')
          .map((o) => ({
            uid: `ot-${o.id}`,
            id: o.id,
            employeeId: o.employee_id,
            kind: 'overtime' as const,
            typeLabel: 'Overtime',
            dateLabel: o.work_date,
            detail: `+${o.hours}h OT`,
            reason: o.reason,
            createdAt: o.created_at,
          })),
      ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      setPendingRequests(pendingItems);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [start, end]);

  // Apply deep-link focus from Overview -> Needs Attention
  useEffect(() => {
    if (!focusTarget) return;
    if (focusTarget.workDate < start) setStart(focusTarget.workDate);
    if (focusTarget.workDate > end) setEnd(focusTarget.workDate);
    setSearch('');
    setPositionFilter('all');
    setStatusFilter('all');
    setSelectedEmpId(focusTarget.employeeId);
    setHighlightedDate(focusTarget.workDate);
    onFocusConsumed?.();
  }, [focusTarget]);

  // Smoothly scroll the focused date row into view once data renders
  useEffect(() => {
    if (!loading && highlightedDate && highlightedRowRef.current) {
      highlightedRowRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [loading, highlightedDate, selectedEmpId]);

  const activeEmployees = useMemo(
    () =>
      employees
        .filter((e) => e.is_active)
        .sort((a, b) => a.full_name.localeCompare(b.full_name)),
    [employees]
  );

  const positions = useMemo(() => {
    const set = new Set<string>();
    for (const emp of activeEmployees) {
      if (emp.position) set.add(emp.position);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [activeEmployees]);

  const approvedOtMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of approvedOt) {
      map.set(`${row.employee_id}:${row.work_date}`, row.hours);
    }
    return map;
  }, [approvedOt]);

  const getLogFlags = (l: AttendanceLog) => {
    const autoBreak = !l.break_out && l.break_minutes > 0;
    const undertime = l.undertime_minutes > 0;
    const openPunch = l.status === 'Clocked In' || l.status === 'On Break';
    const approvedHours = approvedOtMap.get(`${l.employee_id}:${l.work_date}`) ?? 0;
    const unapprovedOt = policy.require_approved_ot && l.overtime_hours > approvedHours;
    const hasAlert = autoBreak || undertime || openPunch || unapprovedOt;
    return { autoBreak, undertime, openPunch, unapprovedOt, hasAlert };
  };

  // Group logs by employee_id and compute per-employee summaries
  const employeeSummaries = useMemo<EmployeeDtrSummary[]>(() => {
    const byEmp = new Map<number, AttendanceLog[]>();
    for (const log of logs) {
      const arr = byEmp.get(log.employee_id) ?? [];
      arr.push(log);
      byEmp.set(log.employee_id, arr);
    }

    const pendingByEmp = new Map<number, PendingRequestItem[]>();
    for (const req of pendingRequests) {
      const arr = pendingByEmp.get(req.employeeId) ?? [];
      arr.push(req);
      pendingByEmp.set(req.employeeId, arr);
    }

    return activeEmployees.map((emp) => {
      const empLogs = byEmp.get(emp.id) ?? [];
      const empPending = pendingByEmp.get(emp.id) ?? [];
      let regularHours = 0;
      let overtimeHours = 0;
      let nightDiffHours = 0;
      let lateMinutes = 0;
      let openCount = 0;

      for (const l of empLogs) {
        regularHours += l.regular_hours;
        overtimeHours += l.overtime_hours;
        nightDiffHours += l.night_diff_hours;
        lateMinutes += l.late_minutes;
        const flags = getLogFlags(l);
        if (flags.openPunch) openCount += 1;
      }

      let pendingCorrectionCount = 0;
      let pendingLeaveCount = 0;
      let pendingOtCount = 0;
      for (const r of empPending) {
        if (r.kind === 'correction') pendingCorrectionCount += 1;
        else if (r.kind === 'leave') pendingLeaveCount += 1;
        else pendingOtCount += 1;
      }

      return {
        employee: emp,
        logs: empLogs,
        daysWorked: empLogs.length,
        regularHours,
        overtimeHours,
        nightDiffHours,
        lateMinutes,
        openCount,
        pendingRequests: empPending,
        pendingCorrectionCount,
        pendingLeaveCount,
        pendingOtCount,
        alertCount: empPending.length,
      };
    });
  }, [activeEmployees, logs, pendingRequests, approvedOtMap, policy.require_approved_ot]);

  const filteredSummaries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return employeeSummaries.filter(({ employee }) => {
      if (branchFilter !== 'all' && employee.branch_id !== branchFilter) return false;
      if (positionFilter !== 'all' && employee.position !== positionFilter) return false;
      if (!q) return true;
      return (
        employee.full_name.toLowerCase().includes(q) ||
        employee.employee_code.toLowerCase().includes(q) ||
        employee.position.toLowerCase().includes(q)
      );
    });
  }, [employeeSummaries, branchFilter, search, positionFilter]);

  // Keep selected employee valid when filters or data change
  useEffect(() => {
    if (loading) return;
    if (filteredSummaries.length === 0) {
      setSelectedEmpId(null);
      return;
    }
    if (!filteredSummaries.some((s) => s.employee.id === selectedEmpId)) {
      setSelectedEmpId(filteredSummaries[0].employee.id);
    }
  }, [loading, filteredSummaries, selectedEmpId]);

  const selectedSummary = useMemo(
    () => filteredSummaries.find((s) => s.employee.id === selectedEmpId) ?? null,
    [filteredSummaries, selectedEmpId]
  );

  // Reset status filter & highlight when switching employees
  const handleSelectEmployee = (id: number) => {
    setSelectedEmpId(id);
    setStatusFilter('all');
    setHighlightedDate(null);
  };

  const handleDecidePendingRequest = async (
    item: PendingRequestItem,
    status: 'approved' | 'rejected'
  ) => {
    setDecidingUid(item.uid);
    setAlertNotice(null);
    const endpoint =
      item.kind === 'correction'
        ? `/api/admin/corrections/${item.id}`
        : item.kind === 'leave'
          ? `/api/admin/leaves/${item.id}`
          : `/api/admin/overtimes/${item.id}`;
    try {
      await apiFetch(endpoint, {
        method: 'PATCH',
        auth: true,
        body: JSON.stringify({ status }),
      });
      await load();
      setAlertNotice({
        variant: 'success',
        message: `${item.typeLabel} (${item.dateLabel}) marked as ${status}.`,
      });
    } catch (err) {
      setAlertNotice({
        variant: 'error',
        message: (err as Error).message,
      });
    } finally {
      setDecidingUid(null);
    }
  };

  const selectedFilteredLogs = useMemo(() => {
    if (!selectedSummary) return [];
    return selectedSummary.logs.filter((l) => {
      if (statusFilter === 'all' || statusFilter === 'alerts') return true;
      if (statusFilter === 'open') return l.status === 'Clocked In' || l.status === 'On Break';
      if (statusFilter === 'edited') return Boolean(l.notes);
      return l.status === statusFilter;
    });
  }, [selectedSummary, statusFilter]);

  const statusCounts = useMemo(() => {
    if (!selectedSummary) {
      return { all: 0, alerts: 0, Present: 0, Late: 0, open: 0, edited: 0 };
    }
    let present = 0;
    let late = 0;
    let open = 0;
    let edited = 0;
    for (const l of selectedSummary.logs) {
      if (l.status === 'Present') present += 1;
      if (l.status === 'Late') late += 1;
      if (l.status === 'Clocked In' || l.status === 'On Break') open += 1;
      if (l.notes) edited += 1;
    }
    return {
      all: selectedSummary.logs.length,
      alerts: selectedSummary.alertCount,
      Present: present,
      Late: late,
      open,
      edited,
    };
  }, [selectedSummary]);

  const loggedEmployeeCount = useMemo(
    () => employeeSummaries.filter((s) => s.daysWorked > 0).length,
    [employeeSummaries]
  );

  const exportLogsToExcel = async (filename: string, subtitle: string, rows: AttendanceLog[]) => {
    const cleanTime = (iso: string | null) => {
      if (!iso) return '';
      const formatted = formatTimePht(iso);
      return formatted === '—' ? '' : formatted;
    };

    await downloadStyledExcel({
      filename,
      sheetName: 'DTR Logs',
      title: 'Daily Time Record (DTR)',
      subtitle,
      columns: [
        { header: 'Date', format: 'text', minWidth: 16, bold: true },
        { header: 'Code', format: 'text', minWidth: 11 },
        { header: 'Employee', format: 'text', minWidth: 20, bold: true },
        { header: 'Position', format: 'text', minWidth: 16 },
        { header: 'Time In', format: 'text', align: 'center', minWidth: 12 },
        { header: 'Break Out', format: 'text', align: 'center', minWidth: 12 },
        { header: 'Break In', format: 'text', align: 'center', minWidth: 12 },
        { header: 'Time Out', format: 'text', align: 'center', minWidth: 12 },
        { header: 'Break (m)', format: 'integer', minWidth: 11, sum: true },
        { header: 'Reg (h)', format: 'decimal', minWidth: 10, sum: true },
        { header: 'OT (h)', format: 'decimal', minWidth: 10, sum: true },
        { header: 'Night Diff (h)', format: 'decimal', minWidth: 14, sum: true },
        { header: 'Late (m)', format: 'integer', minWidth: 10, sum: true },
        { header: 'Status', format: 'text', align: 'center', minWidth: 12 },
        { header: 'Audit Note', format: 'text', minWidth: 22, maxWidth: 46 },
      ],
      rows: rows.map((l) => {
        const { date, weekday } = formatDateWithWeekday(l.work_date);
        return [
          `${date} (${weekday})`,
          l.employee_code ?? '',
          l.employee_name ?? '',
          l.position ?? '',
          cleanTime(l.time_in),
          cleanTime(l.break_out),
          cleanTime(l.break_in),
          cleanTime(l.time_out),
          l.break_minutes,
          l.regular_hours,
          l.overtime_hours,
          l.night_diff_hours,
          l.late_minutes,
          l.status,
          l.notes ?? '',
        ];
      }),
      totalsLabel: `TOTALS (${rows.length} ${rows.length === 1 ? 'log' : 'logs'})`,
      cellStyle: (_rIdx, cIdx, val) => {
        if (cIdx !== 13) return null;
        if (val === 'Present') return { fillHex: 'FFECFDF5', fontHex: 'FF065F46', bold: true };
        if (val === 'Late') return { fillHex: 'FFFFFBEB', fontHex: 'FFB45309', bold: true };
        if (val === 'Clocked In' || val === 'On Break') {
          return { fillHex: 'FFEFF6FF', fontHex: 'FF1D4ED8', bold: true };
        }
        return null;
      },
    });
  };

  const handleExportAll = () => {
    const activeBranch =
      branchFilter === 'all' ? null : branches.find((b) => b.id === branchFilter) ?? null;
    const scopedLogs =
      branchFilter === 'all' ? logs : logs.filter((l) => l.branch_id === branchFilter);
    const branchSlug = activeBranch
      ? activeBranch.name.replace(/\s+/g, '_')
      : 'ALL';
    void exportLogsToExcel(
      `DTR_${branchSlug}_${start}_to_${end}.xlsx`,
      `${activeBranch ? activeBranch.name : 'All Employees'} · ${start} to ${end}`,
      scopedLogs
    );
  };

  const handleExportEmployee = () => {
    if (!selectedSummary) return;
    const slug = selectedSummary.employee.employee_code || selectedSummary.employee.full_name.replace(/\s+/g, '_');
    void exportLogsToExcel(
      `DTR_${slug}_${start}_to_${end}.xlsx`,
      `${selectedSummary.employee.full_name} (${selectedSummary.employee.employee_code}) · ${start} to ${end}`,
      selectedSummary.logs
    );
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="hris-page-header flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-[var(--ink)]">
            Daily Time Record (DTR)
          </h2>
          <p className="text-sm text-[var(--ink-muted)]">
            Review attendance logs by employee and approve employee-submitted DTR requests
          </p>
        </div>

        <button
          type="button"
          onClick={handleExportAll}
          disabled={logs.length === 0}
          className="hris-btn-secondary inline-flex items-center gap-2 px-4 py-2 text-sm disabled:opacity-50"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          Export All Excel
        </button>
      </div>

      {/* Branch Tabs */}
      {branches.length > 0 && (
        <div
          role="tablist"
          aria-label="Filter DTR by branch"
          className="inline-flex flex-wrap gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={branchFilter === 'all'}
            onClick={() => setBranchFilter('all')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              branchFilter === 'all'
                ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
            }`}
          >
            <span>All Branches</span>
            <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
              {employeeSummaries.length}
            </span>
          </button>
          {branches.map((br) => {
            const count = employeeSummaries.filter((s) => s.employee.branch_id === br.id).length;
            const active = branchFilter === br.id;
            return (
              <button
                key={br.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setBranchFilter(br.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                <span>{br.name}</span>
                {br.business_name && (
                  <span className="hidden text-[10px] font-normal text-[var(--ink-muted)] md:inline">
                    · {br.business_name}
                  </span>
                )}
                <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Global Date Range & Quick Presets */}
      <div className="hris-panel flex flex-wrap items-end justify-between gap-3 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="dtr-start" className="block text-xs font-semibold text-[var(--ink-secondary)]">
              From
            </label>
            <input
              id="dtr-start"
              type="date"
              value={start}
              onChange={(e) => setStart(e.target.value)}
              className="hris-input mt-1 px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label htmlFor="dtr-end" className="block text-xs font-semibold text-[var(--ink-secondary)]">
              To
            </label>
            <input
              id="dtr-end"
              type="date"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
              className="hris-input mt-1 px-3 py-1.5 text-sm"
            />
          </div>

          <div className="grid w-full grid-cols-2 gap-1.5 pb-0.5 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
            {[
              { id: 'today' as const, label: 'Today' },
              { id: '7d' as const, label: 'Last 7 Days' },
              { id: 'cutoff' as const, label: 'This Cutoff' },
              { id: 'month' as const, label: 'This Month' },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p.id)}
                className="hris-btn-secondary px-2.5 py-1.5 text-xs"
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs text-[var(--ink-muted)] tabular-nums">
          <Users className="h-3.5 w-3.5" aria-hidden="true" />
          <span>
            <strong className="font-semibold text-[var(--ink)]">{loggedEmployeeCount}</strong> of{' '}
            {activeEmployees.length} active staff logged ·{' '}
            <strong className="font-semibold text-[var(--ink)]">{logs.length}</strong> records
          </span>
        </div>
      </div>

      {/* Master-Detail Split Layout */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[264px_minmax(0,1fr)]">
        {/* LEFT: Employee Directory */}
        <aside className="hris-panel flex flex-col overflow-hidden lg:max-h-[74vh]">
          <div className="space-y-2.5 border-b border-[var(--border)] bg-[var(--surface-subtle)] p-3">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]"
                aria-hidden="true"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search employee or code..."
                aria-label="Search employee directory"
                className="hris-input w-full py-1.5 pl-8 pr-3 text-xs"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <select
                value={positionFilter}
                onChange={(e) => setPositionFilter(e.target.value)}
                aria-label="Filter by position"
                className="hris-input w-full px-2.5 py-1.5 text-xs"
              >
                <option value="all">All Positions ({activeEmployees.length})</option>
                {positions.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div
            role="listbox"
            aria-label="Employees"
            className="divide-y divide-[var(--border)] overflow-y-auto max-h-[320px] lg:max-h-none"
          >
            {loading ? (
              <p className="px-4 py-8 text-center text-xs text-[var(--ink-muted)]">
                Loading employees...
              </p>
            ) : filteredSummaries.length === 0 ? (
              <p className="px-4 py-8 text-center text-xs text-[var(--ink-muted)]">
                No employees match your filter.
              </p>
            ) : (
              filteredSummaries.map((item) => {
                const {
                  employee,
                  daysWorked,
                  regularHours,
                  overtimeHours,
                  lateMinutes,
                  openCount,
                  alertCount,
                } = item;
                const isSelected = employee.id === selectedEmpId;
                const hasLogs = daysWorked > 0;

                return (
                  <button
                    key={employee.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => handleSelectEmployee(employee.id)}
                    className={`w-full border-l-2 px-3 py-2.5 text-left transition ${
                      isSelected
                        ? 'border-l-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-l-transparent hover:bg-[var(--surface-hover)]'
                    } ${!hasLogs && !isSelected ? 'opacity-65' : ''}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-[var(--ink)]">
                          {employee.full_name}
                        </p>
                        <p className="truncate text-xs text-[var(--ink-muted)]">
                          {employee.position} · {employee.employee_code}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded-md px-1.5 py-0.5 text-xs font-semibold tabular-nums ${
                          hasLogs
                            ? isSelected
                              ? 'bg-[var(--surface)] text-[var(--accent)]'
                              : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
                            : 'bg-[var(--surface-subtle)] text-[var(--ink-muted)]'
                        }`}
                      >
                        {daysWorked}d
                      </span>
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs tabular-nums">
                      {hasLogs ? (
                        <>
                          <span className="text-[var(--ink-secondary)]">
                            {regularHours.toFixed(1)}h
                            {overtimeHours > 0 && (
                              <span className="ml-1 font-semibold text-[var(--ok)]">
                                +{overtimeHours.toFixed(1)}h OT
                              </span>
                            )}
                          </span>
                          {lateMinutes > 0 && (
                            <span className="font-semibold text-[var(--warn)]">
                              {formatDurationMinutes(lateMinutes)} late
                            </span>
                          )}
                          {openCount > 0 && (
                            <span className="font-semibold text-[var(--info)]">
                              {openCount} open
                            </span>
                          )}
                          {alertCount > 0 && (
                            <span className="inline-flex items-center gap-0.5 font-semibold text-[var(--danger)]">
                              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                              {alertCount}
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="text-[var(--ink-muted)]">No punches in range</span>
                      )}
                      {!hasLogs && alertCount > 0 && (
                        <span className="inline-flex items-center gap-0.5 font-semibold text-[var(--danger)]">
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          {alertCount}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* RIGHT: Selected Employee DTR Ledger */}
        <section className="hris-panel min-w-0 overflow-hidden">
          {!selectedSummary ? (
            <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
              <Calendar className="h-8 w-8 text-[var(--ink-muted)]" aria-hidden="true" />
              <p className="mt-3 text-sm font-semibold text-[var(--ink)]">No employee selected</p>
              <p className="mt-1 text-xs text-[var(--ink-muted)]">
                Choose an employee from the directory to view their daily time record.
              </p>
            </div>
          ) : (
            <>
              {/* Employee Header */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-bold tracking-tight text-[var(--ink)]">
                      {selectedSummary.employee.full_name}
                    </h3>
                    <span className="rounded-md bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-xs font-medium text-[var(--ink-secondary)]">
                      {selectedSummary.employee.employee_code}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                    {selectedSummary.employee.position} ·{' '}
                    {selectedSummary.employee.pay_basis === 'daily' ? 'Daily Rate' : 'Monthly Rate'}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleExportEmployee}
                  disabled={selectedSummary.logs.length === 0}
                  className="hris-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Export Employee Excel
                </button>
              </div>

              {/* 4-Metric Summary Strip */}
              <div className="grid grid-cols-2 divide-y divide-[var(--border)] border-b border-[var(--border)] bg-[var(--surface-subtle)] sm:grid-cols-4 sm:divide-x sm:divide-y-0">
                <div className="px-4 py-3">
                  <p className="text-xs text-[var(--ink-muted)]">Days Logged</p>
                  <p className="mt-0.5 text-lg font-bold tabular-nums text-[var(--ink)]">
                    {selectedSummary.daysWorked}
                  </p>
                </div>
                <div className="px-4 py-3">
                  <p className="text-xs text-[var(--ink-muted)]">Regular Hours</p>
                  <p className="mt-0.5 text-lg font-bold tabular-nums text-[var(--ink)]">
                    {selectedSummary.regularHours.toFixed(1)}h
                  </p>
                </div>
                <div className="px-4 py-3">
                  <p className="text-xs text-[var(--ink-muted)]">OT / Night Diff</p>
                  <p className="mt-0.5 text-lg font-bold tabular-nums">
                    <span className={selectedSummary.overtimeHours > 0 ? 'text-[var(--ok)]' : 'text-[var(--ink)]'}>
                      {selectedSummary.overtimeHours.toFixed(1)}h
                    </span>
                    <span className="mx-1.5 text-xs font-normal text-[var(--ink-muted)]">/</span>
                    <span className={selectedSummary.nightDiffHours > 0 ? 'text-[var(--info)]' : 'text-[var(--ink-muted)]'}>
                      {selectedSummary.nightDiffHours.toFixed(1)}h
                    </span>
                  </p>
                </div>
                <div className="px-4 py-3">
                  <p className="text-xs text-[var(--ink-muted)]">Total Late</p>
                  <p
                    className={`mt-0.5 text-lg font-bold tabular-nums ${
                      selectedSummary.lateMinutes > 0 ? 'text-[var(--danger)]' : 'text-[var(--ink)]'
                    }`}
                  >
                    {formatDurationMinutes(selectedSummary.lateMinutes)}
                  </p>
                </div>
              </div>

              {/* Pending Requests Alert Banner */}
              {selectedSummary.alertCount > 0 && (
                <div className="border-b border-[var(--border)] px-5 py-3">
                  <NotificationBanner
                    variant="warning"
                    title={`Pending Requests (${selectedSummary.alertCount})`}
                    message={[
                      selectedSummary.pendingCorrectionCount > 0
                        ? `${selectedSummary.pendingCorrectionCount} DTR correction`
                        : '',
                      selectedSummary.pendingLeaveCount > 0
                        ? `${selectedSummary.pendingLeaveCount} leave`
                        : '',
                      selectedSummary.pendingOtCount > 0
                        ? `${selectedSummary.pendingOtCount} overtime`
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    action={{
                      label: statusFilter === 'alerts' ? 'Show DTR logs' : 'View alerts →',
                      onClick: () =>
                        setStatusFilter(statusFilter === 'alerts' ? 'all' : 'alerts'),
                    }}
                  />
                </div>
              )}

              {alertNotice && (
                <div className="border-b border-[var(--border)] px-5 py-2.5">
                  <NotificationBanner
                    variant={alertNotice.variant}
                    message={alertNotice.message}
                    onDismiss={() => setAlertNotice(null)}
                  />
                </div>
              )}

              {/* Status Filter Chips */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-5 py-2.5">
                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      { id: 'all', label: 'All', count: statusCounts.all },
                      { id: 'alerts', label: 'Alerts', count: statusCounts.alerts },
                      { id: 'Present', label: 'Present', count: statusCounts.Present },
                      { id: 'Late', label: 'Late', count: statusCounts.Late },
                      { id: 'open', label: 'Open Punch', count: statusCounts.open },
                      { id: 'edited', label: 'Audited', count: statusCounts.edited },
                    ] as Array<{ id: StatusFilter; label: string; count: number }>
                  ).map((chip) => {
                    const active = statusFilter === chip.id;
                    return (
                      <button
                        key={chip.id}
                        type="button"
                        onClick={() => setStatusFilter(chip.id)}
                        className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                          active
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
                        }`}
                      >
                        <span>{chip.label}</span>
                        <span className="tabular-nums opacity-75">{chip.count}</span>
                      </button>
                    );
                  })}
                </div>

                <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                  {start} → {end}
                </span>
              </div>

              {/* Employee Daily DTR Table OR Pending Requests (Alerts) View */}
              {statusFilter === 'alerts' ? (
                <div className="max-h-[56vh] overflow-auto">
                  {selectedSummary.pendingRequests.length === 0 ? (
                    <div className="px-4 py-12 text-center">
                      <p className="text-sm font-semibold text-[var(--ink)]">
                        No pending requests
                      </p>
                      <p className="mt-1 text-xs text-[var(--ink-muted)]">
                        {selectedSummary.employee.full_name} has no pending DTR corrections,
                        leave, or overtime requests.
                      </p>
                      <button
                        type="button"
                        onClick={() => setStatusFilter('all')}
                        className="mt-3 text-xs font-semibold text-[var(--accent)] hover:underline"
                      >
                        Show all DTR logs
                      </button>
                    </div>
                  ) : (
                    <table className="w-full text-left text-sm">
                      <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--surface-subtle)] text-xs font-semibold text-[var(--ink-muted)]">
                        <tr>
                          <th className="py-2.5 pl-4 pr-2.5 whitespace-nowrap">Type</th>
                          <th className="px-2.5 py-2.5 whitespace-nowrap">Date &amp; Details</th>
                          <th className="px-2.5 py-2.5">Reason &amp; Proof</th>
                          <th className="py-2.5 pl-2.5 pr-4 text-right whitespace-nowrap">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]">
                        {selectedSummary.pendingRequests.map((req) => {
                          const isBusy = decidingUid === req.uid;
                          const badgeCls =
                            req.kind === 'correction'
                              ? 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]'
                              : req.kind === 'leave'
                                ? 'border-[var(--info-border)] bg-[var(--info-soft)] text-[var(--info)]'
                                : 'border-[var(--accent)]/25 bg-[var(--accent-soft)] text-[var(--accent)]';
                          return (
                            <tr key={req.uid} className="hover:bg-[var(--surface-hover)]">
                              <td className="py-3 pl-4 pr-2.5 whitespace-nowrap align-top">
                                <span
                                  className={`inline-flex rounded-md border px-2 py-0.5 text-xs font-semibold ${badgeCls}`}
                                >
                                  {req.typeLabel}
                                </span>
                              </td>
                              <td className="px-2.5 py-3 whitespace-nowrap align-top">
                                <p className="font-mono text-xs font-semibold text-[var(--ink)]">
                                  {req.dateLabel}
                                </p>
                                <p className="text-xs text-[var(--ink-secondary)]">{req.detail}</p>
                              </td>
                              <td className="px-2.5 py-3 text-xs text-[var(--ink-secondary)] align-top">
                                <p>{req.reason || '—'}</p>
                                {req.proofImage ? (
                                  <button
                                    type="button"
                                    onClick={() => setProofPreview(req)}
                                    className="mt-1.5 inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-1 pr-2.5 text-[11px] font-semibold text-[var(--ink)] transition hover:border-[var(--accent)]/50 hover:bg-[var(--surface-hover)]"
                                  >
                                    <img
                                      src={req.proofImage}
                                      alt="Attached proof"
                                      className="h-7 w-7 rounded object-cover"
                                    />
                                    <span>View proof</span>
                                  </button>
                                ) : req.kind === 'correction' ? (
                                  <span className="mt-1 inline-block text-[11px] text-[var(--ink-muted)]">
                                    No proof attached
                                  </span>
                                ) : null}
                              </td>
                              <td className="py-3 pl-2.5 pr-4 text-right whitespace-nowrap align-top">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleDecidePendingRequest(req, 'approved')}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--ok-border)] bg-[var(--ok-soft)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ok)] hover:brightness-95 disabled:opacity-50"
                                  >
                                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleDecidePendingRequest(req, 'rejected')}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-xs font-semibold text-[var(--danger)] hover:brightness-95 disabled:opacity-50"
                                  >
                                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                                    Reject
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              ) : (
              <div className="max-h-[56vh] overflow-auto">
                <table className="w-full text-left text-sm">
                  <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--surface-subtle)] text-xs font-semibold text-[var(--ink-muted)]">
                    <tr>
                      <th className="py-2.5 pl-4 pr-2.5 whitespace-nowrap">Date</th>
                      <th className="px-2.5 py-2.5 whitespace-nowrap">Time In</th>
                      <th className="px-2.5 py-2.5 whitespace-nowrap">Time Out</th>
                      <th className="px-2.5 py-2.5 text-right whitespace-nowrap">Break</th>
                      <th className="px-2.5 py-2.5 text-right whitespace-nowrap">Reg / OT</th>
                      <th className="px-2.5 py-2.5 text-right whitespace-nowrap">ND</th>
                      <th className="px-2.5 py-2.5 text-right whitespace-nowrap">Late</th>
                      <th className="py-2.5 pl-2.5 pr-4 whitespace-nowrap">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {loading ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-10 text-center text-xs text-[var(--ink-muted)]">
                          Loading DTR logs...
                        </td>
                      </tr>
                    ) : selectedSummary.logs.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-12 text-center">
                          <p className="text-sm font-semibold text-[var(--ink)]">
                            No attendance records in this date range
                          </p>
                          <p className="mt-1 text-xs text-[var(--ink-muted)]">
                            {selectedSummary.employee.full_name} has no kiosk punches between {start} and {end}.
                          </p>
                        </td>
                      </tr>
                    ) : selectedFilteredLogs.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-10 text-center">
                          <p className="text-xs text-[var(--ink-muted)]">
                            No logs match the selected status filter.
                          </p>
                          <button
                            type="button"
                            onClick={() => setStatusFilter('all')}
                            className="mt-2 text-xs font-semibold text-[var(--accent)] hover:underline"
                          >
                            Show all {selectedSummary.logs.length} logs
                          </button>
                        </td>
                      </tr>
                    ) : (
                      selectedFilteredLogs.map((log) => {
                        const { date, weekday } = formatDateWithWeekday(log.work_date);
                        const flags = getLogFlags(log);
                        const breakRange = log.break_out
                          ? `${formatTimePht(log.break_out)} – ${formatTimePht(log.break_in)}`
                          : flags.autoBreak
                            ? `Auto-deducted ${log.break_minutes}m unpaid meal break (no break punched)`
                            : undefined;
                        const isHighlighted = highlightedDate === log.work_date;
                        return (
                          <tr
                            key={log.id}
                            ref={isHighlighted ? highlightedRowRef : undefined}
                            onClick={() => {
                              if (isHighlighted) setHighlightedDate(null);
                            }}
                            className={`transition ${
                              isHighlighted
                                ? 'bg-[var(--accent-soft)] ring-1 ring-inset ring-[var(--accent)]'
                                : 'hover:bg-[var(--surface-hover)]'
                            }`}
                          >
                            <td className="py-2.5 pl-4 pr-2.5 whitespace-nowrap">
                              <div className="flex items-center gap-1.5 font-mono text-xs">
                                <span className="font-semibold text-[var(--ink)]">{date}</span>
                                <span className="text-[var(--ink-muted)]">{weekday}</span>
                              </div>
                              {(flags.undertime ||
                                flags.unapprovedOt ||
                                log.notes ||
                                (log.punch_branch_name &&
                                  log.punch_branch_name !== log.branch_name)) && (
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs">
                                  {log.punch_branch_name &&
                                    log.punch_branch_name !== log.branch_name && (
                                      <span
                                        className="inline-flex items-center gap-0.5 font-medium text-[var(--info)]"
                                        title={`Home branch: ${log.branch_name ?? 'Unassigned'}`}
                                      >
                                        <MapPin className="h-3 w-3" aria-hidden="true" />
                                        {log.punch_branch_name}
                                      </span>
                                    )}
                                  {flags.undertime && (
                                    <button
                                      type="button"
                                      onClick={() => openUndertimeReview(log)}
                                      className="inline-flex items-center gap-1 rounded bg-[var(--danger-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--danger)] transition hover:underline"
                                      title="Review early-out status or charge undertime to VL/SL/SIL credits"
                                    >
                                      UT {formatDurationMinutes(log.undertime_minutes)}
                                      {log.undertime_leave_type
                                        ? ` · ${log.undertime_leave_type}`
                                        : log.early_out_status === 'approved'
                                          ? ' · Approved'
                                          : log.early_out_status === 'unapproved'
                                            ? ' · Unapproved'
                                            : ' · Review'}
                                    </button>
                                  )}
                                  {flags.unapprovedOt && (
                                    <span
                                      className="font-medium text-[var(--warn)]"
                                      title="Employee must file an Overtime Request on the kiosk, then HR approves it in Approvals"
                                    >
                                      OT unapproved (awaiting request)
                                    </span>
                                  )}
                                  {log.notes && (
                                    <span
                                      className="max-w-[160px] truncate text-[var(--accent)]"
                                      title={log.notes}
                                    >
                                      Note: {log.notes}
                                    </span>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="px-2.5 py-2.5 font-mono text-xs text-[var(--ink-secondary)] whitespace-nowrap">
                              <span className="inline-flex items-center gap-1">
                                {formatTimePht(log.time_in)}
                                {log.time_in_photo && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setShiftPhotoLog(log);
                                    }}
                                    className="rounded p-0.5 text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                                    title="View shift proof photos"
                                  >
                                    <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                )}
                              </span>
                            </td>
                            <td className="px-2.5 py-2.5 font-mono text-xs text-[var(--ink-secondary)] whitespace-nowrap">
                              <span className="inline-flex items-center gap-1">
                                {formatTimePht(log.time_out)}
                                {log.time_out_photo && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setShiftPhotoLog(log);
                                    }}
                                    className="rounded p-0.5 text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                                    title="View shift proof photos"
                                  >
                                    <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                )}
                              </span>
                            </td>
                            <td
                              className={`px-2.5 py-2.5 text-right font-mono text-xs whitespace-nowrap ${
                                flags.autoBreak
                                  ? 'font-semibold text-[var(--warn)]'
                                  : 'text-[var(--ink-muted)]'
                              }`}
                              title={breakRange}
                            >
                              <span className="inline-flex items-center justify-end gap-1">
                                {log.break_out
                                  ? formatDurationMinutes(log.break_minutes)
                                  : flags.autoBreak
                                    ? `Auto ${formatDurationMinutes(log.break_minutes)}`
                                    : '—'}
                                {(log.break_out_photo || log.break_in_photo) && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setShiftPhotoLog(log);
                                    }}
                                    className="rounded p-0.5 text-[var(--warn)] hover:bg-[var(--warn-soft)]"
                                    title="View break proof photos"
                                  >
                                    <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                )}
                              </span>
                            </td>
                            <td className="px-2.5 py-2.5 text-right font-mono text-xs font-semibold text-[var(--ink)] whitespace-nowrap">
                              {log.regular_hours}h
                              {log.overtime_hours > 0 && (
                                <span
                                  className={`ml-1 ${
                                    flags.unapprovedOt ? 'text-[var(--warn)]' : 'text-[var(--ok)]'
                                  }`}
                                  title={
                                    flags.unapprovedOt
                                      ? 'Overtime not yet approved by HR — excluded from payroll until approved'
                                      : 'Approved overtime'
                                  }
                                >
                                  +{log.overtime_hours}h
                                </span>
                              )}
                            </td>
                            <td className="px-2.5 py-2.5 text-right font-mono text-xs text-[var(--info)] whitespace-nowrap">
                              {log.night_diff_hours > 0 ? `${log.night_diff_hours}h` : '—'}
                            </td>
                            <td className="px-2.5 py-2.5 text-right font-mono text-xs text-[var(--danger)] whitespace-nowrap">
                              {log.late_minutes > 0 ? formatDurationMinutes(log.late_minutes) : '—'}
                            </td>
                            <td className="py-2.5 pl-2.5 pr-4 whitespace-nowrap">
                              <span
                                className={`inline-flex rounded-md border px-2 py-0.5 text-xs font-semibold ${
                                  log.status === 'Present'
                                    ? 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ok)]'
                                    : log.status === 'Late'
                                      ? 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]'
                                      : log.status === 'Clocked In'
                                        ? 'border-[var(--info-border)] bg-[var(--info-soft)] text-[var(--info)]'
                                        : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
                                }`}
                              >
                                {log.status}
                              </span>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
              )}
            </>
          )}
        </section>
      </div>

      {/* Shift Punch Photos Lightbox (all 4 punches side-by-side) */}
      {shiftPhotoLog && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="dtr-shift-photos-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShiftPhotoLog(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        >
          <div className="hris-panel flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
              <div className="min-w-0">
                <h3 id="dtr-shift-photos-title" className="text-sm font-bold text-[var(--ink)]">
                  Shift Proof Photos — {selectedSummary?.employee.full_name ?? shiftPhotoLog.employee_name ?? 'Employee'}
                </h3>
                <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[var(--ink-muted)]">
                  <span className="font-mono font-semibold text-[var(--ink-secondary)]">
                    {shiftPhotoLog.work_date}
                  </span>
                  {(shiftPhotoLog.punch_branch_name || shiftPhotoLog.branch_name) && (
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" />
                      {shiftPhotoLog.punch_branch_name ?? shiftPhotoLog.branch_name}
                    </span>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShiftPhotoLog(null)}
                aria-label="Close shift photos"
                className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="flex-1 overflow-auto p-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {(
                  [
                    { key: 'time_in', label: 'Time In', ts: shiftPhotoLog.time_in },
                    { key: 'break_out', label: 'Break Out', ts: shiftPhotoLog.break_out },
                    { key: 'break_in', label: 'Break In', ts: shiftPhotoLog.break_in },
                    { key: 'time_out', label: 'Time Out', ts: shiftPhotoLog.time_out },
                  ] as const
                ).map((slot) => {
                  const url = shiftPhotoUrls[slot.key];
                  return (
                    <div
                      key={slot.key}
                      className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]"
                    >
                      <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-2 text-xs">
                        <span className="font-semibold text-[var(--ink)]">{slot.label}</span>
                        <span className="font-mono text-[var(--ink-muted)]">
                          {formatTimePht(slot.ts)}
                        </span>
                      </div>
                      <div className="flex aspect-[4/3] items-center justify-center bg-black/85">
                        {shiftPhotosLoading ? (
                          <span className="text-xs text-white/60">Loading...</span>
                        ) : url ? (
                          <img
                            src={url}
                            alt={`${slot.label} proof`}
                            className="h-full w-full object-contain"
                          />
                        ) : (
                          <span className="text-xs text-white/50">No photo recorded</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {proofPreview && proofPreview.proofImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="dtr-alert-proof-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setProofPreview(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        >
          <div className="hris-panel flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
              <div className="min-w-0">
                <h3 id="dtr-alert-proof-title" className="text-sm font-bold text-[var(--ink)]">
                  Proof Photo — {selectedSummary?.employee.full_name ?? 'Employee'}
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  <span className="font-mono font-semibold text-[var(--ink-secondary)]">
                    {proofPreview.dateLabel}
                  </span>{' '}
                  · {proofPreview.detail}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProofPreview(null)}
                aria-label="Close proof photo"
                className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="flex flex-1 items-center justify-center overflow-auto bg-black/90 p-3">
              <img
                src={proofPreview.proofImage}
                alt="DTR correction proof"
                className="max-h-[70vh] w-auto max-w-full rounded-lg object-contain"
              />
            </div>
            {proofPreview.reason && (
              <div className="border-t border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3 text-xs text-[var(--ink-secondary)]">
                <span className="font-semibold text-[var(--ink)]">Reason:</span>{' '}
                {proofPreview.reason}
              </div>
            )}
          </div>
        </div>
      )}

      {undertimeLog && (() => {
        const emp = employees.find((e) => e.id === undertimeLog.employee_id);
        const utHours = Math.round((undertimeLog.undertime_minutes / 60) * 100) / 100;
        const creditDays = Math.round((utHours / 8) * 1000) / 1000;
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="dtr-undertime-review-title"
            onClick={(e) => {
              if (e.target === e.currentTarget && !utSaving) setUndertimeLog(null);
            }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          >
            <div className="hris-panel w-full max-w-lg overflow-hidden shadow-2xl">
              <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
                <div>
                  <h3 id="dtr-undertime-review-title" className="text-sm font-bold text-[var(--ink)]">
                    Review Early-Out &amp; Undertime
                  </h3>
                  <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                    {emp?.full_name ?? undertimeLog.employee_name} ·{' '}
                    <span className="font-mono">{undertimeLog.work_date}</span> ·{' '}
                    <span className="font-semibold text-[var(--ink)]">
                      {undertimeLog.regular_hours}h worked
                    </span>{' '}
                    / <span className="font-semibold text-[var(--danger)]">{utHours}h undertime</span>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => !utSaving && setUndertimeLog(null)}
                  className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              <div className="space-y-4 px-5 py-4">
                <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs text-[var(--ink-secondary)]">
                  <strong>DOLE Art. 84 &amp; 88:</strong> Actual time rendered ({undertimeLog.regular_hours}h) is always paid pro-rata and cannot be forfeited or offset with OT on another day. Disciplinary review is separate from payroll.
                </div>

                {utError && (
                  <NotificationBanner variant="error" message={utError} onDismiss={() => setUtError('')} />
                )}

                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                    Early-Out Classification
                  </label>
                  <div className="mt-1.5 grid grid-cols-3 gap-2">
                    {(
                      [
                        { id: 'unreviewed', label: 'Unreviewed' },
                        { id: 'approved', label: 'Approved Early-Out' },
                        { id: 'unapproved', label: 'Unapproved (HR)' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setUtStatus(opt.id)}
                        className={`rounded-lg border px-2.5 py-2 text-xs font-semibold transition ${
                          utStatus === opt.id
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink)]'
                            : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                    Charge {utHours}h Undertime ({creditDays}d) to Paid Leave Credits
                  </label>
                  <select
                    value={utLeaveType}
                    onChange={(e) => setUtLeaveType(e.target.value as 'VL' | 'SL' | 'SIL' | '')}
                    className="hris-input mt-1.5 w-full px-3 py-2 text-sm"
                  >
                    <option value="">No — Deduct {utHours}h undertime in payroll</option>
                    <option value="VL">
                      Charge to VL (available: {emp?.vl_credits ?? 0}d)
                    </option>
                    <option value="SL">
                      Charge to SL (available: {emp?.sl_credits ?? 0}d)
                    </option>
                    <option value="SIL">
                      Charge to SIL (available: {emp?.sil_credits ?? 0}d)
                    </option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                    HR / Disciplinary Note (optional — e.g. NTE, Written Warning, Supervisor Approval)
                  </label>
                  <textarea
                    rows={2}
                    value={utNote}
                    onChange={(e) => setUtNote(e.target.value)}
                    placeholder="Optional note for HR due process record..."
                    className="hris-input mt-1.5 w-full px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3">
                <button
                  type="button"
                  disabled={utSaving}
                  onClick={() => setUndertimeLog(null)}
                  className="hris-btn-secondary px-3.5 py-1.5 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={utSaving}
                  onClick={saveUndertimeReview}
                  className="hris-btn-primary px-4 py-1.5 text-xs"
                >
                  {utSaving ? 'Saving...' : 'Save Review'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
