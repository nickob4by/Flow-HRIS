import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  FileText,
  Receipt,
  RefreshCw,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatDurationMinutes, formatPeso } from '../lib/format';
import { downloadPayslipPng } from '../lib/payslipPng';
import { PayslipSlip } from './admin/PayslipSlip';
import { normalizeOtherDeductions } from '../../server/phPayroll';
import type { OtherDeduction, PayBasis, PayFrequency } from '../../server/types';

interface EmployeePayslipEntry {
  run: {
    id: number;
    branch_id: number | null;
    branch_name: string;
    business_name: string;
    period_start: string;
    period_end: string;
    pay_date: string;
    pay_frequency: PayFrequency;
    status: 'finalized';
  };
  branch: {
    id: number;
    name: string;
    business_name: string;
    address: string;
  } | null;
  item: {
    id: number;
    payroll_run_id: number;
    employee_id: number;
    employee_name: string;
    employee_code: string;
    department: string;
    position: string;
    pay_basis: PayBasis;
    base_rate: number;
    days_worked: number;
    absent_days: number;
    paid_leave_days: number;
    regular_hours: number;
    overtime_hours: number;
    night_diff_hours: number;
    late_minutes: number;
    undertime_minutes: number;
    basic_pay: number;
    overtime_pay: number;
    night_diff_pay: number;
    holiday_pay: number;
    allowance_pay: number;
    cash_incentive: number;
    late_undertime_deduction: number;
    gross_pay: number;
    sss_ee: number;
    philhealth_ee: number;
    pagibig_ee: number;
    withholding_tax: number;
    constant_deductions: number;
    sss_loan: number;
    pagibig_loan: number;
    cash_borrow: number;
    cash_advance: number;
    other_deductions: OtherDeduction[];
    non_constant_deductions: number;
    total_deductions: number;
    net_pay: number;
    adjustment_notes: string;
  };
}

interface KioskPayslipsPayload {
  company_name: string;
  company_address: string;
  payslips: EmployeePayslipEntry[];
}

export interface KioskPayslipsTabProps {
  employeeId: number;
  pin: string;
  tabDir: 'forward' | 'backward';
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatShortDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return `${SHORT_MONTHS[m - 1]} ${d}, ${y}`;
}

function formatCutoffLabel(start: string, end: string): string {
  const [sy, sm, sd] = start.split('-').map(Number);
  const [ey, em, ed] = end.split('-').map(Number);
  if (sy && sm && sd && ey && em && ed && sy === ey) {
    if (sm === em) {
      return `${SHORT_MONTHS[sm - 1]} ${sd}–${ed}, ${ey}`;
    }
    return `${SHORT_MONTHS[sm - 1]} ${sd} – ${SHORT_MONTHS[em - 1]} ${ed}, ${ey}`;
  }
  return `${formatShortDate(start)} – ${formatShortDate(end)}`;
}

