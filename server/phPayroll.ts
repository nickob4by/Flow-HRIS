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

const PAID_LEAVE_TYPES = new Set(['VL', 'SL', 'SIL']);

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

export interface ComputedAttendance {
  break_minutes: number;
  regular_hours: number;
  overtime_hours: number;
  night_diff_hours: number;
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
      late_minutes: lateMinutes,
      undertime_minutes: 0,
      status,
    };
  }

  const grossMins = Math.max(0, Math.round((timeOutMs - timeInMs) / 60000));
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

  const regularHours = round2(Math.min(netWorkMins, stdMins) / 60);
  // Only full completed overtime hours are counted (e.g. 55m = 0h, 1h 45m = 1h)
  const overtimeHours = Math.floor(Math.max(0, netWorkMins - stdMins) / 60);
  const undertimeMinutes =
    timeOutMs < schedEndMs && netWorkMins < stdMins
      ? Math.max(0, stdMins - netWorkMins - lateMinutes)
      : 0;

  const nightDiffHours = computeNightDiffHours(
    workDate,
    timeInMs,
    timeOutMs,
    breakOutMs,
    breakInMs
  );

  const status = lateMinutes > 0 ? 'Late' : 'Present';

  return {
    break_minutes: breakMinutes,
    regular_hours: regularHours,
    overtime_hours: overtimeHours,
    night_diff_hours: nightDiffHours,
    late_minutes: lateMinutes,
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
  payFrequencyOverride?: PayFrequency
): CutoffStatutoryBreakdown {
  const workDaysPerMonth =
    restDaysPerWeek === 2
      ? 22
      : restDaysPerWeek === 1
        ? 26
        : settings.working_days_per_month || 22;
  const estimatedMonthlyBasic =
    payBasis === 'monthly' ? baseRate : baseRate * workDaysPerMonth;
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

  // Derive daily & hourly rates
  const dailyRate =
    employee.pay_basis === 'daily'
      ? employee.base_rate
      : employee.base_rate / workDaysPerMonth;
  const hourlyRate = dailyRate / stdHours;
  const minuteRate = hourlyRate / 60;
  const estimatedMonthlyBasic =
    employee.pay_basis === 'monthly'
      ? employee.base_rate
      : employee.base_rate * workDaysPerMonth;

  let daysWorked = 0;
  let regularHours = 0;
  let overtimeHours = 0;
  let nightDiffHours = 0;
  let lateMinutes = 0;
  let undertimeMinutes = 0;
  let holidayPay = 0;
  const workedDates = new Set<string>();

  for (const log of logs) {
    if (!log.time_in || !log.time_out) continue;
    daysWorked += 1;
    workedDates.add(log.work_date);
    regularHours += log.regular_hours;
    const paidOtForDay = settings.require_approved_ot
      ? Math.min(log.overtime_hours, approvedOtByDate.get(log.work_date) ?? 0)
      : log.overtime_hours;
    overtimeHours += round2(paidOtForDay);
    nightDiffHours += log.night_diff_hours;
    lateMinutes += log.late_minutes;
    undertimeMinutes += log.undertime_minutes;

    const holiday = holidayByDate.get(log.work_date);
    const sched = scheduleByDate.get(log.work_date);
    const isRestDay = Boolean(sched && sched.is_rest_day);
    if (holiday && isRestDay) {
      // DOLE Labor Code stacked premiums for Holiday falling on a Rest Day:
      // Regular Holiday + Rest Day = 260% total (+160% premium)
      // Special Non-Working Holiday + Rest Day = 150% total (+50% premium)
      const stackedPremium =
        holiday.holiday_type === 'regular'
          ? Math.max(0, settings.regular_holiday_multiplier * 1.3 - 1)
          : Math.max(0, settings.special_holiday_multiplier + 0.2 - 1);
      holidayPay += log.regular_hours * hourlyRate * stackedPremium;
    } else if (holiday) {
      // Additional premium on top of base 100% regular pay
      const premiumFactor =
        holiday.holiday_type === 'regular'
          ? Math.max(0, settings.regular_holiday_multiplier - 1)
          : Math.max(0, settings.special_holiday_multiplier - 1);
      holidayPay += log.regular_hours * hourlyRate * premiumFactor;
    } else if (isRestDay) {
      // DOLE Labor Code: +30% premium (130% total) for working on a scheduled Rest Day
      holidayPay += log.regular_hours * hourlyRate * 0.3;
    }
  }

  // Period divisor for monthly-rated base pay & statutory contributions
  const periodDivisor =
    settings.pay_frequency === 'weekly'
      ? 4
      : settings.pay_frequency === 'monthly'
        ? 1
        : 2;

  // Never count future dates (after today PHT) as absences or unworked holidays during mid-cutoff previews
  const todayPht = toPhtDate();
  const effectiveEnd = period
    ? period.end < todayPht
      ? period.end
      : todayPht
    : todayPht;

  // Compute Approved Paid Leave days (VL / SL / SIL) falling inside this cutoff up to effectiveEnd
  const paidLeaveDates = new Set<string>();
  for (const leave of approvedLeaves) {
    if (leave.status !== 'approved' || !PAID_LEAVE_TYPES.has(leave.leave_type)) continue;
    const rangeStart = period && leave.start_date < period.start ? period.start : leave.start_date;
    const rangeEnd = leave.end_date > effectiveEnd ? effectiveEnd : leave.end_date;
    for (const d of expandIsoDateRange(rangeStart, rangeEnd)) {
      if (workedDates.has(d)) continue;
      if (scheduleByDate.get(d)?.is_rest_day) continue;
      if (holidayByDate.get(d)?.holiday_type === 'regular') continue;
      paidLeaveDates.add(d);
    }
  }
  const paidLeaveDays = paidLeaveDates.size;

  // Unworked Regular Holidays that have already occurred up to effectiveEnd
  const unworkedRegularHolidays = holidays.filter(
    (h) =>
      h.holiday_type === 'regular' &&
      h.holiday_date <= effectiveEnd &&
      !workedDates.has(h.holiday_date)
  );

  // Expected scheduled workdays elapsed so far in this cutoff (excluding Rest Days, Regular Holidays, and future dates)
  const fullPeriodWorkdays = Math.max(
    0,
    Math.round(workDaysPerMonth / periodDivisor) - unworkedRegularHolidays.length
  );
  let expectedWorkdays: number;
  if (schedules.length > 0) {
    expectedWorkdays = schedules.filter(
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

  const effectivePaidDays = daysWorked + paidLeaveDays;

  // DOLE 100% Unworked Regular Holiday pay for Daily-Rated employees:
  // Eligible ONLY if hired on or before the holiday AND present (or on approved paid leave)
  // on the workday immediately preceding the holiday (skipping scheduled rest days / prior regular holidays).
  if (employee.pay_basis === 'daily' && effectivePaidDays > 0) {
    for (const h of unworkedRegularHolidays) {
      if (employee.hire_date && h.holiday_date < employee.hire_date) continue;

      const holMs = Date.parse(`${h.holiday_date}T00:00:00Z`);
      if (!Number.isFinite(holMs)) continue;

      let eligible = false;
      for (let back = 1; back <= 4; back++) {
        const prevIso = new Date(holMs - back * 86400000).toISOString().slice(0, 10);
        if (workedDates.has(prevIso) || paidLeaveDates.has(prevIso)) {
          eligible = true;
          break;
        }
        // Keep walking back only if prevIso was a scheduled Rest Day or another Regular Holiday
        const prevSched = scheduleByDate.get(prevIso);
        const prevHol = holidayByDate.get(prevIso);
        const isNonWorkDay =
          Boolean(prevSched?.is_rest_day) || prevHol?.holiday_type === 'regular';
        if (!isNonWorkDay) {
          break;
        }
      }

      if (eligible) {
        holidayPay += dailyRate;
      }
    }
  }

  // Base Pay:
  // - Daily-rated: actual regular hours worked + approved paid leave days
  // - Monthly-rated: fixed cutoff salary (0 if completely absent with no paid leave)
  const basicPay =
    effectivePaidDays === 0
      ? 0
      : employee.pay_basis === 'daily'
        ? round2(regularHours * hourlyRate + paidLeaveDays * dailyRate)
        : round2(employee.base_rate / periodDivisor);

  // Monthly-rated unexcused absence (LWOP) + late/undertime deduction
  let absentDays = 0;
  let lateUndertimeDeduction = 0;
  if (employee.pay_basis === 'monthly' && effectivePaidDays > 0) {
    const regularWorkedDays =
      schedules.length > 0
        ? Array.from(workedDates).filter(
            (d) =>
              !scheduleByDate.get(d)?.is_rest_day &&
              holidayByDate.get(d)?.holiday_type !== 'regular'
          ).length
        : daysWorked;
    absentDays = Math.max(0, expectedWorkdays - (regularWorkedDays + paidLeaveDays));
    const absenceDeduction = absentDays * dailyRate;
    const lateUtOnly = (lateMinutes + undertimeMinutes) * minuteRate;
    lateUndertimeDeduction = round2(Math.min(basicPay, absenceDeduction + lateUtOnly));
  }

  const overtimePay = round2(overtimeHours * hourlyRate * settings.overtime_multiplier);
  const nightDiffPay = round2(nightDiffHours * hourlyRate * settings.night_diff_rate);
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
    department: employee.department,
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
