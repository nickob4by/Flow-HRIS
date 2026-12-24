import assert from 'node:assert/strict';
import {
  computeAttendanceMetrics,
  computeCountableOvertimeHours,
  computeEemr,
  computeEmployeePayroll,
  computeEquivalentDailyRate,
  computeFinalPay,
  computeMaternitySalaryDifferential,
  computeRetirementPay,
  computeSeparationPay,
  computeSilCashConversion,
  getDoleDayMultipliers,
  round2,
} from '../server/phPayroll.ts';
import type {
  AttendanceLog,
  CompanySettings,
  Employee,
  Holiday,
  LeaveRequest,
  OvertimeRequest,
  ShiftSchedule,
} from '../server/types.ts';

const baseSettings: CompanySettings = {
  id: 1,
  company_name: 'Foodbox PH',
  company_address: 'Davao',
  company_tin: '',
  pay_frequency: 'semi-monthly',
  standard_hours_per_day: 8,
  working_days_per_month: 22,
  late_grace_minutes: 5,
  allowed_break_minutes: 60,
  overtime_multiplier: 1.25,
  night_diff_rate: 0.1,
  regular_holiday_multiplier: 2.0,
  special_holiday_multiplier: 1.3,
  deduct_sss: 0,
  deduct_philhealth: 0,
  deduct_pagibig: 0,
  deduct_withholding_tax: 0,
  auto_deduct_break: 1,
  require_approved_ot: 1,
};

function makeEmployee(overrides: Partial<Employee> = {}): Employee {
  return {
    id: 1,
    employee_code: 'EMP-001',
    full_name: 'Juan Dela Cruz',
    department: 'Operations',
    position: 'Staff',
    employment_status: 'Regular',
    hire_date: '2024-01-01',
    pay_basis: 'daily',
    base_rate: 800, // HR = 100/hr
    allowance_per_cutoff: 0,
    rest_days_per_week: 2,
    shift_start: '09:00',
    shift_end: '18:00',
    sss_no: '',
    philhealth_no: '',
    pagibig_no: '',
    has_sss: 0,
    has_philhealth: 0,
    has_pagibig: 0,
    tin_no: '',
    email: '',
    phone: '',
    vl_credits: 5,
    sl_credits: 5,
    sil_credits: 5,
    is_active: 1,
    created_at: '2024-01-01',
    ...overrides,
  };
}

function makeLog(overrides: Partial<AttendanceLog> = {}): AttendanceLog {
  return {
    id: 1,
    employee_id: 1,
    work_date: '2026-06-01',
    time_in: '2026-06-01T01:00:00.000Z', // 09:00 PHT
    break_out: null,
    break_in: null,
    time_out: '2026-06-01T01:12:00.000Z', // 09:12 PHT (12 mins = 0.2h)
    break_minutes: 0,
    regular_hours: 0.2,
    overtime_hours: 0,
    night_diff_hours: 0,
    overtime_night_diff_hours: 0,
    late_minutes: 0,
    undertime_minutes: 468,
    status: 'Present',
    notes: '',
    ...overrides,
  };
}

// 1. EEMR & Daily Rate Conversion (all 6 DOLE factors)
for (const factor of [365, 395, 313, 305, 261, 253]) {
  const eemr = computeEemr(800, factor);
  assert.equal(eemr, round2((800 * factor) / 12), `EEMR failed for factor ${factor}`);
  const adrBack = round2(computeEquivalentDailyRate(eemr, factor));
  assert.ok(Math.abs(adrBack - 800) <= 0.05, `ADR round-trip failed for factor ${factor}`);
}

