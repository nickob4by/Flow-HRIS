import type { Context, Next } from 'hono';
import {
  createTursoDb,
  ensureTursoInitialized,
  verifyPinHash,
  type TursoDb,
} from './tursoDb.ts';
import {
  R2PhotoStorage,
  TursoPhotoStorage,
  type EdgePhotoStorage,
  type R2BucketLike,
} from './edgePhotoStorage.ts';
import { toPhtDate } from './phPayroll.ts';
import type {
  AttendanceLog,
  CompanySettings,
  Employee,
  PhotoPolicy,
  PunchAction,
  ShiftSchedule,
} from './types.ts';

export interface AppBindings {
  TURSO_DATABASE_URL: string;
  TURSO_AUTH_TOKEN?: string;
  HRIS_ADMIN_PASSWORD?: string;
  PUNCH_PHOTOS?: R2BucketLike;
  ASSETS?: { fetch(request: Request): Promise<Response> };
}

export interface AdminSession {
  token: string;
  adminId: number;
  username: string;
  fullName: string;
  expiresAt: number;
}

export interface AppVariables {
  db: TursoDb;
  photos: EdgePhotoStorage;
  photoBackend: 'r2' | 'turso';
  admin?: AdminSession;
}

export type AppContext = Context<{ Bindings: AppBindings; Variables: AppVariables }>;

export const PROOF_IMAGE_DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/]+=*$/;
export const MAX_PROOF_IMAGE_CHARS = 1_000_000;

export function validateProofImage(
  value: unknown
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof value !== 'string' || !value.trim()) {
    return { ok: false, error: 'Please attach a proof photo before submitting.' };
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_PROOF_IMAGE_CHARS) {
    return { ok: false, error: 'Proof photo is too large. Please choose a smaller image.' };
  }
  if (!PROOF_IMAGE_DATA_URL_RE.test(trimmed)) {
    return { ok: false, error: 'Proof photo must be a valid JPG, PNG, or WebP image.' };
  }
  return { ok: true, value: trimmed };
}

export function sanitizeEmployee<T extends Record<string, unknown>>(
  emp: T | undefined
): Omit<T, 'kiosk_pin'> | undefined {
  if (!emp) return undefined;
  const { kiosk_pin: _omitted, ...safe } = emp;
  return safe;
}

export function formatMins(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(Number(totalMinutes) || 0));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function getAllowedActions(log: AttendanceLog | undefined): PunchAction[] {
  if (!log || !log.time_in) return ['time_in'];
  if (log.time_out) return [];
  if (log.break_out && !log.break_in) return ['break_in'];
  if (!log.break_out) return ['break_out', 'time_out'];
  return ['time_out'];
}

export function getPhotoPolicy(settings: CompanySettings): PhotoPolicy {
  return {
    time_in: Boolean(settings.require_photo_time_in ?? 1),
    break_out: Boolean(settings.require_photo_break_out ?? 1),
    break_in: Boolean(settings.require_photo_break_in ?? 1),
    time_out: Boolean(settings.require_photo_time_out ?? 1),
  };
}

export async function getSettings(db: TursoDb): Promise<CompanySettings> {
  const row = await db.get<CompanySettings>('SELECT * FROM settings WHERE id = 1');
  if (!row) {
    await db.run('INSERT OR IGNORE INTO settings (id) VALUES (1)');
    return (await db.get<CompanySettings>('SELECT * FROM settings WHERE id = 1'))!;
  }
  return row;
}

