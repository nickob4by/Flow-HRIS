export type PayFrequency = 'semi-monthly' | 'weekly' | 'monthly';
export type PayBasis = 'daily' | 'monthly';
export type EmploymentStatus = 'Regular' | 'Probationary' | 'Contractual' | 'Part-Time';
export type PunchAction = 'time_in' | 'break_out' | 'break_in' | 'time_out';
export type LeaveType =
  | 'VL'
  | 'SL'
  | 'SIL'
  | 'Solo Parent'
  | 'Paternity'
  | 'Emergency'
  | 'Unpaid';
export type EarlyOutStatus = 'unreviewed' | 'approved' | 'unapproved';
export type UndertimeLeaveType = 'VL' | 'SL' | 'SIL';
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
  require_photo_time_in?: number;
  require_photo_break_out?: number;
  require_photo_break_in?: number;
  require_photo_time_out?: number;
}

export interface PhotoPolicy {
  time_in: boolean;
  break_out: boolean;
  break_in: boolean;
  time_out: boolean;
}

export interface Employee {
  id: number;
  employee_code: string;
  full_name: string;
  branch_id?: number | null;
  branch_name?: string;
  business_name?: string;
  department?: string;
  position: string;
  employment_status: EmploymentStatus;
  hire_date: string;
  pay_basis: PayBasis;
  base_rate: number;
  allowance_per_cutoff: number;
  rest_days_per_week?: number; // 1 (26 workdays/mo) or 2 (22 workdays/mo)
  annual_factor?: number | null; // DOLE BWC factor: 365, 395, 313, 305, 261, 253
  shift_start: string; // HH:MM
  shift_end: string; // HH:MM
  sss_no: string;
  philhealth_no: string;
  pagibig_no: string;
  has_sss?: number;
  has_philhealth?: number;
  has_pagibig?: number;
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
  position?: string;
  branch_id?: number | null;
  branch_name?: string;
  punch_branch_id?: number | null;
  punch_branch_name?: string;
  work_date: string; // YYYY-MM-DD (PHT)
  time_in: string | null; // ISO timestamp
  break_out: string | null;
  break_in: string | null;
  time_out: string | null;
  time_in_photo?: string | null;
  break_out_photo?: string | null;
  break_in_photo?: string | null;
  time_out_photo?: string | null;
  break_minutes: number;
  regular_hours: number;
  overtime_hours: number;
  night_diff_hours: number;
  overtime_night_diff_hours?: number;
  late_minutes: number;
  undertime_minutes: number;
  early_out_status?: EarlyOutStatus;
  undertime_leave_type?: UndertimeLeaveType | null;
  undertime_leave_hours?: number;
  hr_discipline_note?: string;
  status: string;
  notes: string;
}

