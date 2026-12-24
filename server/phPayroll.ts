import type {
  AttendanceLog,
  CompanySettings,
  Employee,
  Holiday,
  LeaveRequest,
  OtherDeduction,
  OvertimeRequest,
  PayFrequency,
  ShiftSchedule,
} from './types.ts';

const PAID_LEAVE_TYPES = new Set(['VL', 'SL', 'SIL', 'Solo Parent', 'Paternity']);

export const DOLE_ANNUAL_FACTORS = [
  { factor: 365, label: '365 — Monthly-paid (all days of the year)' },
  { factor: 395, label: '395 — Daily-paid (works all days incl. rest & holidays)' },
  { factor: 313, label: '313 — Daily-paid (6-day week, special days paid)' },
  { factor: 305, label: '305 — Daily-paid (6-day week, special days unpaid)' },
  { factor: 261, label: '261 — Daily-paid (5-day week, special days paid)' },
  { factor: 253, label: '253 — Daily-paid (5-day week, special days unpaid)' },
] as const;

export function resolveAnnualFactor(
  annualFactor: number | null | undefined
): number | null {
  const n = Number(annualFactor);
  if (Number.isFinite(n) && n >= 100 && n <= 400) return n;
  return null;
}

/** DOLE BWC Estimated Equivalent Monthly Rate: EEMR = (ADR × Annual Factor) / 12 */
export function computeEemr(dailyRate: number, annualFactor: number): number {
  if (dailyRate <= 0 || annualFactor <= 0) return 0;
  return round2((dailyRate * annualFactor) / 12);
}

/** DOLE BWC Equivalent Daily Rate from Monthly Salary: ADR = (Monthly Basic × 12) / Annual Factor */
export function computeEquivalentDailyRate(monthlySalary: number, annualFactor: number): number {
  if (monthlySalary <= 0 || annualFactor <= 0) return 0;
  return (monthlySalary * 12) / annualFactor;
}

export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(ms)) return isoDate;
  return new Date(ms + deltaDays * 86400000).toISOString().slice(0, 10);
}

function expandIsoDateRange(start: string, end: string): string[] {
  const startMs = Date.parse(`${start}T00:00:00Z`);
  const endMs = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return [];
  const dates: string[] = [];
  for (let ms = startMs; ms <= endMs && dates.length < 62; ms += 86400000) {
    dates.push(new Date(ms).toISOString().slice(0, 10));
  }
  return dates;
}

const PHT_OFFSET_MS = 8 * 60 * 60 * 1000;

/** Format a Date in Asia/Manila (UTC+8) as YYYY-MM-DD */
export function toPhtDate(date: Date = new Date()): string {
  const shifted = new Date(date.getTime() + PHT_OFFSET_MS);
  return shifted.toISOString().slice(0, 10);
}

/** Parse a YYYY-MM-DD + HH:MM in Asia/Manila (UTC+8) into an epoch ms timestamp */
function parsePhtDateTime(dateStr: string, hhmm: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  return Date.UTC(y, m - 1, d, hh - 8, mm, 0, 0);
}

/** Compute overlap in minutes between [aStart, aEnd] and [bStart, bEnd] */
function overlapMinutes(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  const start = Math.max(aStart, bStart);
  const end = Math.min(aEnd, bEnd);
  return Math.max(0, (end - start) / 60000);
}

/**
 * Compute DOLE Night Shift Differential hours (10:00 PM – 6:00 AM PHT)
 * across a work interval, subtracting any break that falls inside the night window.
 */
function computeNightDiffHours(
  workDate: string,
  startMs: number,
  endMs: number,
  breakOutMs: number | null,
  breakInMs: number | null
): number {
  if (endMs <= startMs) return 0;

  // Check night windows around workDate: (workDate-1 22:00..workDate 06:00) and (workDate 22:00..workDate+1 06:00)
  const dayStartUtc = parsePhtDateTime(workDate, '00:00');
  const prevNightStart = dayStartUtc - 2 * 3600 * 1000; // prev day 22:00 PHT
  const prevNightEnd = dayStartUtc + 6 * 3600 * 1000; // workDate 06:00 PHT
  const curNightStart = dayStartUtc + 22 * 3600 * 1000; // workDate 22:00 PHT
  const curNightEnd = dayStartUtc + 30 * 3600 * 1000; // next day 06:00 PHT

  let ndMins =
    overlapMinutes(startMs, endMs, prevNightStart, prevNightEnd) +
    overlapMinutes(startMs, endMs, curNightStart, curNightEnd);

  if (breakOutMs && breakInMs && breakInMs > breakOutMs) {
    const breakNdMins =
      overlapMinutes(breakOutMs, breakInMs, prevNightStart, prevNightEnd) +
      overlapMinutes(breakOutMs, breakInMs, curNightStart, curNightEnd);
    ndMins = Math.max(0, ndMins - breakNdMins);
  }

  return round2(ndMins / 60);
}

/**
 * Overtime threshold rule:
 * - Remainder minutes below 15m past each hour are not counted (e.g. 14m -> 0h, 1h 14m -> 1h).
 * - Once remainder minutes reach 15m or more, exact minutes are counted (e.g. 15m -> 0.25h, 1h 20m -> 1.33h).
 */
export function computeCountableOvertimeHours(rawOvertimeMins: number): number {
  const mins = Math.max(0, Math.round(rawOvertimeMins));
  const wholeHours = Math.floor(mins / 60);
  const remMins = mins % 60;
  const effectiveMins = remMins >= 15 ? mins : wholeHours * 60;
  return round2(effectiveMins / 60);
}

export interface ComputedAttendance {
  break_minutes: number;
  regular_hours: number;
  overtime_hours: number;
  night_diff_hours: number;
  overtime_night_diff_hours: number;
  late_minutes: number;
  undertime_minutes: number;
  status: string;
}

