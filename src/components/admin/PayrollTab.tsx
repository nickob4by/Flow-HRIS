import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Play,
  Printer,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import {
  computePayPeriodRange,
  describePayCycle,
  formatPeso,
  ordinalDay,
  toPhtDateString,
} from '../../lib/format';
import { downloadStyledExcel } from '../../lib/excelExport';
import { ConfirmDialog } from '../ConfirmDialog';
import type { CompanySettings, PayrollItem, PayrollRun } from '../../../server/types';

export function PayrollTab() {
  const [runs, setRuns] = useState<PayrollRun[]>([]);
  const [selectedRun, setSelectedRun] = useState<PayrollRun | null>(null);
  const [items, setItems] = useState<PayrollItem[]>([]);
  const [settings, setSettings] = useState<CompanySettings | null>(null);
  const [payslip, setPayslip] = useState<PayrollItem | null>(null);

  const [periodStart, setPeriodStart] = useState(() =>
    toPhtDateString(new Date(Date.now() - 14 * 86400000))
  );
  const [periodEnd, setPeriodEnd] = useState(() => toPhtDateString());
  const [payDate, setPayDate] = useState(() => toPhtDateString());
  const [running, setRunning] = useState(false);
  const [deleteRunId, setDeleteRunId] = useState<number | null>(null);
  const [runStatusFilter, setRunStatusFilter] = useState<'all' | 'draft' | 'finalized'>('all');
  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('');

  const filteredRuns = useMemo(
    () =>
      runs.filter((r) => (runStatusFilter === 'all' ? true : r.status === runStatusFilter)),
    [runs, runStatusFilter]
  );

  const currentRunIdx = useMemo(
    () => (selectedRun ? filteredRuns.findIndex((r) => r.id === selectedRun.id) : -1),
    [filteredRuns, selectedRun]
  );

  const departments = useMemo(
    () => Array.from(new Set(items.map((i) => i.department))).sort(),
    [items]
  );

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (deptFilter && item.department !== deptFilter) return false;
      if (!q) return true;
      return (
        item.employee_name.toLowerCase().includes(q) ||
        item.employee_code.toLowerCase().includes(q) ||
        item.department.toLowerCase().includes(q)
      );
    });
  }, [items, search, deptFilter]);

  const applyPeriodMode = (
    mode: 'current' | 'previous' | 'first' | 'second',
    cfg: CompanySettings | null = settings
  ) => {
    const activeCfg = cfg ?? { pay_frequency: 'semi-monthly' as const };
    const range = computePayPeriodRange(activeCfg, mode);
    setPeriodStart(range.start);
    setPeriodEnd(range.end);
    setPayDate(range.payDate);
  };

  const handleExportPayroll = () => {
    if (!selectedRun) return;
    const statusLabel = selectedRun.status === 'finalized' ? 'Finalized' : 'Draft';
    void downloadStyledExcel({
      filename: `Payroll_${selectedRun.period_start}_to_${selectedRun.period_end}.xlsx`,
      sheetName: 'Payroll Register',
      companyName: settings?.company_name ?? 'FLOW Lounge & Bar',
      title: 'Payroll Register',
      subtitle: `Cutoff: ${selectedRun.period_start} to ${selectedRun.period_end} · Pay Date: ${selectedRun.pay_date} · Status: ${statusLabel}`,
      columns: [
        { header: 'Code', format: 'text', minWidth: 11 },
        { header: 'Employee', format: 'text', minWidth: 20, bold: true },
        { header: 'Department', format: 'text', minWidth: 14 },
        { header: 'Days', format: 'integer', minWidth: 8, sum: true },
        { header: 'Reg Hrs', format: 'decimal', minWidth: 10, sum: true },
        { header: 'Basic Pay', format: 'currency', minWidth: 13, sum: true },
        { header: 'OT Pay', format: 'currency', minWidth: 12, sum: true },
        { header: 'Night Diff', format: 'currency', minWidth: 12, sum: true },
        { header: 'Holiday Pay', format: 'currency', minWidth: 13, sum: true },
        { header: 'Allowance', format: 'currency', minWidth: 12, sum: true },
        { header: 'Gross Pay', format: 'currency', minWidth: 14, bold: true, sum: true },
        { header: 'SSS EE', format: 'currency', minWidth: 12, sum: true },
        { header: 'PhilHealth EE', format: 'currency', minWidth: 14, sum: true },
        { header: 'Pag-IBIG EE', format: 'currency', minWidth: 13, sum: true },
        { header: 'BIR Tax', format: 'currency', minWidth: 12, sum: true },
        { header: 'Total Deductions', format: 'currency', minWidth: 16, sum: true },
        { header: 'Net Pay', format: 'currency', minWidth: 14, bold: true, sum: true },
        { header: '13th Month Accrual', format: 'currency', minWidth: 18, sum: true },
      ],
      rows: filteredItems.map((i) => [
        i.employee_code,
        i.employee_name,
        i.department,
        i.days_worked,
        i.regular_hours,
        i.basic_pay,
        i.overtime_pay,
        i.night_diff_pay,
        i.holiday_pay,
        i.allowance_pay,
        i.gross_pay,
        i.sss_ee,
        i.philhealth_ee,
        i.pagibig_ee,
        i.withholding_tax,
        i.total_deductions,
        i.net_pay,
        i.thirteenth_month_accrual,
      ]),
      totalsLabel: `TOTALS (${filteredItems.length} ${filteredItems.length === 1 ? 'employee' : 'employees'})`,
      cellStyle: (_rIdx, cIdx) => {
        if (cIdx === 16) return { fillHex: 'FFECFDF5', fontHex: 'FF065F46', bold: true };
        return null;
      },
    });
  };

  const loadRuns = async (forceSelectFirst = false) => {
    const data = await apiFetch<{ runs: PayrollRun[] }>('/api/admin/payroll', { auth: true });
    setRuns(data.runs);
    if (data.runs.length === 0) {
      setSelectedRun(null);
      setItems([]);
      return data.runs;
    }
    const stillExists = selectedRun && data.runs.some((r) => r.id === selectedRun.id);
    if (forceSelectFirst || !stillExists) {
      await loadRunDetails(data.runs[0].id);
    }
    return data.runs;
  };

  const loadRunDetails = async (runId: number) => {
    const data = await apiFetch<{
      run: PayrollRun;
      items: PayrollItem[];
      settings: CompanySettings;
    }>(`/api/admin/payroll/${runId}`, { auth: true });
    setSelectedRun(data.run);
    setItems(data.items);
    setSettings(data.settings);
  };

  useEffect(() => {
    apiFetch<{ settings: CompanySettings }>('/api/admin/settings', { auth: true })
      .then((res) => {
        setSettings(res.settings);
        applyPeriodMode('current', res.settings);
      })
      .catch(() => {});
    loadRuns();
  }, []);

  const handleGenerate = async (e: FormEvent) => {
    e.preventDefault();
    setRunning(true);
    try {
      const res = await apiFetch<{ run: PayrollRun; items: PayrollItem[] }>(
        '/api/admin/payroll/run',
        {
          method: 'POST',
          auth: true,
          body: JSON.stringify({
            period_start: periodStart,
            period_end: periodEnd,
            pay_date: payDate,
          }),
        }
      );
      await loadRuns();
      await loadRunDetails(res.run.id);
    } finally {
      setRunning(false);
    }
  };

  const handleFinalize = async (id: number) => {
    await apiFetch(`/api/admin/payroll/${id}/finalize`, { method: 'PATCH', auth: true });
    await loadRuns();
    await loadRunDetails(id);
  };

  const handleDelete = (id: number) => {
    setDeleteRunId(id);
  };

  const confirmDeleteRun = async () => {
    if (deleteRunId === null) return;
    const id = deleteRunId;
    setDeleteRunId(null);
    await apiFetch(`/api/admin/payroll/${id}`, { method: 'DELETE', auth: true });
    setSelectedRun(null);
    setItems([]);
    const remaining = await loadRuns(true);
    if (runStatusFilter === 'draft' && !remaining.some((r) => r.status === 'draft')) {
      setRunStatusFilter('all');
    }
  };

  return (
    <div className="space-y-6">
      <div className="hris-page-header">
        <h2 className="text-xl font-bold tracking-tight text-[var(--ink)]">
          Payroll
        </h2>
        <p className="text-sm text-[var(--ink-muted)]">
          SSS (2025), PhilHealth (5%), Pag-IBIG (₱200 cap), BIR TRAIN Tax, DOLE OT/Night Diff, PH Holidays, and 13th-Month Accrual
        </p>
      </div>

      {/* Generate Cutoff Form */}
      <form onSubmit={handleGenerate} className="hris-panel space-y-3 p-4">
        {settings && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-2.5 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ink-secondary)]">
              <span className="h-2 w-2 rounded-full bg-[var(--accent)]" aria-hidden="true" />
              {describePayCycle(settings)}
            </span>
            <div className="flex items-center gap-1.5">
              {settings.pay_frequency === 'weekly' ? (
                <>
                  <button
                    type="button"
                    onClick={() => applyPeriodMode('current')}
                    className="hris-btn-secondary px-2.5 py-1 text-xs"
                  >
                    This Week
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPeriodMode('previous')}
                    className="hris-btn-secondary px-2.5 py-1 text-xs"
                  >
                    Last Week
                  </button>
                </>
              ) : settings.pay_frequency === 'monthly' ? (
                <>
                  <button
                    type="button"
                    onClick={() => applyPeriodMode('current')}
                    className="hris-btn-secondary px-2.5 py-1 text-xs"
                  >
                    This Month
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPeriodMode('previous')}
                    className="hris-btn-secondary px-2.5 py-1 text-xs"
                  >
                    Last Month
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => applyPeriodMode('first')}
                    className="hris-btn-secondary px-2.5 py-1 text-xs"
                  >
                    {ordinalDay(settings.semi_cutoff_1_start ?? 1)}–
                    {ordinalDay(settings.semi_cutoff_1_end ?? 15)}
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPeriodMode('second')}
                    className="hris-btn-secondary px-2.5 py-1 text-xs"
                  >
                    {ordinalDay((settings.semi_cutoff_1_end ?? 15) + 1)}–
                    {(settings.semi_cutoff_1_start ?? 1) === 1
                      ? 'End'
                      : ordinalDay((settings.semi_cutoff_1_start ?? 1) - 1)}
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-xs font-semibold text-[var(--ink-secondary)]">Cutoff Start</label>
            <input
              type="date"
              required
              value={periodStart}
              onChange={(e) => setPeriodStart(e.target.value)}
              className="hris-input mt-1 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[var(--ink-secondary)]">Cutoff End</label>
            <input
              type="date"
              required
              value={periodEnd}
              onChange={(e) => setPeriodEnd(e.target.value)}
              className="hris-input mt-1 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[var(--ink-secondary)]">Pay Date</label>
            <input
              type="date"
              required
              value={payDate}
              onChange={(e) => setPayDate(e.target.value)}
              className="hris-input mt-1 px-3 py-2 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={running}
            className="hris-btn-primary ml-auto inline-flex items-center gap-2 px-5 py-2.5 text-sm"
          >
            <Play className="h-4 w-4" aria-hidden="true" />
            {running ? 'Computing...' : 'Generate Payroll Run'}
          </button>
        </div>
      </form>

      {/* Scalable Payroll Run History Selector Bar (replaces overflowing cards) */}
      {runs.length > 0 && (
        <div className="hris-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex flex-1 flex-wrap items-center gap-2.5 min-w-[260px]">
            <label
              htmlFor="payroll-run-select"
              className="text-xs font-semibold text-[var(--ink-secondary)] whitespace-nowrap"
            >
              Payroll Run
            </label>
            <select
              id="payroll-run-select"
              value={selectedRun?.id ?? ''}
              onChange={(e) => {
                const nextId = Number(e.target.value);
                if (nextId) loadRunDetails(nextId);
              }}
              className="hris-input flex-1 min-w-[230px] max-w-md px-3 py-1.5 text-sm font-medium tabular-nums"
            >
              {filteredRuns.length === 0 ? (
                <option value="">No runs match filter</option>
              ) : (
                filteredRuns.map((run) => (
                  <option key={run.id} value={run.id}>
                    {run.period_start} → {run.period_end} · Net {formatPeso(run.total_net)} ({run.status.toUpperCase()})
                  </option>
                ))
              )}
            </select>

            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                aria-label="Newer payroll run"
                disabled={currentRunIdx <= 0}
                onClick={() => {
                  if (currentRunIdx > 0) loadRunDetails(filteredRuns[currentRunIdx - 1].id);
                }}
                className="hris-btn-secondary p-1.5 disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Older payroll run"
                disabled={currentRunIdx < 0 || currentRunIdx >= filteredRuns.length - 1}
                onClick={() => {
                  if (currentRunIdx >= 0 && currentRunIdx < filteredRuns.length - 1) {
                    loadRunDetails(filteredRuns[currentRunIdx + 1].id);
                  }
                }}
                className="hris-btn-secondary p-1.5 disabled:opacity-40"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-0.5">
              {(
                [
                  { id: 'all', label: `All (${runs.length})` },
                  { id: 'draft', label: 'Draft' },
                  { id: 'finalized', label: 'Finalized' },
                ] as const
              ).map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => {
                    setRunStatusFilter(st.id);
                    const nextList = runs.filter((r) =>
                      st.id === 'all' ? true : r.status === st.id
                    );
                    if (nextList.length > 0 && !nextList.some((r) => r.id === selectedRun?.id)) {
                      loadRunDetails(nextList[0].id);
                    }
                  }}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                    runStatusFilter === st.id
                      ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>

            {selectedRun && (
              <span
                className={`rounded-md border px-2 py-1 text-[11px] font-semibold uppercase ${
                  selectedRun.status === 'finalized'
                    ? 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ok)]'
                    : 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]'
                }`}
              >
                {selectedRun.status}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Selected Payroll Run Breakdown */}
      {selectedRun && (
        <div className="space-y-4">
          <div className="hris-panel flex flex-wrap items-center justify-between gap-4 p-4">
            <div className="flex flex-wrap gap-6">
              <div>
                <p className="text-xs font-medium text-[var(--ink-muted)]">Total Gross</p>
                <p className="font-mono text-lg font-bold text-[var(--ink)]">
                  {formatPeso(selectedRun.total_gross)}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-[var(--ink-muted)]">Total Deductions</p>
                <p className="font-mono text-lg font-bold text-[var(--danger)]">
                  -{formatPeso(selectedRun.total_deductions)}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-[var(--ink-muted)]">Total Net Payout</p>
                <p className="font-mono text-lg font-bold text-[var(--ok)]">
                  {formatPeso(selectedRun.total_net)}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportPayroll}
                className="hris-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                Export Excel
              </button>
              {selectedRun.status === 'draft' && (
                <>
                  <button
                    type="button"
                    onClick={() => handleFinalize(selectedRun.id)}
                    className="hris-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs"
                  >
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    Finalize Run
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(selectedRun.id)}
                    className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] p-2 text-[var(--danger)]"
                    aria-label="Delete draft run"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Search & Department Filter for Payroll Table */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]"
                aria-hidden="true"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter employees in this run..."
                className="hris-input w-full py-2 pl-9 pr-3 text-sm"
              />
            </div>
            <select
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              aria-label="Filter payroll by department"
              className="hris-input px-3 py-2 text-sm"
            >
              <option value="">All Departments</option>
              {departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          <div className="hris-panel overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)] font-semibold text-[var(--ink-muted)]">
                <tr>
                  <th className="px-2.5 py-3">Employee ({filteredItems.length})</th>
                  <th className="px-2.5 py-3 text-right whitespace-nowrap">Basic</th>
                  <th className="px-2.5 py-3 text-right whitespace-nowrap">OT/ND/Hol</th>
                  <th className="px-2.5 py-3 text-right whitespace-nowrap">Gross</th>
                  <th className="px-2.5 py-3 text-right whitespace-nowrap">Gov&apos;t EE</th>
                  <th className="px-2.5 py-3 text-right whitespace-nowrap">BIR Tax</th>
                  <th className="px-2.5 py-3 text-right whitespace-nowrap">Net Pay</th>
                  <th className="px-2.5 py-3 text-right whitespace-nowrap">13th Mo.</th>
                  <th className="px-2.5 py-3 text-right whitespace-nowrap">Payslip</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {filteredItems.map((item) => (
                  <tr key={item.id} className="hover:bg-[var(--surface-hover)]">
                    <td className="px-2.5 py-3">
                      <p className="font-semibold text-[var(--ink)] whitespace-nowrap">
                        {item.employee_name}
                      </p>
                      <p className="text-[11px] text-[var(--ink-muted)] whitespace-nowrap">
                        {item.days_worked}d · {item.regular_hours}h reg
                        {(item.paid_leave_days ?? 0) > 0 && ` · +${item.paid_leave_days}d leave`}
                        {(item.absent_days ?? 0) > 0 && ` · ${item.absent_days}d absent`}
                      </p>
                    </td>
                    <td className="px-2.5 py-3 text-right font-mono text-[var(--ink-secondary)] whitespace-nowrap">
                      {formatPeso(item.basic_pay)}
                    </td>
                    <td className="px-2.5 py-3 text-right font-mono text-[var(--ok)] whitespace-nowrap">
                      {formatPeso(item.overtime_pay + item.night_diff_pay + item.holiday_pay)}
                    </td>
                    <td className="px-2.5 py-3 text-right font-mono font-semibold text-[var(--ink)] whitespace-nowrap">
                      {formatPeso(item.gross_pay)}
                    </td>
                    <td className="px-2.5 py-3 text-right font-mono text-[var(--ink-muted)] whitespace-nowrap">
                      {formatPeso(item.sss_ee + item.philhealth_ee + item.pagibig_ee)}
                    </td>
                    <td
                      className={`px-2.5 py-3 text-right font-mono whitespace-nowrap ${
                        item.withholding_tax > 0
                          ? 'font-semibold text-[var(--danger)]'
                          : 'text-[var(--ink-muted)]'
                      }`}
                    >
                      {formatPeso(item.withholding_tax)}
                    </td>
                    <td className="px-2.5 py-3 text-right font-mono text-sm font-bold text-[var(--ok)] whitespace-nowrap">
                      {formatPeso(item.net_pay)}
                    </td>
                    <td className="px-2.5 py-3 text-right font-mono text-[var(--ink-muted)] whitespace-nowrap">
                      +{formatPeso(item.thirteenth_month_accrual)}
                    </td>
                    <td className="px-2.5 py-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setPayslip(item)}
                        className="hris-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs"
                      >
                        <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                        View
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Printable Philippine Payslip Modal */}
      {payslip && selectedRun && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="payslip-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
        >
          <div className="hris-panel max-h-[92vh] w-full max-w-xl overflow-y-auto p-6 shadow-2xl">
            <div className="no-print flex items-center justify-between border-b border-[var(--border)] pb-3">
              <h3 id="payslip-modal-title" className="text-base font-bold text-[var(--ink)]">
                Employee Payslip Preview
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="hris-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
                >
                  <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                  Print / Save PDF
                </button>
                <button
                  type="button"
                  onClick={() => setPayslip(null)}
                  aria-label="Close payslip preview"
                  className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="mt-4 space-y-4 text-sm text-[var(--ink)]">
              <div className="flex items-start justify-between border-b border-[var(--border)] pb-3">
                <div>
                  <h4 className="text-lg font-bold text-[var(--ink)]">
                    {settings?.company_name ?? 'FLOW Lounge & Bar'}
                  </h4>
                  <p className="text-xs text-[var(--ink-muted)]">{settings?.company_address}</p>
                  <p className="text-xs font-mono text-[var(--ink-muted)]">
                    TIN: {settings?.company_tin}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                    PAYSLIP
                  </p>
                  <p className="font-mono text-xs text-[var(--ink-secondary)]">
                    {selectedRun.period_start} to {selectedRun.period_end}
                  </p>
                  <p className="text-xs text-[var(--ink-muted)]">Pay Date: {selectedRun.pay_date}</p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 rounded-lg bg-[var(--surface-subtle)] p-3 text-xs">
                <div>
                  <span className="text-[var(--ink-muted)]">Employee:</span>{' '}
                  <span className="font-semibold text-[var(--ink)]">{payslip.employee_name}</span>
                </div>
                <div>
                  <span className="text-[var(--ink-muted)]">Code:</span>{' '}
                  <span className="font-mono font-semibold">{payslip.employee_code}</span>
                </div>
                <div>
                  <span className="text-[var(--ink-muted)]">Department:</span> {payslip.department}
                </div>
                <div>
                  <span className="text-[var(--ink-muted)]">Position:</span> {payslip.position}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="rounded-lg border border-[var(--border)] p-3.5 space-y-1.5 text-xs">
                  <p className="font-bold uppercase tracking-wider text-[var(--ink-muted)] mb-2">
                    Earnings
                  </p>
                  <div className="flex justify-between">
                    <span>
                      Basic ({payslip.days_worked}d / {payslip.regular_hours}h
                      {(payslip.paid_leave_days ?? 0) > 0 ? ` + ${payslip.paid_leave_days}d leave` : ''})
                    </span>
                    <span className="font-mono">{formatPeso(payslip.basic_pay)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Overtime ({payslip.overtime_hours}h)</span>
                    <span className="font-mono">{formatPeso(payslip.overtime_pay)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Night Diff ({payslip.night_diff_hours}h)</span>
                    <span className="font-mono">{formatPeso(payslip.night_diff_pay)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Holiday Pay</span>
                    <span className="font-mono">{formatPeso(payslip.holiday_pay)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Allowance</span>
                    <span className="font-mono">{formatPeso(payslip.allowance_pay)}</span>
                  </div>
                  {payslip.late_undertime_deduction > 0 && (
                    <div className="flex justify-between text-[var(--danger)]">
                      <span>
                        {(payslip.absent_days ?? 0) > 0
                          ? `Absence (${payslip.absent_days}d) / Late / UT`
                          : 'Late / Undertime'}
                      </span>
                      <span className="font-mono">
                        -{formatPeso(payslip.late_undertime_deduction)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between border-t border-[var(--border)] pt-2 font-bold">
                    <span>Gross Pay</span>
                    <span className="font-mono">{formatPeso(payslip.gross_pay)}</span>
                  </div>
                </div>

                <div className="rounded-lg border border-[var(--border)] p-3.5 space-y-1.5 text-xs">
                  <p className="font-bold uppercase tracking-wider text-[var(--ink-muted)] mb-2">
                    Statutory Deductions
                  </p>
                  <div className="flex justify-between">
                    <span>SSS (EE)</span>
                    <span className="font-mono">{formatPeso(payslip.sss_ee)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>PhilHealth (EE)</span>
                    <span className="font-mono">{formatPeso(payslip.philhealth_ee)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Pag-IBIG / HDMF (EE)</span>
                    <span className="font-mono">{formatPeso(payslip.pagibig_ee)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>BIR Withholding Tax</span>
                    <span className="font-mono">{formatPeso(payslip.withholding_tax)}</span>
                  </div>
                  <div className="flex justify-between border-t border-[var(--border)] pt-2 font-bold text-[var(--danger)]">
                    <span>Total Deductions</span>
                    <span className="font-mono">-{formatPeso(payslip.total_deductions)}</span>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between rounded-lg border border-[var(--ok-border)] bg-[var(--ok-soft)] px-4 py-3.5">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-[var(--ok)]">
                    Net Take-Home Pay
                  </p>
                  <p className="text-[11px] text-[var(--ink-secondary)]">
                    13th-Month Accrual: {formatPeso(payslip.thirteenth_month_accrual)}
                  </p>
                </div>
                <p className="font-mono text-2xl font-bold text-[var(--ok)]">
                  {formatPeso(payslip.net_pay)}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={deleteRunId !== null}
        variant="danger"
        title="Delete Draft Payroll Run?"
        message="This will permanently delete this draft payroll run and its computed payslip lines. Attendance logs will not be affected."
        confirmLabel="Delete Draft"
        onConfirm={confirmDeleteRun}
        onCancel={() => setDeleteRunId(null)}
      />
    </div>
  );
}
