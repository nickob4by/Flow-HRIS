import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import {
  DB_PATH,
  db,
  hashPassword,
  hashPin,
  initDatabase,
  restoreDatabaseFromFile,
  verifyPassword,
  verifyPinHash,
  withTransaction,
} from './db.ts';
import {
  computeAttendanceMetrics,
  computeEmployeePayroll,
  round2,
  toPhtDate,
} from './phPayroll.ts';
import type {
  AttendanceLog,
  CompanySettings,
  Employee,
  Holiday,
  LeaveRequest,
  OvertimeRequest,
  PayrollRun,
  PunchAction,
  ShiftPreset,
  ShiftSchedule,
} from './types.ts';

initDatabase();

const app = express();

// Restrict CORS to local and private LAN origins only (prevents external websites from probing localhost:3001)
const ALLOWED_ORIGIN_RE =
  /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3})(:\d+)?$/i;

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || ALLOWED_ORIGIN_RE.test(origin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
  })
);
app.use(express.json({ limit: '256kb' }));

const PORT = Number(process.env.PORT ?? 3001);

// Lightweight brute-force protection (max 10 failures per key per 5 minutes)
const AUTH_WINDOW_MS = 5 * 60 * 1000;
const AUTH_MAX_FAILURES = 10;
const authFailures = new Map<string, { count: number; resetAt: number }>();

function isRateLimited(key: string): boolean {
  const entry = authFailures.get(key);
  if (!entry) return false;
  if (Date.now() > entry.resetAt) {
    authFailures.delete(key);
    return false;
  }
  return entry.count >= AUTH_MAX_FAILURES;
}