export function computeAttendanceMetrics(
  workDate: string,
  timeInIso: string | null,
  breakOutIso: string | null,
  breakInIso: string | null,
  timeOutIso: string | null,
  employee: Pick<Employee, 'shift_start' | 'shift_end'>,
  settings: Pick<
    CompanySettings,
    'standard_hours_per_day' | 'late_grace_minutes' | 'allowed_break_minutes'
  > & { auto_deduct_break?: number }
): ComputedAttendance {
  if (!timeInIso) {
    return {
      break_minutes: 0,
      regular_hours: 0,
      overtime_hours: 0,
      night_diff_hours: 0,
      overtime_night_diff_hours: 0,
      late_minutes: 0,
      undertime_minutes: 0,
      status: 'Absent',
    };
  }

  const timeInMs = Date.parse(timeInIso);
  const breakOutMs = breakOutIso ? Date.parse(breakOutIso) : null;
  const breakInMs = breakInIso ? Date.parse(breakInIso) : null;
  const timeOutMs = timeOutIso ? Date.parse(timeOutIso) : null;

  // Shift scheduled start/end (supports overnight shifts where shift_end < shift_start)
  const schedStartMs = parsePhtDateTime(workDate, employee.shift_start || '09:00');
  let schedEndMs = parsePhtDateTime(workDate, employee.shift_end || '18:00');
  if (schedEndMs <= schedStartMs) {
    schedEndMs += 24 * 3600 * 1000;
  }

  const rawLateMins = Math.max(0, Math.round((timeInMs - schedStartMs) / 60000));
  const lateMinutes = rawLateMins > settings.late_grace_minutes ? rawLateMins : 0;

  let breakMinutes = 0;
  if (breakOutMs && breakInMs && breakInMs > breakOutMs) {
    breakMinutes = Math.round((breakInMs - breakOutMs) / 60000);
  }

  if (!timeOutMs) {
    const status = breakOutMs && !breakInMs ? 'On Break' : 'Clocked In';
    return {
      break_minutes: breakMinutes,
      regular_hours: 0,
      overtime_hours: 0,
      night_diff_hours: 0,
      overtime_night_diff_hours: 0,
      late_minutes: lateMinutes,
      undertime_minutes: 0,
      status,
    };
  }

  // Early time-in does not count toward paid hours, OT, or NSD; payroll starts at scheduled shift start.
  const effectiveTimeInMs = Math.max(timeInMs, schedStartMs);
  const grossMins = Math.max(0, Math.round((timeOutMs - effectiveTimeInMs) / 60000));
  // Auto-deduct unpaid meal break if enabled and employee worked >= 5 hours without punching a break
  if (
    settings.auto_deduct_break &&
    breakMinutes === 0 &&
    grossMins >= 300 &&
    settings.allowed_break_minutes > 0
  ) {
    breakMinutes = settings.allowed_break_minutes;
  }
  const netWorkMins = Math.max(0, grossMins - breakMinutes);
  const stdMins = Math.round(settings.standard_hours_per_day * 60);

  // DOLE Art. 84 / 113 / 116: No minimum-hour threshold; pay exact actual time rendered.
  const regularHours = round2(Math.min(netWorkMins, stdMins) / 60);
  // Count exact OT minutes once >= 15m past each hour; drop remainder < 15m (e.g. 14m -> 0h, 1h 14m -> 1h, 1h 20m -> 1.33h)
  const overtimeHours = computeCountableOvertimeHours(Math.max(0, netWorkMins - stdMins));

  // Strict DOLE pro-rata invariant: combined late + undertime can NEVER exceed actual unworked minutes
  // (stdMins - netWorkMins), preventing forfeiture of earned partial-day hours (e.g. 0.2h worked).
  const unworkedMins = Math.max(0, stdMins - netWorkMins);
  const effectiveLateMinutes = Math.min(lateMinutes, unworkedMins);
  const undertimeMinutes = Math.max(0, unworkedMins - effectiveLateMinutes);

  const effectiveBreakOutMs =
    breakOutMs !== null ? Math.max(breakOutMs, effectiveTimeInMs) : null;
  const effectiveBreakInMs = breakInMs !== null ? Math.min(breakInMs, timeOutMs) : null;

  const nightDiffHours = computeNightDiffHours(
    workDate,
    effectiveTimeInMs,
    timeOutMs,
    effectiveBreakOutMs,
    effectiveBreakInMs
  );

  let overtimeNightDiffHours = 0;
  if (overtimeHours > 0 && timeOutMs > effectiveTimeInMs) {
    // Determine when the OT portion begins (after stdMins of net work from effective start)
    const rawStdBoundaryMs = effectiveTimeInMs + stdMins * 60000;
    const breakBeforeBoundary =
      effectiveBreakOutMs &&
      effectiveBreakInMs &&
      effectiveBreakInMs > effectiveBreakOutMs &&
      effectiveBreakOutMs < rawStdBoundaryMs
        ? Math.min(breakMinutes, Math.round((effectiveBreakInMs - effectiveBreakOutMs) / 60000))
        : !breakOutMs && breakMinutes > 0
          ? breakMinutes
          : 0;
    const otStartMs = Math.min(
      timeOutMs,
      effectiveTimeInMs + (stdMins + breakBeforeBoundary) * 60000
    );
    overtimeNightDiffHours = Math.min(
      nightDiffHours,
      computeNightDiffHours(workDate, otStartMs, timeOutMs, effectiveBreakOutMs, effectiveBreakInMs)
    );
  }

  const status = effectiveLateMinutes > 0 ? 'Late' : 'Present';

  return {
    break_minutes: breakMinutes,
    regular_hours: regularHours,
    overtime_hours: overtimeHours,
    night_diff_hours: nightDiffHours,
    overtime_night_diff_hours: overtimeNightDiffHours,
    late_minutes: effectiveLateMinutes,
    undertime_minutes: undertimeMinutes,
    status,
  };
}

/**
 * 2025 Philippine SSS Contribution (15% total = 5% EE / 10% ER)
 * Official Monthly Salary Credit (MSC) brackets: ₱5,000 minimum up to ₱35,000 maximum
 * in ₱500 steps with bracket boundaries at X,250 (e.g. ₱5,250 -> ₱5,500 MSC, ₱34,750+ -> ₱35,000 MSC).
 */
export function computeMonthlySSS(monthlySalary: number): { ee: number; er: number } {
  if (monthlySalary <= 0) return { ee: 0, er: 0 };
  const clamped = Math.min(
    35000,
    Math.max(5000, Math.floor((monthlySalary + 250) / 500) * 500)
  );
  return {
    ee: round2(clamped * 0.05),
    er: round2(clamped * 0.1),
  };
}

/**
 * 2025 Philippine PhilHealth Contribution (5% total = 2.5% EE / 2.5% ER)
 * Floor: ₱10,000, Ceiling: ₱100,000.
 */
export function computeMonthlyPhilHealth(monthlySalary: number): { ee: number; er: number } {
  if (monthlySalary <= 0) return { ee: 0, er: 0 };
  const base = Math.min(100000, Math.max(10000, monthlySalary));
  return {
    ee: round2(base * 0.025),
    er: round2(base * 0.025),
  };
}