// 2A. 0.2h (12 mins) worked — Daily-rated (ADR=800, HR=100)
{
  const metrics = computeAttendanceMetrics(
    '2026-06-01',
    '2026-06-01T01:00:00.000Z', // 09:00 PHT
    null,
    null,
    '2026-06-01T01:12:00.000Z', // 09:12 PHT
    { shift_start: '09:00', shift_end: '18:00' },
    baseSettings
  );
  assert.equal(metrics.regular_hours, 0.2);
  assert.equal(metrics.undertime_minutes, 468); // 7.8h
  assert.equal(metrics.late_minutes, 0);

  const line = computeEmployeePayroll(
    makeEmployee({ pay_basis: 'daily', base_rate: 800 }),
    [makeLog({ ...metrics })],
    [],
    baseSettings,
    [],
    [],
    [],
    { start: '2026-06-01', end: '2026-06-15' }
  );
  assert.equal(line.basic_pay, 20); // 100 * 0.2 = 20.00
  assert.equal(line.gross_pay, 20);
}

// 2B. 0.2h (12 mins) worked — Monthly-rated (22,000/mo, 22d = 1,000/day, 125/hr)
{
  const emp = makeEmployee({ pay_basis: 'monthly', base_rate: 22000, rest_days_per_week: 2 });
  const sched: ShiftSchedule[] = [
    {
      id: 1,
      employee_id: 1,
      work_date: '2026-06-01',
      label: 'Day',
      shift_start: '09:00',
      shift_end: '18:00',
      is_rest_day: 0,
      color: 'ok',
      notes: '',
    },
  ];
  const line = computeEmployeePayroll(
    emp,
    [makeLog({ regular_hours: 0.2, late_minutes: 0, undertime_minutes: 468 })],
    [],
    baseSettings,
    sched,
    [],
    [],
    { start: '2026-06-01', end: '2026-06-01' }
  );
  // 7.8h * 125 = 975.00 deduction (strictly proportionate; 0.2h = 25.00 earned)
  assert.equal(line.late_undertime_deduction, 975);
}

// 2C. Late across meal break (17:30-17:42 on 09:00-18:00) — must NEVER forfeit 0.2h worked
{
  const metrics = computeAttendanceMetrics(
    '2026-06-01',
    '2026-06-01T09:30:00.000Z', // 17:30 PHT (510 mins after 09:00!)
    null,
    null,
    '2026-06-01T09:42:00.000Z', // 17:42 PHT (12 mins worked)
    { shift_start: '09:00', shift_end: '18:00' },
    baseSettings
  );
  assert.equal(metrics.regular_hours, 0.2);
  assert.equal(metrics.late_minutes + metrics.undertime_minutes, 468); // NEVER 510 or 480!
}

// 2D. Charging 7.8h undertime to VL restores full 8h pay
{
  const line = computeEmployeePayroll(
    makeEmployee({ pay_basis: 'daily', base_rate: 800 }),
    [
      makeLog({
        regular_hours: 0.2,
        undertime_minutes: 468,
        undertime_leave_type: 'VL',
        undertime_leave_hours: 7.8,
      }),
    ],
    [],
    baseSettings,
    [],
    [],
    [],
    { start: '2026-06-01', end: '2026-06-15' }
  );
  assert.equal(line.basic_pay, 800); // 0.2h + 7.8h VL = 8.0h = full daily rate
}

// 2E. Article 88: Undertime on Day 1 NEVER offsets OT on Day 2
{
  const day1 = makeLog({
    id: 1,
    work_date: '2026-06-01',
    regular_hours: 0.2,
    undertime_minutes: 468,
    overtime_hours: 0,
  });
  const day2 = makeLog({
    id: 2,
    work_date: '2026-06-02',
    regular_hours: 8,
    undertime_minutes: 0,
    overtime_hours: 2,
  });
  const ot: OvertimeRequest[] = [
    {
      id: 1,
      employee_id: 1,
      work_date: '2026-06-02',
      hours: 2,
      reason: 'Rush',
      status: 'approved',
      created_at: '2026-06-02',
    },
  ];
  const line = computeEmployeePayroll(
    makeEmployee({ pay_basis: 'daily', base_rate: 800 }),
    [day1, day2],
    [],
    baseSettings,
    [],
    ot,
    [],
    { start: '2026-06-01', end: '2026-06-15' }
  );
  assert.equal(line.basic_pay, 820); // 20 + 800
  assert.equal(line.overtime_pay, 250); // 2h * 100 * 1.25 = 250 (NOT offset by Day 1 undertime!)
}