export interface LeaveRequest {
  id: number;
  employee_id: number;
  employee_name?: string;
  department?: string;
  position?: string;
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
  position?: string;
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
  position?: string;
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

export interface Branch {
  id: number;
  name: string;
  business_name: string;
  address: string;
  tin: string;
  employee_count?: number;
  pending_adjustments?: number;
  draft_runs?: number;
  created_at: string;
}

export interface Department {
  id: number;
  name: string;
  employee_count?: number;
  created_at: string;
}

export interface PayrollRun {
  id: number;
  branch_id?: number | null;
  branch_name?: string;
  business_name?: string;
  period_start: string;
  period_end: string;
  pay_date: string;
  pay_frequency: PayFrequency;
  status: 'draft' | 'finalized';
  total_gross: number;
  total_deductions: number;
  total_net: number;
  pending_count?: number;
  item_count?: number;
  created_at: string;
}

export interface OtherDeduction {
  name: string;
  amount: number;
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
  rest_days_per_week?: number;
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

export type AdminRole = 'superadmin' | 'staff';

export type AdminPermission =
  | 'dashboard'
  | 'employees'
  | 'schedules'
  | 'dtr'
  | 'payroll'
  | 'approvals'
  | 'holidays'
  | 'settings';

export const ALL_ADMIN_PERMISSIONS: readonly AdminPermission[] = [
  'dashboard',
  'employees',
  'schedules',
  'dtr',
  'payroll',
  'approvals',
  'holidays',
  'settings',
];

export const ADMIN_PERMISSION_META: ReadonlyArray<{
  id: AdminPermission;
  label: string;
  description: string;
}> = [
  { id: 'dashboard', label: 'Overview', description: 'Live roster, stats, and exceptions' },
  { id: 'employees', label: 'Employees', description: 'Profiles, rates, PINs, and status' },
  { id: 'schedules', label: 'Schedules', description: 'Weekly shifts and shift presets' },
  { id: 'dtr', label: 'DTR & Attendance', description: 'Logs, proof photos, and undertime review' },
  { id: 'payroll', label: 'Payroll', description: 'Runs, adjustments, payslips, and finalization' },
  { id: 'approvals', label: 'Approvals', description: 'Leave, overtime, and correction requests' },
  { id: 'holidays', label: 'Holidays', description: 'Regular and special non-working dates' },
  { id: 'settings', label: 'Settings', description: 'Company info, branches, departments, rules' },
];

export interface AdminProfile {
  id: number;
  username: string;
  fullName: string;
  role: AdminRole;
  permissions: AdminPermission[];
  isActive: boolean;
}

export type AuditCategory =
  | 'approvals'
  | 'dtr'
  | 'payroll'
  | 'employees'
  | 'schedules'
  | 'holidays'
  | 'settings'
  | 'accounts'
  | 'system';

export interface AuditLogEntry {
  id: number;
  actor_admin_id: number | null;
  actor_username: string;
  actor_name: string;
  category: AuditCategory;
  action: string;
  entity_type: string;
  entity_id: string | number | null;
  summary: string;
  details: Record<string, unknown> | null;
  created_at: string;
}

export interface AdminAccountRow {
  id: number;
  username: string;
  full_name: string;
  role: AdminRole;
  permissions: AdminPermission[];
  is_active: number;
  created_at: string;
  updated_at?: string;
}

const VALID_PERMISSION_SET = new Set<string>(ALL_ADMIN_PERMISSIONS);

export function normalizePermissions(input: unknown): AdminPermission[] {
  let raw: unknown = input;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  const seen = new Set<AdminPermission>();
  for (const item of raw) {
    if (typeof item === 'string' && VALID_PERMISSION_SET.has(item)) {
      seen.add(item as AdminPermission);
    }
  }
  return ALL_ADMIN_PERMISSIONS.filter((p) => seen.has(p));
}

export function normalizeAdminRole(role: unknown): AdminRole {
  return role === 'superadmin' ? 'superadmin' : 'staff';
}

export function hasAdminPermission(
  admin: Pick<AdminProfile, 'role' | 'permissions'> | undefined,
  perm: AdminPermission
): boolean {
  if (!admin) return false;
  if (admin.role === 'superadmin') return true;
  return admin.permissions.includes(perm);
}

export function hasAnyAdminPermission(
  admin: Pick<AdminProfile, 'role' | 'permissions'> | undefined,
  perms: readonly AdminPermission[]
): boolean {
  if (!admin) return false;
  if (admin.role === 'superadmin') return true;
  return perms.some((p) => admin.permissions.includes(p));
}

export function toAdminProfile(row: {
  id: number;
  username: string;
  full_name: string;
  role?: string | null;
  permissions_json?: string | null;
  is_active?: number | null;
}): AdminProfile {
  const role = normalizeAdminRole(row.role);
  return {
    id: Number(row.id),
    username: row.username,
    fullName: row.full_name,
    role,
    permissions:
      role === 'superadmin'
        ? [...ALL_ADMIN_PERMISSIONS]
        : normalizePermissions(row.permissions_json),
    isActive: row.is_active === undefined || row.is_active === null ? true : Boolean(row.is_active),
  };
}