/**
 * 2025 Philippine Pag-IBIG (HDMF) Contribution
 * 2% EE / 2% ER capped at ₱10,000 MFS = max ₱200 EE / ₱200 ER per month.
 */
export function computeMonthlyPagIbig(monthlySalary: number): { ee: number; er: number } {
  if (monthlySalary <= 0) return { ee: 0, er: 0 };
  const base = Math.min(10000, monthlySalary);
  const rate = monthlySalary <= 1500 ? 0.01 : 0.02;
  return {
    ee: round2(base * rate),
    er: round2(base * 0.02),
  };
}

/**
 * Philippine BIR TRAIN Law Withholding Tax (effective 2023–present)
 * Computes tax from annualized taxable income and divides by periods/year.
 */
export function computeWithholdingTax(
  periodTaxableIncome: number,
  frequency: PayFrequency
): number {
  if (periodTaxableIncome <= 0) return 0;
  const periodsPerYear = frequency === 'weekly' ? 52 : frequency === 'monthly' ? 12 : 24;
  const annual = periodTaxableIncome * periodsPerYear;

  let annualTax = 0;
  if (annual <= 250000) {
    annualTax = 0;
  } else if (annual <= 400000) {
    annualTax = (annual - 250000) * 0.15;
  } else if (annual <= 800000) {
    annualTax = 22500 + (annual - 400000) * 0.2;
  } else if (annual <= 2000000) {
    annualTax = 102500 + (annual - 800000) * 0.25;
  } else if (annual <= 8000000) {
    annualTax = 402500 + (annual - 2000000) * 0.3;
  } else {
    annualTax = 2202500 + (annual - 8000000) * 0.35;
  }

  return round2(annualTax / periodsPerYear);
}

export interface ComputedPayrollLine {
  employee_id: number;
  employee_name: string;
  employee_code: string;
  department: string;
  position: string;
  pay_basis: Employee['pay_basis'];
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
  apply_sss: number;
  apply_philhealth: number;
  apply_pagibig: number;
  sss_ee: number;
  sss_er: number;
  philhealth_ee: number;
  philhealth_er: number;
  pagibig_ee: number;
  pagibig_er: number;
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
  thirteenth_month_accrual: number;
  adjustment_notes: string;
  is_adjusted: number;
}

export interface CutoffStatutoryBreakdown {
  sss_ee: number;
  sss_er: number;
  philhealth_ee: number;
  philhealth_er: number;
  pagibig_ee: number;
  pagibig_er: number;
}

export function computeCutoffStatutory(
  payBasis: Employee['pay_basis'],
  baseRate: number,
  restDaysPerWeek: number | null | undefined,
  settings: Pick<CompanySettings, 'pay_frequency' | 'working_days_per_month'>,
  payFrequencyOverride?: PayFrequency,
  annualFactorOverride?: number | null
): CutoffStatutoryBreakdown {
  const workDaysPerMonth =
    restDaysPerWeek === 2
      ? 22
      : restDaysPerWeek === 1
        ? 26
        : settings.working_days_per_month || 22;
  const resolvedFactor = resolveAnnualFactor(annualFactorOverride);
  const estimatedMonthlyBasic =
    payBasis === 'monthly'
      ? baseRate
      : resolvedFactor
        ? computeEemr(baseRate, resolvedFactor)
        : baseRate * workDaysPerMonth;
  const frequency = payFrequencyOverride ?? settings.pay_frequency;
  const periodDivisor = frequency === 'weekly' ? 4 : frequency === 'monthly' ? 1 : 2;

  const sss = computeMonthlySSS(estimatedMonthlyBasic);
  const philhealth = computeMonthlyPhilHealth(estimatedMonthlyBasic);
  const pagibig = computeMonthlyPagIbig(estimatedMonthlyBasic);

  return {
    sss_ee: round2(sss.ee / periodDivisor),
    sss_er: round2(sss.er / periodDivisor),
    philhealth_ee: round2(philhealth.ee / periodDivisor),
    philhealth_er: round2(philhealth.er / periodDivisor),
    pagibig_ee: round2(pagibig.ee / periodDivisor),
    pagibig_er: round2(pagibig.er / periodDivisor),
  };
}

export function normalizeOtherDeductions(raw: unknown): OtherDeduction[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out: OtherDeduction[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as { name?: unknown; amount?: unknown };
    const name = String(obj.name ?? '').trim().slice(0, 100);
    const amount = round2(Math.max(0, Number(obj.amount) || 0));
    if (!name && amount === 0) continue;
    if (amount > 0 && name) {
      out.push({ name, amount });
    }
  }
  return out;
}

export interface PayrollItemAdjustmentInput {
  cash_incentive: number;
  apply_sss: boolean;
  apply_philhealth: boolean;
  apply_pagibig: boolean;
  sss_loan: number;
  pagibig_loan: number;
  cash_borrow: number;
  cash_advance: number;
  other_deductions?: OtherDeduction[];
  adjustment_notes: string;
}

export interface RecomputedPayrollItemAmounts {
  cash_incentive: number;
  gross_pay: number;
  apply_sss: number;
  apply_philhealth: number;
  apply_pagibig: number;
  sss_ee: number;
  sss_er: number;
  philhealth_ee: number;
  philhealth_er: number;
  pagibig_ee: number;
  pagibig_er: number;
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
  uncovered_deductions: number;
  adjustment_notes: string;
}