// 2F. Unapproved early-out flag still pays 0.2h in payroll
{
  const line = computeEmployeePayroll(
    makeEmployee({ pay_basis: 'daily', base_rate: 800 }),
    [makeLog({ regular_hours: 0.2, undertime_minutes: 468, early_out_status: 'unapproved' })],
    [],
    baseSettings
  );
  assert.equal(line.basic_pay, 20);
}

// 3. Full 6x4 DOLE Holiday / Rest Day / OT / NSD Multiplicative Matrix
const matrixCases: Array<{
  name: string;
  holiday?: Pick<Holiday, 'holiday_type'>;
  isRestDay: boolean;
  expectedDay: number;
  expectedNight: number;
  expectedOtDay: number;
  expectedOtNight: number;
}> = [
  { name: 'Ordinary', isRestDay: false, expectedDay: 1.0, expectedNight: 1.1, expectedOtDay: 1.25, expectedOtNight: 1.375 },
  { name: 'Rest Day', isRestDay: true, expectedDay: 1.3, expectedNight: 1.43, expectedOtDay: 1.69, expectedOtNight: 1.859 },
  { name: 'Special Day', holiday: { holiday_type: 'special' }, isRestDay: false, expectedDay: 1.3, expectedNight: 1.43, expectedOtDay: 1.69, expectedOtNight: 1.859 },
  { name: 'Special on Rest Day', holiday: { holiday_type: 'special' }, isRestDay: true, expectedDay: 1.5, expectedNight: 1.65, expectedOtDay: 1.95, expectedOtNight: 2.145 },
  { name: 'Regular Holiday', holiday: { holiday_type: 'regular' }, isRestDay: false, expectedDay: 2.0, expectedNight: 2.2, expectedOtDay: 2.6, expectedOtNight: 2.86 },
  { name: 'Regular Holiday on Rest Day', holiday: { holiday_type: 'regular' }, isRestDay: true, expectedDay: 2.6, expectedNight: 2.86, expectedOtDay: 3.38, expectedOtNight: 3.718 },
];

for (const tc of matrixCases) {
  const m = getDoleDayMultipliers(tc.holiday, tc.isRestDay, baseSettings);
  assert.equal(round2(m.baseMult * 100), round2(tc.expectedDay * 100), `${tc.name} Day`);
  assert.equal(round2((m.baseMult + m.regNsdAddon) * 100), round2(tc.expectedNight * 100), `${tc.name} Night`);
  assert.equal(round2(m.otMult * 100), round2(tc.expectedOtDay * 100), `${tc.name} OT Day`);
  assert.equal(round2((m.otMult + m.otNsdAddon) * 1000) / 10, round2(tc.expectedOtNight * 1000) / 10, `${tc.name} OT Night`);
}

// End-to-end Regular Holiday on Rest Day with 2h OT during night window (371.8%)
{
  const hol: Holiday[] = [{ id: 1, holiday_date: '2026-06-12', name: 'Independence Day', holiday_type: 'regular' }];
  const sched: ShiftSchedule[] = [
    { id: 1, employee_id: 1, work_date: '2026-06-12', label: 'RD', shift_start: '14:00', shift_end: '22:00', is_rest_day: 1, color: 'muted', notes: '' },
  ];
  const otReq: OvertimeRequest[] = [
    { id: 1, employee_id: 1, work_date: '2026-06-12', hours: 2, reason: 'Holiday RD', status: 'approved', created_at: '2026-06-12' },
  ];
  // Present on preceding workday (2026-06-11) + 8h regular day (14:00-22:00) + 2h OT night (22:00-00:00) on 2026-06-12
  const prevLog = makeLog({
    id: 2,
    work_date: '2026-06-11',
    regular_hours: 8,
    overtime_hours: 0,
    night_diff_hours: 0,
    overtime_night_diff_hours: 0,
    undertime_minutes: 0,
  });
  const log = makeLog({
    work_date: '2026-06-12',
    regular_hours: 8,
    overtime_hours: 2,
    night_diff_hours: 2,
    overtime_night_diff_hours: 2,
    undertime_minutes: 0,
  });
  const line = computeEmployeePayroll(
    makeEmployee({ pay_basis: 'daily', base_rate: 800 }),
    [prevLog, log],
    hol,
    baseSettings,
    sched,
    otReq,
    [],
    { start: '2026-06-01', end: '2026-06-15' }
  );
  // 2026-06-11 basic 800 + 2026-06-12 first 8h = 260% (basic 800 + holidayPay 1280) => basic 1600, holidayPay 1280
  // 2h OT night = 371.8% => otPay 2 * 100 * 3.38 = 676 + nightDiffPay 2 * 100 * 0.338 = 67.60 => 743.60
  assert.equal(line.basic_pay, 1600);
  assert.equal(line.holiday_pay, 1280);
  assert.equal(line.overtime_pay, 676);
  assert.equal(line.night_diff_pay, 67.6);
  assert.equal(line.gross_pay, 3623.6);
}