export async function getEffectiveShift(
  db: TursoDb,
  emp: Pick<Employee, 'id' | 'shift_start' | 'shift_end'>,
  workDate: string
): Promise<{ shift_start: string; shift_end: string; is_rest_day: number; label: string }> {
  const sched = await db.get<ShiftSchedule>(
    'SELECT * FROM shift_schedules WHERE employee_id = ? AND work_date = ?',
    [emp.id, workDate]
  );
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

export async function resolveActiveWorkDateAndLog(
  db: TursoDb,
  employeeId: number
): Promise<{ workDate: string; log: AttendanceLog | undefined }> {
  const nowMs = Date.now();
  const today = toPhtDate(new Date(nowMs));
  const yesterday = toPhtDate(new Date(nowMs - 86400000));

  const openYesterday = await db.get<AttendanceLog>(
    'SELECT * FROM attendance_logs WHERE employee_id = ? AND work_date = ? AND time_in IS NOT NULL AND time_out IS NULL',
    [employeeId, yesterday]
  );

  if (openYesterday?.time_in) {
    const elapsedHours = (nowMs - Date.parse(openYesterday.time_in)) / 3600000;
    if (elapsedHours >= 0 && elapsedHours <= 18) {
      return { workDate: yesterday, log: openYesterday };
    }
  }

  const todayLog = await db.get<AttendanceLog>(
    'SELECT * FROM attendance_logs WHERE employee_id = ? AND work_date = ?',
    [employeeId, today]
  );
  return { workDate: today, log: todayLog };
}

// Lightweight per-isolate rate limiter
const AUTH_WINDOW_MS = 5 * 60 * 1000;
const AUTH_MAX_FAILURES = 10;
const authFailures = new Map<string, { count: number; resetAt: number }>();

export function isRateLimited(key: string): boolean {
  const entry = authFailures.get(key);
  if (!entry) return false;
  if (Date.now() > entry.resetAt) {
    authFailures.delete(key);
    return false;
  }
  return entry.count >= AUTH_MAX_FAILURES;
}

export function recordAuthFailure(key: string): void {
  const now = Date.now();
  const entry = authFailures.get(key);
  if (!entry || now > entry.resetAt) {
    authFailures.set(key, { count: 1, resetAt: now + AUTH_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

export function clearAuthFailures(key: string): void {
  authFailures.delete(key);
}

export function getClientIp(c: AppContext): string {
  return (
    c.req.header('cf-connecting-ip') ||
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

export async function authenticateKioskEmployee(
  c: AppContext,
  employeeId: unknown,
  pin: unknown,
  invalidMessage = 'Invalid 4-digit PIN.'
): Promise<{ emp: Employee } | { response: Response }> {
  const empId = Number(employeeId);
  if (!Number.isFinite(empId) || empId <= 0 || !pin) {
    return {
      response: c.json({ error: 'Please select your name and enter your 4-digit PIN.' }, 400),
    };
  }

  const rateKey = `pin:${getClientIp(c)}:${empId}`;
  if (isRateLimited(rateKey)) {
    return {
      response: c.json({ error: 'Too many failed PIN attempts. Please wait 5 minutes.' }, 429),
    };
  }

  const db = c.get('db');
  const emp = await db.get<Employee>(
    'SELECT * FROM employees WHERE id = ? AND is_active = 1',
    [empId]
  );

  if (!emp || !emp.kiosk_pin || !verifyPinHash(String(pin), emp.kiosk_pin)) {
    recordAuthFailure(rateKey);
    return { response: c.json({ error: invalidMessage }, 401) };
  }

  clearAuthFailures(rateKey);
  return { emp };
}

export async function attachDbMiddleware(c: AppContext, next: Next): Promise<Response | void> {
  const url = c.env?.TURSO_DATABASE_URL;
  if (!url) {
    return c.json({ error: 'Server database is not configured (missing TURSO_DATABASE_URL).' }, 500);
  }
  const db = createTursoDb(url, c.env.TURSO_AUTH_TOKEN);
  await ensureTursoInitialized(db, url, c.env.HRIS_ADMIN_PASSWORD);

  c.set('db', db);
  if (c.env.PUNCH_PHOTOS) {
    c.set('photos', new R2PhotoStorage(c.env.PUNCH_PHOTOS));
    c.set('photoBackend', 'r2');
  } else {
    c.set('photos', new TursoPhotoStorage(db));
    c.set('photoBackend', 'turso');
  }

  await next();
}

export async function requireAdmin(c: AppContext, next: Next): Promise<Response | void> {
  const auth = c.req.header('authorization');
  const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : null;
  if (!token) {
    return c.json({ error: 'Admin authentication required.' }, 401);
  }

  const db = c.get('db');
  const row = await db.get<{
    token: string;
    admin_id: number;
    username: string;
    full_name: string;
    expires_at: number;
  }>('SELECT * FROM admin_sessions WHERE token = ?', [token]);

  if (!row || Number(row.expires_at) < Date.now()) {
    if (row) {
      await db.run('DELETE FROM admin_sessions WHERE token = ?', [token]);
    }
    return c.json({ error: 'Session expired. Please sign in again.' }, 401);
  }

  c.set('admin', {
    token: row.token,
    adminId: Number(row.admin_id),
    username: row.username,
    fullName: row.full_name,
    expiresAt: Number(row.expires_at),
  });
  await next();
}