export function applyPayrollItemAdjustments(
  item: {
    pay_basis: Employee['pay_basis'];
    base_rate: number;
    basic_pay: number;
    overtime_pay: number;
    night_diff_pay: number;
    holiday_pay: number;
    allowance_pay: number;
    late_undertime_deduction: number;
  },
  adjustments: PayrollItemAdjustmentInput,
  restDaysPerWeek: number | null | undefined,
  settings: Pick<
    CompanySettings,
    'pay_frequency' | 'working_days_per_month' | 'deduct_sss' | 'deduct_philhealth' | 'deduct_pagibig'
  >,
  payFrequencyOverride?: PayFrequency
): RecomputedPayrollItemAmounts {
  const cashIncentive = round2(Math.max(0, Number(adjustments.cash_incentive) || 0));
  const sssLoan = round2(Math.max(0, Number(adjustments.sss_loan) || 0));
  const pagibigLoan = round2(Math.max(0, Number(adjustments.pagibig_loan) || 0));
  const cashBorrow = round2(Math.max(0, Number(adjustments.cash_borrow) || 0));
  const cashAdvance = round2(Math.max(0, Number(adjustments.cash_advance) || 0));
  const otherDeductions = normalizeOtherDeductions(adjustments.other_deductions ?? []);
  const otherTotal = round2(otherDeductions.reduce((s, d) => s + d.amount, 0));

  const baseGross = Math.max(
    0,
    item.basic_pay +
      item.overtime_pay +
      item.night_diff_pay +
      item.holiday_pay +
      item.allowance_pay -
      item.late_undertime_deduction
  );
  const grossPay = round2(baseGross + cashIncentive);
  const hasEarnings = grossPay > 0;

  const statutory = computeCutoffStatutory(
    item.pay_basis,
    item.base_rate,
    restDaysPerWeek,
    settings,
    payFrequencyOverride
  );

  const applySss = adjustments.apply_sss ? 1 : 0;
  const applyPhilhealth = adjustments.apply_philhealth ? 1 : 0;
  const applyPagibig = adjustments.apply_pagibig ? 1 : 0;

  const sssEe = hasEarnings && settings.deduct_sss && applySss ? statutory.sss_ee : 0;
  const sssEr = hasEarnings && settings.deduct_sss && applySss ? statutory.sss_er : 0;
  const philhealthEe =
    hasEarnings && settings.deduct_philhealth && applyPhilhealth ? statutory.philhealth_ee : 0;
  const philhealthEr =
    hasEarnings && settings.deduct_philhealth && applyPhilhealth ? statutory.philhealth_er : 0;
  const pagibigEe =
    hasEarnings && settings.deduct_pagibig && applyPagibig ? statutory.pagibig_ee : 0;
  const pagibigEr =
    hasEarnings && settings.deduct_pagibig && applyPagibig ? statutory.pagibig_er : 0;

  const constantDeductions = round2(sssEe + philhealthEe + pagibigEe);
  const nonConstantDeductions = round2(
    sssLoan + pagibigLoan + cashBorrow + cashAdvance + otherTotal
  );
  const totalDeductions = round2(constantDeductions + nonConstantDeductions);
  const netPay = round2(Math.max(0, grossPay - totalDeductions));
  const uncoveredDeductions = round2(Math.max(0, totalDeductions - grossPay));

  return {
    cash_incentive: cashIncentive,
    gross_pay: grossPay,
    apply_sss: applySss,
    apply_philhealth: applyPhilhealth,
    apply_pagibig: applyPagibig,
    sss_ee: sssEe,
    sss_er: sssEr,
    philhealth_ee: philhealthEe,
    philhealth_er: philhealthEr,
    pagibig_ee: pagibigEe,
    pagibig_er: pagibigEr,
    withholding_tax: 0,
    constant_deductions: constantDeductions,
    sss_loan: sssLoan,
    pagibig_loan: pagibigLoan,
    cash_borrow: cashBorrow,
    cash_advance: cashAdvance,
    other_deductions: otherDeductions,
    non_constant_deductions: nonConstantDeductions,
    total_deductions: totalDeductions,
    net_pay: netPay,
    uncovered_deductions: uncoveredDeductions,
    adjustment_notes: String(adjustments.adjustment_notes ?? '').trim().slice(0, 500),
  };
}

export interface DoleDayMultipliers {
  /** Total multiplier for first 8 hours worked (day): 1.00, 1.30, 1.50, 2.00, or 2.60 */
  baseMult: number;
  /** Total multiplier for overtime hours (day): 1.25, 1.69, 1.95, 2.60, or 3.38 */
  otMult: number;
  /** Additional NSD rate applied on regular night hours (baseMult × nsdRate) */
  regNsdAddon: number;
  /** Additional NSD rate applied on overtime night hours (otMult × nsdRate) */
  otNsdAddon: number;
}

/**
 * DOLE Labor Code Articles 86, 87, 93, and 94 multiplicative premium matrix.
 */
export function getDoleDayMultipliers(
  holiday: Pick<Holiday, 'holiday_type'> | undefined,
  isRestDay: boolean,
  settings: Pick<
    CompanySettings,
    'overtime_multiplier' | 'night_diff_rate' | 'regular_holiday_multiplier' | 'special_holiday_multiplier'
  >
): DoleDayMultipliers {
  const ordOt = settings.overtime_multiplier || 1.25;
  const nsdRate = settings.night_diff_rate ?? 0.1;
  const regHol = settings.regular_holiday_multiplier || 2.0;
  const specHol = settings.special_holiday_multiplier || 1.3;

  let baseMult = 1.0;
  let otMult = ordOt;

  if (holiday && isRestDay) {
    // Regular Holiday on Rest Day = 260% (OT = 260% × 130% = 338%)
    // Special Non-Working Day on Rest Day = 150% (OT = 150% × 130% = 195%)
    baseMult = holiday.holiday_type === 'regular' ? regHol * 1.3 : specHol + 0.2;
    otMult = baseMult * 1.3;
  } else if (holiday) {
    // Regular Holiday = 200% (OT = 260%); Special Non-Working Day = 130% (OT = 169%)
    baseMult = holiday.holiday_type === 'regular' ? regHol : specHol;
    otMult = baseMult * 1.3;
  } else if (isRestDay) {
    // Scheduled Rest Day = 130% (OT = 130% × 130% = 169%)
    baseMult = 1.3;
    otMult = baseMult * 1.3;
  }

  return {
    baseMult,
    otMult,
    regNsdAddon: baseMult * nsdRate,
    otNsdAddon: otMult * nsdRate,
  };
}