// 4. Statutory Leaves (Solo Parent & Paternity paid) + SIL Conversion + Maternity Diff
{
  const leaves: LeaveRequest[] = [
    { id: 1, employee_id: 1, leave_type: 'Solo Parent', start_date: '2026-06-03', end_date: '2026-06-04', days: 2, reason: 'Solo parent', status: 'approved', created_at: '2026-06-01' },
    { id: 2, employee_id: 1, leave_type: 'Paternity', start_date: '2026-06-05', end_date: '2026-06-05', days: 1, reason: 'Paternity', status: 'approved', created_at: '2026-06-01' },
  ];
  const line = computeEmployeePayroll(
    makeEmployee({ pay_basis: 'daily', base_rate: 800 }),
    [],
    [],
    baseSettings,
    [],
    [],
    leaves,
    { start: '2026-06-01', end: '2026-06-15' }
  );
  assert.equal(line.paid_leave_days, 3);
  assert.equal(line.basic_pay, 2400);
}
assert.equal(computeSilCashConversion(800, 5), 4000);
assert.equal(computeSilCashConversion(800, 0, 6), 2000); // (6/12)*5*800
assert.equal(computeMaternitySalaryDifferential(800, 70000, 105).salaryDifferential, 14000);

// 5. Post-Employment: Separation Pay, Retirement Pay (22.5d), Final Pay
{
  const sepRed = computeSeparationPay(25000, 3, 6, 'redundancy_or_lsd');
  assert.equal(sepRed.creditedYears, 4);
  assert.equal(sepRed.amount, 100000);

  const sepRetFloor = computeSeparationPay(25000, 1, 0, 'retrenchment_closure_disease');
  assert.equal(sepRetFloor.amount, 25000); // min 1 month pay

  const ret = computeRetirementPay(800, 9, 7); // rounds to 10 years
  assert.equal(ret.creditedYears, 10);
  assert.equal(ret.basicComponent, 120000); // 800*15*10
  assert.equal(ret.silComponent, 40000); // 800*5*10
  assert.equal(ret.thirteenthMonthComponent, 20000); // 800*2.5*10
  assert.equal(ret.total, 180000); // 800*22.5*10

  const fp = computeFinalPay({
    unpaidEarnedWages: 5000,
    proratedThirteenthMonth: 10000,
    silCashConversion: 4000,
    separationOrRetirementPay: 100000,
    authorizedDeductions: 2500,
  });
  assert.equal(fp.grossFinalPay, 119000);
  assert.equal(fp.netFinalPay, 116500);
}