export function KioskPayslipsTab({ employeeId, pin, tabDir }: KioskPayslipsTabProps) {
  const [data, setData] = useState<KioskPayslipsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [hideAmounts, setHideAmounts] = useState(false);
  const [officialOpen, setOfficialOpen] = useState(false);

  const loadPayslips = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<KioskPayslipsPayload>('/api/kiosk/payslips', {
        method: 'POST',
        body: JSON.stringify({ employee_id: employeeId, pin }),
      });
      setData(res);
      setSelectedIdx(0);
    } catch (err) {
      setError((err as Error).message || 'Could not load payslips.');
    } finally {
      setLoading(false);
    }
  }, [employeeId, pin]);

  useEffect(() => {
    void loadPayslips();
  }, [loadPayslips]);

  // Close official slip modal on Escape
  useEffect(() => {
    if (!officialOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOfficialOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [officialOpen]);

  const payslips = data?.payslips ?? [];
  const active = payslips[selectedIdx] ?? null;

  const hasMultipleBranches = useMemo(() => {
    const names = new Set(payslips.map((p) => p.branch?.name || p.run.branch_name).filter(Boolean));
    return names.size > 1;
  }, [payslips]);

  const money = (amount: number, prefix = '') =>
    hideAmounts ? `${prefix}₱•••••` : `${prefix}${formatPeso(amount)}`;

  const handleDownloadPng = (entry: EmployeePayslipEntry) => {
    const businessName =
      entry.branch?.business_name?.trim() || data?.company_name || 'FLOW Lounge & Bar';
    const branchName = entry.branch?.name?.trim() || data?.company_address || '';
    downloadPayslipPng(entry.item, entry.run, { businessName, branchName });
  };

  const earningsRows = useMemo(() => {
    if (!active) return [];
    const { item } = active;
    const rows: Array<{ label: string; amount: number; isNegative?: boolean }> = [
      { label: 'Basic Pay', amount: item.basic_pay },
    ];
    if (item.overtime_pay > 0) rows.push({ label: 'Overtime Pay', amount: item.overtime_pay });
    if (item.night_diff_pay > 0) rows.push({ label: 'Night Differential', amount: item.night_diff_pay });
    if (item.holiday_pay > 0) rows.push({ label: 'Holiday / Rest Day Pay', amount: item.holiday_pay });
    if (item.allowance_pay > 0) rows.push({ label: 'Allowance', amount: item.allowance_pay });
    if ((item.cash_incentive ?? 0) > 0) rows.push({ label: 'Cash Incentive', amount: item.cash_incentive });
    if (item.late_undertime_deduction > 0) {
      rows.push({
        label: item.absent_days > 0 ? 'Absence / Late / Undertime' : 'Late / Undertime',
        amount: item.late_undertime_deduction,
        isNegative: true,
      });
    }
    return rows;
  }, [active]);

  const deductionRows = useMemo(() => {
    if (!active) return [];
    const { item } = active;
    const rows: Array<{ label: string; amount: number }> = [];
    if (item.sss_ee > 0) rows.push({ label: 'SSS Contribution', amount: item.sss_ee });
    if (item.philhealth_ee > 0) rows.push({ label: 'PhilHealth', amount: item.philhealth_ee });
    if (item.pagibig_ee > 0) rows.push({ label: 'Pag-IBIG', amount: item.pagibig_ee });
    if (item.withholding_tax > 0) rows.push({ label: 'Withholding Tax', amount: item.withholding_tax });
    if (item.sss_loan > 0) rows.push({ label: 'SSS Loan', amount: item.sss_loan });
    if (item.pagibig_loan > 0) rows.push({ label: 'Pag-IBIG Loan', amount: item.pagibig_loan });
    if (item.cash_borrow > 0) rows.push({ label: 'Cash Borrow', amount: item.cash_borrow });
    if (item.cash_advance > 0) rows.push({ label: 'Cash Advance', amount: item.cash_advance });
    for (const od of normalizeOtherDeductions(item.other_deductions)) {
      if (od.amount > 0) rows.push({ label: od.name, amount: od.amount });
    }
    return rows;
  }, [active]);

  const uncovered = active
    ? Math.max(0, active.item.total_deductions - active.item.gross_pay)
    : 0;

  return (
    <div
      key="tab-payslips"
      className={`space-y-4 p-4 sm:p-6 ${
        tabDir === 'forward' ? 'tab-enter-right' : 'tab-enter-left'
      }`}
    >
      {/* Header + Privacy Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-[var(--ink)]">My Payslips</h2>
          <p className="text-xs text-[var(--ink-muted)]">
            {payslips.length > 0
              ? `${payslips.length} finalized cutoff${payslips.length === 1 ? '' : 's'} available`
              : 'Review your finalized payroll cutoffs'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {payslips.length > 0 && (
            <button
              type="button"
              onClick={() => setHideAmounts((v) => !v)}
              aria-pressed={hideAmounts}
              className="hris-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
            >
              {hideAmounts ? (
                <>
                  <Eye className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                  Show Amounts
                </>
              ) : (
                <>
                  <EyeOff className="h-3.5 w-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
                  Hide Amounts
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Loading */}
      {loading && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-8 text-center text-xs text-[var(--ink-muted)]">
          Loading your finalized payslips...
        </div>
      )}

      {/* Error */}
      {!loading && error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] p-4 text-xs text-[var(--danger)]">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadPayslips()}
            className="hris-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      )}

      {/* Empty State */}
      {!loading && !error && payslips.length === 0 && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-10 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)]">
            <Receipt className="h-5 w-5" aria-hidden="true" />
          </div>
          <p className="mt-3 text-sm font-semibold text-[var(--ink)]">
            No finalized payslips yet
          </p>
          <p className="mx-auto mt-1 max-w-xs text-xs text-[var(--ink-muted)]">
            Once HR finalizes a payroll cutoff, your payslip breakdown will automatically appear here.
          </p>
        </div>
      )}

      {/* Active Payslip View */}
      {!loading && !error && active && (
        <div className="space-y-4">
          {/* Cutoff Selector */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={selectedIdx >= payslips.length - 1}
              onClick={() => setSelectedIdx((i) => Math.min(payslips.length - 1, i + 1))}
              aria-label="Older cutoff"
              title="Older cutoff"
              className="hris-btn-secondary flex h-10 w-10 shrink-0 items-center justify-center p-0 disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>

            <div className="min-w-0 flex-1">
              <label htmlFor="kiosk-payslip-cutoff" className="sr-only">
                Select payroll cutoff
              </label>
              <select
                id="kiosk-payslip-cutoff"
                value={selectedIdx}
                onChange={(e) => setSelectedIdx(Number(e.target.value))}
                className="hris-input h-10 w-full px-3 text-xs font-semibold text-[var(--ink)]"
              >
                {payslips.map((entry, idx) => {
                  const branchSuffix =
                    hasMultipleBranches && entry.run.branch_name
                      ? ` · ${entry.run.branch_name}`
                      : '';
                  return (
                    <option key={entry.item.id} value={idx}>
                      {formatCutoffLabel(entry.run.period_start, entry.run.period_end)} (Pay Date:{' '}
                      {formatShortDate(entry.run.pay_date)}){branchSuffix}
                    </option>
                  );
                })}
              </select>
            </div>

            <button
              type="button"
              disabled={selectedIdx <= 0}
              onClick={() => setSelectedIdx((i) => Math.max(0, i - 1))}
              aria-label="Newer cutoff"
              title="Newer cutoff"
              className="hris-btn-secondary flex h-10 w-10 shrink-0 items-center justify-center p-0 disabled:opacity-40"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          {/* Net Pay Hero Summary Card */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  Net Take-Home Pay
                </p>
                <p className="mt-1 font-mono text-2xl font-bold tracking-tight text-[var(--ok)] tabular-nums sm:text-3xl">
                  {money(active.item.net_pay)}
                </p>
                <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                  Cutoff: <span className="font-semibold text-[var(--ink)]">{formatCutoffLabel(active.run.period_start, active.run.period_end)}</span>
                  {' · '}
                  Pay Date: <span className="font-medium text-[var(--ink)]">{formatShortDate(active.run.pay_date)}</span>
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setOfficialOpen(true)}
                  className="hris-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold"
                >
                  <FileText className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                  Official Slip
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadPng(active)}
                  className="hris-btn-primary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Save PNG
                </button>
              </div>
            </div>

            {/* Gross vs Deductions Quick Bar */}
            <div className="mt-4 grid grid-cols-2 gap-2.5 border-t border-[var(--border)] pt-3.5">
              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
                <p className="text-[11px] text-[var(--ink-muted)]">Gross Pay</p>
                <p className="mt-0.5 font-mono text-sm font-bold text-[var(--ink)] tabular-nums">
                  {money(active.item.gross_pay)}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
                <p className="text-[11px] text-[var(--ink-muted)]">Total Deductions</p>
                <p className="mt-0.5 font-mono text-sm font-bold text-[var(--danger)] tabular-nums">
                  {active.item.total_deductions > 0
                    ? money(active.item.total_deductions, '-')
                    : money(0)}
                </p>
              </div>
            </div>

            {uncovered > 0 && (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  Deductions exceeded gross pay by{' '}
                  <strong className="font-mono">{money(uncovered)}</strong> (net pay clamped to ₱0.00).
                </span>
              </div>
            )}
          </div>

          {/* Attendance & Rate Summary */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--ink-secondary)]">
                Attendance Summary
              </h3>
              <span className="font-mono text-xs text-[var(--ink-muted)]">
                Rate: {money(active.item.base_rate)} / {active.item.pay_basis === 'daily' ? 'day' : 'mo'}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-lg bg-[var(--surface-subtle)] px-3 py-2">
                <p className="text-[11px] text-[var(--ink-muted)]">Days Worked</p>
                <p className="mt-0.5 font-mono text-sm font-bold text-[var(--ink)]">
                  {active.item.days_worked}
                </p>
              </div>
              <div className="rounded-lg bg-[var(--surface-subtle)] px-3 py-2">
                <p className="text-[11px] text-[var(--ink-muted)]">Regular Hours</p>
                <p className="mt-0.5 font-mono text-sm font-bold text-[var(--ink)]">
                  {active.item.regular_hours}h
                </p>
              </div>
              {active.item.overtime_hours > 0 && (
                <div className="rounded-lg bg-[var(--surface-subtle)] px-3 py-2">
                  <p className="text-[11px] text-[var(--ink-muted)]">Overtime</p>
                  <p className="mt-0.5 font-mono text-sm font-bold text-[var(--info)]">
                    {active.item.overtime_hours}h
                  </p>
                </div>
              )}
              {active.item.night_diff_hours > 0 && (
                <div className="rounded-lg bg-[var(--surface-subtle)] px-3 py-2">
                  <p className="text-[11px] text-[var(--ink-muted)]">Night Diff</p>
                  <p className="mt-0.5 font-mono text-sm font-bold text-[var(--ink)]">
                    {active.item.night_diff_hours}h
                  </p>
                </div>
              )}
              {active.item.paid_leave_days > 0 && (
                <div className="rounded-lg bg-[var(--surface-subtle)] px-3 py-2">
                  <p className="text-[11px] text-[var(--ink-muted)]">Paid Leave</p>
                  <p className="mt-0.5 font-mono text-sm font-bold text-[var(--ok)]">
                    {active.item.paid_leave_days}d
                  </p>
                </div>
              )}
              {active.item.absent_days > 0 && (
                <div className="rounded-lg bg-[var(--surface-subtle)] px-3 py-2">
                  <p className="text-[11px] text-[var(--ink-muted)]">Absent Days</p>
                  <p className="mt-0.5 font-mono text-sm font-bold text-[var(--danger)]">
                    {active.item.absent_days}d
                  </p>
                </div>
              )}
              {active.item.late_minutes > 0 && (
                <div className="rounded-lg bg-[var(--surface-subtle)] px-3 py-2">
                  <p className="text-[11px] text-[var(--ink-muted)]">Late</p>
                  <p className="mt-0.5 font-mono text-sm font-bold text-[var(--warn)]">
                    {formatDurationMinutes(active.item.late_minutes)}
                  </p>
                </div>
              )}
              {active.item.undertime_minutes > 0 && (
                <div className="rounded-lg bg-[var(--surface-subtle)] px-3 py-2">
                  <p className="text-[11px] text-[var(--ink-muted)]">Undertime</p>
                  <p className="mt-0.5 font-mono text-sm font-bold text-[var(--warn)]">
                    {formatDurationMinutes(active.item.undertime_minutes)}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Earnings & Deductions Cards */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {/* Earnings */}
            <div className="flex flex-col rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--ink-secondary)]">
                Earnings
              </h3>
              <dl className="mt-3 flex-1 space-y-2 text-xs">
                {earningsRows.map((row) => (
                  <div key={row.label} className="flex items-center justify-between gap-2">
                    <dt className="text-[var(--ink-secondary)]">{row.label}</dt>
                    <dd
                      className={`font-mono font-semibold tabular-nums ${
                        row.isNegative ? 'text-[var(--danger)]' : 'text-[var(--ink)]'
                      }`}
                    >
                      {row.isNegative ? money(row.amount, '-') : money(row.amount)}
                    </dd>
                  </div>
                ))}
              </dl>
              <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-xs font-bold">
                <span className="text-[var(--ink)]">Gross Pay</span>
                <span className="font-mono text-[var(--ink)] tabular-nums">
                  {money(active.item.gross_pay)}
                </span>
              </div>
            </div>

            {/* Deductions */}
            <div className="flex flex-col rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--ink-secondary)]">
                Deductions
              </h3>
              {deductionRows.length === 0 ? (
                <p className="mt-3 flex-1 text-xs text-[var(--ink-muted)]">
                  No deductions for this cutoff.
                </p>
              ) : (
                <dl className="mt-3 flex-1 space-y-2 text-xs">
                  {deductionRows.map((row, idx) => (
                    <div key={`${row.label}-${idx}`} className="flex items-center justify-between gap-2">
                      <dt className="text-[var(--ink-secondary)]">{row.label}</dt>
                      <dd className="font-mono font-semibold text-[var(--danger)] tabular-nums">
                        {money(row.amount, '-')}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
              <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-xs font-bold">
                <span className="text-[var(--ink)]">Total Deductions</span>
                <span className="font-mono text-[var(--danger)] tabular-nums">
                  {active.item.total_deductions > 0
                    ? money(active.item.total_deductions, '-')
                    : money(0)}
                </span>
              </div>
            </div>
          </div>

          {/* HR Remarks */}
          {active.item.adjustment_notes.trim() && (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-4 py-3 text-xs">
              <span className="font-semibold text-[var(--ink)]">HR Remarks: </span>
              <span className="text-[var(--ink-secondary)]">{active.item.adjustment_notes}</span>
            </div>
          )}
        </div>
      )}

      {/* Official Payslip Modal */}
      {officialOpen &&
        active &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="kiosk-official-payslip-title"
            onClick={(e) => {
              if (e.target === e.currentTarget) setOfficialOpen(false);
            }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          >
            <div className="hris-panel max-h-[92vh] w-full max-w-md overflow-y-auto p-5 shadow-2xl">
              <div className="mb-4 flex items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
                <div>
                  <h3
                    id="kiosk-official-payslip-title"
                    className="text-base font-bold text-[var(--ink)]"
                  >
                    Official Payslip
                  </h3>
                  <p className="text-[11px] text-[var(--ink-muted)]">
                    {formatCutoffLabel(active.run.period_start, active.run.period_end)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleDownloadPng(active)}
                    className="hris-btn-primary inline-flex items-center gap-1.5 px-3 py-2 text-xs"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    Save PNG
                  </button>
                  <button
                    type="button"
                    onClick={() => setOfficialOpen(false)}
                    aria-label="Close official payslip"
                    className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="mx-auto max-w-[340px]">
                <PayslipSlip
                  item={active.item}
                  run={active.run}
                  settings={{
                    company_name: data?.company_name ?? 'FLOW Lounge & Bar',
                    company_address: data?.company_address ?? '',
                  }}
                  branch={active.branch}
                />
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