export function computeEmployeePayroll(
  employee: Employee,
  logs: AttendanceLog[],
  holidays: Holiday[],
  settings: CompanySettings,
  schedules: ShiftSchedule[] = [],
  approvedOvertime: OvertimeRequest[] = [],
  approvedLeaves: LeaveRequest[] = [],
  period?: { start: string; end: string }
): ComputedPayrollLine {
  const holidayByDate = new Map<string, Holiday>();
  for (const h of holidays) {
    holidayByDate.set(h.holiday_date, h);
  }
  const scheduleByDate = new Map<string, ShiftSchedule>();
  for (const s of schedules) {
    scheduleByDate.set(s.work_date, s);
  }
  const approvedOtByDate = new Map<string, number>();
  for (const ot of approvedOvertime) {
    if (ot.status === 'approved') {
      approvedOtByDate.set(ot.work_date, (approvedOtByDate.get(ot.work_date) ?? 0) + ot.hours);
    }
  }

  const stdHours = settings.standard_hours_per_day || 8;
  // Per-employee rest days/week: 1 day off = 6-day workweek (26 days/mo), 2 days off = 5-day workweek (22 days/mo)
  const restDaysPerWeek = employee.rest_days_per_week === 2 ? 2 : employee.rest_days_per_week === 1 ? 1 : null;
  const workDaysPerMonth =
    restDaysPerWeek === 2
      ? 22
      : restDaysPerWeek === 1
        ? 26
        : settings.working_days_per_month || 22;

  // Derive daily & hourly rates (uses DOLE BWC Annual Factor when configured on the employee)
  const resolvedFactor = resolveAnnualFactor(employee.annual_factor);
  const dailyRate =
    employee.pay_basis === 'daily'
      ? employee.base_rate
      : resolvedFactor
        ? computeEquivalentDailyRate(employee.base_rate, resolvedFactor)
        : employee.base_rate / workDaysPerMonth;
  const hourlyRate = dailyRate / stdHours;
  const minuteRate = hourlyRate / 60;
  const estimatedMonthlyBasic =
    employee.pay_basis === 'monthly'
      ? employee.base_rate
      : resolvedFactor
        ? computeEemr(employee.base_rate, resolvedFactor)
        : employee.base_rate * workDaysPerMonth;

  // Build map of approved paid leave dates:
  // - approvedPaidLeaveDates: bounded to [period.start, effectiveEnd] for cutoff paid leave pay
  // - allApprovedPaidLeaveDates: includes lookback dates before period.start for holiday eligibility
  const approvedPaidLeaveDates = new Set<string>();
  const allApprovedPaidLeaveDates = new Set<string>();
  const todayPht = toPhtDate();
  const effectiveEnd = period
    ? period.end < todayPht
      ? period.end
      : todayPht
    : todayPht;
  for (const leave of approvedLeaves) {
    if (leave.status !== 'approved' || !PAID_LEAVE_TYPES.has(leave.leave_type)) continue;
    const lookbackEnd = leave.end_date > effectiveEnd ? effectiveEnd : leave.end_date;
    for (const d of expandIsoDateRange(leave.start_date, lookbackEnd)) {
      allApprovedPaidLeaveDates.add(d);
    }
    const rangeStart = period && leave.start_date < period.start ? period.start : leave.start_date;
    for (const d of expandIsoDateRange(rangeStart, lookbackEnd)) {
      approvedPaidLeaveDates.add(d);
    }
  }

  const allWorkedDates = new Set<string>();
  for (const log of logs) {
    if (!log.time_in || !log.time_out) continue;
    if (log.work_date <= effectiveEnd) {
      allWorkedDates.add(log.work_date);
    }
  }

  const hasPrePeriodSchedules = period ? schedules.some((s) => s.work_date < period.start) : false;
  const schedulesInPeriod = period
    ? schedules.filter((s) => s.work_date >= period.start && s.work_date <= period.end)
    : schedules;

  const isNonWorkDayForLookback = (iso: string): boolean => {
    if (holidayByDate.get(iso)?.holiday_type === 'regular') return true;
    const prevSched = scheduleByDate.get(iso);
    if (prevSched) return Boolean(prevSched.is_rest_day);
    const canInferWeekend =
      schedules.length === 0 || (period ? iso < period.start && !hasPrePeriodSchedules : false);
    if (canInferWeekend) {
      const dow = new Date(`${iso}T00:00:00Z`).getUTCDay();
      return restDaysPerWeek === 2 ? dow === 0 || dow === 6 : dow === 0;
    }
    return false;
  };

  // Employee is eligible for Regular Holiday pay/2x bonus ONLY if hired on or before the holiday
  // and present (worked or on approved paid leave) on the workday immediately preceding it
  // (skipping scheduled rest days and prior regular holidays, including across cutoff start).
  const isEligibleForRegularHolidayBonus = (holidayDate: string): boolean => {
    if (employee.hire_date && holidayDate < employee.hire_date) return false;
    for (let back = 1; back <= 7; back++) {
      const prevIso = shiftIsoDate(holidayDate, -back);
      if (allWorkedDates.has(prevIso) || allApprovedPaidLeaveDates.has(prevIso)) {
        return true;
      }
      if (!isNonWorkDayForLookback(prevIso)) {
        return false;
      }
    }
    return false;
  };

  let daysWorked = 0;
  let regularHours = 0;
  let overtimeHours = 0;
  let nightDiffHours = 0;
  let lateMinutes = 0;
  let undertimeMinutes = 0;
  let coveredUndertimeHours = 0;
  let coveredUndertimeMins = 0;
  let holidayPay = 0;
  let overtimePayRaw = 0;
  let nightDiffPayRaw = 0;
  const workedDates = new Set<string>();

  for (const log of logs) {
    if (!log.time_in || !log.time_out) continue;
    if (period && (log.work_date < period.start || log.work_date > period.end)) continue;
    daysWorked += 1;
    workedDates.add(log.work_date);
    regularHours += log.regular_hours;

    // DOLE Art. 88: Undertime on one day NEVER offsets overtime rendered on another day.
    const paidOtForDay = settings.require_approved_ot
      ? Math.min(log.overtime_hours, approvedOtByDate.get(log.work_date) ?? 0)
      : log.overtime_hours;
    overtimeHours += round2(paidOtForDay);
    nightDiffHours += log.night_diff_hours;

    // Enforce DOLE pro-rata invariant even on historical logs: daily late + UT cannot exceed unworked mins
    const stdMinsForDay = Math.round(stdHours * 60);
    const workedMinsForDay = Math.round(log.regular_hours * 60);
    const maxUnworkedMins = Math.max(0, stdMinsForDay - workedMinsForDay);
    const dayLateMins = Math.min(log.late_minutes, maxUnworkedMins);
    const dayUtMins = Math.min(log.undertime_minutes, Math.max(0, maxUnworkedMins - dayLateMins));
    lateMinutes += dayLateMins;
    undertimeMinutes += dayUtMins;

    // Optional paid leave credit coverage for undertime hours (VL / SL / SIL)
    const maxCoverableHours = Math.max(0, stdHours - log.regular_hours);
    let dayCoveredHours = 0;
    if (
      log.undertime_leave_type &&
      PAID_LEAVE_TYPES.has(log.undertime_leave_type) &&
      (log.undertime_leave_hours ?? 0) > 0
    ) {
      dayCoveredHours = Math.min(Number(log.undertime_leave_hours) || 0, maxCoverableHours);
    } else if (approvedPaidLeaveDates.has(log.work_date) && maxCoverableHours > 0) {
      dayCoveredHours = maxCoverableHours;
    }
    if (dayCoveredHours > 0) {
      coveredUndertimeHours += dayCoveredHours;
      coveredUndertimeMins += Math.min(dayUtMins + dayLateMins, Math.round(dayCoveredHours * 60));
    }

    const rawHoliday = holidayByDate.get(log.work_date);
    const holiday =
      rawHoliday &&
      (rawHoliday.holiday_type !== 'regular' || isEligibleForRegularHolidayBonus(rawHoliday.holiday_date))
        ? rawHoliday
        : undefined;
    const sched = scheduleByDate.get(log.work_date);
    const isRestDay = Boolean(sched && sched.is_rest_day);
    const mult = getDoleDayMultipliers(holiday, isRestDay, settings);

    // First 8 hours holiday / rest-day premium above 100% base
    if (mult.baseMult > 1) {
      holidayPay += log.regular_hours * hourlyRate * (mult.baseMult - 1);
    }
    // Multiplicative OT pay (125%, 169%, 195%, 260%, or 338%)
    if (paidOtForDay > 0) {
      overtimePayRaw += paidOtForDay * hourlyRate * mult.otMult;
    }
    // Multiplicative Night Shift Differential (regular NSD × baseMult + OT NSD × otMult)
    if (log.night_diff_hours > 0) {
      const rawOtNd = Math.min(log.night_diff_hours, Math.max(0, Number(log.overtime_night_diff_hours) || 0));
      const regNd = Math.max(0, log.night_diff_hours - rawOtNd);
      const paidOtNd =
        log.overtime_hours > 0 ? Math.min(rawOtNd, paidOtForDay) : 0;
      nightDiffPayRaw +=
        regNd * hourlyRate * mult.regNsdAddon +
        paidOtNd * hourlyRate * mult.otNsdAddon;
    }
  }

  // Period divisor for monthly-rated base pay & statutory contributions
  const periodDivisor =
    settings.pay_frequency === 'weekly'
      ? 4
      : settings.pay_frequency === 'monthly'
        ? 1
        : 2;

  // Compute Approved Paid Leave whole days (VL / SL / SIL / Solo Parent / Paternity) on unworked dates
  const paidLeaveDates = new Set<string>();
  for (const d of approvedPaidLeaveDates) {
    if (workedDates.has(d)) continue;
    if (scheduleByDate.get(d)?.is_rest_day) continue;
    if (holidayByDate.get(d)?.holiday_type === 'regular') continue;
    paidLeaveDates.add(d);
  }
  const paidLeaveWholeDays = paidLeaveDates.size;
  const paidLeaveDays = round2(paidLeaveWholeDays + coveredUndertimeHours / stdHours);

  // Unworked Regular Holidays within the cutoff that have already occurred up to effectiveEnd
  const unworkedRegularHolidays = holidays.filter(
    (h) =>
      h.holiday_type === 'regular' &&
      (!period || h.holiday_date >= period.start) &&
      h.holiday_date <= effectiveEnd &&
      !workedDates.has(h.holiday_date)
  );

  // Expected scheduled workdays elapsed so far in this cutoff (excluding Rest Days, Regular Holidays, and future dates)
  const fullPeriodWorkdays = Math.max(
    0,
    Math.round(workDaysPerMonth / periodDivisor) - unworkedRegularHolidays.length
  );
  let expectedWorkdays: number;
  if (schedulesInPeriod.length > 0) {
    expectedWorkdays = schedulesInPeriod.filter(
      (s) =>
        s.work_date <= effectiveEnd &&
        !s.is_rest_day &&
        holidayByDate.get(s.work_date)?.holiday_type !== 'regular'
    ).length;
  } else if (period && period.end > todayPht) {
    // Mid-cutoff without schedules: count elapsed workdays up to today based on restDaysPerWeek
    const elapsedDates = expandIsoDateRange(period.start, effectiveEnd).filter((d) => {
      const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
      const isWeekend = restDaysPerWeek === 2 ? dow === 0 || dow === 6 : dow === 0;
      return !isWeekend && holidayByDate.get(d)?.holiday_type !== 'regular';
    });
    expectedWorkdays = Math.min(fullPeriodWorkdays, elapsedDates.length);
  } else {
    expectedWorkdays = fullPeriodWorkdays;
  }

  const effectivePaidDays = daysWorked + paidLeaveWholeDays;

  // DOLE 100% Unworked Regular Holiday pay for Daily-Rated employees:
  // Eligible ONLY if hired on or before the holiday AND present (or on approved paid leave)
  // on the workday immediately preceding the holiday (skipping scheduled rest days / prior regular holidays).
  if (employee.pay_basis === 'daily' && effectivePaidDays > 0) {
    for (const h of unworkedRegularHolidays) {
      if (isEligibleForRegularHolidayBonus(h.holiday_date)) {
        holidayPay += dailyRate;
      }
    }
  }

  // Base Pay:
  // - Daily-rated: actual regular hours worked + leave-covered undertime hours + whole paid leave days
  // - Monthly-rated: fixed cutoff salary (0 if completely absent with no paid leave)
  const basicPay =
    effectivePaidDays === 0
      ? 0
      : employee.pay_basis === 'daily'
        ? round2((regularHours + coveredUndertimeHours) * hourlyRate + paidLeaveWholeDays * dailyRate)
        : round2(employee.base_rate / periodDivisor);

  // Monthly-rated unexcused absence (LWOP) + uncovered late/undertime deduction
  let absentDays = 0;
  let lateUndertimeDeduction = 0;
  if (employee.pay_basis === 'monthly' && effectivePaidDays > 0) {
    const regularWorkedDays =
      schedulesInPeriod.length > 0
        ? Array.from(workedDates).filter(
            (d) =>
              !scheduleByDate.get(d)?.is_rest_day &&
              holidayByDate.get(d)?.holiday_type !== 'regular'
          ).length
        : daysWorked;
    absentDays = Math.max(0, expectedWorkdays - (regularWorkedDays + paidLeaveWholeDays));
    const absenceDeduction = absentDays * dailyRate;
    const uncoveredLateUtMins = Math.max(0, lateMinutes + undertimeMinutes - coveredUndertimeMins);
    const lateUtOnly = uncoveredLateUtMins * minuteRate;
    lateUndertimeDeduction = round2(Math.min(basicPay, absenceDeduction + lateUtOnly));
  }

  const overtimePay = round2(overtimePayRaw);
  const nightDiffPay = round2(nightDiffPayRaw);
  const roundedHolidayPay = round2(holidayPay);

  // Prorate cutoff allowance based on attendance (worked + approved paid leave vs expected workdays)
  const targetAllowanceDays =
    expectedWorkdays > 0 ? expectedWorkdays : Math.max(1, Math.round(workDaysPerMonth / periodDivisor));
  const allowanceRatio =
    effectivePaidDays <= 0 ? 0 : Math.min(1, effectivePaidDays / targetAllowanceDays);
  const allowancePay = round2(employee.allowance_per_cutoff * allowanceRatio);

  const grossPay = round2(
    Math.max(
      0,
      basicPay +
        overtimePay +
        nightDiffPay +
        roundedHolidayPay +
        allowancePay -
        lateUndertimeDeduction
    )
  );

  // Constant statutory deductions (SSS, PhilHealth, Pag-IBIG) based on global + per-employee toggles
  const applySss = employee.has_sss ? 1 : 0;
  const applyPhilhealth = employee.has_philhealth ? 1 : 0;
  const applyPagibig = employee.has_pagibig ? 1 : 0;

  const hasEarnings = grossPay > 0;
  const sss =
    hasEarnings && settings.deduct_sss && applySss
      ? computeMonthlySSS(estimatedMonthlyBasic)
      : { ee: 0, er: 0 };
  const philhealth =
    hasEarnings && settings.deduct_philhealth && applyPhilhealth
      ? computeMonthlyPhilHealth(estimatedMonthlyBasic)
      : { ee: 0, er: 0 };
  const pagibig =
    hasEarnings && settings.deduct_pagibig && applyPagibig
      ? computeMonthlyPagIbig(estimatedMonthlyBasic)
      : { ee: 0, er: 0 };

  const sssEe = round2(sss.ee / periodDivisor);
  const sssEr = round2(sss.er / periodDivisor);
  const philhealthEe = round2(philhealth.ee / periodDivisor);
  const philhealthEr = round2(philhealth.er / periodDivisor);
  const pagibigEe = round2(pagibig.ee / periodDivisor);
  const pagibigEr = round2(pagibig.er / periodDivisor);

  const constantDeductions = round2(sssEe + philhealthEe + pagibigEe);
  const nonConstantDeductions = 0;
  const totalDeductions = round2(constantDeductions + nonConstantDeductions);
  const netPay = round2(Math.max(0, grossPay - totalDeductions));
  const thirteenthMonthAccrual = round2(Math.max(0, basicPay - lateUndertimeDeduction) / 12);

  return {
    employee_id: employee.id,
    employee_name: employee.full_name,
    employee_code: employee.employee_code,
    department: employee.department ?? '',
    position: employee.position,
    pay_basis: employee.pay_basis,
    base_rate: employee.base_rate,
    days_worked: daysWorked,
    absent_days: absentDays,
    paid_leave_days: paidLeaveDays,
    regular_hours: round2(regularHours),
    overtime_hours: round2(overtimeHours),
    night_diff_hours: round2(nightDiffHours),
    late_minutes: lateMinutes,
    undertime_minutes: undertimeMinutes,
    basic_pay: basicPay,
    overtime_pay: overtimePay,
    night_diff_pay: nightDiffPay,
    holiday_pay: roundedHolidayPay,
    allowance_pay: allowancePay,
    cash_incentive: 0,
    late_undertime_deduction: lateUndertimeDeduction,
    gross_pay: grossPay,
    apply_sss: applySss,
    apply_philhealth: applyPhilhealth,
    apply_pagibig: applyPagibig,
    sss_ee: sssEe,
    sss_er: sssEr,
    philhealth_ee: philhealthEe,
    philhealth_er: philhealthEr,
    pagibig_ee: pagibigEe,
    pagibig_er: pagibigEr,
    withholding_tax: 0,
    constant_deductions: constantDeductions,
    sss_loan: 0,
    pagibig_loan: 0,
    cash_borrow: 0,
    cash_advance: 0,
    other_deductions: [],
    non_constant_deductions: nonConstantDeductions,
    total_deductions: totalDeductions,
    net_pay: netPay,
    thirteenth_month_accrual: thirteenthMonthAccrual,
    adjustment_notes: '',
    is_adjusted: 0,
  };
}

