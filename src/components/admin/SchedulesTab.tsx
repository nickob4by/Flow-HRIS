import { Fragment, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Building2,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Edit2,
  Image as ImageIcon,
  Plus,
  Printer,
  Settings2,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { toPhtDateString } from '../../lib/format';
import { downloadStyledExcel } from '../../lib/excelExport';
import { ConfirmDialog } from '../ConfirmDialog';
import type { Branch, ShiftPreset, ShiftSchedule } from '../../../server/types';

interface ScheduleEmployee {
  id: number;
  employee_code: string;
  full_name: string;
  branch_id?: number | null;
  branch_name?: string;
  department: string;
  position: string;
  shift_start: string;
  shift_end: string;
}

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function getMondayOf(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay(); // 0=Sun..6=Sat
  const diff = dow === 0 ? -6 : 1 - dow;
  dt.setUTCDate(dt.getUTCDate() + diff);
  return dt.toISOString().slice(0, 10);
}

function addDays(isoDate: string, delta: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

function formatShortDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function formatTime12(hhmm: string): string {
  if (!hhmm) return '';
  const [hh, mm] = hhmm.split(':').map(Number);
  const suffix = hh >= 12 ? 'PM' : 'AM';
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return mm === 0 ? `${h12}${suffix}` : `${h12}:${String(mm).padStart(2, '0')}${suffix}`;
}

function cellStyles(color: string, isRest: number): string {
  if (isRest || color === 'muted') {
    return 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]';
  }
  if (color === 'ok') {
    return 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ok)]';
  }
  if (color === 'warn') {
    return 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]';
  }
  if (color === 'accent') {
    return 'border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent)]';
  }
  return 'border-[var(--info-border)] bg-[var(--info-soft)] text-[var(--info)]';
}

function canvasColors(color: string, isRest: number): { bg: string; border: string; text: string } {
  if (isRest || color === 'muted') {
    return { bg: '#f2f2f4', border: '#dcdce0', text: '#57575f' };
  }
  if (color === 'ok') {
    return { bg: '#e6f4ed', border: '#b6dfc9', text: '#156644' };
  }
  if (color === 'warn') {
    return { bg: '#fcf3e3', border: '#ebd19e', text: '#8c520a' };
  }
  if (color === 'accent') {
    return { bg: '#faeae5', border: '#e5b2a2', text: '#a63a1e' };
  }
  return { bg: '#e9f2fc', border: '#bdd6f2', text: '#1a5696' };
}

