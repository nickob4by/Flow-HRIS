import { useEffect, useMemo, useState } from 'react';
import { Calculator, X } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { formatPeso } from '../../lib/format';
import {
  computeEemr,
  computeEquivalentDailyRate,
  computeFinalPay,
  computeMaternitySalaryDifferential,
  computeRetirementPay,
  computeSeparationPay,
  computeSilCashConversion,
  resolveAnnualFactor,
  round2,
  type SeparationCause,
} from '../../../server/phPayroll';
import type { Employee } from '../../../server/types';

interface DoleFinalPayModalProps {
  open: boolean;
  onClose: () => void;
}

type PostEmploymentMode = 'none' | 'separation' | 'retirement';

function computeTenure(hireDateIso: string): { years: number; months: number } {
  if (!hireDateIso) return { years: 0, months: 0 };
  const start = new Date(`${hireDateIso}T00:00:00Z`);
  if (!Number.isFinite(start.getTime())) return { years: 0, months: 0 };
  const now = new Date();
  let totalMonths =
    (now.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    (now.getUTCMonth() - start.getUTCMonth());
  if (now.getUTCDate() < start.getUTCDate()) totalMonths -= 1;
  totalMonths = Math.max(0, totalMonths);
  return { years: Math.floor(totalMonths / 12), months: totalMonths % 12 };
}

export function DoleFinalPayModal({ open, onClose }: DoleFinalPayModalProps) {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [selectedEmpId, setSelectedEmpId] = useState<string>('');
  const [dailyRate, setDailyRate] = useState('645');
  const [monthlySalary, setMonthlySalary] = useState('16770');
  const [yearsOfService, setYearsOfService] = useState('1');
  const [remainingMonths, setRemainingMonths] = useState('0');
  const [unusedSilDays, setUnusedSilDays] = useState('5');
  const [prorateSilMonths, setProrateSilMonths] = useState('');
  const [ytdBasicEarned, setYtdBasicEarned] = useState('0');
  const [unpaidWages, setUnpaidWages] = useState('0');
  const [authorizedDeductions, setAuthorizedDeductions] = useState('0');
  const [mode, setMode] = useState<PostEmploymentMode>('none');
  const [sepCause, setSepCause] = useState<SeparationCause>('redundancy_or_lsd');
  const [sssMaternityBenefit, setSssMaternityBenefit] = useState('0');

  useEffect(() => {
    if (!open) return;
    apiFetch<{ employees: Employee[] }>('/api/admin/employees', { auth: true })
      .then((d) => setEmployees(d.employees ?? []))
      .catch(() => {});
  }, [open]);

  const handleSelectEmployee = (idStr: string) => {
    setSelectedEmpId(idStr);
    const emp = employees.find((e) => String(e.id) === idStr);
    if (!emp) return;
    const factor = resolveAnnualFactor(emp.annual_factor);
    const defaultDays = emp.rest_days_per_week === 2 ? 22 : 26;
    const adr =
      emp.pay_basis === 'daily'
        ? emp.base_rate
        : factor
          ? computeEquivalentDailyRate(emp.base_rate, factor)
          : emp.base_rate / defaultDays;
    const eemr =
      emp.pay_basis === 'monthly'
        ? emp.base_rate
        : factor
          ? computeEemr(emp.base_rate, factor)
          : emp.base_rate * defaultDays;
    const tenure = computeTenure(emp.hire_date);
    setDailyRate(String(round2(adr)));
    setMonthlySalary(String(round2(eemr)));
    setYearsOfService(String(tenure.years));
    setRemainingMonths(String(tenure.months));
    setUnusedSilDays(String(emp.sil_credits ?? 0));
  };

  const calc = useMemo(() => {
    const adr = Math.max(0, Number(dailyRate) || 0);
    const monthly = Math.max(0, Number(monthlySalary) || 0);
    const yrs = Math.max(0, Number(yearsOfService) || 0);
    const mos = Math.max(0, Number(remainingMonths) || 0);
    const silDays = Math.max(0, Number(unusedSilDays) || 0);
    const prorateMos = prorateSilMonths.trim() !== '' ? Number(prorateSilMonths) : undefined;

    const silCash = computeSilCashConversion(adr, silDays, prorateMos);
    const thirteenthMonth = round2(Math.max(0, Number(ytdBasicEarned) || 0) / 12);
    const sep = computeSeparationPay(monthly, yrs, mos, sepCause);
    const ret = computeRetirementPay(adr, yrs, mos);
    const mat = computeMaternitySalaryDifferential(adr, Number(sssMaternityBenefit) || 0, 105);

    const postEmploymentPay =
      mode === 'separation' ? sep.amount : mode === 'retirement' ? ret.total : 0;

    const finalPay = computeFinalPay({
      unpaidEarnedWages: Number(unpaidWages) || 0,
      proratedThirteenthMonth: thirteenthMonth,
      silCashConversion: silCash,
      separationOrRetirementPay: postEmploymentPay,
      authorizedDeductions: Number(authorizedDeductions) || 0,
    });

    return { adr, silCash, thirteenthMonth, sep, ret, mat, postEmploymentPay, finalPay };
  }, [
    dailyRate,
    monthlySalary,
    yearsOfService,
    remainingMonths,
    unusedSilDays,
    prorateSilMonths,
    ytdBasicEarned,
    unpaidWages,
    authorizedDeductions,
    mode,
    sepCause,
    sssMaternityBenefit,
  ]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="dole-final-pay-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    >
      <div className="hris-panel flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Calculator className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            <div>
              <h3 id="dole-final-pay-title" className="text-sm font-bold text-[var(--ink)]">
                DOLE Statutory Benefits &amp; Final Pay Calculator
              </h3>
              <p className="text-xs text-[var(--ink-muted)]">
                P.D. 851 · Art. 95 SIL · R.A. 11210 Maternity · Art. 298/299 Separation · Art. 302 Retirement (22.5d) · LA 06-20
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close calculator"
            className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Pre-fill from Employee
              </label>
              <select
                value={selectedEmpId}
                onChange={(e) => handleSelectEmployee(e.target.value)}
                className="hris-input mt-1 w-full px-3 py-2 text-sm"
              >
                <option value="">Manual entry</option>
                {employees.map((e) => (
                  <option key={e.id} value={String(e.id)}>
                    {e.employee_code} — {e.full_name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Latest Daily Rate (ADR)
              </label>
              <input
                type="number"
                step="0.01"
                value={dailyRate}
                onChange={(e) => setDailyRate(e.target.value)}
                className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Latest Monthly Salary / EEMR
              </label>
              <input
                type="number"
                step="0.01"
                value={monthlySalary}
                onChange={(e) => setMonthlySalary(e.target.value)}
                className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Unpaid Earned Wages
              </label>
              <input
                type="number"
                step="0.01"
                value={unpaidWages}
                onChange={(e) => setUnpaidWages(e.target.value)}
                className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                YTD Basic Earned (13th Mo)
              </label>
              <input
                type="number"
                step="0.01"
                value={ytdBasicEarned}
                onChange={(e) => setYtdBasicEarned(e.target.value)}
                className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Unused SIL Days
              </label>
              <input
                type="number"
                step="0.25"
                value={unusedSilDays}
                onChange={(e) => setUnusedSilDays(e.target.value)}
                className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Or Pro-Rate SIL (Mos)
              </label>
              <input
                type="number"
                min="0"
                max="12"
                placeholder="Blank = unused days"
                value={prorateSilMonths}
                onChange={(e) => setProrateSilMonths(e.target.value)}
                className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
              />
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wide text-[var(--ink-secondary)]">
                Separation / Retirement Pay (≥6 mos rounds up to 1 yr)
              </span>
              <div className="flex gap-1.5">
                {(
                  [
                    { id: 'none', label: 'None' },
                    { id: 'separation', label: 'Separation (Art. 298/299)' },
                    { id: 'retirement', label: 'Retirement (22.5d)' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setMode(opt.id)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                      mode === opt.id
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink)]'
                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {mode !== 'none' && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                    Years of Service
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={yearsOfService}
                    onChange={(e) => setYearsOfService(e.target.value)}
                    className="hris-input mt-1 w-full px-3 py-1.5 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                    Additional Months
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="11"
                    value={remainingMonths}
                    onChange={(e) => setRemainingMonths(e.target.value)}
                    className="hris-input mt-1 w-full px-3 py-1.5 font-mono text-sm"
                  />
                </div>
                {mode === 'separation' && (
                  <div>
                    <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                      Authorized Cause
                    </label>
                    <select
                      value={sepCause}
                      onChange={(e) => setSepCause(e.target.value as SeparationCause)}
                      className="hris-input mt-1 w-full px-2.5 py-1.5 text-xs"
                    >
                      <option value="redundancy_or_lsd">Redundancy / Labor-Saving (1 mo/yr)</option>
                      <option value="retrenchment_closure_disease">
                        Retrenchment / Closure / Disease (½ mo/yr)
                      </option>
                    </select>
                  </div>
                )}
              </div>
            )}

            {mode === 'retirement' && (
              <p className="text-xs text-[var(--ink-muted)]">
                Credited Years: <strong className="text-[var(--ink)]">{calc.ret.creditedYears}</strong> ·
                15d Basic: <span className="font-mono">{formatPeso(calc.ret.basicComponent)}</span> +
                5d SIL: <span className="font-mono">{formatPeso(calc.ret.silComponent)}</span> +
                2.5d 13th Mo: <span className="font-mono">{formatPeso(calc.ret.thirteenthMonthComponent)}</span>
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Authorized Deductions (Loans / Clearances)
              </label>
              <input
                type="number"
                step="0.01"
                value={authorizedDeductions}
                onChange={(e) => setAuthorizedDeductions(e.target.value)}
                className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                R.A. 11210 Maternity SSS Benefit (105d Diff Check)
              </label>
              <input
                type="number"
                step="0.01"
                value={sssMaternityBenefit}
                onChange={(e) => setSssMaternityBenefit(e.target.value)}
                className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
              />
              {Number(sssMaternityBenefit) > 0 && (
                <p className="mt-1 text-xs text-[var(--ink-muted)]">
                  105d Full Pay ({formatPeso(calc.mat.fullPay)}) − SSS ={' '}
                  <strong className="font-mono text-[var(--ink)]">
                    {formatPeso(calc.mat.salaryDifferential)}
                  </strong>{' '}
                  salary differential
                </p>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)]/30 p-4">
            <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
              <div>
                <p className="text-[var(--ink-muted)]">Pro-rated 13th Month</p>
                <p className="font-mono font-semibold text-[var(--ink)]">
                  {formatPeso(calc.thirteenthMonth)}
                </p>
              </div>
              <div>
                <p className="text-[var(--ink-muted)]">SIL Cash Conversion</p>
                <p className="font-mono font-semibold text-[var(--ink)]">
                  {formatPeso(calc.silCash)}
                </p>
              </div>
              <div>
                <p className="text-[var(--ink-muted)]">Separation / Retirement</p>
                <p className="font-mono font-semibold text-[var(--ink)]">
                  {formatPeso(calc.postEmploymentPay)}
                </p>
              </div>
              <div>
                <p className="text-[var(--ink-muted)]">Net Final Pay (LA 06-20)</p>
                <p className="font-mono text-base font-bold text-[var(--accent)]">
                  {formatPeso(calc.finalPay.netFinalPay)}
                </p>
              </div>
            </div>
            <p className="mt-2 text-[11px] text-[var(--ink-muted)]">
              DOLE Labor Advisory No. 06-20: Final pay must be released within 30 calendar days from the date of separation.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