export function round2(n: number): number {
  return Math.round((n + Math.sign(n) * Number.EPSILON) * 100) / 100;
}

// --- DOLE STATUTORY LEAVES & POST-EMPLOYMENT / FINAL PAY FORMULAS ---

/** Round years of service under DOLE rule: a fraction of at least 6 months = 1 whole year. */
export function roundServiceYearsDole(years: number, remainingMonths = 0): number {
  const wholeYears = Math.max(0, Math.floor(years));
  const extraMonths = Math.max(0, remainingMonths);
  return wholeYears + (extraMonths >= 6 ? 1 : 0);
}

/** Art. 95 SIL Cash Conversion: ADR × Unused SIL Days (or pro-rated (monthsWorked/12) × 5 × ADR). */
export function computeSilCashConversion(
  dailyRate: number,
  unusedSilDays: number,
  monthsWorkedForProration?: number
): number {
  if (dailyRate <= 0) return 0;
  if (typeof monthsWorkedForProration === 'number' && Number.isFinite(monthsWorkedForProration)) {
    const clampedMonths = Math.max(0, Math.min(12, monthsWorkedForProration));
    return round2((clampedMonths / 12) * 5 * dailyRate);
  }
  return round2(Math.max(0, unusedSilDays) * dailyRate);
}