// 6. Overtime 15-Minute Threshold Rule (drop remainder < 15m past each hour, exact minutes >= 15m)
{
  const cases: Array<[number, number]> = [
    [0, 0],
    [1, 0],
    [14, 0],
    [15, 0.25],
    [20, 0.33],
    [30, 0.5],
    [45, 0.75],
    [59, 0.98],
    [60, 1],
    [74, 1],
    [75, 1.25],
    [80, 1.33],
    [120, 2],
    [134, 2],
    [135, 2.25],
  ];
  for (const [mins, expected] of cases) {
    assert.equal(
      computeCountableOvertimeHours(mins),
      expected,
      `OT threshold failed for ${mins} mins`
    );
  }

  // End-to-end attendance metrics with 8h shift + 1h break (09:00..18:00 PHT = 01:00..10:00Z):
  // 1h 14m OT -> time_out 19:14 PHT (11:14Z) -> 1h counted
  const ot1h14 = computeAttendanceMetrics(
    '2026-06-01',
    '2026-06-01T01:00:00.000Z',
    '2026-06-01T04:00:00.000Z',
    '2026-06-01T05:00:00.000Z',
    '2026-06-01T11:14:00.000Z',
    { shift_start: '09:00', shift_end: '18:00' },
    baseSettings
  );
  assert.equal(ot1h14.overtime_hours, 1);

  // 1h 20m OT -> time_out 19:20 PHT (11:20Z) -> 1.33h counted
  const ot1h20 = computeAttendanceMetrics(
    '2026-06-01',
    '2026-06-01T01:00:00.000Z',
    '2026-06-01T04:00:00.000Z',
    '2026-06-01T05:00:00.000Z',
    '2026-06-01T11:20:00.000Z',
    { shift_start: '09:00', shift_end: '18:00' },
    baseSettings
  );
  assert.equal(ot1h20.overtime_hours, 1.33);

  // Payroll computation with fractional approved OT (1.25h * 100/hr * 1.25 = 156.25)
  const otLog = makeLog({
    regular_hours: 8,
    overtime_hours: 1.25,
    undertime_minutes: 0,
  });
  const approvedOt: OvertimeRequest[] = [
    {
      id: 10,
      employee_id: 1,
      work_date: '2026-06-01',
      hours: 1.25,
      reason: 'Closing rush',
      status: 'approved',
      created_at: '2026-06-01',
    },
  ];
  const line = computeEmployeePayroll(
    makeEmployee({ pay_basis: 'daily', base_rate: 800 }),
    [otLog],
    [],
    baseSettings,
    [],
    approvedOt,
    [],
    { start: '2026-06-01', end: '2026-06-15' }
  );
  assert.equal(line.overtime_hours, 1.25);
  assert.equal(line.overtime_pay, 156.25);
}