export function SchedulesTab() {
  const today = toPhtDateString();
  const [weekStart, setWeekStart] = useState(() => getMondayOf(today));
  const [companyName, setCompanyName] = useState('FLOW Lounge & Bar');
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchFilter, setBranchFilter] = useState<number | 'all'>('all');
  const [employees, setEmployees] = useState<ScheduleEmployee[]>([]);
  const [presets, setPresets] = useState<ShiftPreset[]>([]);
  const [schedules, setSchedules] = useState<ShiftSchedule[]>([]);
  const [positionFilter, setPositionFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  // Cell editor modal
  const [activeCell, setActiveCell] = useState<{
    emp: ScheduleEmployee;
    date: string;
    existing: ShiftSchedule | null;
  } | null>(null);

  // Shift Settings modal (edit Opening/Mid/Closing times & add custom shift templates)
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [mobileDayIdx, setMobileDayIdx] = useState(() => {
    const dow = new Date(`${toPhtDateString()}T00:00:00Z`).getUTCDay();
    return dow === 0 ? 6 : dow - 1;
  });
  const [editingPresetId, setEditingPresetId] = useState<number | null>(null);
  const [editPresetName, setEditPresetName] = useState('');
  const [editPresetStart, setEditPresetStart] = useState('09:00');
  const [editPresetEnd, setEditPresetEnd] = useState('18:00');
  const [editPresetRest, setEditPresetRest] = useState(false);
  const [editPresetColor, setEditPresetColor] = useState('info');
  const [newPresetName, setNewPresetName] = useState('');
  const [newPresetStart, setNewPresetStart] = useState('10:00');
  const [newPresetEnd, setNewPresetEnd] = useState('19:00');
  const [newPresetRest, setNewPresetRest] = useState(false);
  const [newPresetColor, setNewPresetColor] = useState('info');

  const weekDates = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)),
    [weekStart]
  );
  const weekEnd = weekDates[6];

  const load = async () => {
    setLoading(true);
    try {
      const data = await apiFetch<{
        company_name: string;
        branches?: Branch[];
        employees: ScheduleEmployee[];
        presets: ShiftPreset[];
        schedules: ShiftSchedule[];
      }>(`/api/admin/schedules?start=${weekStart}&end=${weekEnd}`, { auth: true });
      setCompanyName(data.company_name);
      setBranches(data.branches ?? []);
      setEmployees(data.employees);
      setPresets(data.presets);
      setSchedules(data.schedules);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [weekStart]);

  const scheduleMap = useMemo(() => {
    const map = new Map<string, ShiftSchedule>();
    for (const s of schedules) {
      map.set(`${s.employee_id}::${s.work_date}`, s);
    }
    return map;
  }, [schedules]);

  const activeBranch = useMemo(
    () => (branchFilter === 'all' ? null : branches.find((b) => b.id === branchFilter) ?? null),
    [branches, branchFilter]
  );

  const branchScopedEmployees = useMemo(
    () =>
      branchFilter === 'all'
        ? employees
        : employees.filter((e) => e.branch_id === branchFilter),
    [employees, branchFilter]
  );

  const positions = useMemo(
    () => Array.from(new Set(branchScopedEmployees.map((e) => e.position).filter(Boolean))).sort(),
    [branchScopedEmployees]
  );

  const visibleEmployees = useMemo(
    () =>
      positionFilter
        ? branchScopedEmployees.filter((e) => e.position === positionFilter)
        : branchScopedEmployees,
    [branchScopedEmployees, positionFilter]
  );

  const groupedByBranch = useMemo(() => {
    const groups = new Map<string, { id: number | null; name: string; employees: ScheduleEmployee[] }>();
    for (const emp of visibleEmployees) {
      const key = emp.branch_id ? String(emp.branch_id) : 'unassigned';
      const name = emp.branch_name || 'Unassigned Branch';
      const existing = groups.get(key);
      if (existing) {
        existing.employees.push(emp);
      } else {
        groups.set(key, { id: emp.branch_id ?? null, name, employees: [emp] });
      }
    }
    return Array.from(groups.values());
  }, [visibleEmployees]);

  const showBranchGroupHeaders = branchFilter === 'all' && branches.length > 0;

  const dailyCounts = useMemo(() => {
    return weekDates.map((date) => {
      let onDuty = 0;
      let off = 0;
      for (const emp of visibleEmployees) {
        const s = scheduleMap.get(`${emp.id}::${date}`);
        if (!s) continue;
        if (s.is_rest_day) off += 1;
        else onDuty += 1;
      }
      return { date, onDuty, off };
    });
  }, [weekDates, visibleEmployees, scheduleMap]);

  const openCellEditor = (emp: ScheduleEmployee, date: string) => {
    const existing = scheduleMap.get(`${emp.id}::${date}`) ?? null;
    setActiveCell({ emp, date, existing });
  };

  const assignPreset = async (preset: ShiftPreset) => {
    if (!activeCell) return;
    await apiFetch('/api/admin/schedules', {
      method: 'PUT',
      auth: true,
      body: JSON.stringify({
        employee_id: activeCell.emp.id,
        work_date: activeCell.date,
        label: preset.name,
        shift_start: preset.shift_start,
        shift_end: preset.shift_end,
        is_rest_day: preset.is_rest_day,
        color: preset.color,
      }),
    });
    setActiveCell(null);
    load();
  };

  const clearCell = async () => {
    if (!activeCell) return;
    await apiFetch('/api/admin/schedules', {
      method: 'PUT',
      auth: true,
      body: JSON.stringify({
        employee_id: activeCell.emp.id,
        work_date: activeCell.date,
        clear: true,
      }),
    });
    setActiveCell(null);
    load();
  };

  const handleCopyPrevWeek = async () => {
    const prevStart = addDays(weekStart, -7);
    const res = await apiFetch<{ copied: number }>('/api/admin/schedules/copy-week', {
      method: 'POST',
      auth: true,
      body: JSON.stringify({
        source_start: prevStart,
        target_start: weekStart,
        branch_id: branchFilter === 'all' ? undefined : branchFilter,
      }),
    });
    const scopeLabel = activeBranch ? ` for ${activeBranch.name}` : '';
    setNotice(
      res.copied > 0
        ? `Copied ${res.copied} shift assignments${scopeLabel} from previous week.`
        : `No shifts found in previous week${scopeLabel} to copy.`
    );
    load();
  };

  const handleClearWeek = () => {
    setConfirmClearOpen(true);
  };

  const confirmClearWeek = async () => {
    setConfirmClearOpen(false);
    const res = await apiFetch<{ cleared: number }>('/api/admin/schedules/clear-week', {
      method: 'POST',
      auth: true,
      body: JSON.stringify({
        start: weekStart,
        end: weekEnd,
        branch_id: branchFilter === 'all' ? undefined : branchFilter,
      }),
    });
    const scopeLabel = activeBranch ? ` for ${activeBranch.name}` : '';
    setNotice(
      res.cleared > 0
        ? `Cleared ${res.cleared} shift assignments${scopeLabel} for this week.`
        : `This week${scopeLabel} is already empty.`
    );
    load();
  };

  const handleAddPreset = async (e: FormEvent) => {
    e.preventDefault();
    if (!newPresetName.trim()) return;
    await apiFetch('/api/admin/shift-presets', {
      method: 'POST',
      auth: true,
      body: JSON.stringify({
        name: newPresetName.trim(),
        shift_start: newPresetRest ? '' : newPresetStart,
        shift_end: newPresetRest ? '' : newPresetEnd,
        is_rest_day: newPresetRest ? 1 : 0,
        color: newPresetRest ? 'muted' : newPresetColor,
      }),
    });
    setNewPresetName('');
    setNewPresetRest(false);
    load();
  };

  const startEditPreset = (p: ShiftPreset) => {
    setEditingPresetId(p.id);
    setEditPresetName(p.name);
    setEditPresetStart(p.shift_start || '09:00');
    setEditPresetEnd(p.shift_end || '18:00');
    setEditPresetRest(Boolean(p.is_rest_day));
    setEditPresetColor(p.color || 'info');
  };

  const handleSaveEditPreset = async (e: FormEvent) => {
    e.preventDefault();
    if (editingPresetId === null || !editPresetName.trim()) return;
    const res = await apiFetch<{ preset: ShiftPreset; synced_upcoming: number }>(
      `/api/admin/shift-presets/${editingPresetId}`,
      {
        method: 'PUT',
        auth: true,
        body: JSON.stringify({
          name: editPresetName.trim(),
          shift_start: editPresetRest ? '' : editPresetStart,
          shift_end: editPresetRest ? '' : editPresetEnd,
          is_rest_day: editPresetRest ? 1 : 0,
          color: editPresetRest ? 'muted' : editPresetColor,
        }),
      }
    );
    setEditingPresetId(null);
    setNotice(
      res.synced_upcoming > 0
        ? `Updated "${res.preset.name}" and synced ${res.synced_upcoming} upcoming shift${res.synced_upcoming === 1 ? '' : 's'}.`
        : `Updated "${res.preset.name}" shift template.`
    );
    load();
  };

  const handleDeletePreset = async (id: number) => {
    await apiFetch(`/api/admin/shift-presets/${id}`, { method: 'DELETE', auth: true });
    if (editingPresetId === id) setEditingPresetId(null);
    load();
  };

  const handleExportExcel = async () => {
    const branchSuffix = activeBranch ? ` · Branch: ${activeBranch.name}` : ' · All Branches';
    const posSuffix = positionFilter ? ` · Position: ${positionFilter}` : '';
    const rows = visibleEmployees.map((emp) => [
      emp.full_name,
      emp.branch_name || 'Unassigned',
      emp.position,
      ...weekDates.map((date) => {
        const s = scheduleMap.get(`${emp.id}::${date}`);
        if (!s) return '';
        if (s.is_rest_day) return 'Rest Day / OFF';
        return `${s.label} (${formatTime12(s.shift_start)}–${formatTime12(s.shift_end)})`;
      }),
    ]);

    const footerRow: Array<string | number> = [
      'Daily Headcount',
      '',
      '',
      ...dailyCounts.map((dc) => (dc.off > 0 ? `${dc.onDuty} In · ${dc.off} OFF` : `${dc.onDuty} In`)),
    ];

    const branchSlug = activeBranch
      ? `_${activeBranch.name.replace(/[^a-zA-Z0-9]+/g, '_')}`
      : '';

    await downloadStyledExcel({
      filename: `Shift_Schedule${branchSlug}_${weekStart}_to_${weekEnd}.xlsx`,
      sheetName: 'Weekly Schedule',
      companyName: activeBranch?.business_name || companyName,
      title: 'Weekly Shift Schedule',
      subtitle: `${formatShortDate(weekStart)} – ${formatShortDate(weekEnd)}, ${weekStart.slice(0, 4)}${branchSuffix}${posSuffix}`,
      columns: [
        { header: 'Employee', format: 'text', minWidth: 20, bold: true },
        { header: 'Branch', format: 'text', minWidth: 14 },
        { header: 'Position', format: 'text', minWidth: 16 },
        ...weekDates.map((d, i) => ({
          header: `${DAY_NAMES[i]} (${formatShortDate(d)})`,
          format: 'text' as const,
          align: 'center' as const,
          minWidth: 18,
        })),
      ],
      rows,
      customFooterRow: footerRow,
      cellStyle: (_rIdx, cIdx, val) => {
        if (cIdx < 4) return null;
        const text = String(val ?? '');
        if (!text) return null;
        if (text.toLowerCase().includes('rest day')) {
          return { fillHex: 'FFF1F5F9', fontHex: 'FF64748B', bold: false };
        }
        return { fillHex: 'FFECFDF5', fontHex: 'FF065F46', bold: true };
      },
    });
  };

  /** Generate a crisp 2x Retina PNG graphic ready to share in Messenger / Viber / WhatsApp */
  const handleExportPng = () => {
    const scale = 2;
    const empColW = 220;
    const dayColW = 148;
    const padX = 32;
    const padY = 28;
    const headerH = 82;
    const colHeadH = 48;
    const rowH = 62;
    const footerH = 44;

    const width = padX * 2 + empColW + dayColW * 7;
    const height =
      padY * 2 + headerH + colHeadH + Math.max(1, visibleEmployees.length) * rowH + footerH;

    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(scale, scale);

    const drawRoundRect = (
      x: number,
      y: number,
      w: number,
      h: number,
      r: number,
      fill: string,
      stroke?: string
    ) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    };

    // Crisp alabaster canvas background
    ctx.fillStyle = '#f7f7f8';
    ctx.fillRect(0, 0, width, height);

    // Header
    ctx.fillStyle = '#a63a1e';
    ctx.beginPath();
    ctx.arc(padX + 6, padY + 18, 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#111113';
    ctx.font = '700 22px "DM Sans", system-ui, sans-serif';
    ctx.fillText(`${companyName} — Weekly Shift Schedule`, padX + 20, padY + 25);

    ctx.fillStyle = '#57575f';
    ctx.font = '500 13px "DM Sans", system-ui, sans-serif';
    const branchSuffix = activeBranch ? ` · Branch: ${activeBranch.name}` : ' · All Branches';
    const posSuffix = positionFilter ? ` · Position: ${positionFilter}` : ' · All Positions';
    ctx.fillText(
      `Week of ${formatShortDate(weekStart)} – ${formatShortDate(weekEnd)}, ${weekStart.slice(0, 4)}${branchSuffix}${posSuffix}`,
      padX + 20,
      padY + 48
    );

    const tableX = padX;
    const tableY = padY + headerH;
    const tableW = empColW + dayColW * 7;
    const tableH = colHeadH + Math.max(1, visibleEmployees.length) * rowH + footerH;

    drawRoundRect(tableX, tableY, tableW, tableH, 12, '#ffffff', '#dcdce0');

    // Column headers background
    drawRoundRect(tableX + 1, tableY + 1, tableW - 2, colHeadH - 1, 11, '#efeff1');
    ctx.fillStyle = '#57575f';
    ctx.font = '700 12px "DM Sans", system-ui, sans-serif';
    ctx.fillText('EMPLOYEE', tableX + 16, tableY + 29);

    weekDates.forEach((d, idx) => {
      const cx = tableX + empColW + idx * dayColW;
      ctx.strokeStyle = '#dcdce0';
      ctx.beginPath();
      ctx.moveTo(cx, tableY);
      ctx.lineTo(cx, tableY + tableH);
      ctx.stroke();

      ctx.fillStyle = '#111113';
      ctx.font = '700 13px "DM Sans", system-ui, sans-serif';
      ctx.fillText(DAY_NAMES[idx], cx + 14, tableY + 22);

      ctx.fillStyle = '#57575f';
      ctx.font = '500 11px "DM Sans", system-ui, sans-serif';
      ctx.fillText(formatShortDate(d), cx + 14, tableY + 38);
    });

    // Employee rows
    visibleEmployees.forEach((emp, rowIdx) => {
      const ry = tableY + colHeadH + rowIdx * rowH;
      ctx.strokeStyle = '#ececef';
      ctx.beginPath();
      ctx.moveTo(tableX, ry);
      ctx.lineTo(tableX + tableW, ry);
      ctx.stroke();

      ctx.fillStyle = '#111113';
      ctx.font = '700 13px "DM Sans", system-ui, sans-serif';
      ctx.fillText(emp.full_name, tableX + 16, ry + 26, empColW - 24);

      ctx.fillStyle = '#57575f';
      ctx.font = '500 11px "DM Sans", system-ui, sans-serif';
      ctx.fillText(emp.position, tableX + 16, ry + 44, empColW - 24);

      weekDates.forEach((date, colIdx) => {
        const cx = tableX + empColW + colIdx * dayColW;
        const s = scheduleMap.get(`${emp.id}::${date}`);
        if (!s) {
          ctx.fillStyle = '#9ca3af';
          ctx.font = '500 11px "DM Sans", system-ui, sans-serif';
          ctx.fillText('—', cx + 16, ry + 35);
          return;
        }
        const pal = canvasColors(s.color, s.is_rest_day);
        drawRoundRect(cx + 8, ry + 10, dayColW - 16, rowH - 20, 8, pal.bg, pal.border);

        ctx.fillStyle = pal.text;
        ctx.font = '700 12px "DM Sans", system-ui, sans-serif';
        ctx.fillText(
          s.is_rest_day ? 'REST DAY' : s.label,
          cx + 16,
          s.is_rest_day ? ry + 35 : ry + 27,
          dayColW - 32
        );

        if (!s.is_rest_day) {
          ctx.font = '500 11px "DM Sans", system-ui, sans-serif';
          ctx.fillText(
            `${formatTime12(s.shift_start)}–${formatTime12(s.shift_end)}`,
            cx + 16,
            ry + 43,
            dayColW - 32
          );
        }
      });
    });

    // Footer daily headcount row
    const fy = tableY + colHeadH + Math.max(1, visibleEmployees.length) * rowH;
    ctx.strokeStyle = '#dcdce0';
    ctx.beginPath();
    ctx.moveTo(tableX, fy);
    ctx.lineTo(tableX + tableW, fy);
    ctx.stroke();

    ctx.fillStyle = '#57575f';
    ctx.font = '700 11px "DM Sans", system-ui, sans-serif';
    ctx.fillText('DAILY HEADCOUNT', tableX + 16, fy + 26);

    dailyCounts.forEach((dc, idx) => {
      const cx = tableX + empColW + idx * dayColW;
      ctx.fillStyle = '#156644';
      ctx.font = '700 11px "DM Sans", system-ui, sans-serif';
      ctx.fillText(`${dc.onDuty} On Duty`, cx + 14, fy + 26);
      if (dc.off > 0) {
        ctx.fillStyle = '#57575f';
        ctx.font = '500 11px "DM Sans", system-ui, sans-serif';
        ctx.fillText(`· ${dc.off} OFF`, cx + 82, fy + 26);
      }
    });

    const link = document.createElement('a');
    link.download = `Shift_Schedule_${weekStart}_to_${weekEnd}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  };

  return (
    <div className="space-y-5">
      {/* Header + Export Actions */}
      <div className="hris-page-header flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="print-only text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
            {companyName}
          </p>
          <h2 className="text-xl font-bold tracking-tight text-[var(--ink)]">
            Weekly Shift Schedule
          </h2>
          <p className="no-print text-sm text-[var(--ink-muted)]">
            {formatShortDate(weekStart)} – {formatShortDate(weekEnd)}, {weekStart.slice(0, 4)} · Connected to Kiosk, DTR Late Computation &amp; DOLE Rest Day Pay (130%)
          </p>
          <p className="print-only text-xs text-[var(--ink-secondary)]">
            Week of {formatShortDate(weekStart)} – {formatShortDate(weekEnd)}, {weekStart.slice(0, 4)}
            {activeBranch ? ` · Branch: ${activeBranch.name}` : ' · All Branches'}
            {positionFilter ? ` · Position: ${positionFilter}` : ' · All Positions'}
            {' · '}
            {visibleEmployees.length} {visibleEmployees.length === 1 ? 'Employee' : 'Employees'}
          </p>
        </div>

        <div className="no-print flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportPng}
            className="hris-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
          >
            <ImageIcon className="h-4 w-4" aria-hidden="true" />
            Export PNG (Group Chat)
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="hris-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs"
          >
            <Printer className="h-3.5 w-3.5" aria-hidden="true" />
            Print / PDF
          </button>
          <button
            type="button"
            onClick={() => void handleExportExcel()}
            className="hris-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Export Excel
          </button>
        </div>
      </div>

      {/* Branch Filter Pills */}
      {branches.length > 0 && (
        <div className="no-print flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setBranchFilter('all');
              setPositionFilter('');
            }}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
              branchFilter === 'all'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
            }`}
          >
            <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
            All Branches
            <span className="font-mono text-[11px] opacity-75">({employees.length})</span>
          </button>
          {branches.map((b) => {
            const count = employees.filter((e) => e.branch_id === b.id).length;
            const active = branchFilter === b.id;
            return (
              <button
                key={b.id}
                type="button"
                onClick={() => {
                  setBranchFilter(b.id);
                  setPositionFilter('');
                }}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
                }`}
              >
                {b.name}
                <span className="font-mono text-[11px] opacity-75">({count})</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Manager Toolkit Bar */}
      <div className="no-print hris-panel flex flex-wrap items-center justify-between gap-3 p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setWeekStart(addDays(weekStart, -7))}
            aria-label="Previous week"
            className="hris-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            Prev
          </button>
          <button
            type="button"
            onClick={() => setWeekStart(getMondayOf(today))}
            className="hris-btn-secondary px-3 py-1.5 text-xs"
          >
            This Week
          </button>
          <button
            type="button"
            onClick={() => setWeekStart(addDays(weekStart, 7))}
            aria-label="Next week"
            className="hris-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs"
          >
            Next
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>

          <select
            value={positionFilter}
            onChange={(e) => setPositionFilter(e.target.value)}
            aria-label="Filter schedule by position"
            className="hris-input px-3 py-1.5 text-xs"
          >
            <option value="">All Positions</option>
            {positions.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopyPrevWeek}
            className="hris-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
          >
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            Copy Previous Week
          </button>
          <button
            type="button"
            onClick={handleClearWeek}
            className="inline-flex min-h-[44px] md:min-h-0 items-center gap-1.5 rounded-[0.625rem] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--danger)] transition hover:brightness-95"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Clear All
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingPresetId(null);
              setPresetsOpen(true);
            }}
            className="hris-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
          >
            <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
            Shift Settings
          </button>
        </div>
      </div>

      {notice && (
        <div className="no-print flex items-center justify-between rounded-lg border border-[var(--info-border)] bg-[var(--info-soft)] px-4 py-2.5 text-xs font-medium text-[var(--info)]">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} aria-label="Dismiss notice">
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Mobile Day-by-Day Schedule View (avoids 1,034px table overflow on phones) */}
      <div className="no-print space-y-3 md:hidden">
        <div className="grid grid-cols-7 gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-1">
          {weekDates.map((date, idx) => {
            const active = mobileDayIdx === idx;
            const isToday = date === today;
            return (
              <button
                key={date}
                type="button"
                onClick={() => setMobileDayIdx(idx)}
                className={`flex min-h-[44px] flex-col items-center justify-center rounded-lg px-1 py-1 text-[11px] font-semibold transition ${
                  active
                    ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs ring-1 ring-[var(--border)]'
                    : isToday
                      ? 'text-[var(--accent)]'
                      : 'text-[var(--ink-muted)]'
                }`}
              >
                <span>{DAY_NAMES[idx]}</span>
                <span className="font-mono text-[10px] opacity-80">{date.slice(8)}</span>
              </button>
            );
          })}
        </div>

        <div className="space-y-2.5">
          {loading ? (
            <div className="hris-panel px-4 py-8 text-center text-sm text-[var(--ink-muted)]">
              Loading schedule...
            </div>
          ) : visibleEmployees.length === 0 ? (
            <div className="hris-panel px-4 py-8 text-center text-sm text-[var(--ink-muted)]">
              No employees found for this branch/position filter.
            </div>
          ) : (
            (() => {
              const activeDate = weekDates[mobileDayIdx] ?? weekDates[0];
              return groupedByBranch.map((group) => (
                <div key={group.id ?? 'unassigned'} className="space-y-2">
                  {showBranchGroupHeaders && (
                    <p className="px-1 text-xs font-bold uppercase tracking-wider text-[var(--ink-secondary)]">
                      {group.name} ({group.employees.length})
                    </p>
                  )}
                  {group.employees.map((emp) => {
                    const sched = scheduleMap.get(`${emp.id}::${activeDate}`);
                    return (
                      <button
                        key={emp.id}
                        type="button"
                        onClick={() => openCellEditor(emp, activeDate)}
                        className="hris-panel flex min-h-[56px] w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-[var(--surface-hover)]"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-[var(--ink)]">
                            {emp.full_name}
                          </p>
                          <p className="truncate text-xs text-[var(--ink-muted)]">
                            {emp.position}
                          </p>
                        </div>
                        <div
                          className={`shrink-0 rounded-lg border px-2.5 py-1.5 text-right text-xs ${
                            sched
                              ? cellStyles(sched.color, sched.is_rest_day)
                              : 'border-dashed border-[var(--border)] text-[var(--ink-muted)]'
                          }`}
                        >
                          {sched ? (
                            <>
                              <p className="font-semibold">
                                {sched.is_rest_day ? 'Rest Day / OFF' : sched.label}
                              </p>
                              {!sched.is_rest_day && (
                                <p className="font-mono text-[11px] opacity-85">
                                  {formatTime12(sched.shift_start)}–{formatTime12(sched.shift_end)}
                                </p>
                              )}
                            </>
                          ) : (
                            <span>+ Assign</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ));
            })()
          )}
        </div>
      </div>

      {/* Mon–Sun Weekly Grid (md+ and print) */}
      <div className="hris-panel print-schedule-wrap hidden overflow-x-auto md:block print:block">
        <table className="print-schedule-table w-full border-collapse text-left text-xs">
          <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)]">
            <tr>
              <th className="sticky left-0 z-10 min-w-[180px] bg-[var(--surface-subtle)] px-4 py-3 font-semibold text-[var(--ink-muted)]">
                Employee ({visibleEmployees.length})
              </th>
              {weekDates.map((date, idx) => {
                const isToday = date === today;
                return (
                  <th
                    key={date}
                    className={`min-w-[122px] border-l border-[var(--border)] px-3 py-2.5 ${
                      isToday ? 'bg-[var(--accent-soft)]' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={`font-bold ${
                          isToday ? 'text-[var(--accent)]' : 'text-[var(--ink)]'
                        }`}
                      >
                        {DAY_NAMES[idx]}
                      </span>
                      {isToday && (
                        <span className="no-print rounded bg-[var(--accent)] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[var(--accent-ink)]">
                          Today
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 font-mono text-[11px] font-normal text-[var(--ink-muted)]">
                      {formatShortDate(date)}
                    </p>
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody className="divide-y divide-[var(--border)]">
            {loading ? (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center text-sm text-[var(--ink-muted)]">
                  Loading weekly schedule...
                </td>
              </tr>
            ) : visibleEmployees.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center text-sm text-[var(--ink-muted)]">
                  No employees found for the selected branch/position filter.
                </td>
              </tr>
            ) : (
              groupedByBranch.map((group) => (
                <Fragment key={group.id ?? 'unassigned'}>
                  {showBranchGroupHeaders && (
                    <tr className="bg-[var(--surface-subtle)]/90">
                      <td
                        colSpan={8}
                        className="sticky left-0 z-10 border-y border-[var(--border)] px-4 py-2 text-xs font-bold uppercase tracking-wider text-[var(--ink-secondary)]"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Building2 className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                          {group.name}
                          <span className="font-mono font-normal text-[var(--ink-muted)]">
                            ({group.employees.length}{' '}
                            {group.employees.length === 1 ? 'employee' : 'employees'})
                          </span>
                        </span>
                      </td>
                    </tr>
                  )}
                  {group.employees.map((emp) => (
                    <tr key={emp.id} className="hover:bg-[var(--surface-hover)]/40">
                      <td className="sticky left-0 z-10 bg-[var(--surface)] px-4 py-3 border-r border-[var(--border)]">
                        <p className="font-semibold text-sm text-[var(--ink)] whitespace-nowrap">
                          {emp.full_name}
                        </p>
                        <p className="text-[11px] text-[var(--ink-muted)] whitespace-nowrap">
                          {emp.position}
                        </p>
                      </td>
                      {weekDates.map((date) => {
                        const sched = scheduleMap.get(`${emp.id}::${date}`);
                        return (
                          <td
                            key={date}
                            className="border-l border-[var(--border)] p-1.5 align-middle"
                          >
                            <button
                              type="button"
                              onClick={() => openCellEditor(emp, date)}
                              className={`print-schedule-cell w-full rounded-lg border px-2.5 py-2 text-left transition hover:brightness-95 ${
                                sched
                                  ? cellStyles(sched.color, sched.is_rest_day)
                                  : 'border-dashed border-[var(--border)] bg-transparent text-[var(--ink-muted)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-subtle)]'
                              }`}
                            >
                              {sched ? (
                                <>
                                  <p className="font-semibold truncate">
                                    {sched.is_rest_day ? 'Rest Day / OFF' : sched.label}
                                  </p>
                                  {!sched.is_rest_day && (
                                    <p className="mt-0.5 font-mono text-[11px] opacity-85">
                                      {formatTime12(sched.shift_start)}–{formatTime12(sched.shift_end)}
                                    </p>
                                  )}
                                </>
                              ) : (
                                <>
                                  <span className="no-print block py-1 text-center text-[11px] opacity-70">
                                    + Assign
                                  </span>
                                  <span className="print-only py-1 text-center text-[11px] text-neutral-400">
                                    —
                                  </span>
                                </>
                              )}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </Fragment>
              ))
            )}
          </tbody>

          {/* Daily Headcount Footer */}
          <tfoot className="border-t border-[var(--border)] bg-[var(--surface-subtle)]">
            <tr>
              <td className="sticky left-0 z-10 bg-[var(--surface-subtle)] px-4 py-2.5 font-bold text-[var(--ink-secondary)]">
                Daily Headcount
              </td>
              {dailyCounts.map((dc) => (
                <td key={dc.date} className="border-l border-[var(--border)] px-3 py-2.5 font-mono">
                  <span className="font-semibold text-[var(--ok)]">{dc.onDuty} In</span>
                  {dc.off > 0 && (
                    <span className="ml-2 text-[var(--ink-muted)]">· {dc.off} OFF</span>
                  )}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>

      {/* Print-only Manager Sign-Off Footer */}
      <div className="print-only mt-8 pt-4">
        <div className="grid grid-cols-2 gap-16 text-xs text-neutral-700">
          <div>
            <p className="font-semibold">Prepared by:</p>
            <div className="mt-8 border-b border-neutral-400" />
            <p className="mt-1 text-[10px] text-neutral-500">Name &amp; Signature / Date</p>
          </div>
          <div>
            <p className="font-semibold">Approved by:</p>
            <div className="mt-8 border-b border-neutral-400" />
            <p className="mt-1 text-[10px] text-neutral-500">Manager / HR Signature / Date</p>
          </div>
        </div>
      </div>

      {/* Cell Shift Assignment Modal (1-Click Premade Options) */}
      {activeCell && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="assign-shift-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[3px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setActiveCell(null);
          }}
        >
          <div className="hris-panel kiosk-fade-up w-full max-w-md overflow-hidden shadow-[0_24px_60px_-16px_rgba(17,17,19,0.28)]">
            <div className="flex items-start justify-between border-b border-[var(--border)] px-6 pt-5 pb-4">
              <div>
                <h3
                  id="assign-shift-title"
                  className="text-base font-semibold tracking-[-0.02em] text-[var(--ink)]"
                >
                  Assign Shift
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  {activeCell.emp.full_name} ·{' '}
                  <span className="font-mono">{activeCell.date}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveCell(null)}
                aria-label="Close shift modal"
                className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="p-6">
              <div className="grid grid-cols-2 gap-2.5">
                {presets.map((p) => {
                  const isSelected = activeCell.existing?.label === p.name;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => assignPreset(p)}
                      className={`relative rounded-xl border px-3.5 py-3 text-left text-xs transition hover:brightness-95 ${cellStyles(
                        p.color,
                        p.is_rest_day
                      )} ${isSelected ? 'ring-2 ring-[var(--accent)] ring-offset-1' : ''}`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <p className="font-bold">{p.name}</p>
                        {isSelected && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                      </div>
                      <p className="mt-0.5 font-mono text-[11px] opacity-85">
                        {p.is_rest_day
                          ? 'Rest Day (DOLE 130% if worked)'
                          : `${formatTime12(p.shift_start)}–${formatTime12(p.shift_end)}`}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-[var(--border)] bg-[var(--surface-subtle)]/65 px-6 py-3.5">
              <div className="flex items-center gap-3">
                {activeCell.existing && (
                  <button
                    type="button"
                    onClick={clearCell}
                    className="text-xs font-semibold text-[var(--danger)] hover:underline"
                  >
                    Clear Cell
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setActiveCell(null);
                    setEditingPresetId(null);
                    setPresetsOpen(true);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink)] hover:underline"
                >
                  <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Edit Shift Times
                </button>
              </div>
              <button
                type="button"
                onClick={() => setActiveCell(null)}
                className="hris-btn-secondary px-3.5 py-1.5 text-xs"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Shift Settings Modal (Edit Opening/Mid/Closing & Add Custom Shift Templates) */}
      {presetsOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="presets-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[3px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setEditingPresetId(null);
              setPresetsOpen(false);
            }
          }}
        >
          <div className="hris-panel kiosk-fade-up flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden shadow-[0_24px_60px_-16px_rgba(17,17,19,0.28)]">
            <div className="flex items-start justify-between border-b border-[var(--border)] px-6 pt-5 pb-4">
              <div>
                <h3
                  id="presets-modal-title"
                  className="text-base font-semibold tracking-[-0.02em] text-[var(--ink)]"
                >
                  Shift Settings
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  Set times for Opening, Mid, Closing, or custom shifts. Editing a shift updates upcoming schedules automatically.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingPresetId(null);
                  setPresetsOpen(false);
                }}
                aria-label="Close shift settings modal"
                className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto p-6">
              <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)]">
                {presets.map((p) => {
                  const isEditing = editingPresetId === p.id;
                  if (isEditing) {
                    return (
                      <form
                        key={p.id}
                        onSubmit={handleSaveEditPreset}
                        className="space-y-3 bg-[var(--surface-subtle)]/55 p-4"
                      >
                        <div className="grid grid-cols-2 gap-2.5">
                          <div className="col-span-2">
                            <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                              Shift Name
                            </label>
                            <input
                              required
                              autoFocus
                              value={editPresetName}
                              onChange={(e) => setEditPresetName(e.target.value)}
                              className="hris-input mt-1 w-full px-3 py-1.5 text-sm"
                            />
                          </div>
                          {!editPresetRest && (
                            <>
                              <div>
                                <label className="block text-xs text-[var(--ink-muted)]">Start</label>
                                <input
                                  type="time"
                                  value={editPresetStart}
                                  onChange={(e) => setEditPresetStart(e.target.value)}
                                  className="hris-input mt-1 w-full px-3 py-1.5 text-sm"
                                />
                              </div>
                              <div>
                                <label className="block text-xs text-[var(--ink-muted)]">End</label>
                                <input
                                  type="time"
                                  value={editPresetEnd}
                                  onChange={(e) => setEditPresetEnd(e.target.value)}
                                  className="hris-input mt-1 w-full px-3 py-1.5 text-sm"
                                />
                              </div>
                            </>
                          )}
                          <div>
                            <label className="block text-xs text-[var(--ink-muted)]">Color Tag</label>
                            <select
                              value={editPresetColor}
                              onChange={(e) => setEditPresetColor(e.target.value)}
                              className="hris-input mt-1 w-full px-3 py-1.5 text-xs"
                            >
                              <option value="ok">Green (Opening)</option>
                              <option value="info">Blue (Mid)</option>
                              <option value="accent">Terracotta (Closing)</option>
                              <option value="warn">Amber (Prep/Peak)</option>
                              <option value="muted">Neutral (OFF)</option>
                            </select>
                          </div>
                          <label className="flex items-center gap-2 self-end pb-1.5 text-xs font-medium text-[var(--ink-secondary)]">
                            <input
                              type="checkbox"
                              checked={editPresetRest}
                              onChange={(e) => setEditPresetRest(e.target.checked)}
                              className="h-4 w-4 rounded accent-[var(--accent)]"
                            />
                            Rest Day / OFF
                          </label>
                        </div>
                        <div className="flex justify-end gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => setEditingPresetId(null)}
                            className="hris-btn-secondary px-3 py-1.5 text-xs"
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            className="hris-btn-primary inline-flex items-center gap-1 px-3.5 py-1.5 text-xs"
                          >
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            Save Shift
                          </button>
                        </div>
                      </form>
                    );
                  }

                  return (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-3 px-4 py-3 text-sm"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full border ${cellStyles(
                            p.color,
                            p.is_rest_day
                          )}`}
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <p className="font-semibold text-[var(--ink)] truncate">{p.name}</p>
                          <p className="font-mono text-xs text-[var(--ink-muted)]">
                            {p.is_rest_day
                              ? 'Rest Day / OFF (DOLE 130% if worked)'
                              : `${formatTime12(p.shift_start)} – ${formatTime12(p.shift_end)}`}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => startEditPreset(p)}
                          aria-label={`Edit ${p.name}`}
                          className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                        >
                          <Edit2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeletePreset(p.id)}
                          aria-label={`Delete ${p.name}`}
                          className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <form onSubmit={handleAddPreset} className="space-y-3 border-t border-[var(--border)] pt-4">
                <p className="text-xs font-semibold text-[var(--ink-secondary)]">
                  Add Custom Shift Option
                </p>
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="col-span-2">
                    <input
                      required
                      value={newPresetName}
                      onChange={(e) => setNewPresetName(e.target.value)}
                      placeholder="Shift name (e.g. Graveyard, Split Shift, Event)"
                      className="hris-input w-full px-3 py-2 text-sm"
                    />
                  </div>
                  {!newPresetRest && (
                    <>
                      <div>
                        <label className="block text-xs text-[var(--ink-muted)]">Start</label>
                        <input
                          type="time"
                          value={newPresetStart}
                          onChange={(e) => setNewPresetStart(e.target.value)}
                          className="hris-input mt-1 w-full px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--ink-muted)]">End</label>
                        <input
                          type="time"
                          value={newPresetEnd}
                          onChange={(e) => setNewPresetEnd(e.target.value)}
                          className="hris-input mt-1 w-full px-3 py-2 text-sm"
                        />
                      </div>
                    </>
                  )}
                  <div>
                    <label className="block text-xs text-[var(--ink-muted)]">Color Tag</label>
                    <select
                      value={newPresetColor}
                      onChange={(e) => setNewPresetColor(e.target.value)}
                      className="hris-input mt-1 w-full px-3 py-2 text-sm"
                    >
                      <option value="ok">Green (Opening)</option>
                      <option value="info">Blue (Mid)</option>
                      <option value="accent">Terracotta (Closing)</option>
                      <option value="warn">Amber (Prep/Peak)</option>
                      <option value="muted">Neutral (OFF)</option>
                    </select>
                  </div>
                  <label className="flex items-center gap-2 self-end pb-2 text-xs font-medium text-[var(--ink-secondary)]">
                    <input
                      type="checkbox"
                      checked={newPresetRest}
                      onChange={(e) => setNewPresetRest(e.target.checked)}
                      className="h-4 w-4 rounded accent-[var(--accent)]"
                    />
                    Mark as Rest Day
                  </label>
                </div>
                <button
                  type="submit"
                  className="hris-btn-primary inline-flex w-full items-center justify-center gap-1.5 py-2 text-sm"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Add Shift Option
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmClearOpen}
        variant="danger"
        title="Clear Weekly Schedule?"
        message={`Clear ${
          positionFilter
            ? `${positionFilter} shifts`
            : 'ALL employee shifts'
        } for ${formatShortDate(weekStart)} – ${formatShortDate(weekEnd)}? This cannot be undone.`}
        confirmLabel="Clear Shifts"
        onConfirm={confirmClearWeek}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </div>
  );
}