function recordAuthFailure(key: string): void {
  const now = Date.now();
  const entry = authFailures.get(key);
  if (!entry || now > entry.resetAt) {
    authFailures.set(key, { count: 1, resetAt: now + AUTH_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function clearAuthFailures(key: string): void {
  authFailures.delete(key);
}

/** Authenticate an active kiosk employee with brute-force rate limiting and hashed PIN verification. */
function authenticateKioskEmployee(
  req: Request,
  res: Response,
  employeeId: unknown,
  pin: unknown,
  invalidMessage = 'Invalid 4-digit PIN.'
): Employee | null {
  const empId = Number(employeeId);
  if (!Number.isFinite(empId) || empId <= 0 || !pin) {
    res.status(400).json({ error: 'Please select your name and enter your 4-digit PIN.' });
    return null;
  }

  const rateKey = `pin:${req.ip}:${empId}`;
  if (isRateLimited(rateKey)) {
    res.status(429).json({ error: 'Too many failed PIN attempts. Please wait 5 minutes.' });
    return null;
  }

  const emp = db
    .prepare('SELECT * FROM employees WHERE id = ? AND is_active = 1')
    .get(empId) as unknown as Employee | undefined;

  if (!emp || !emp.kiosk_pin || !verifyPinHash(String(pin), emp.kiosk_pin)) {
    recordAuthFailure(rateKey);
    res.status(401).json({ error: invalidMessage });
    return null;
  }

  clearAuthFailures(rateKey);
  return emp;
}

/** Strip kiosk_pin hash before sending employee records to the admin UI. */
function sanitizeEmployee<T extends Record<string, unknown>>(emp: T | undefined): Omit<T, 'kiosk_pin'> | undefined {
  if (!emp) return undefined;
  const { kiosk_pin: _omitted, ...safe } = emp;
  return safe;
}

/**
 * Resolve the active work_date and attendance log for kiosk punches.
 * Supports overnight shifts (e.g. 17:00–02:00): if yesterday has an open shift
 * (time_out IS NULL) clocked in within the last 18 hours, continue that shift.
 */
function resolveActiveWorkDateAndLog(employeeId: number): {
  workDate: string;
  log: AttendanceLog | undefined;
} {
  const nowMs = Date.now();
  const today = toPhtDate(new Date(nowMs));
  const yesterday = toPhtDate(new Date(nowMs - 86400000));

  const openYesterday = db
    .prepare(
      'SELECT * FROM attendance_logs WHERE employee_id = ? AND work_date = ? AND time_in IS NOT NULL AND time_out IS NULL'
    )
    .get(employeeId, yesterday) as unknown as AttendanceLog | undefined;

  if (openYesterday?.time_in) {
    const elapsedHours = (nowMs - Date.parse(openYesterday.time_in)) / 3600000;
    if (elapsedHours >= 0 && elapsedHours <= 18) {
      return { workDate: yesterday, log: openYesterday };
    }
  }

  const todayLog = db
    .prepare('SELECT * FROM attendance_logs WHERE employee_id = ? AND work_date = ?')
    .get(employeeId, today) as unknown as AttendanceLog | undefined;

  return { workDate: today, log: todayLog };
}

// Simple in-memory session store for Admin tokens (12h TTL)
interface AdminSession {
  adminId: number;
  username: string;
  fullName: string;
  expiresAt: number;
}
const sessions = new Map<string, AdminSession>();

interface AuthedRequest extends Request {
  admin?: AdminSession;
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  const auth = req.headers.authorization;
  const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : null;
  if (!token) {
    res.status(401).json({ error: 'Admin authentication required.' });
    return;
  }
  const session = sessions.get(token);
  if (!session || session.expiresAt < Date.now()) {
    sessions.delete(token);
    res.status(401).json({ error: 'Session expired. Please sign in again.' });
    return;
  }
  req.admin = session;
  next();
}

function getSettings(): CompanySettings {
  return db.prepare('SELECT * FROM settings WHERE id = 1').get() as unknown as CompanySettings;
}

function getEffectiveShift(
  emp: Pick<Employee, 'id' | 'shift_start' | 'shift_end'>,
  workDate: string
): { shift_start: string; shift_end: string; is_rest_day: number; label: string } {
  const sched = db
    .prepare('SELECT * FROM shift_schedules WHERE employee_id = ? AND work_date = ?')
    .get(emp.id, workDate) as unknown as ShiftSchedule | undefined;
  if (sched) {
    return {
      shift_start: sched.is_rest_day ? emp.shift_start : sched.shift_start || emp.shift_start,
      shift_end: sched.is_rest_day ? emp.shift_end : sched.shift_end || emp.shift_end,
      is_rest_day: sched.is_rest_day,
      label: sched.label,
    };
  }
  return {
    shift_start: emp.shift_start,
    shift_end: emp.shift_end,
    is_rest_day: 0,
    label: '',
  };
}

function formatMins(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(Number(totalMinutes) || 0));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function getAllowedActions(log: AttendanceLog | undefined): PunchAction[] {
  if (!log || !log.time_in) return ['time_in'];
  if (log.time_out) return [];
  if (log.break_out && !log.break_in) return ['break_in'];
  if (!log.break_out) return ['break_out', 'time_out'];
  return ['time_out'];
}

// ============================================================================
// PUBLIC KIOSK ENDPOINTS (No salaries, gov IDs, or PINs ever exposed)
// ============================================================================

app.get('/api/kiosk/employees', (_req: Request, res: Response) => {
  const nowMs = Date.now();
  const today = toPhtDate(new Date(nowMs));
  const yesterday = toPhtDate(new Date(nowMs - 86400000));
  const settings = getSettings();
  const rows = db
    .prepare(
      `
      SELECT
        e.id, e.employee_code, e.full_name, e.department, e.position,
        CASE WHEN s.id IS NOT NULL AND s.is_rest_day = 0 AND s.shift_start != '' THEN s.shift_start ELSE e.shift_start END as shift_start,
        CASE WHEN s.id IS NOT NULL AND s.is_rest_day = 0 AND s.shift_end != '' THEN s.shift_end ELSE e.shift_end END as shift_end,
        COALESCE(s.is_rest_day, 0) as is_rest_day,
        COALESCE(s.label, '') as shift_label,
        COALESCE(oy.time_in, a.time_in) as time_in,
        COALESCE(oy.break_out, a.break_out) as break_out,
        COALESCE(oy.break_in, a.break_in) as break_in,
        CASE WHEN oy.id IS NOT NULL THEN oy.time_out ELSE a.time_out END as time_out,
        COALESCE(oy.status, a.status) as today_status
      FROM employees e
      LEFT JOIN shift_schedules s
        ON s.employee_id = e.id AND s.work_date = ?
      LEFT JOIN attendance_logs a
        ON a.employee_id = e.id AND a.work_date = ?
      LEFT JOIN attendance_logs oy
        ON oy.employee_id = e.id AND oy.work_date = ? AND oy.time_in IS NOT NULL AND oy.time_out IS NULL
      WHERE e.is_active = 1
      ORDER BY e.full_name ASC
      `
    )
    .all(today, today, yesterday);

  res.json({
    company_name: settings.company_name,
    today,
    employees: rows,
  });
});

app.post('/api/kiosk/verify', (req: Request, res: Response) => {
  const { employee_id, pin } = req.body as { employee_id?: number; pin?: string };
  const emp = authenticateKioskEmployee(
    req,
    res,
    employee_id,
    pin,
    'Invalid 4-digit PIN. Please try again.'
  );
  if (!emp) return;

  const { workDate, log: activeLog } = resolveActiveWorkDateAndLog(emp.id);
  const effectiveShift = getEffectiveShift(emp, workDate);

  res.json({
    employee: {
      id: emp.id,
      employee_code: emp.employee_code,
      full_name: emp.full_name,
      department: emp.department,
      position: emp.position,
      shift_start: effectiveShift.shift_start,
      shift_end: effectiveShift.shift_end,
      is_rest_day: effectiveShift.is_rest_day,
      shift_label: effectiveShift.label,
      vl_credits: emp.vl_credits,
      sl_credits: emp.sl_credits,
      sil_credits: emp.sil_credits,
    },
    today: workDate,
    today_log: activeLog ?? null,
    allowed_actions: getAllowedActions(activeLog),
  });
});

app.post('/api/kiosk/punch', (req: Request, res: Response) => {
  const { employee_id, pin, action } = req.body as {
    employee_id?: number;
    pin?: string;
    action?: PunchAction;
  };

  if (!action) {
    res.status(400).json({ error: 'Missing employee, PIN, or punch action.' });
    return;
  }

  const emp = authenticateKioskEmployee(req, res, employee_id, pin);
  if (!emp) return;

  const { workDate, log: existing } = resolveActiveWorkDateAndLog(emp.id);
  const nowIso = new Date().toISOString();
  const settings = getSettings();

  const allowed = getAllowedActions(existing);
  if (!allowed.includes(action)) {
    res.status(400).json({
      error: `Action "${action.replace('_', ' ')}" is not valid for your current shift state.`,
    });
    return;
  }

  // 60-second anti-double-tap cooldown after the most recent punch
  if (existing) {
    const timestamps = [existing.time_in, existing.break_out, existing.break_in, existing.time_out]
      .filter((t): t is string => Boolean(t))
      .map((t) => Date.parse(t));
    const latestMs = timestamps.length > 0 ? Math.max(...timestamps) : 0;
    const elapsedSec = Math.floor((Date.now() - latestMs) / 1000);
    if (latestMs > 0 && elapsedSec < 60) {
      const wait = 60 - elapsedSec;
      res.status(429).json({
        error: `Anti-misclick cooldown active. Please wait ${wait}s before recording your next punch.`,
      });
      return;
    }
  }

  let timeIn = existing?.time_in ?? null;
  let breakOut = existing?.break_out ?? null;
  let breakIn = existing?.break_in ?? null;
  let timeOut = existing?.time_out ?? null;

  if (action === 'time_in') timeIn = nowIso;
  if (action === 'break_out') breakOut = nowIso;
  if (action === 'break_in') breakIn = nowIso;
  if (action === 'time_out') timeOut = nowIso;

  const effectiveShift = getEffectiveShift(emp, workDate);
  const metrics = computeAttendanceMetrics(
    workDate,
    timeIn,
    breakOut,
    breakIn,
    timeOut,
    effectiveShift,
    settings
  );

  if (!existing) {
    db.prepare(
      `
      INSERT INTO attendance_logs (
        employee_id, work_date, time_in, break_out, break_in, time_out,
        break_minutes, regular_hours, overtime_hours, night_diff_hours,
        late_minutes, undertime_minutes, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')
      `
    ).run(
      emp.id,
      workDate,
      timeIn,
      breakOut,
      breakIn,
      timeOut,
      metrics.break_minutes,
      metrics.regular_hours,
      metrics.overtime_hours,
      metrics.night_diff_hours,
      metrics.late_minutes,
      metrics.undertime_minutes,
      metrics.status
    );
  } else {
    db.prepare(
      `
      UPDATE attendance_logs
      SET time_in = ?, break_out = ?, break_in = ?, time_out = ?,
          break_minutes = ?, regular_hours = ?, overtime_hours = ?,
          night_diff_hours = ?, late_minutes = ?, undertime_minutes = ?, status = ?
      WHERE id = ?
      `
    ).run(
      timeIn,
      breakOut,
      breakIn,
      timeOut,
      metrics.break_minutes,
      metrics.regular_hours,
      metrics.overtime_hours,
      metrics.night_diff_hours,
      metrics.late_minutes,
      metrics.undertime_minutes,
      metrics.status,
      existing.id
    );
  }

  const updated = db
    .prepare('SELECT * FROM attendance_logs WHERE employee_id = ? AND work_date = ?')
    .get(emp.id, workDate) as unknown as AttendanceLog;

  const labels: Record<PunchAction, string> = {
    time_in: 'Timed In',
    break_out: 'Started Break',
    break_in: 'Returned from Break',
    time_out: 'Timed Out',
  };

  // Build real-time exception alerts for the employee
  const alerts: string[] = [];
  if (action === 'time_in' && updated.late_minutes > 0) {
    alerts.push(
      `Late arrival recorded: ${formatMins(updated.late_minutes)} past shift start (${effectiveShift.shift_start}).`
    );
  }
  if (action === 'time_out') {
    if (settings.auto_deduct_break && !updated.break_out && updated.break_minutes > 0) {
      alerts.push(
        `No break was punched on a 5h+ shift — ${formatMins(updated.break_minutes)} unpaid meal break was automatically deducted.`
      );
    }
    if (updated.undertime_minutes > 0) {
      alerts.push(
        `Undertime recorded: ${formatMins(updated.undertime_minutes)} short of your ${settings.standard_hours_per_day}h shift.`
      );
    }
    if (updated.overtime_hours > 0 && settings.require_approved_ot) {
      const approvedOt = db
        .prepare(
          `SELECT COALESCE(SUM(hours), 0) as total
           FROM overtime_requests
           WHERE employee_id = ? AND work_date = ? AND status = 'approved'`
        )
        .get(emp.id, workDate) as { total: number };
      if ((approvedOt?.total ?? 0) < updated.overtime_hours) {
        alerts.push(
          `${updated.overtime_hours}h overtime logged — submit an Overtime Request in My DTR so HR can approve it for payroll.`
        );
      }
    }
  }

  res.json({
    message: `${emp.full_name} — ${labels[action]} successfully.`,
    log: updated,
    allowed_actions: getAllowedActions(updated),
    alerts,
  });
});

app.post('/api/kiosk/leave', (req: Request, res: Response) => {
  const { employee_id, pin, leave_type, start_date, end_date, reason } = req.body as {
    employee_id?: number;
    pin?: string;
    leave_type?: string;
    start_date?: string;
    end_date?: string;
    reason?: string;
  };

  const emp = authenticateKioskEmployee(req, res, employee_id, pin);
  if (!emp) return;

  const allowedLeaveTypes = ['VL', 'SL', 'SIL', 'Emergency', 'Unpaid'];
  const startMs = start_date ? Date.parse(`${start_date}T00:00:00Z`) : Number.NaN;
  const endMs = end_date ? Date.parse(`${end_date}T00:00:00Z`) : Number.NaN;
  const computedDays =
    Number.isFinite(startMs) && Number.isFinite(endMs)
      ? Math.round((endMs - startMs) / 86400000) + 1
      : 0;

  if (
    !leave_type ||
    !allowedLeaveTypes.includes(leave_type) ||
    !start_date ||
    !end_date ||
    end_date < start_date ||
    computedDays <= 0 ||
    computedDays > 30 ||
    !reason?.trim()
  ) {
    res.status(400).json({
      error: 'Please enter a valid leave type, date range (1–30 days), and reason.',
    });
    return;
  }

  if (leave_type === 'VL' || leave_type === 'SL' || leave_type === 'SIL') {
    const baseCredits =
      leave_type === 'VL'
        ? emp.vl_credits
        : leave_type === 'SL'
          ? emp.sl_credits
          : emp.sil_credits;
    const pendingRow = db
      .prepare(
        `SELECT COALESCE(SUM(days), 0) as total
         FROM leave_requests
         WHERE employee_id = ? AND leave_type = ? AND status = 'pending'`
      )
      .get(emp.id, leave_type) as { total: number };
    const remaining = Math.max(0, round2(baseCredits - (pendingRow?.total ?? 0)));
    if (computedDays > remaining) {
      res.status(400).json({
        error: `Insufficient ${leave_type} credits: you have ${remaining} day${remaining === 1 ? '' : 's'} available${
          (pendingRow?.total ?? 0) > 0 ? ` (${pendingRow.total}d pending HR approval)` : ''
        }.`,
      });
      return;
    }
  }

  db.prepare(
    `INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, days, reason)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(emp.id, leave_type, start_date, end_date, computedDays, reason.trim());

  res.status(201).json({ message: 'Leave request submitted for HR approval.' });
});

app.post('/api/kiosk/overtime', (req: Request, res: Response) => {
  const { employee_id, pin, work_date, hours, reason } = req.body as {
    employee_id?: number;
    pin?: string;
    work_date?: string;
    hours?: number;
    reason?: string;
  };

  const emp = authenticateKioskEmployee(req, res, employee_id, pin);
  if (!emp) return;

  const parsedHours = Number(hours);
  if (!work_date || !Number.isInteger(parsedHours) || parsedHours < 1 || !reason?.trim()) {
    res.status(400).json({
      error: 'Overtime must be claimed in whole completed hours (1, 2, 3...) with a reason.',
    });
    return;
  }

  const dup = db
    .prepare(
      `SELECT id, status FROM overtime_requests
       WHERE employee_id = ? AND work_date = ? AND status IN ('pending', 'approved')
       LIMIT 1`
    )
    .get(emp.id, work_date) as { id: number; status: string } | undefined;

  if (dup) {
    res.status(409).json({
      error: `An overtime request for ${work_date} is already ${dup.status}.`,
    });
    return;
  }

  const dayLog = db
    .prepare('SELECT overtime_hours FROM attendance_logs WHERE employee_id = ? AND work_date = ?')
    .get(emp.id, work_date) as { overtime_hours: number } | undefined;

  const maxWholeOt = dayLog ? Math.floor(dayLog.overtime_hours) : null;
  if (maxWholeOt !== null && parsedHours > maxWholeOt) {
    res.status(400).json({
      error: `Requested OT (${parsedHours}h) cannot exceed completed overtime (${maxWholeOt}h).`,
    });
    return;
  }

  db.prepare(
    `INSERT INTO overtime_requests (employee_id, work_date, hours, reason)
     VALUES (?, ?, ?, ?)`
  ).run(emp.id, work_date, parsedHours, reason.trim());

  res.status(201).json({ message: 'Overtime request submitted for HR approval.' });
});

app.post('/api/kiosk/time-correction', (req: Request, res: Response) => {
  const { employee_id, pin, work_date, field, requested_time, reason } = req.body as {
    employee_id?: number;
    pin?: string;
    work_date?: string;
    field?: string;
    requested_time?: string;
    reason?: string;
  };

  const emp = authenticateKioskEmployee(req, res, employee_id, pin);
  if (!emp) return;

  const validFields = ['time_in', 'break_out', 'break_in', 'time_out', 'clear_time_out'];
  if (!work_date || !field || !validFields.includes(field) || !reason?.trim()) {
    res.status(400).json({ error: 'Please choose date, correction type, and reason.' });
    return;
  }

  if (field !== 'clear_time_out' && !requested_time) {
    res.status(400).json({ error: 'Please specify the correct time (HH:MM).' });
    return;
  }

  db.prepare(
    `INSERT INTO time_correction_requests (employee_id, work_date, field, requested_time, reason)
     VALUES (?, ?, ?, ?, ?)`
  ).run(emp.id, work_date, field, field === 'clear_time_out' ? '' : requested_time ?? '', reason.trim());

  res.status(201).json({ message: 'DTR correction request submitted for HR approval.' });
});

app.post('/api/kiosk/schedule', (req: Request, res: Response) => {
  const { employee_id, pin, week } = req.body as {
    employee_id?: number;
    pin?: string;
    week?: 'current' | 'next';
  };

  const emp = authenticateKioskEmployee(req, res, employee_id, pin);
  if (!emp) return;

  const today = toPhtDate();
  const [y, m, d] = today.split('-').map(Number);
  const utcDate = new Date(Date.UTC(y, m - 1, d));
  const dow = utcDate.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = dow === 0 ? -6 : 1 - dow;
  const weekOffsetDays = week === 'next' ? 7 : 0;
  const mondayMs = utcDate.getTime() + (diffToMonday + weekOffsetDays) * 86400000;
  const sundayMs = mondayMs + 6 * 86400000;

  const week_start = new Date(mondayMs).toISOString().slice(0, 10);
  const week_end = new Date(sundayMs).toISOString().slice(0, 10);

  const schedules = db
    .prepare(
      `SELECT * FROM shift_schedules
       WHERE employee_id = ? AND work_date >= ? AND work_date <= ?
       ORDER BY work_date ASC`
    )
    .all(emp.id, week_start, week_end);

  const holidays = db
    .prepare(
      `SELECT * FROM holidays
       WHERE holiday_date >= ? AND holiday_date <= ?
       ORDER BY holiday_date ASC`
    )
    .all(week_start, week_end);

  const approved_leaves = db
    .prepare(
      `SELECT id, leave_type, start_date, end_date, days
       FROM leave_requests
       WHERE employee_id = ? AND status = 'approved' AND start_date <= ? AND end_date >= ?
       ORDER BY start_date ASC`
    )
    .all(emp.id, week_end, week_start);

  res.json({
    week_start,
    week_end,
    today,
    schedules,
    holidays,
    approved_leaves,
  });
});

app.post('/api/kiosk/requests', (req: Request, res: Response) => {
  const { employee_id, pin } = req.body as { employee_id?: number; pin?: string };
  const emp = authenticateKioskEmployee(req, res, employee_id, pin);
  if (!emp) return;

  const leaves = db
    .prepare('SELECT * FROM leave_requests WHERE employee_id = ? ORDER BY id DESC LIMIT 50')
    .all(emp.id);
  const overtimes = db
    .prepare('SELECT * FROM overtime_requests WHERE employee_id = ? ORDER BY id DESC LIMIT 50')
    .all(emp.id);
  const corrections = db
    .prepare(
      'SELECT * FROM time_correction_requests WHERE employee_id = ? ORDER BY id DESC LIMIT 50'
    )
    .all(emp.id);

  res.json({ leaves, overtimes, corrections });
});

app.post('/api/kiosk/requests/cancel', (req: Request, res: Response) => {
  const { employee_id, pin, kind, id } = req.body as {
    employee_id?: number;
    pin?: string;
    kind?: 'leave' | 'overtime' | 'correction';
    id?: number;
  };
  const emp = authenticateKioskEmployee(req, res, employee_id, pin);
  if (!emp) return;

  const targetId = Number(id);
  if (!Number.isFinite(targetId) || targetId <= 0) {
    res.status(400).json({ error: 'Invalid request ID.' });
    return;
  }

  const tableByKind: Record<string, string> = {
    leave: 'leave_requests',
    overtime: 'overtime_requests',
    correction: 'time_correction_requests',
  };
  const table = kind ? tableByKind[kind] : undefined;
  if (!table) {
    res.status(400).json({ error: 'Invalid request type.' });
    return;
  }

  const existing = db
    .prepare(`SELECT id, status FROM ${table} WHERE id = ? AND employee_id = ?`)
    .get(targetId, emp.id) as { id: number; status: string } | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Request not found.' });
    return;
  }
  if (existing.status !== 'pending') {
    res.status(409).json({
      error: `Cannot cancel — this request has already been ${existing.status} by HR.`,
    });
    return;
  }

  db.prepare(`DELETE FROM ${table} WHERE id = ? AND employee_id = ? AND status = 'pending'`).run(
    targetId,
    emp.id
  );
  res.json({ ok: true, message: 'Pending request cancelled.' });
});

app.post('/api/kiosk/requests/update', (req: Request, res: Response) => {
  const {
    employee_id,
    pin,
    kind,
    id,
    leave_type,
    start_date,
    end_date,
    work_date,
    hours,
    field,
    requested_time,
    reason,
  } = req.body as {
    employee_id?: number;
    pin?: string;
    kind?: 'leave' | 'overtime' | 'correction';
    id?: number;
    leave_type?: string;
    start_date?: string;
    end_date?: string;
    work_date?: string;
    hours?: number;
    field?: string;
    requested_time?: string;
    reason?: string;
  };

  const emp = authenticateKioskEmployee(req, res, employee_id, pin);
  if (!emp) return;

  const targetId = Number(id);
  const cleanReason = String(reason ?? '').trim();
  if (!Number.isFinite(targetId) || targetId <= 0 || !cleanReason) {
    res.status(400).json({ error: 'Valid request ID and reason are required.' });
    return;
  }

  if (kind === 'leave') {
    const existing = db
      .prepare('SELECT id, status FROM leave_requests WHERE id = ? AND employee_id = ?')
      .get(targetId, emp.id) as { id: number; status: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Leave request not found.' });
      return;
    }
    if (existing.status !== 'pending') {
      res.status(409).json({ error: `Cannot edit — this leave has already been ${existing.status} by HR.` });
      return;
    }

    const allowedLeaveTypes = ['VL', 'SL', 'SIL', 'Emergency', 'Unpaid'];
    const startMs = start_date ? Date.parse(`${start_date}T00:00:00Z`) : Number.NaN;
    const endMs = end_date ? Date.parse(`${end_date}T00:00:00Z`) : Number.NaN;
    const computedDays =
      Number.isFinite(startMs) && Number.isFinite(endMs)
        ? Math.round((endMs - startMs) / 86400000) + 1
        : 0;

    if (
      !leave_type ||
      !allowedLeaveTypes.includes(leave_type) ||
      !start_date ||
      !end_date ||
      end_date < start_date ||
      computedDays <= 0 ||
      computedDays > 30
    ) {
      res.status(400).json({ error: 'Please enter a valid leave type and date range (1–30 days).' });
      return;
    }

    if (leave_type === 'VL' || leave_type === 'SL' || leave_type === 'SIL') {
      const baseCredits =
        leave_type === 'VL'
          ? emp.vl_credits
          : leave_type === 'SL'
            ? emp.sl_credits
            : emp.sil_credits;
      const otherPending = db
        .prepare(
          `SELECT COALESCE(SUM(days), 0) as total
           FROM leave_requests
           WHERE employee_id = ? AND leave_type = ? AND status = 'pending' AND id != ?`
        )
        .get(emp.id, leave_type, targetId) as { total: number };
      const remaining = Math.max(0, round2(baseCredits - (otherPending?.total ?? 0)));
      if (computedDays > remaining) {
        res.status(400).json({
          error: `Insufficient ${leave_type} credits: you have ${remaining} day${remaining === 1 ? '' : 's'} available.`,
        });
        return;
      }
    }

    db.prepare(
      `UPDATE leave_requests
       SET leave_type = ?, start_date = ?, end_date = ?, days = ?, reason = ?
       WHERE id = ? AND employee_id = ? AND status = 'pending'`
    ).run(leave_type, start_date, end_date, computedDays, cleanReason, targetId, emp.id);

    res.json({ ok: true, message: 'Pending leave request updated.' });
    return;
  }

  if (kind === 'overtime') {
    const existing = db
      .prepare('SELECT id, status FROM overtime_requests WHERE id = ? AND employee_id = ?')
      .get(targetId, emp.id) as { id: number; status: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Overtime request not found.' });
      return;
    }
    if (existing.status !== 'pending') {
      res.status(409).json({ error: `Cannot edit — this overtime request has already been ${existing.status} by HR.` });
      return;
    }

    const parsedHours = Number(hours);
    if (!work_date || !Number.isInteger(parsedHours) || parsedHours < 1) {
      res.status(400).json({ error: 'Enter a valid date and whole completed overtime hours (1, 2, 3...).' });
      return;
    }

    const dup = db
      .prepare(
        `SELECT id, status FROM overtime_requests
         WHERE employee_id = ? AND work_date = ? AND status IN ('pending', 'approved') AND id != ?
         LIMIT 1`
      )
      .get(emp.id, work_date, targetId) as { id: number; status: string } | undefined;
    if (dup) {
      res.status(409).json({ error: `Another overtime request for ${work_date} is already ${dup.status}.` });
      return;
    }

    const dayLog = db
      .prepare('SELECT overtime_hours FROM attendance_logs WHERE employee_id = ? AND work_date = ?')
      .get(emp.id, work_date) as { overtime_hours: number } | undefined;
    const maxWholeOt = dayLog ? Math.floor(dayLog.overtime_hours) : null;
    if (maxWholeOt !== null && parsedHours > maxWholeOt) {
      res.status(400).json({
        error: `Requested OT (${parsedHours}h) cannot exceed completed overtime (${maxWholeOt}h).`,
      });
      return;
    }

    db.prepare(
      `UPDATE overtime_requests
       SET work_date = ?, hours = ?, reason = ?
       WHERE id = ? AND employee_id = ? AND status = 'pending'`
    ).run(work_date, parsedHours, cleanReason, targetId, emp.id);

    res.json({ ok: true, message: 'Pending overtime request updated.' });
    return;
  }

  if (kind === 'correction') {
    const existing = db
      .prepare('SELECT id, status FROM time_correction_requests WHERE id = ? AND employee_id = ?')
      .get(targetId, emp.id) as { id: number; status: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'DTR correction request not found.' });
      return;
    }
    if (existing.status !== 'pending') {
      res.status(409).json({
        error: `Cannot edit — this DTR correction has already been ${existing.status} by HR.`,
      });
      return;
    }

    const validFields = ['time_in', 'break_out', 'break_in', 'time_out', 'clear_time_out'];
    if (!work_date || !field || !validFields.includes(field)) {
      res.status(400).json({ error: 'Please choose a valid date and correction type.' });
      return;
    }
    if (field !== 'clear_time_out' && !requested_time) {
      res.status(400).json({ error: 'Please specify the correct time (HH:MM).' });
      return;
    }

    db.prepare(
      `UPDATE time_correction_requests
       SET work_date = ?, field = ?, requested_time = ?, reason = ?
       WHERE id = ? AND employee_id = ? AND status = 'pending'`
    ).run(
      work_date,
      field,
      field === 'clear_time_out' ? '' : requested_time ?? '',
      cleanReason,
      targetId,
      emp.id
    );

    res.json({ ok: true, message: 'Pending DTR correction updated.' });
    return;
  }

  res.status(400).json({ error: 'Invalid request type.' });
});

app.post('/api/kiosk/dtr', (req: Request, res: Response) => {
  const { employee_id, pin, range } = req.body as {
    employee_id?: number;
    pin?: string;
    range?: 'cutoff' | '30d';
  };

  const emp = authenticateKioskEmployee(req, res, employee_id, pin);
  if (!emp) return;

  const today = toPhtDate();
  const [y, m, d] = today.split('-').map(Number);
  const mm = String(m).padStart(2, '0');
  let start: string;
  let end: string;

  if (range === '30d') {
    start = toPhtDate(new Date(Date.now() - 29 * 86400000));
    end = today;
  } else if (d <= 15) {
    start = `${y}-${mm}-01`;
    end = `${y}-${mm}-15`;
  } else {
    const lastDay = new Date(y, m, 0).getDate();
    start = `${y}-${mm}-16`;
    end = `${y}-${mm}-${String(lastDay).padStart(2, '0')}`;
  }

  const logs = db
    .prepare(
      `SELECT * FROM attendance_logs
       WHERE employee_id = ? AND work_date >= ? AND work_date <= ?
       ORDER BY work_date DESC`
    )
    .all(emp.id, start, end);

  const corrections = db
    .prepare(
      `SELECT * FROM time_correction_requests
       WHERE employee_id = ? AND work_date >= ? AND work_date <= ?
       ORDER BY created_at DESC`
    )
    .all(emp.id, start, end);

  const overtime_requests = db
    .prepare(
      `SELECT * FROM overtime_requests
       WHERE employee_id = ? AND work_date >= ? AND work_date <= ?
       ORDER BY created_at DESC`
    )
    .all(emp.id, start, end);

  const settings = getSettings();

  res.json({
    start,
    end,
    logs,
    corrections,
    overtime_requests,
    policy: {
      auto_deduct_break: Boolean(settings.auto_deduct_break),
      require_approved_ot: Boolean(settings.require_approved_ot),
      allowed_break_minutes: settings.allowed_break_minutes,
    },
  });
});

app.post('/api/kiosk/change-pin', (req: Request, res: Response) => {
  const { employee_id, current_pin, new_pin } = req.body as {
    employee_id?: number;
    current_pin?: string;
    new_pin?: string;
  };

  const cur = String(current_pin ?? '').trim();
  const next = String(new_pin ?? '').trim();

  const emp = authenticateKioskEmployee(
    req,
    res,
    employee_id,
    cur,
    'Current 4-digit PIN is incorrect.'
  );
  if (!emp) return;

  if (!/^\d{4}$/.test(next)) {
    res.status(400).json({ error: 'New PIN must be exactly 4 numeric digits.' });
    return;
  }

  if (next === cur) {
    res.status(400).json({ error: 'New PIN must be different from your current PIN.' });
    return;
  }

  db.prepare('UPDATE employees SET kiosk_pin = ? WHERE id = ?').run(hashPin(next), emp.id);
  res.json({ message: 'Your 4-digit kiosk PIN has been updated.' });
});

// ============================================================================
// ADMIN AUTHENTICATION
// ============================================================================

app.post('/api/auth/login', (req: Request, res: Response) => {
  const { username, password } = req.body as { username?: string; password?: string };
  if (!password) {
    res.status(400).json({ error: 'Admin password is required.' });
    return;
  }

  const rateKey = `admin:${req.ip}`;
  if (isRateLimited(rateKey)) {
    res.status(429).json({ error: 'Too many failed login attempts. Please wait 5 minutes.' });
    return;
  }

  const targetUser = (username ?? 'admin').trim() || 'admin';
  const admin = db
    .prepare('SELECT * FROM admins WHERE username = ?')
    .get(targetUser) as
    | { id: number; username: string; password_hash: string; full_name: string }
    | undefined;

  if (!admin || !verifyPassword(password, admin.password_hash)) {
    recordAuthFailure(rateKey);
    res.status(401).json({ error: 'Invalid admin password.' });
    return;
  }
  clearAuthFailures(rateKey);

  const token = crypto.randomBytes(32).toString('hex');
  const session: AdminSession = {
    adminId: admin.id,
    username: admin.username,
    fullName: admin.full_name,
    expiresAt: Date.now() + 12 * 3600 * 1000,
  };
  sessions.set(token, session);

  res.json({
    token,
    admin: { username: admin.username, fullName: admin.full_name },
  });
});

app.get('/api/auth/me', requireAdmin, (req: AuthedRequest, res: Response) => {
  res.json({
    admin: { username: req.admin!.username, fullName: req.admin!.fullName },
  });
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  const auth = req.headers.authorization;
  const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : null;
  if (token) sessions.delete(token);
  res.json({ ok: true });
});

app.post('/api/auth/change-password', requireAdmin, (req: AuthedRequest, res: Response) => {
  const { current_password, new_password } = req.body as {
    current_password?: string;
    new_password?: string;
  };
  if (!current_password || !new_password || new_password.length < 6) {
    res.status(400).json({ error: 'New password must be at least 6 characters.' });
    return;
  }
  const admin = db
    .prepare('SELECT * FROM admins WHERE id = ?')
    .get(req.admin!.adminId) as { id: number; password_hash: string } | undefined;

  if (!admin || !verifyPassword(current_password, admin.password_hash)) {
    res.status(400).json({ error: 'Current password is incorrect.' });
    return;
  }

  db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(
    hashPassword(new_password),
    admin.id
  );
  res.json({ message: 'Admin password updated successfully.' });
});

// ============================================================================
// PROTECTED ADMIN HRIS & PAYROLL ENDPOINTS
// ============================================================================

app.get('/api/admin/dashboard', requireAdmin, (_req: AuthedRequest, res: Response) => {
  const today = toPhtDate();
  const [y, m, d] = today.split('-').map(Number);
  const mm = String(m).padStart(2, '0');
  const cutoffStart = d <= 15 ? `${y}-${mm}-01` : `${y}-${mm}-16`;
  const lastDay = new Date(y, m, 0).getDate();
  const cutoffEnd =
    d <= 15 ? `${y}-${mm}-15` : `${y}-${mm}-${String(lastDay).padStart(2, '0')}`;

  const activeEmployees = db
    .prepare(
      `SELECT id, employee_code, full_name, department, position, shift_start, shift_end
       FROM employees
       WHERE is_active = 1
       ORDER BY full_name ASC`
    )
    .all() as unknown as Array<{
    id: number;
    employee_code: string;
    full_name: string;
    department: string;
    position: string;
    shift_start: string;
    shift_end: string;
  }>;
  const totalEmployees = activeEmployees.length;

  const todayLogs = db
    .prepare(
      `
      SELECT a.*, e.full_name as employee_name, e.employee_code, e.department, e.position
      FROM attendance_logs a
      JOIN employees e ON e.id = a.employee_id
      WHERE a.work_date = ?
      ORDER BY a.time_in DESC
      `
    )
    .all(today) as unknown as AttendanceLog[];

  const todaySchedules = db
    .prepare('SELECT * FROM shift_schedules WHERE work_date = ?')
    .all(today) as unknown as ShiftSchedule[];

  const todayLeaves = db
    .prepare(
      `SELECT employee_id, leave_type FROM leave_requests
       WHERE status = 'approved' AND start_date <= ? AND end_date >= ?`
    )
    .all(today, today) as unknown as Array<{ employee_id: number; leave_type: string }>;

  const logByEmp = new Map(todayLogs.map((l) => [l.employee_id, l]));
  const schedByEmp = new Map(todaySchedules.map((s) => [s.employee_id, s]));
  const leaveByEmp = new Map(todayLeaves.map((l) => [l.employee_id, l.leave_type]));

  const todayRoster = activeEmployees.map((emp) => {
    const log = logByEmp.get(emp.id) ?? null;
    const sched = schedByEmp.get(emp.id) ?? null;
    const leaveType = leaveByEmp.get(emp.id) ?? null;
    const isRestDay = Boolean(sched?.is_rest_day);
    const shiftStart = isRestDay ? '' : sched?.shift_start || emp.shift_start;
    const shiftEnd = isRestDay ? '' : sched?.shift_end || emp.shift_end;
    const status = log
      ? log.status
      : leaveType
        ? 'On Leave'
        : isRestDay
          ? 'Rest Day'
          : 'Not In Yet';

    return {
      employee_id: emp.id,
      employee_code: emp.employee_code,
      employee_name: emp.full_name,
      department: emp.department,
      shift_label: isRestDay
        ? 'Rest Day'
        : leaveType
          ? `Leave (${leaveType})`
          : `${shiftStart}–${shiftEnd}`,
      is_rest_day: isRestDay,
      leave_type: leaveType,
      time_in: log?.time_in ?? null,
      break_out: log?.break_out ?? null,
      break_in: log?.break_in ?? null,
      time_out: log?.time_out ?? null,
      break_minutes: log?.break_minutes ?? 0,
      auto_break: Boolean(log && !log.break_out && log.break_minutes > 0),
      regular_hours: log?.regular_hours ?? 0,
      overtime_hours: log?.overtime_hours ?? 0,
      late_minutes: log?.late_minutes ?? 0,
      undertime_minutes: log?.undertime_minutes ?? 0,
      status,
    };
  });

  // Sort roster: clocked in / on break first, then completed, then not in yet, then rest/leave
  const rosterRank = (status: string) => {
    if (status === 'Clocked In' || status === 'On Break') return 0;
    if (status === 'Late' || status === 'Present') return 1;
    if (status === 'Not In Yet') return 2;
    return 3;
  };
  todayRoster.sort(
    (a, b) => rosterRank(a.status) - rosterRank(b.status) || a.employee_name.localeCompare(b.employee_name)
  );

  const clockedIn = todayLogs.filter((l) => l.status === 'Clocked In').length;
  const onBreak = todayLogs.filter((l) => l.status === 'On Break').length;
  const completedToday = todayLogs.filter((l) => Boolean(l.time_out)).length;
  const lateToday = todayLogs.filter((l) => l.late_minutes > 0).length;
  const undertimeToday = todayLogs.filter((l) => l.undertime_minutes > 0).length;

  // Build Needs-Attention exceptions across the current cutoff (plus any older open punches)
  const settings = getSettings();
  const cutoffLogs = db
    .prepare(
      `SELECT a.*, e.full_name as employee_name, e.department
       FROM attendance_logs a
       JOIN employees e ON e.id = a.employee_id
       WHERE a.work_date >= ? OR (a.work_date < ? AND a.time_out IS NULL)
       ORDER BY a.work_date DESC, e.full_name ASC`
    )
    .all(cutoffStart, today) as unknown as AttendanceLog[];

  const approvedOtRows = db
    .prepare(
      `SELECT employee_id, work_date, SUM(hours) as hours
       FROM overtime_requests
       WHERE status = 'approved' AND work_date >= ?
       GROUP BY employee_id, work_date`
    )
    .all(cutoffStart) as unknown as Array<{ employee_id: number; work_date: string; hours: number }>;
  const approvedOtMap = new Map(
    approvedOtRows.map((r) => [`${r.employee_id}:${r.work_date}`, r.hours])
  );

  type ExceptionKind = 'open_prev' | 'undertime' | 'late' | 'unapproved_ot' | 'auto_break';
  const exceptions: Array<{
    id: string;
    kind: ExceptionKind;
    employee_id: number;
    employee_name: string;
    department: string;
    work_date: string;
    detail: string;
  }> = [];

  for (const log of cutoffLogs) {
    if (!log.time_out && log.work_date < today) {
      exceptions.push({
        id: `open-${log.id}`,
        kind: 'open_prev',
        employee_id: log.employee_id,
        employee_name: log.employee_name ?? '',
        department: log.department ?? '',
        work_date: log.work_date,
        detail: 'Missing Time Out (skipped in payroll)',
      });
    }
    if (log.undertime_minutes > 0) {
      exceptions.push({
        id: `ut-${log.id}`,
        kind: 'undertime',
        employee_id: log.employee_id,
        employee_name: log.employee_name ?? '',
        department: log.department ?? '',
        work_date: log.work_date,
        detail: `Undertime ${formatMins(log.undertime_minutes)} (${log.regular_hours}h worked)`,
      });
    }
    if (log.late_minutes > 0) {
      exceptions.push({
        id: `late-${log.id}`,
        kind: 'late',
        employee_id: log.employee_id,
        employee_name: log.employee_name ?? '',
        department: log.department ?? '',
        work_date: log.work_date,
        detail: `Late ${formatMins(log.late_minutes)}`,
      });
    }
    if (
      settings.require_approved_ot &&
      Math.floor(log.overtime_hours) >= 1 &&
      log.overtime_hours > (approvedOtMap.get(`${log.employee_id}:${log.work_date}`) ?? 0)
    ) {
      exceptions.push({
        id: `ot-${log.id}`,
        kind: 'unapproved_ot',
        employee_id: log.employee_id,
        employee_name: log.employee_name ?? '',
        department: log.department ?? '',
        work_date: log.work_date,
        detail: `+${Math.floor(log.overtime_hours)}h OT unapproved`,
      });
    }
    if (!log.break_out && log.break_minutes > 0) {
      exceptions.push({
        id: `ab-${log.id}`,
        kind: 'auto_break',
        employee_id: log.employee_id,
        employee_name: log.employee_name ?? '',
        department: log.department ?? '',
        work_date: log.work_date,
        detail: `No break punched (${log.break_minutes}m auto-deducted)`,
      });
    }
  }

  const openPreviousDays = exceptions.filter((e) => e.kind === 'open_prev').length;

  const pendingLeaves = (
    db.prepare("SELECT COUNT(*) as c FROM leave_requests WHERE status = 'pending'").get() as {
      c: number;
    }
  ).c;
  const pendingOvertimes = (
    db.prepare("SELECT COUNT(*) as c FROM overtime_requests WHERE status = 'pending'").get() as {
      c: number;
    }
  ).c;
  const pendingCorrections = (
    db.prepare("SELECT COUNT(*) as c FROM time_correction_requests WHERE status = 'pending'").get() as {
      c: number;
    }
  ).c;

  const latestPayroll = db
    .prepare('SELECT * FROM payroll_runs ORDER BY id DESC LIMIT 1')
    .get() as unknown as PayrollRun | undefined;

  const nextHoliday = db
    .prepare('SELECT * FROM holidays WHERE holiday_date >= ? ORDER BY holiday_date ASC LIMIT 1')
    .get(today) as unknown as Holiday | undefined;

  res.json({
    today,
    cutoff: { start: cutoffStart, end: cutoffEnd },
    nextHoliday: nextHoliday ?? null,
    stats: {
      totalEmployees,
      clockedIn,
      onBreak,
      completedToday,
      lateToday,
      undertimeToday,
      openPreviousDays,
      exceptionsCount: exceptions.length,
      pendingRequests: pendingLeaves + pendingOvertimes + pendingCorrections,
      latestPayrollNet: latestPayroll?.total_net ?? 0,
    },
    todayLogs,
    todayRoster,
    exceptions: exceptions.slice(0, 15),
    latestPayroll: latestPayroll ?? null,
  });
});

// --- EMPLOYEES (201 FILE) ---

app.get('/api/admin/employees', requireAdmin, (_req: AuthedRequest, res: Response) => {
  const employees = (
    db.prepare('SELECT * FROM employees ORDER BY employee_code ASC').all() as Array<
      Record<string, unknown>
    >
  ).map((emp) => sanitizeEmployee(emp));
  res.json({ employees });
});

app.post('/api/admin/employees', requireAdmin, (req: AuthedRequest, res: Response) => {
  const b = req.body as Partial<Employee>;
  if (!b.employee_code || !b.full_name || !b.department || !b.position || !b.base_rate || !b.kiosk_pin) {
    res.status(400).json({ error: 'Code, Name, Department, Position, Base Rate, and 4-digit PIN are required.' });
    return;
  }
  if (!/^\d{4}$/.test(String(b.kiosk_pin).trim())) {
    res.status(400).json({ error: 'Kiosk PIN must be exactly 4 numeric digits.' });
    return;
  }
  if (!Number.isFinite(Number(b.base_rate)) || Number(b.base_rate) < 0 || Number(b.allowance_per_cutoff ?? 0) < 0) {
    res.status(400).json({ error: 'Base rate and allowance must be non-negative numbers.' });
    return;
  }
  try {
    const info = db
      .prepare(
        `
        INSERT INTO employees (
          employee_code, full_name, department, position, employment_status,
          hire_date, pay_basis, base_rate, allowance_per_cutoff, rest_days_per_week,
          shift_start, shift_end, sss_no, philhealth_no, pagibig_no, tin_no,
          email, phone, vl_credits, sl_credits, sil_credits, kiosk_pin, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `
      )
      .run(
        b.employee_code.trim(),
        b.full_name.trim(),
        b.department.trim(),
        b.position.trim(),
        b.employment_status ?? 'Regular',
        b.hire_date ?? toPhtDate(),
        b.pay_basis ?? 'daily',
        Number(b.base_rate),
        Number(b.allowance_per_cutoff ?? 0),
        Number(b.rest_days_per_week) === 2 ? 2 : 1,
        b.shift_start ?? '09:00',
        b.shift_end ?? '18:00',
        b.sss_no ?? '',
        b.philhealth_no ?? '',
        b.pagibig_no ?? '',
        b.tin_no ?? '',
        b.email ?? '',
        b.phone ?? '',
        Number(b.vl_credits ?? 5),
        Number(b.sl_credits ?? 5),
        Number(b.sil_credits ?? 5),
        hashPin(String(b.kiosk_pin).trim()),
        b.is_active ?? 1
      );
    const created = db.prepare('SELECT * FROM employees WHERE id = ?').get(info.lastInsertRowid) as
      | Record<string, unknown>
      | undefined;
    res.status(201).json({ employee: sanitizeEmployee(created) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.put('/api/admin/employees/:id', requireAdmin, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT id, kiosk_pin FROM employees WHERE id = ?').get(id) as
    | { id: number; kiosk_pin: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Employee not found.' });
    return;
  }

  const b = req.body as Partial<Employee>;
  const rawPin = b.kiosk_pin !== undefined ? String(b.kiosk_pin).trim() : '';
  let nextPinHash = existing.kiosk_pin;
  if (rawPin.length > 0) {
    if (!/^\d{4}$/.test(rawPin)) {
      res.status(400).json({ error: 'Kiosk PIN must be exactly 4 numeric digits.' });
      return;
    }
    nextPinHash = hashPin(rawPin);
  }
  if (!Number.isFinite(Number(b.base_rate ?? 0)) || Number(b.base_rate ?? 0) < 0 || Number(b.allowance_per_cutoff ?? 0) < 0) {
    res.status(400).json({ error: 'Base rate and allowance must be non-negative numbers.' });
    return;
  }
  try {
    db.prepare(
      `
      UPDATE employees SET
        employee_code = ?, full_name = ?, department = ?, position = ?,
        employment_status = ?, hire_date = ?, pay_basis = ?, base_rate = ?,
        allowance_per_cutoff = ?, rest_days_per_week = ?, shift_start = ?, shift_end = ?,
        sss_no = ?, philhealth_no = ?, pagibig_no = ?, tin_no = ?,
        email = ?, phone = ?, vl_credits = ?, sl_credits = ?, sil_credits = ?,
        kiosk_pin = ?, is_active = ?
      WHERE id = ?
      `
    ).run(
      b.employee_code?.trim() ?? '',
      b.full_name?.trim() ?? '',
      b.department?.trim() ?? '',
      b.position?.trim() ?? '',
      b.employment_status ?? 'Regular',
      b.hire_date ?? toPhtDate(),
      b.pay_basis ?? 'daily',
      Number(b.base_rate ?? 0),
      Number(b.allowance_per_cutoff ?? 0),
      Number(b.rest_days_per_week) === 2 ? 2 : 1,
      b.shift_start ?? '09:00',
      b.shift_end ?? '18:00',
      b.sss_no ?? '',
      b.philhealth_no ?? '',
      b.pagibig_no ?? '',
      b.tin_no ?? '',
      b.email ?? '',
      b.phone ?? '',
      Number(b.vl_credits ?? 5),
      Number(b.sl_credits ?? 5),
      Number(b.sil_credits ?? 5),
      nextPinHash,
      Number(b.is_active ?? 1),
      id
    );
    const updated = db.prepare('SELECT * FROM employees WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    res.json({ employee: sanitizeEmployee(updated) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.patch('/api/admin/employees/:id/pin', requireAdmin, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const { kiosk_pin } = req.body as { kiosk_pin?: string };
  const cleanPin = String(kiosk_pin ?? '').trim();
  if (!/^\d{4}$/.test(cleanPin)) {
    res.status(400).json({ error: 'Kiosk PIN must be exactly 4 numeric digits.' });
    return;
  }
  const existing = db.prepare('SELECT id, full_name FROM employees WHERE id = ?').get(id) as
    | { id: number; full_name: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Employee not found.' });
    return;
  }
  db.prepare('UPDATE employees SET kiosk_pin = ? WHERE id = ?').run(hashPin(cleanPin), id);
  res.json({ ok: true, message: `Kiosk PIN updated for ${existing.full_name}.` });
});

app.delete('/api/admin/employees/:id', requireAdmin, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  db.prepare('DELETE FROM employees WHERE id = ?').run(id);
  res.json({ ok: true });
});

// --- DTR / ATTENDANCE ---

app.get('/api/admin/attendance', requireAdmin, (req: AuthedRequest, res: Response) => {
  const { start, end, employee_id } = req.query as {
    start?: string;
    end?: string;
    employee_id?: string;
  };

  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (start) {
    conditions.push('a.work_date >= ?');
    params.push(start);
  }
  if (end) {
    conditions.push('a.work_date <= ?');
    params.push(end);
  }
  if (employee_id) {
    conditions.push('a.employee_id = ?');
    params.push(Number(employee_id));
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const logs = db
    .prepare(
      `
      SELECT a.*, e.full_name as employee_name, e.employee_code, e.department
      FROM attendance_logs a
      JOIN employees e ON e.id = a.employee_id
      ${where}
      ORDER BY a.work_date DESC, e.full_name ASC
      `
    )
    .all(...params);

  const otConditions: string[] = ["status = 'approved'"];
  const otParams: Array<string | number> = [];
  if (start) {
    otConditions.push('work_date >= ?');
    otParams.push(start);
  }
  if (end) {
    otConditions.push('work_date <= ?');
    otParams.push(end);
  }
  if (employee_id) {
    otConditions.push('employee_id = ?');
    otParams.push(Number(employee_id));
  }

  const approved_ot = db
    .prepare(
      `SELECT employee_id, work_date, SUM(hours) as hours
       FROM overtime_requests
       WHERE ${otConditions.join(' AND ')}
       GROUP BY employee_id, work_date`
    )
    .all(...otParams);

  const settings = getSettings();

  res.json({
    logs,
    approved_ot,
    policy: {
      auto_deduct_break: Boolean(settings.auto_deduct_break),
      require_approved_ot: Boolean(settings.require_approved_ot),
      allowed_break_minutes: settings.allowed_break_minutes,
    },
  });
});

app.put('/api/admin/attendance/:id', requireAdmin, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const existing = db
    .prepare('SELECT * FROM attendance_logs WHERE id = ?')
    .get(id) as unknown as AttendanceLog | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Attendance log not found.' });
    return;
  }

  if (isRangeInFinalizedPayroll(existing.work_date)) {
    res.status(409).json({
      error: 'Cannot edit attendance — this date falls within a finalized payroll cutoff.',
    });
    return;
  }

  const emp = db
    .prepare('SELECT * FROM employees WHERE id = ?')
    .get(existing.employee_id) as unknown as Employee;
  const settings = getSettings();
  const effectiveShift = getEffectiveShift(emp, existing.work_date);

  const { time_in, break_out, break_in, time_out, notes } = req.body as {
    time_in?: string | null;
    break_out?: string | null;
    break_in?: string | null;
    time_out?: string | null;
    notes?: string;
  };

  const nextIn = time_in !== undefined ? time_in || null : existing.time_in;
  const nextBreakOut = break_out !== undefined ? break_out || null : existing.break_out;
  const nextBreakIn = break_in !== undefined ? break_in || null : existing.break_in;
  const nextOut = time_out !== undefined ? time_out || null : existing.time_out;

  const metrics = computeAttendanceMetrics(
    existing.work_date,
    nextIn,
    nextBreakOut,
    nextBreakIn,
    nextOut,
    effectiveShift,
    settings
  );

  db.prepare(
    `
    UPDATE attendance_logs
    SET time_in = ?, break_out = ?, break_in = ?, time_out = ?,
        break_minutes = ?, regular_hours = ?, overtime_hours = ?,
        night_diff_hours = ?, late_minutes = ?, undertime_minutes = ?,
        status = ?, notes = ?
    WHERE id = ?
    `
  ).run(
    nextIn,
    nextBreakOut,
    nextBreakIn,
    nextOut,
    metrics.break_minutes,
    metrics.regular_hours,
    metrics.overtime_hours,
    metrics.night_diff_hours,
    metrics.late_minutes,
    metrics.undertime_minutes,
    metrics.status,
    notes ?? existing.notes,
    id
  );

  const updated = db.prepare('SELECT * FROM attendance_logs WHERE id = ?').get(id);
  res.json({ log: updated });
});

// --- LEAVE & OVERTIME REQUESTS ---

app.get('/api/admin/requests', requireAdmin, (_req: AuthedRequest, res: Response) => {
  const leaves = db
    .prepare(
      `
      SELECT l.*, e.full_name as employee_name, e.department
      FROM leave_requests l
      JOIN employees e ON e.id = l.employee_id
      ORDER BY l.id DESC
      `
    )
    .all();

  const overtimes = db
    .prepare(
      `
      SELECT o.*, e.full_name as employee_name, e.department
      FROM overtime_requests o
      JOIN employees e ON e.id = o.employee_id
      ORDER BY o.id DESC
      `
    )
    .all();

  const corrections = db
    .prepare(
      `
      SELECT c.*, e.full_name as employee_name, e.department
      FROM time_correction_requests c
      JOIN employees e ON e.id = c.employee_id
      ORDER BY c.id DESC
      `
    )
    .all();

  const finalized_ranges = db
    .prepare(
      `SELECT period_start, period_end FROM payroll_runs WHERE status = 'finalized'`
    )
    .all();

  res.json({ leaves, overtimes, corrections, finalized_ranges });
});

function isRangeInFinalizedPayroll(startDate: string, endDate: string = startDate): boolean {
  const row = db
    .prepare(
      `SELECT id FROM payroll_runs
       WHERE status = 'finalized' AND period_start <= ? AND period_end >= ?
       LIMIT 1`
    )
    .get(endDate, startDate);
  return Boolean(row);
}

app.patch('/api/admin/leaves/:id', requireAdmin, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const { status } = req.body as { status?: 'approved' | 'rejected' | 'pending' };
  if (status !== 'approved' && status !== 'rejected' && status !== 'pending') {
    res.status(400).json({ error: 'Invalid status.' });
    return;
  }

  const leave = db.prepare('SELECT * FROM leave_requests WHERE id = ?').get(id) as
    | {
        id: number;
        employee_id: number;
        leave_type: string;
        start_date: string;
        end_date: string;
        days: number;
        status: string;
      }
    | undefined;

  if (!leave) {
    res.status(404).json({ error: 'Leave request not found.' });
    return;
  }

  if (status === 'pending' && isRangeInFinalizedPayroll(leave.start_date, leave.end_date)) {
    res.status(409).json({
      error: 'Cannot revoke — this leave falls within a finalized payroll cutoff.',
    });
    return;
  }

  withTransaction(() => {
    db.prepare('UPDATE leave_requests SET status = ? WHERE id = ?').run(status, id);

    // Auto-deduct credits when transitioning from pending -> approved
    if (leave.status === 'pending' && status === 'approved') {
      if (leave.leave_type === 'VL') {
        db.prepare('UPDATE employees SET vl_credits = MAX(0, vl_credits - ?) WHERE id = ?').run(
          leave.days,
          leave.employee_id
        );
      } else if (leave.leave_type === 'SL') {
        db.prepare('UPDATE employees SET sl_credits = MAX(0, sl_credits - ?) WHERE id = ?').run(
          leave.days,
          leave.employee_id
        );
      } else if (leave.leave_type === 'SIL') {
        db.prepare('UPDATE employees SET sil_credits = MAX(0, sil_credits - ?) WHERE id = ?').run(
          leave.days,
          leave.employee_id
        );
      }
    }

    // Refund credits when revoking an approved leave back to pending
    if (leave.status === 'approved' && status === 'pending') {
      if (leave.leave_type === 'VL') {
        db.prepare('UPDATE employees SET vl_credits = vl_credits + ? WHERE id = ?').run(
          leave.days,
          leave.employee_id
        );
      } else if (leave.leave_type === 'SL') {
        db.prepare('UPDATE employees SET sl_credits = sl_credits + ? WHERE id = ?').run(
          leave.days,
          leave.employee_id
        );
      } else if (leave.leave_type === 'SIL') {
        db.prepare('UPDATE employees SET sil_credits = sil_credits + ? WHERE id = ?').run(
          leave.days,
          leave.employee_id
        );
      }
    }
  });

  res.json({ ok: true });
});

app.patch('/api/admin/overtimes/:id', requireAdmin, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const { status } = req.body as { status?: 'approved' | 'rejected' | 'pending' };
  if (status !== 'approved' && status !== 'rejected' && status !== 'pending') {
    res.status(400).json({ error: 'Invalid status.' });
    return;
  }
  const ot = db.prepare('SELECT id, work_date FROM overtime_requests WHERE id = ?').get(id) as
    | { id: number; work_date: string }
    | undefined;
  if (!ot) {
    res.status(404).json({ error: 'Overtime request not found.' });
    return;
  }
  if (status === 'pending' && isRangeInFinalizedPayroll(ot.work_date)) {
    res.status(409).json({
      error: 'Cannot revoke — this overtime date falls within a finalized payroll cutoff.',
    });
    return;
  }
  db.prepare('UPDATE overtime_requests SET status = ? WHERE id = ?').run(status, id);
  res.json({ ok: true });
});

app.patch('/api/admin/corrections/:id', requireAdmin, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const { status } = req.body as { status?: 'approved' | 'rejected' | 'pending' };
  if (status !== 'approved' && status !== 'rejected' && status !== 'pending') {
    res.status(400).json({ error: 'Invalid status.' });
    return;
  }

  const corr = db.prepare('SELECT * FROM time_correction_requests WHERE id = ?').get(id) as
    | {
        id: number;
        employee_id: number;
        work_date: string;
        field: string;
        requested_time: string;
        reason: string;
        status: string;
      }
    | undefined;

  if (corr && (status === 'pending' || status === 'approved') && isRangeInFinalizedPayroll(corr.work_date)) {
    res.status(409).json({
      error: 'Cannot modify — this DTR date falls within a finalized payroll cutoff.',
    });
    return;
  }

  if (!corr) {
    res.status(404).json({ error: 'Time correction request not found.' });
    return;
  }

  withTransaction(() => {
    db.prepare('UPDATE time_correction_requests SET status = ? WHERE id = ?').run(status, id);

    // When approved, automatically apply the timestamp correction and recompute DOLE DTR metrics
    if (corr.status === 'pending' && status === 'approved') {
      const emp = db
        .prepare('SELECT * FROM employees WHERE id = ?')
        .get(corr.employee_id) as unknown as Employee | undefined;
      if (emp) {
        const settings = getSettings();
        const existing = db
          .prepare('SELECT * FROM attendance_logs WHERE employee_id = ? AND work_date = ?')
          .get(corr.employee_id, corr.work_date) as unknown as AttendanceLog | undefined;

        let timeIn = existing?.time_in ?? null;
        let breakOut = existing?.break_out ?? null;
        let breakIn = existing?.break_in ?? null;
        let timeOut = existing?.time_out ?? null;

        let targetIso: string | null = null;
        if (corr.field !== 'clear_time_out' && corr.requested_time) {
          const [y, m, d] = corr.work_date.split('-').map(Number);
          const [hh, mm] = corr.requested_time.split(':').map(Number);
          let ms = Date.UTC(y, m - 1, d, hh - 8, mm, 0, 0);
          // Handle overnight time_out/break_in if earlier than time_in
          if (timeIn && corr.field !== 'time_in' && ms < Date.parse(timeIn)) {
            ms += 24 * 3600 * 1000;
          }
          targetIso = new Date(ms).toISOString();
        }

        if (corr.field === 'time_in') timeIn = targetIso;
        if (corr.field === 'break_out') breakOut = targetIso;
        if (corr.field === 'break_in') breakIn = targetIso;
        if (corr.field === 'time_out') timeOut = targetIso;
        if (corr.field === 'clear_time_out') timeOut = null;

        const effectiveShift = getEffectiveShift(emp, corr.work_date);
        const metrics = computeAttendanceMetrics(
          corr.work_date,
          timeIn,
          breakOut,
          breakIn,
          timeOut,
          effectiveShift,
          settings
        );
        const auditNote = `Approved correction (${corr.field}): ${corr.reason}`;

        if (!existing) {
          db.prepare(
            `INSERT INTO attendance_logs (
              employee_id, work_date, time_in, break_out, break_in, time_out,
              break_minutes, regular_hours, overtime_hours, night_diff_hours,
              late_minutes, undertime_minutes, status, notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            corr.employee_id,
            corr.work_date,
            timeIn,
            breakOut,
            breakIn,
            timeOut,
            metrics.break_minutes,
            metrics.regular_hours,
            metrics.overtime_hours,
            metrics.night_diff_hours,
            metrics.late_minutes,
            metrics.undertime_minutes,
            metrics.status,
            auditNote
          );
        } else {
          db.prepare(
            `UPDATE attendance_logs
             SET time_in = ?, break_out = ?, break_in = ?, time_out = ?,
                 break_minutes = ?, regular_hours = ?, overtime_hours = ?,
                 night_diff_hours = ?, late_minutes = ?, undertime_minutes = ?,
                 status = ?, notes = ?
             WHERE id = ?`
          ).run(
            timeIn,
            breakOut,
            breakIn,
            timeOut,
            metrics.break_minutes,
            metrics.regular_hours,
            metrics.overtime_hours,
            metrics.night_diff_hours,
            metrics.late_minutes,
            metrics.undertime_minutes,
            metrics.status,
            auditNote,
            existing.id
          );
        }
      }
    }
  });

  res.json({ ok: true });
});

// --- PH HOLIDAYS ---

app.get('/api/admin/holidays', requireAdmin, (_req: AuthedRequest, res: Response) => {
  const holidays = db.prepare('SELECT * FROM holidays ORDER BY holiday_date ASC').all();
  res.json({ holidays });
});

app.post('/api/admin/holidays', requireAdmin, (req: AuthedRequest, res: Response) => {
  const { holiday_date, name, holiday_type } = req.body as Partial<Holiday>;
  if (!holiday_date || !name) {
    res.status(400).json({ error: 'Date and holiday name are required.' });
    return;
  }
  try {
    const info = db
      .prepare('INSERT INTO holidays (holiday_date, name, holiday_type) VALUES (?, ?, ?)')
      .run(holiday_date, name.trim(), holiday_type ?? 'regular');
    const created = db.prepare('SELECT * FROM holidays WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json({ holiday: created });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.put('/api/admin/holidays/:id', requireAdmin, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const { holiday_date, name, holiday_type } = req.body as Partial<Holiday>;
  if (!holiday_date || !name) {
    res.status(400).json({ error: 'Date and holiday name are required.' });
    return;
  }
  try {
    db.prepare(
      'UPDATE holidays SET holiday_date = ?, name = ?, holiday_type = ? WHERE id = ?'
    ).run(holiday_date, name.trim(), holiday_type ?? 'regular', id);
    const updated = db.prepare('SELECT * FROM holidays WHERE id = ?').get(id);
    res.json({ holiday: updated });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/admin/holidays/:id', requireAdmin, (req: AuthedRequest, res: Response) => {
  db.prepare('DELETE FROM holidays WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// --- CONFIGURABLE SETTINGS ---

app.get('/api/admin/settings', requireAdmin, (_req: AuthedRequest, res: Response) => {
  res.json({ settings: getSettings() });
});

// --- CONFIGURABLE DEPARTMENTS ---

app.get('/api/admin/departments', requireAdmin, (_req: AuthedRequest, res: Response) => {
  const departments = db
    .prepare(
      `
      SELECT d.id, d.name, d.created_at,
        (SELECT COUNT(*) FROM employees e WHERE e.department = d.name AND e.is_active = 1) as employee_count
      FROM departments d
      ORDER BY d.name ASC
      `
    )
    .all();
  res.json({ departments });
});

app.post('/api/admin/departments', requireAdmin, (req: AuthedRequest, res: Response) => {
  const { name } = req.body as { name?: string };
  const clean = name?.trim();
  if (!clean) {
    res.status(400).json({ error: 'Department name is required.' });
    return;
  }
  try {
    const info = db.prepare('INSERT INTO departments (name) VALUES (?)').run(clean);
    const created = db
      .prepare('SELECT id, name, created_at, 0 as employee_count FROM departments WHERE id = ?')
      .get(info.lastInsertRowid);
    res.status(201).json({ department: created });
  } catch {
    res.status(400).json({ error: `Department "${clean}" already exists.` });
  }
});

app.put('/api/admin/departments/:id', requireAdmin, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const { name } = req.body as { name?: string };
  const clean = name?.trim();
  if (!clean) {
    res.status(400).json({ error: 'Department name is required.' });
    return;
  }
  const existing = db.prepare('SELECT id, name FROM departments WHERE id = ?').get(id) as
    | { id: number; name: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Department not found.' });
    return;
  }
  try {
    db.prepare('UPDATE departments SET name = ? WHERE id = ?').run(clean, id);
    if (existing.name !== clean) {
      db.prepare('UPDATE employees SET department = ? WHERE department = ?').run(
        clean,
        existing.name
      );
    }
    const updated = db
      .prepare(
        `SELECT d.id, d.name, d.created_at,
          (SELECT COUNT(*) FROM employees e WHERE e.department = d.name AND e.is_active = 1) as employee_count
         FROM departments d WHERE d.id = ?`
      )
      .get(id);
    res.json({ department: updated });
  } catch {
    res.status(400).json({ error: `Department "${clean}" already exists.` });
  }
});

app.delete('/api/admin/departments/:id', requireAdmin, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT id, name FROM departments WHERE id = ?').get(id) as
    | { id: number; name: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Department not found.' });
    return;
  }
  const assigned = (
    db.prepare('SELECT COUNT(*) as c FROM employees WHERE department = ?').get(existing.name) as {
      c: number;
    }
  ).c;
  if (assigned > 0) {
    res.status(400).json({
      error: `Cannot delete "${existing.name}" while ${assigned} ${
        assigned === 1 ? 'employee is' : 'employees are'
      } still assigned. Reassign them in Employees first.`,
    });
    return;
  }
  db.prepare('DELETE FROM departments WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.put('/api/admin/settings', requireAdmin, (req: AuthedRequest, res: Response) => {
  const b = req.body as Partial<CompanySettings>;
  const cur = getSettings();

  const stdHours = Number(b.standard_hours_per_day ?? cur.standard_hours_per_day);
  const workDays = Number(b.working_days_per_month ?? cur.working_days_per_month);
  const graceMins = Number(b.late_grace_minutes ?? cur.late_grace_minutes);
  const breakMins = Number(b.allowed_break_minutes ?? cur.allowed_break_minutes);
  const otMult = Number(b.overtime_multiplier ?? cur.overtime_multiplier);
  const ndRate = Number(b.night_diff_rate ?? cur.night_diff_rate);
  const regHol = Number(b.regular_holiday_multiplier ?? cur.regular_holiday_multiplier);
  const specHol = Number(b.special_holiday_multiplier ?? cur.special_holiday_multiplier);

  if (
    !Number.isFinite(stdHours) ||
    stdHours <= 0 ||
    stdHours > 24 ||
    !Number.isFinite(workDays) ||
    workDays <= 0 ||
    workDays > 31 ||
    graceMins < 0 ||
    breakMins < 0 ||
    otMult < 1 ||
    ndRate < 0 ||
    regHol < 1 ||
    specHol < 1
  ) {
    res.status(400).json({
      error: 'Invalid payroll settings: hours/days must be positive and multipliers must be valid.',
    });
    return;
  }

  const weekStartDay = Math.min(6, Math.max(0, Math.round(Number(b.week_start_day ?? cur.week_start_day ?? 1))));
  const semiStart = Math.min(28, Math.max(1, Math.round(Number(b.semi_cutoff_1_start ?? cur.semi_cutoff_1_start ?? 1))));
  const semiEnd = Math.min(28, Math.max(1, Math.round(Number(b.semi_cutoff_1_end ?? cur.semi_cutoff_1_end ?? 15))));
  const monthlyStart = Math.min(28, Math.max(1, Math.round(Number(b.monthly_cutoff_start_day ?? cur.monthly_cutoff_start_day ?? 1))));

  db.prepare(
    `
    UPDATE settings SET
      company_name = ?,
      company_address = ?,
      company_tin = ?,
      pay_frequency = ?,
      week_start_day = ?,
      semi_cutoff_1_start = ?,
      semi_cutoff_1_end = ?,
      monthly_cutoff_start_day = ?,
      standard_hours_per_day = ?,
      working_days_per_month = ?,
      late_grace_minutes = ?,
      allowed_break_minutes = ?,
      overtime_multiplier = ?,
      night_diff_rate = ?,
      regular_holiday_multiplier = ?,
      special_holiday_multiplier = ?,
      deduct_sss = ?,
      deduct_philhealth = ?,
      deduct_pagibig = ?,
      deduct_withholding_tax = ?,
      auto_deduct_break = ?,
      require_approved_ot = ?
    WHERE id = 1
    `
  ).run(
    b.company_name ?? cur.company_name,
    b.company_address ?? cur.company_address,
    b.company_tin ?? cur.company_tin,
    b.pay_frequency ?? cur.pay_frequency,
    weekStartDay,
    semiStart,
    semiEnd,
    monthlyStart,
    Number(b.standard_hours_per_day ?? cur.standard_hours_per_day),
    Number(b.working_days_per_month ?? cur.working_days_per_month),
    Number(b.late_grace_minutes ?? cur.late_grace_minutes),
    Number(b.allowed_break_minutes ?? cur.allowed_break_minutes),
    Number(b.overtime_multiplier ?? cur.overtime_multiplier),
    Number(b.night_diff_rate ?? cur.night_diff_rate),
    Number(b.regular_holiday_multiplier ?? cur.regular_holiday_multiplier),
    Number(b.special_holiday_multiplier ?? cur.special_holiday_multiplier),
    b.deduct_sss !== undefined ? (b.deduct_sss ? 1 : 0) : cur.deduct_sss,
    b.deduct_philhealth !== undefined ? (b.deduct_philhealth ? 1 : 0) : cur.deduct_philhealth,
    b.deduct_pagibig !== undefined ? (b.deduct_pagibig ? 1 : 0) : cur.deduct_pagibig,
    b.deduct_withholding_tax !== undefined
      ? b.deduct_withholding_tax
        ? 1
        : 0
      : cur.deduct_withholding_tax,
    b.auto_deduct_break !== undefined ? (b.auto_deduct_break ? 1 : 0) : cur.auto_deduct_break,
    b.require_approved_ot !== undefined ? (b.require_approved_ot ? 1 : 0) : cur.require_approved_ot
  );

  res.json({ settings: getSettings() });
});

// --- PHILIPPINE PAYROLL ENGINE ---

app.get('/api/admin/payroll', requireAdmin, (_req: AuthedRequest, res: Response) => {
  const runs = db.prepare('SELECT * FROM payroll_runs ORDER BY id DESC').all();
  res.json({ runs });
});

app.get('/api/admin/payroll/:id', requireAdmin, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const run = db.prepare('SELECT * FROM payroll_runs WHERE id = ?').get(id);
  if (!run) {
    res.status(404).json({ error: 'Payroll run not found.' });
    return;
  }
  const items = db
    .prepare('SELECT * FROM payroll_items WHERE payroll_run_id = ? ORDER BY employee_code ASC')
    .all(id);
  res.json({ run, items, settings: getSettings() });
});

app.post('/api/admin/payroll/run', requireAdmin, (req: AuthedRequest, res: Response) => {
  const { period_start, period_end, pay_date } = req.body as {
    period_start?: string;
    period_end?: string;
    pay_date?: string;
  };
  if (!period_start || !period_end || !pay_date) {
    res.status(400).json({ error: 'Period start, period end, and pay date are required.' });
    return;
  }
  if (period_end < period_start) {
    res.status(400).json({ error: 'Cutoff end date cannot be earlier than cutoff start date.' });
    return;
  }

  const settings = getSettings();
  const employees = db
    .prepare('SELECT * FROM employees WHERE is_active = 1 ORDER BY employee_code ASC')
    .all() as unknown as Employee[];

  const holidays = db
    .prepare('SELECT * FROM holidays WHERE holiday_date >= ? AND holiday_date <= ?')
    .all(period_start, period_end) as unknown as Holiday[];

  const allLogs = db
    .prepare('SELECT * FROM attendance_logs WHERE work_date >= ? AND work_date <= ?')
    .all(period_start, period_end) as unknown as AttendanceLog[];

  const allSchedules = db
    .prepare('SELECT * FROM shift_schedules WHERE work_date >= ? AND work_date <= ?')
    .all(period_start, period_end) as unknown as ShiftSchedule[];

  const allApprovedOt = db
    .prepare(
      `SELECT * FROM overtime_requests
       WHERE status = 'approved' AND work_date >= ? AND work_date <= ?`
    )
    .all(period_start, period_end) as unknown as OvertimeRequest[];

  const allApprovedLeaves = db
    .prepare(
      `SELECT * FROM leave_requests
       WHERE status = 'approved' AND start_date <= ? AND end_date >= ?`
    )
    .all(period_end, period_start) as unknown as LeaveRequest[];

  const logsByEmp = new Map<number, AttendanceLog[]>();
  for (const log of allLogs) {
    const list = logsByEmp.get(log.employee_id) ?? [];
    list.push(log);
    logsByEmp.set(log.employee_id, list);
  }

  const schedsByEmp = new Map<number, ShiftSchedule[]>();
  for (const s of allSchedules) {
    const list = schedsByEmp.get(s.employee_id) ?? [];
    list.push(s);
    schedsByEmp.set(s.employee_id, list);
  }

  const otByEmp = new Map<number, OvertimeRequest[]>();
  for (const ot of allApprovedOt) {
    const list = otByEmp.get(ot.employee_id) ?? [];
    list.push(ot);
    otByEmp.set(ot.employee_id, list);
  }

  const leavesByEmp = new Map<number, LeaveRequest[]>();
  for (const lv of allApprovedLeaves) {
    const list = leavesByEmp.get(lv.employee_id) ?? [];
    list.push(lv);
    leavesByEmp.set(lv.employee_id, list);
  }

  const computedLines = employees.map((emp) =>
    computeEmployeePayroll(
      emp,
      logsByEmp.get(emp.id) ?? [],
      holidays,
      settings,
      schedsByEmp.get(emp.id) ?? [],
      otByEmp.get(emp.id) ?? [],
      leavesByEmp.get(emp.id) ?? [],
      { start: period_start, end: period_end }
    )
  );

  const totalGross = round2(computedLines.reduce((s, l) => s + l.gross_pay, 0));
  const totalDeductions = round2(computedLines.reduce((s, l) => s + l.total_deductions, 0));
  const totalNet = round2(computedLines.reduce((s, l) => s + l.net_pay, 0));

  const runId = withTransaction(() => {
    const runInfo = db
      .prepare(
        `INSERT INTO payroll_runs (period_start, period_end, pay_date, pay_frequency, status, total_gross, total_deductions, total_net)
         VALUES (?, ?, ?, ?, 'draft', ?, ?, ?)`
      )
      .run(
        period_start,
        period_end,
        pay_date,
        settings.pay_frequency,
        totalGross,
        totalDeductions,
        totalNet
      );

    const newRunId = Number(runInfo.lastInsertRowid);
    const insertItem = db.prepare(`
      INSERT INTO payroll_items (
        payroll_run_id, employee_id, employee_name, employee_code, department, position,
        pay_basis, base_rate, days_worked, absent_days, paid_leave_days, regular_hours, overtime_hours, night_diff_hours,
        late_minutes, undertime_minutes, basic_pay, overtime_pay, night_diff_pay, holiday_pay,
        allowance_pay, late_undertime_deduction, gross_pay,
        sss_ee, sss_er, philhealth_ee, philhealth_er, pagibig_ee, pagibig_er,
        withholding_tax, total_deductions, net_pay, thirteenth_month_accrual
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const line of computedLines) {
      insertItem.run(
        newRunId,
        line.employee_id,
        line.employee_name,
        line.employee_code,
        line.department,
        line.position,
        line.pay_basis,
        line.base_rate,
        line.days_worked,
        line.absent_days,
        line.paid_leave_days,
        line.regular_hours,
        line.overtime_hours,
        line.night_diff_hours,
        line.late_minutes,
        line.undertime_minutes,
        line.basic_pay,
        line.overtime_pay,
        line.night_diff_pay,
        line.holiday_pay,
        line.allowance_pay,
        line.late_undertime_deduction,
        line.gross_pay,
        line.sss_ee,
        line.sss_er,
        line.philhealth_ee,
        line.philhealth_er,
        line.pagibig_ee,
        line.pagibig_er,
        line.withholding_tax,
        line.total_deductions,
        line.net_pay,
        line.thirteenth_month_accrual
      );
    }

    return newRunId;
  });

  const run = db.prepare('SELECT * FROM payroll_runs WHERE id = ?').get(runId);
  const items = db
    .prepare('SELECT * FROM payroll_items WHERE payroll_run_id = ? ORDER BY employee_code ASC')
    .all(runId);

  res.status(201).json({ run, items });
});

app.patch('/api/admin/payroll/:id/finalize', requireAdmin, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  db.prepare("UPDATE payroll_runs SET status = 'finalized' WHERE id = ?").run(id);
  const run = db.prepare('SELECT * FROM payroll_runs WHERE id = ?').get(id);
  res.json({ run });
});

app.delete('/api/admin/payroll/:id', requireAdmin, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const run = db.prepare('SELECT id, status FROM payroll_runs WHERE id = ?').get(id) as
    | { id: number; status: string }
    | undefined;
  if (!run) {
    res.status(404).json({ error: 'Payroll run not found.' });
    return;
  }
  if (run.status === 'finalized') {
    res.status(409).json({ error: 'Cannot delete a finalized payroll run.' });
    return;
  }
  db.prepare('DELETE FROM payroll_runs WHERE id = ?').run(id);
  res.json({ ok: true });
});

// --- WEEKLY SHIFT SCHEDULING & PRESETS ---

app.get('/api/admin/shift-presets', requireAdmin, (_req: AuthedRequest, res: Response) => {
  const presets = db.prepare('SELECT * FROM shift_presets ORDER BY is_rest_day ASC, id ASC').all();
  res.json({ presets });
});

app.post('/api/admin/shift-presets', requireAdmin, (req: AuthedRequest, res: Response) => {
  const { name, shift_start, shift_end, is_rest_day, color } = req.body as Partial<ShiftPreset>;
  if (!name?.trim()) {
    res.status(400).json({ error: 'Preset name is required.' });
    return;
  }
  try {
    const info = db
      .prepare(
        'INSERT INTO shift_presets (name, shift_start, shift_end, is_rest_day, color) VALUES (?, ?, ?, ?, ?)'
      )
      .run(
        name.trim(),
        is_rest_day ? '' : shift_start ?? '09:00',
        is_rest_day ? '' : shift_end ?? '18:00',
        is_rest_day ? 1 : 0,
        color ?? 'info'
      );
    const created = db.prepare('SELECT * FROM shift_presets WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json({ preset: created });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.put('/api/admin/shift-presets/:id', requireAdmin, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const { name, shift_start, shift_end, is_rest_day, color } = req.body as Partial<ShiftPreset>;
  if (!name?.trim()) {
    res.status(400).json({ error: 'Preset name is required.' });
    return;
  }
  const existing = db.prepare('SELECT * FROM shift_presets WHERE id = ?').get(id) as
    | ShiftPreset
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Shift template not found.' });
    return;
  }

  const nextName = name.trim();
  const nextRest = is_rest_day ? 1 : 0;
  const nextStart = nextRest ? '' : shift_start ?? '09:00';
  const nextEnd = nextRest ? '' : shift_end ?? '18:00';
  const nextColor = nextRest ? 'muted' : color ?? 'info';
  const today = toPhtDate();

  try {
    const syncedUpcoming = withTransaction(() => {
      db.prepare(
        'UPDATE shift_presets SET name = ?, shift_start = ?, shift_end = ?, is_rest_day = ?, color = ? WHERE id = ?'
      ).run(nextName, nextStart, nextEnd, nextRest, nextColor, id);

      // Sync today & upcoming shift assignments that used this template (keeps past DTR untouched)
      const syncInfo = db
        .prepare(
          `UPDATE shift_schedules
           SET label = ?, shift_start = ?, shift_end = ?, is_rest_day = ?, color = ?
           WHERE label = ? AND work_date >= ?`
        )
        .run(nextName, nextStart, nextEnd, nextRest, nextColor, existing.name, today);

      return Number(syncInfo.changes ?? 0);
    });
    const updated = db.prepare('SELECT * FROM shift_presets WHERE id = ?').get(id);
    res.json({ preset: updated, synced_upcoming: syncedUpcoming });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.delete('/api/admin/shift-presets/:id', requireAdmin, (req: AuthedRequest, res: Response) => {
  db.prepare('DELETE FROM shift_presets WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

app.get('/api/admin/schedules', requireAdmin, (req: AuthedRequest, res: Response) => {
  const { start, end } = req.query as { start?: string; end?: string };
  if (!start || !end) {
    res.status(400).json({ error: 'start and end dates (YYYY-MM-DD) are required.' });
    return;
  }
  const settings = getSettings();
  const employees = db
    .prepare(
      'SELECT id, employee_code, full_name, department, position, shift_start, shift_end FROM employees WHERE is_active = 1 ORDER BY department ASC, full_name ASC'
    )
    .all();
  const presets = db.prepare('SELECT * FROM shift_presets ORDER BY is_rest_day ASC, id ASC').all();
  const schedules = db
    .prepare('SELECT * FROM shift_schedules WHERE work_date >= ? AND work_date <= ?')
    .all(start, end);

  res.json({
    company_name: settings.company_name,
    employees,
    presets,
    schedules,
  });
});

app.put('/api/admin/schedules', requireAdmin, (req: AuthedRequest, res: Response) => {
  const { employee_id, work_date, label, shift_start, shift_end, is_rest_day, color, notes, clear } =
    req.body as Partial<ShiftSchedule> & { clear?: boolean };

  if (!employee_id || !work_date) {
    res.status(400).json({ error: 'employee_id and work_date are required.' });
    return;
  }

  if (clear) {
    db.prepare('DELETE FROM shift_schedules WHERE employee_id = ? AND work_date = ?').run(
      Number(employee_id),
      work_date
    );
    res.json({ ok: true, schedule: null });
    return;
  }

  db.prepare(
    `
    INSERT INTO shift_schedules (employee_id, work_date, label, shift_start, shift_end, is_rest_day, color, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(employee_id, work_date) DO UPDATE SET
      label = excluded.label,
      shift_start = excluded.shift_start,
      shift_end = excluded.shift_end,
      is_rest_day = excluded.is_rest_day,
      color = excluded.color,
      notes = excluded.notes
    `
  ).run(
    Number(employee_id),
    work_date,
    label ?? (is_rest_day ? 'Rest Day / OFF' : 'Custom'),
    is_rest_day ? '' : shift_start ?? '09:00',
    is_rest_day ? '' : shift_end ?? '18:00',
    is_rest_day ? 1 : 0,
    color ?? (is_rest_day ? 'muted' : 'info'),
    notes ?? ''
  );

  const saved = db
    .prepare('SELECT * FROM shift_schedules WHERE employee_id = ? AND work_date = ?')
    .get(Number(employee_id), work_date);
  res.json({ ok: true, schedule: saved });
});

app.post('/api/admin/schedules/copy-week', requireAdmin, (req: AuthedRequest, res: Response) => {
  const { source_start, target_start } = req.body as {
    source_start?: string;
    target_start?: string;
  };
  if (!source_start || !target_start) {
    res.status(400).json({ error: 'source_start and target_start are required.' });
    return;
  }

  const addDays = (isoDate: string, delta: number) => {
    const [y, m, d] = isoDate.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
  };

  const sourceEnd = addDays(source_start, 6);
  const sourceRows = db
    .prepare('SELECT * FROM shift_schedules WHERE work_date >= ? AND work_date <= ?')
    .all(source_start, sourceEnd) as unknown as ShiftSchedule[];

  const upsert = db.prepare(
    `
    INSERT INTO shift_schedules (employee_id, work_date, label, shift_start, shift_end, is_rest_day, color, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(employee_id, work_date) DO UPDATE SET
      label = excluded.label,
      shift_start = excluded.shift_start,
      shift_end = excluded.shift_end,
      is_rest_day = excluded.is_rest_day,
      color = excluded.color,
      notes = excluded.notes
    `
  );

  const srcStartMs = Date.parse(`${source_start}T00:00:00Z`);
  let copied = 0;
  for (const row of sourceRows) {
    const dayOffset = Math.round((Date.parse(`${row.work_date}T00:00:00Z`) - srcStartMs) / 86400000);
    const targetDate = addDays(target_start, dayOffset);
    upsert.run(
      row.employee_id,
      targetDate,
      row.label,
      row.shift_start,
      row.shift_end,
      row.is_rest_day,
      row.color,
      row.notes
    );
    copied += 1;
  }

  res.json({ copied });
});

app.post('/api/admin/schedules/autofill', requireAdmin, (req: AuthedRequest, res: Response) => {
  const { week_start } = req.body as { week_start?: string };
  if (!week_start) {
    res.status(400).json({ error: 'week_start (Monday YYYY-MM-DD) is required.' });
    return;
  }

  const addDays = (isoDate: string, delta: number) => {
    const [y, m, d] = isoDate.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
  };

  const employees = db
    .prepare('SELECT id, shift_start, shift_end FROM employees WHERE is_active = 1')
    .all() as unknown as Array<{ id: number; shift_start: string; shift_end: string }>;

  const presets = db.prepare('SELECT * FROM shift_presets').all() as unknown as ShiftPreset[];

  const insertIgnore = db.prepare(
    `INSERT OR IGNORE INTO shift_schedules (employee_id, work_date, label, shift_start, shift_end, is_rest_day, color, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, '')`
  );

  let filled = 0;
  for (const emp of employees) {
    const matchedPreset = presets.find(
      (p) => !p.is_rest_day && p.shift_start === emp.shift_start && p.shift_end === emp.shift_end
    );
    for (let i = 0; i < 7; i++) {
      const workDate = addDays(week_start, i);
      const isSunday = i === 6;
      const resRun = isSunday
        ? insertIgnore.run(emp.id, workDate, 'Rest Day / OFF', '', '', 1, 'muted')
        : insertIgnore.run(
            emp.id,
            workDate,
            matchedPreset?.name ?? 'Regular Shift',
            emp.shift_start,
            emp.shift_end,
            0,
            matchedPreset?.color ?? 'info'
          );
      filled += Number(resRun.changes ?? 0);
    }
  }

  res.json({ filled });
});

app.post('/api/admin/schedules/clear-week', requireAdmin, (req: AuthedRequest, res: Response) => {
  const { start, end, department } = req.body as {
    start?: string;
    end?: string;
    department?: string;
  };
  if (!start || !end) {
    res.status(400).json({ error: 'start and end dates are required.' });
    return;
  }

  let info;
  if (department) {
    info = db
      .prepare(
        `DELETE FROM shift_schedules
         WHERE work_date >= ? AND work_date <= ?
           AND employee_id IN (SELECT id FROM employees WHERE department = ?)`
      )
      .run(start, end, department);
  } else {
    info = db
      .prepare('DELETE FROM shift_schedules WHERE work_date >= ? AND work_date <= ?')
      .run(start, end);
  }

  res.json({ cleared: Number(info.changes ?? 0) });
});

// Serve built SPA in production if dist/ exists
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '..', 'dist');
const BACKUPS_DIR = path.resolve(__dirname, '..', 'backups');
fs.mkdirSync(BACKUPS_DIR, { recursive: true });

function getLanIp(): string | null {
  const nets = os.networkInterfaces();
  const candidates: string[] = [];
  for (const entries of Object.values(nets)) {
    for (const net of entries ?? []) {
      if (net.family === 'IPv4' && !net.internal) {
        candidates.push(net.address);
      }
    }
  }
  return (
    candidates.find((ip) => ip.startsWith('192.168.') || ip.startsWith('10.') || ip.startsWith('172.')) ??
    candidates[0] ??
    null
  );
}

function createBackupSnapshot(mode: 'auto' | 'pre-reset'): string {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // ignore if busy
  }
  const today = toPhtDate();
  const fileName =
    mode === 'auto'
      ? `hris_auto_${today}.db`
      : `hris_pre_reset_${today}_${Date.now()}.db`;
  const dest = path.join(BACKUPS_DIR, fileName);
  fs.copyFileSync(DB_PATH, dest);

  // Keep only the last 14 daily auto-backups
  if (mode === 'auto') {
    const autos = fs
      .readdirSync(BACKUPS_DIR)
      .filter((f) => f.startsWith('hris_auto_') && f.endsWith('.db'))
      .sort()
      .reverse();
    for (const old of autos.slice(14)) {
      try {
        fs.unlinkSync(path.join(BACKUPS_DIR, old));
      } catch {
        // ignore cleanup error
      }
    }
  }
  return fileName;
}

// Run daily backup on startup & every 24 hours
try {
  createBackupSnapshot('auto');
} catch {
  // non-fatal on startup
}
setInterval(() => {
  try {
    createBackupSnapshot('auto');
  } catch {
    // non-fatal
  }
}, 24 * 60 * 60 * 1000).unref();

// --- SYSTEM, LAN ACCESS, BACKUP & PRODUCTION RESET ---

app.get('/api/admin/system/info', requireAdmin, (_req: AuthedRequest, res: Response) => {
  const lanIp = getLanIp();
  const localUrl = `http://localhost:${PORT}`;
  const lanUrl = lanIp ? `http://${lanIp}:${PORT}` : localUrl;
  const dbSize = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
  const backups = fs
    .readdirSync(BACKUPS_DIR)
    .filter((f) => f.endsWith('.db'))
    .map((f) => {
      const stat = fs.statSync(path.join(BACKUPS_DIR, f));
      return { name: f, mtime: stat.mtime.toISOString(), size: stat.size };
    })
    .sort((a, b) => b.mtime.localeCompare(a.mtime));

  res.json({
    local_url: localUrl,
    lan_url: lanUrl,
    lan_ip: lanIp,
    port: PORT,
    db_size_bytes: dbSize,
    backup_count: backups.length,
    last_backup: backups[0] ?? null,
    backup_dir: BACKUPS_DIR,
  });
});

app.get('/api/admin/system/backup', requireAdmin, (_req: AuthedRequest, res: Response) => {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // ignore if busy
  }
  const filename = `flow-hris-backup-${toPhtDate()}.db`;
  res.download(DB_PATH, filename);
});

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'utf8');

app.post(
  '/api/admin/system/restore',
  requireAdmin,
  express.raw({ type: 'application/octet-stream', limit: '50mb' }),
  (req: AuthedRequest, res: Response) => {
    const password = String(req.headers['x-admin-password'] ?? '').trim();
    if (!password) {
      res.status(400).json({ error: 'Enter your Admin password to confirm restore.' });
      return;
    }

    const admin = db
      .prepare('SELECT id, password_hash FROM admins WHERE id = ?')
      .get(req.admin!.adminId) as { id: number; password_hash: string } | undefined;

    if (!admin || !verifyPassword(password, admin.password_hash)) {
      res.status(401).json({ error: 'Incorrect Admin password.' });
      return;
    }

    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length < 100 || !body.subarray(0, 16).equals(SQLITE_HEADER)) {
      res.status(400).json({ error: 'Invalid file. Please upload a valid FLOW HRIS .db backup file.' });
      return;
    }

    const tmpPath = path.join(path.dirname(DB_PATH), `_restore_tmp_${Date.now()}.db`);
    const safetyBackupName = `hris_pre_restore_${toPhtDate()}_${Date.now()}.db`;
    const safetyBackupPath = path.join(BACKUPS_DIR, safetyBackupName);

    try {
      fs.writeFileSync(tmpPath, body);
      restoreDatabaseFromFile(tmpPath, safetyBackupPath);
      sessions.clear();
      res.json({
        ok: true,
        backup_file: safetyBackupName,
        message: `Database restored successfully. A safety backup (${safetyBackupName}) was saved in backups/. Please sign in again.`,
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message || 'Failed to restore backup.' });
    } finally {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore temp cleanup error
      }
    }
  }
);

app.post('/api/admin/system/reset-demo', requireAdmin, (req: AuthedRequest, res: Response) => {
  const { password } = req.body as { password?: string };
  if (!password) {
    res.status(400).json({ error: 'Enter your Admin password to confirm reset.' });
    return;
  }

  const admin = db
    .prepare('SELECT id, password_hash FROM admins WHERE id = ?')
    .get(req.admin!.adminId) as { id: number; password_hash: string } | undefined;

  if (!admin || !verifyPassword(password, admin.password_hash)) {
    res.status(401).json({ error: 'Incorrect Admin password.' });
    return;
  }

  const safetyBackup = createBackupSnapshot('pre-reset');

  // Clear operational/demo records while keeping Company Settings, Departments, Shift Presets, Holidays, and Admin account
  withTransaction(() => {
    db.exec(`
      DELETE FROM payroll_items;
      DELETE FROM payroll_runs;
      DELETE FROM time_correction_requests;
      DELETE FROM overtime_requests;
      DELETE FROM leave_requests;
      DELETE FROM shift_schedules;
      DELETE FROM attendance_logs;
      DELETE FROM employees;
    `);
  });

  res.json({
    ok: true,
    backup_file: safetyBackup,
    message: `Demo data cleared. A safety backup (${safetyBackup}) was saved in backups/.`,
  });
});

if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

app.listen(PORT, '0.0.0.0', () => {
  const lanIp = getLanIp();
  console.log(`FLOW HRIS listening on http://localhost:${PORT}${lanIp ? ` (LAN: http://${lanIp}:${PORT})` : ''}`);
});