// 7. Regular Holiday Absence-Before-Holiday Rule (worked & unworked + cutoff lookback)
{
  const hol: Holiday[] = [
    { id: 1, holiday_date: '2026-06-12', name: 'Independence Day', holiday_type: 'regular' },
  ];
  const schedWithWorkPrev: ShiftSchedule[] = [
    { id: 1, employee_id: 1, work_date: '2026-06-11', label: 'Regular', shift_start: '09:00', shift_end: '18:00', is_rest_day: 0, color: 'info', notes: '' },
    { id: 2, employee_id: 1, work_date: '2026-06-12', label: 'Regular', shift_start: '09:00', shift_end: '18:00', is_rest_day: 0, color: 'info', notes: '' },
  ];
  const otReq: OvertimeRequest[] = [
    { id: 1, employee_id: 1, work_date: '2026-06-12', hours: 2, reason: 'Holiday OT', status: 'approved', created_at: '2026-06-12' },
  ];

  // 7a. Daily-rated: absent on 2026-06-11, worked 8h + 2h OT on 2026-06-12 -> no 2x holiday bonus
  const absentPrevWorkedHol = computeEmployeePayroll(
    makeEmployee({ pay_basis: 'daily', base_rate: 800 }),
    [makeLog({ work_date: '2026-06-12', regular_hours: 8, overtime_hours: 2, undertime_minutes: 0 })],
    hol,
    baseSettings,
    schedWithWorkPrev,
    otReq,
    [],
    { start: '2026-06-01', end: '2026-06-15' }
  );
  assert.equal(absentPrevWorkedHol.basic_pay, 800, '7a: regular daily rate still paid');
  assert.equal(absentPrevWorkedHol.holiday_pay, 0, '7a: regular holiday 2x bonus forfeited when absent before holiday');
  assert.equal(absentPrevWorkedHol.overtime_pay, 250, '7a: OT falls back to ordinary 1.25x (2 * 100 * 1.25)');
  assert.equal(absentPrevWorkedHol.gross_pay, 1050);

  // 7b. Daily-rated: present on 2026-06-11, worked 8h on 2026-06-12 -> receives 2x bonus
  const presentPrevWorkedHol = computeEmployeePayroll(
    makeEmployee({ pay_basis: 'daily', base_rate: 800 }),
    [
      makeLog({ id: 1, work_date: '2026-06-11', regular_hours: 8, undertime_minutes: 0 }),
      makeLog({ id: 2, work_date: '2026-06-12', regular_hours: 8, undertime_minutes: 0 }),
    ],
    hol,
    baseSettings,
    schedWithWorkPrev,
    [],
    [],
    { start: '2026-06-01', end: '2026-06-15' }
  );
  assert.equal(presentPrevWorkedHol.basic_pay, 1600);
  assert.equal(presentPrevWorkedHol.holiday_pay, 800, '7b: gets +100% regular holiday bonus when present day before');
  assert.equal(presentPrevWorkedHol.gross_pay, 2400);

  // 7c. Monthly-rated: absent on 2026-06-11, worked 8h on 2026-06-12 -> no holiday bonus
  const monthlyAbsentPrev = computeEmployeePayroll(
    makeEmployee({ pay_basis: 'monthly', base_rate: 22000 }),
    [makeLog({ work_date: '2026-06-12', regular_hours: 8, undertime_minutes: 0 })],
    hol,
    baseSettings,
    schedWithWorkPrev,
    [],
    [],
    { start: '2026-06-01', end: '2026-06-15' }
  );
  assert.equal(monthlyAbsentPrev.holiday_pay, 0, '7c: monthly-rated forfeits worked regular holiday bonus if absent before holiday');

  // 7d. Daily-rated: rest day on 2026-06-12 (unworked), present on 2026-06-11 -> still receives 1x daily rate
  const schedRestOnHol: ShiftSchedule[] = [
    { id: 1, employee_id: 1, work_date: '2026-06-11', label: 'Regular', shift_start: '09:00', shift_end: '18:00', is_rest_day: 0, color: 'info', notes: '' },
    { id: 2, employee_id: 1, work_date: '2026-06-12', label: 'RD', shift_start: '', shift_end: '', is_rest_day: 1, color: 'muted', notes: '' },
  ];
  const restDayUnworkedHol = computeEmployeePayroll(
    makeEmployee({ pay_basis: 'daily', base_rate: 800 }),
    [makeLog({ work_date: '2026-06-11', regular_hours: 8, undertime_minutes: 0 })],
    hol,
    baseSettings,
    schedRestOnHol,
    [],
    [],
    { start: '2026-06-01', end: '2026-06-15' }
  );
  assert.equal(restDayUnworkedHol.basic_pay, 800);
  assert.equal(restDayUnworkedHol.holiday_pay, 800, '7d: unworked regular holiday on rest day still receives daily rate');

  // 7e. Daily-rated: scheduled on duty on 2026-06-12, totally absent on 2026-06-12 and 2026-06-11 -> 0 holiday pay
  const absentBothDays = computeEmployeePayroll(
    makeEmployee({ pay_basis: 'daily', base_rate: 800 }),
    [makeLog({ work_date: '2026-06-09', regular_hours: 8, undertime_minutes: 0 })],
    hol,
    baseSettings,
    schedWithWorkPrev,
    [],
    [],
    { start: '2026-06-01', end: '2026-06-15' }
  );
  assert.equal(absentBothDays.basic_pay, 800);
  assert.equal(absentBothDays.holiday_pay, 0, '7e: absent before & on regular holiday gets 0 holiday pay');

  // 7f. Cutoff lookback: holiday on 2026-06-01 (period starts 2026-06-01), rest day 2026-05-31, present 2026-05-30
  const startHol: Holiday[] = [
    { id: 2, holiday_date: '2026-06-01', name: 'Start Holiday', holiday_type: 'regular' },
  ];
  const lookbackSched: ShiftSchedule[] = [
    { id: 10, employee_id: 1, work_date: '2026-05-30', label: 'Regular', shift_start: '09:00', shift_end: '18:00', is_rest_day: 0, color: 'info', notes: '' },
    { id: 11, employee_id: 1, work_date: '2026-05-31', label: 'RD', shift_start: '', shift_end: '', is_rest_day: 1, color: 'muted', notes: '' },
    { id: 12, employee_id: 1, work_date: '2026-06-01', label: 'Regular', shift_start: '09:00', shift_end: '18:00', is_rest_day: 0, color: 'info', notes: '' },
  ];
  const lookbackWorked = computeEmployeePayroll(
    makeEmployee({ pay_basis: 'daily', base_rate: 800 }),
    [
      makeLog({ id: 20, work_date: '2026-05-30', regular_hours: 8, undertime_minutes: 0 }),
      makeLog({ id: 21, work_date: '2026-06-01', regular_hours: 8, undertime_minutes: 0 }),
    ],
    startHol,
    baseSettings,
    lookbackSched,
    [],
    [],
    { start: '2026-06-01', end: '2026-06-15' }
  );
  assert.equal(lookbackWorked.days_worked, 1, '7f: lookback log before period.start is not counted in days_worked');
  assert.equal(lookbackWorked.basic_pay, 800, '7f: lookback log before period.start is not counted in basic_pay');
  assert.equal(lookbackWorked.holiday_pay, 800, '7f: lookback presence before period.start grants holiday bonus');

  // 7g. Cutoff lookback with approved paid leave (VL) on 2026-05-30
  const lookbackPaidLeave = computeEmployeePayroll(
    makeEmployee({ pay_basis: 'daily', base_rate: 800 }),
    [makeLog({ id: 22, work_date: '2026-06-01', regular_hours: 8, undertime_minutes: 0 })],
    startHol,
    baseSettings,
    lookbackSched,
    [],
    [
      {
        id: 30,
        employee_id: 1,
        leave_type: 'VL',
        start_date: '2026-05-30',
        end_date: '2026-05-30',
        days: 1,
        reason: 'VL',
        status: 'approved',
        created_at: '2026-05-28',
      },
    ],
    { start: '2026-06-01', end: '2026-06-15' }
  );
  assert.equal(lookbackPaidLeave.paid_leave_days, 0, '7g: lookback paid leave is not double-counted in current cutoff');
  assert.equal(lookbackPaidLeave.basic_pay, 800);
  assert.equal(lookbackPaidLeave.holiday_pay, 800, '7g: approved paid leave before cutoff start preserves holiday bonus');

  // 7h. Unpaid leave (LWOP) on 2026-05-30 does NOT preserve holiday bonus
  const lookbackLwop = computeEmployeePayroll(
    makeEmployee({ pay_basis: 'daily', base_rate: 800 }),
    [makeLog({ id: 23, work_date: '2026-06-01', regular_hours: 8, undertime_minutes: 0 })],
    startHol,
    baseSettings,
    lookbackSched,
    [],
    [
      {
        id: 31,
        employee_id: 1,
        leave_type: 'LWOP',
        start_date: '2026-05-30',
        end_date: '2026-05-30',
        days: 1,
        reason: 'Unpaid absence',
        status: 'approved',
        created_at: '2026-05-28',
      },
    ],
    { start: '2026-06-01', end: '2026-06-15' }
  );
  assert.equal(lookbackLwop.holiday_pay, 0, '7h: LWOP before regular holiday forfeits holiday bonus');
}

