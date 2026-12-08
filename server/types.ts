export type PayFrequency = 'semi-monthly' | 'weekly' | 'monthly';
export type PayBasis = 'daily' | 'monthly';
export type EmploymentStatus = 'Regular' | 'Probationary' | 'Contractual' | 'Part-Time';
export type PunchAction = 'time_in' | 'break_out' | 'break_in' | 'time_out';
export type LeaveType = 'VL' | 'SL' | 'SIL' | 'Emergency' | 'Unpaid';
export type RequestStatus = 'pending' | 'approved' | 'rejected';
export type HolidayType = 'regular' | 'special';

export interface CompanySettings {
  id: number;
  company_name: string;
  company_address: string;
  company_tin: string;
  pay_frequency: PayFrequency;
  week_start_day?: number; // 0=Sun..6=Sat (for weekly)
  semi_cutoff_1_start?: number; // 1..28 (for semi-monthly)
  semi_cutoff_1_end?: number; // 1..28 (for semi-monthly)
  monthly_cutoff_start_day?: number; // 1..28 (1 = 1st..End of month, N>1 = Nth..N-1th)
  standard_hours_per_day: number;
  working_days_per_month: number;
  late_grace_minutes: number;
  allowed_break_minutes: number;
  overtime_multiplier: number;
  night_diff_rate: number;
  regular_holiday_multiplier: number;
  special_holiday_multiplier: number;
  deduct_sss: number;
  deduct_philhealth: number;
  deduct_pagibig: number;
  deduct_withholding_tax: number;
  auto_deduct_break: number;
  require_approved_ot: number;
}

export interface Employee {
  id: number;
  employee_code: string;
  full_name: string;
  department: string;
  position: string;
  employment_status: EmploymentStatus;
  hire_date: string;
  pay_basis: PayBasis;
  base_rate: number;
  allowance_per_cutoff: number;
  rest_days_per_week?: number; // 1 (26 workdays/mo) or 2 (22 workdays/mo)
  shift_start: string; // HH:MM
  shift_end: string; // HH:MM
  sss_no: string;
  philhealth_no: string;
  pagibig_no: string;
  tin_no: string;
  email: string;
  phone: string;
  vl_credits: number;
  sl_credits: number;
  sil_credits: number;
  kiosk_pin?: string;
  is_active: number;
  created_at: string;
}

export interface AttendanceLog {
  id: number;
  employee_id: number;
  employee_name?: string;
  employee_code?: string;
  department?: string;
  work_date: string; // YYYY-MM-DD (PHT)
  time_in: string | null; // ISO timestamp
  break_out: string | null;
  break_in: string | null;
  time_out: string | null;
  break_minutes: number;
  regular_hours: number;
  overtime_hours: number;
  night_diff_hours: number;
  late_minutes: number;
  undertime_minutes: number;
  status: string;
  notes: string;
}

export interface LeaveRequest {
  id: number;
  employee_id: number;
  employee_name?: string;
  department?: string;
  leave_type: LeaveType;
  start_date: string;
  end_date: string;
  days: number;
  reason: string;
  status: RequestStatus;
  created_at: string;
}

export interface OvertimeRequest {
  id: number;
  employee_id: number;
  employee_name?: string;
  department?: string;
  work_date: string;
  hours: number;
  reason: string;
  status: RequestStatus;
  created_at: string;
}

export type CorrectionField = 'time_in' | 'break_out' | 'break_in' | 'time_out' | 'clear_time_out';

export interface TimeCorrectionRequest {
  id: number;
  employee_id: number;
  employee_name?: string;
  department?: string;
  work_date: string;
  field: CorrectionField;
  requested_time: string; // HH:MM (empty if clear_time_out)
  reason: string;
  proof_image?: string;
  status: RequestStatus;
  created_at: string;
}

export interface Holiday {
  id: number;
  holiday_date: string; // YYYY-MM-DD
  name: string;
  holiday_type: HolidayType;
}

export interface ShiftPreset {
  id: number;
  name: string;
  shift_start: string; // HH:MM (empty if rest day)
  shift_end: string; // HH:MM
  is_rest_day: number;
  color: string; // 'ok' | 'info' | 'warn' | 'accent' | 'muted'
}

export interface ShiftSchedule {
  id: number;
  employee_id: number;
  work_date: string; // YYYY-MM-DD
  label: string;
  shift_start: string;
  shift_end: string;
  is_rest_day: number;
  color: string;
  notes: string;
}

export interface Department {
  id: number;
  name: string;
  employee_count?: number;
  created_at: string;
}

export interface PayrollRun {
  id: number;
  period_start: string;
  period_end: string;
  pay_date: string;
  pay_frequency: PayFrequency;
  status: 'draft' | 'finalized';
  total_gross: number;
  total_deductions: number;
  total_net: number;
  created_at: string;
}

export interface PayrollItem {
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
  absent_days?: number;
  paid_leave_days?: number;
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
  late_undertime_deduction: number;
  gross_pay: number;
  sss_ee: number;
  sss_er: number;
  philhealth_ee: number;
  philhealth_er: number;
  pagibig_ee: number;
  pagibig_er: number;
  withholding_tax: number;
  total_deductions: number;
  net_pay: number;
  thirteenth_month_accrual: number;
}