/** R.A. 11210 Expanded Maternity Leave Salary Differential: Full Pay (105 days) - SSS Maternity Benefit. */
export function computeMaternitySalaryDifferential(
  dailyRate: number,
  sssMaternityBenefit: number,
  leaveDays = 105
): { fullPay: number; sssBenefit: number; salaryDifferential: number } {
  const fullPay = round2(Math.max(0, dailyRate) * Math.max(0, leaveDays));
  const sssBenefit = round2(Math.max(0, sssMaternityBenefit));
  return {
    fullPay,
    sssBenefit,
    salaryDifferential: round2(Math.max(0, fullPay - sssBenefit)),
  };
}

export type SeparationCause = 'redundancy_or_lsd' | 'retrenchment_closure_disease';

/**
 * Art. 298 & 299 Separation Pay for Authorized Causes:
 * - Redundancy / Labor-saving devices: max(1 month, Monthly Salary × credited years)
 * - Retrenchment / Closure (not serious losses) / Disease: max(1 month, 0.5 × Monthly Salary × credited years)
 */
export function computeSeparationPay(
  latestMonthlySalary: number,
  yearsOfService: number,
  remainingMonths: number,
  cause: SeparationCause
): { creditedYears: number; amount: number } {
  const monthly = Math.max(0, latestMonthlySalary);
  const creditedYears = roundServiceYearsDole(yearsOfService, remainingMonths);
  const multiplier = cause === 'redundancy_or_lsd' ? 1 : 0.5;
  const computed = monthly * multiplier * creditedYears;
  return {
    creditedYears,
    amount: monthly > 0 ? round2(Math.max(monthly, computed)) : 0,
  };
}