// 8. Early Time-In Clamping: paid time starts strictly at scheduled shift start
{
  // 8a. Scheduled 08:00–17:00 PHT (00:00–09:00Z), clocks in 07:30 PHT (prev day 23:30Z), out 17:00 PHT (09:00Z), 1h break
  const earlyFull = computeAttendanceMetrics(
    '2026-06-01',
    '2026-05-31T23:30:00.000Z', // 07:30 PHT
    '2026-06-01T04:00:00.000Z', // 12:00 PHT
    '2026-06-01T05:00:00.000Z', // 13:00 PHT
    '2026-06-01T09:00:00.000Z', // 17:00 PHT
    { shift_start: '08:00', shift_end: '17:00' },
    baseSettings
  );
  assert.equal(earlyFull.regular_hours, 8, '8a: regular hours capped at 8h');
  assert.equal(earlyFull.overtime_hours, 0, '8a: 30m early time-in must NOT count as OT');
  assert.equal(earlyFull.late_minutes, 0);
  assert.equal(earlyFull.undertime_minutes, 0);

  // 8b. Scheduled 08:00–17:00 PHT, clocks in 07:30 PHT, leaves 16:30 PHT (30m early out), 1h break
  const earlyInEarlyOut = computeAttendanceMetrics(
    '2026-06-01',
    '2026-05-31T23:30:00.000Z', // 07:30 PHT
    '2026-06-01T04:00:00.000Z', // 12:00 PHT
    '2026-06-01T05:00:00.000Z', // 13:00 PHT
    '2026-06-01T08:30:00.000Z', // 16:30 PHT
    { shift_start: '08:00', shift_end: '17:00' },
    baseSettings
  );
  assert.equal(earlyInEarlyOut.regular_hours, 7.5, '8b: early arrival does not offset leaving 30m early');
  assert.equal(earlyInEarlyOut.undertime_minutes, 30);

  // 8c. Scheduled 08:00–17:00 PHT, clocks in 07:30 PHT, clocks out 17:30 PHT (30m post-shift OT), 1h break
  const earlyInWithOt = computeAttendanceMetrics(
    '2026-06-01',
    '2026-05-31T23:30:00.000Z', // 07:30 PHT
    '2026-06-01T04:00:00.000Z', // 12:00 PHT
    '2026-06-01T05:00:00.000Z', // 13:00 PHT
    '2026-06-01T09:30:00.000Z', // 17:30 PHT
    { shift_start: '08:00', shift_end: '17:00' },
    baseSettings
  );
  assert.equal(earlyInWithOt.regular_hours, 8);
  assert.equal(earlyInWithOt.overtime_hours, 0.5, '8c: only 30m past 17:00 counts as OT, not 1h');

  // 8d. Scheduled 06:00–15:00 PHT, clocks in 05:30 PHT -> 05:30–06:00 must NOT earn NSD
  const earlyBeforeDawn = computeAttendanceMetrics(
    '2026-06-01',
    '2026-05-31T21:30:00.000Z', // 05:30 PHT
    '2026-06-01T02:00:00.000Z', // 10:00 PHT
    '2026-06-01T03:00:00.000Z', // 11:00 PHT
    '2026-06-01T07:00:00.000Z', // 15:00 PHT
    { shift_start: '06:00', shift_end: '15:00' },
    baseSettings
  );
  assert.equal(earlyBeforeDawn.night_diff_hours, 0, '8d: early arrival before 06:00 does not count as NSD');
  assert.equal(earlyBeforeDawn.overtime_hours, 0);

  // 8e. Scheduled 08:00–17:00 PHT, clocks in 07:30 PHT, clocks out 07:50 PHT (entirely before shift)
  const purelyPreShift = computeAttendanceMetrics(
    '2026-06-01',
    '2026-05-31T23:30:00.000Z', // 07:30 PHT
    null,
    null,
    '2026-05-31T23:50:00.000Z', // 07:50 PHT
    { shift_start: '08:00', shift_end: '17:00' },
    baseSettings
  );
  assert.equal(purelyPreShift.regular_hours, 0, '8e: clocking in and out before shift yields 0h');
  assert.equal(purelyPreShift.overtime_hours, 0);
  assert.equal(purelyPreShift.undertime_minutes, 480);
}

console.log('ALL DOLE BWC & LABOR CODE FORMULA TESTS PASSED');