/**
 * Art. 302 / R.A. 7641 Minimum Retirement Pay:
 * Latest ADR × 22.5 days × credited years (15d basic + 5d SIL + 2.5d 13th-month).
 */
export function computeRetirementPay(
  latestDailyRate: number,
  yearsOfService: number,
  remainingMonths = 0
): {
  creditedYears: number;
  basicComponent: number;
  silComponent: number;
  thirteenthMonthComponent: number;
  total: number;
} {
  const adr = Math.max(0, latestDailyRate);
  const creditedYears = roundServiceYearsDole(yearsOfService, remainingMonths);
  const basicComponent = round2(adr * 15 * creditedYears);
  const silComponent = round2(adr * 5 * creditedYears);
  const thirteenthMonthComponent = round2(adr * 2.5 * creditedYears);
  const total = round2(adr * 22.5 * creditedYears);
  return {
    creditedYears,
    basicComponent,
    silComponent,
    thirteenthMonthComponent,
    total,
  };
}

/** DOLE Labor Advisory No. 06-20 Final Pay (must be released within 30 calendar days). */
export function computeFinalPay(input: {
  unpaidEarnedWages: number;
  proratedThirteenthMonth: number;
  silCashConversion: number;
  separationOrRetirementPay: number;
  authorizedDeductions: number;
}): { grossFinalPay: number; netFinalPay: number } {
  const grossFinalPay = round2(
    Math.max(0, input.unpaidEarnedWages) +
      Math.max(0, input.proratedThirteenthMonth) +
      Math.max(0, input.silCashConversion) +
      Math.max(0, input.separationOrRetirementPay)
  );
  const netFinalPay = round2(Math.max(0, grossFinalPay - Math.max(0, input.authorizedDeductions)));
  return { grossFinalPay, netFinalPay };
}

export interface DtrRecalcMetrics {
  break_minutes: number;
  regular_hours: number;
  overtime_hours: number;
  night_diff_hours: number;
  overtime_night_diff_hours: number;
  late_minutes: number;
  undertime_minutes: number;
  status: string;
}

export interface DtrRecalcDiffItem {
  id: number;
  employee_id: number;
  employee_name: string;
  employee_code: string;
  work_date: string;
  shift_start: string;
  shift_end: string;
  time_in: string;
  time_out: string;
  in_finalized_payroll: boolean;
  before: DtrRecalcMetrics;
  after: DtrRecalcMetrics;
}

export function computeDtrRecalculationDiffs(
  logs: AttendanceLog[],
  employeesById: Map<number, Pick<Employee, 'id' | 'full_name' | 'employee_code' | 'shift_start' | 'shift_end'>>,
  schedulesByKey: Map<string, Pick<ShiftSchedule, 'shift_start' | 'shift_end' | 'is_rest_day'>>,
  finalizedRanges: Array<{ period_start: string; period_end: string }>,
  settings: CompanySettings
): { total_scanned: number; affected_count: number; finalized_count: number; items: DtrRecalcDiffItem[] } {
  const items: DtrRecalcDiffItem[] = [];
  let finalizedCount = 0;

  const isDateFinalized = (d: string) =>
    finalizedRanges.some((r) => d >= r.period_start && d <= r.period_end);

  const floatChanged = (a: number, b: number) => Math.abs((Number(a) || 0) - (Number(b) || 0)) > 0.001;

  for (const log of logs) {
    if (!log.time_in || !log.time_out) continue;
    const emp = employeesById.get(Number(log.employee_id));
    if (!emp) continue;

    const sched = schedulesByKey.get(`${log.employee_id}:${log.work_date}`);
    const effShift =
      sched && !sched.is_rest_day
        ? {
            shift_start: sched.shift_start || emp.shift_start,
            shift_end: sched.shift_end || emp.shift_end,
          }
        : { shift_start: emp.shift_start, shift_end: emp.shift_end };

    const afterRaw = computeAttendanceMetrics(
      log.work_date,
      log.time_in,
      log.break_out,
      log.break_in,
      log.time_out,
      effShift,
      settings
    );

    const before: DtrRecalcMetrics = {
      break_minutes: Number(log.break_minutes) || 0,
      regular_hours: Number(log.regular_hours) || 0,
      overtime_hours: Number(log.overtime_hours) || 0,
      night_diff_hours: Number(log.night_diff_hours) || 0,
      overtime_night_diff_hours: Number(log.overtime_night_diff_hours) || 0,
      late_minutes: Number(log.late_minutes) || 0,
      undertime_minutes: Number(log.undertime_minutes) || 0,
      status: log.status || '',
    };

    const after: DtrRecalcMetrics = {
      break_minutes: afterRaw.break_minutes,
      regular_hours: afterRaw.regular_hours,
      overtime_hours: afterRaw.overtime_hours,
      night_diff_hours: afterRaw.night_diff_hours,
      overtime_night_diff_hours: afterRaw.overtime_night_diff_hours,
      late_minutes: afterRaw.late_minutes,
      undertime_minutes: afterRaw.undertime_minutes,
      status: afterRaw.status,
    };

    const changed =
      before.break_minutes !== after.break_minutes ||
      floatChanged(before.regular_hours, after.regular_hours) ||
      floatChanged(before.overtime_hours, after.overtime_hours) ||
      floatChanged(before.night_diff_hours, after.night_diff_hours) ||
      floatChanged(before.overtime_night_diff_hours, after.overtime_night_diff_hours) ||
      before.late_minutes !== after.late_minutes ||
      before.undertime_minutes !== after.undertime_minutes ||
      before.status !== after.status;

    if (!changed) continue;

    const inFinalized = isDateFinalized(log.work_date);
    if (inFinalized) finalizedCount += 1;

    items.push({
      id: Number(log.id),
      employee_id: Number(log.employee_id),
      employee_name: emp.full_name,
      employee_code: emp.employee_code,
      work_date: log.work_date,
      shift_start: effShift.shift_start,
      shift_end: effShift.shift_end,
      time_in: log.time_in,
      time_out: log.time_out,
      in_finalized_payroll: inFinalized,
      before,
      after,
    });
  }

  return {
    total_scanned: logs.length,
    affected_count: items.length,
    finalized_count: finalizedCount,
    items,
  };
}
