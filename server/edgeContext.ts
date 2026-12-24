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
import {
  hasAdminPermission,
  hasAnyAdminPermission,
  toAdminProfile,
  type AdminPermission,
  type AdminRole,
  type AttendanceLog,
  type AuditCategory,
  type CompanySettings,
  type Employee,
  type PhotoPolicy,
  type PunchAction,
  type ShiftSchedule,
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
  id: number;
  adminId: number;
  username: string;
  fullName: string;
  role: AdminRole;
  permissions: AdminPermission[];
  isActive: boolean;
  expiresAt: number;
}

export interface AppVariables {
  db: TursoDb;
  photos: EdgePhotoStorage;
  photoBackend: 'r2' | 'turso';
  admin?: AdminSession;
  auditLogged?: boolean;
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
    expires_at: number;
    username: string;
    full_name: string;
    role: string;
    permissions_json: string;
    is_active: number;
  }>(
    `SELECT s.token, s.admin_id, s.expires_at, a.username, a.full_name, a.role, a.permissions_json, a.is_active
     FROM admin_sessions s
     JOIN admins a ON a.id = s.admin_id
     WHERE s.token = ?`,
    [token]
  );

  if (!row || Number(row.expires_at) < Date.now() || !row.is_active) {
    if (row) {
      await db.run('DELETE FROM admin_sessions WHERE token = ?', [token]);
    }
    return c.json(
      {
        error:
          row && !row.is_active
            ? 'This account has been disabled. Contact an administrator.'
            : 'Session expired. Please sign in again.',
      },
      401
    );
  }

  const profile = toAdminProfile({
    id: Number(row.admin_id),
    username: row.username,
    full_name: row.full_name,
    role: row.role,
    permissions_json: row.permissions_json,
    is_active: row.is_active,
  });

  c.set('admin', {
    token: row.token,
    adminId: profile.id,
    ...profile,
    expiresAt: Number(row.expires_at),
  });
  await next();
}

export async function requireSuperAdmin(
  c: AppContext,
  next: Next
): Promise<Response | void> {
  const admin = c.get('admin');
  if (!admin || admin.role !== 'superadmin') {
    return c.json({ error: 'Administrator access is required for this action.' }, 403);
  }
  await next();
}

export function requirePermission(perm: AdminPermission) {
  return async (c: AppContext, next: Next): Promise<Response | void> => {
    const admin = c.get('admin');
    if (!hasAdminPermission(admin, perm)) {
      return c.json({ error: 'You do not have permission to access this section.' }, 403);
    }
    await next();
  };
}

export function requireAnyPermission(...perms: AdminPermission[]) {
  return async (c: AppContext, next: Next): Promise<Response | void> => {
    const admin = c.get('admin');
    if (!hasAnyAdminPermission(admin, perms)) {
      return c.json({ error: 'You do not have permission to access this section.' }, 403);
    }
    await next();
  };
}

export interface AuditInput {
  category: AuditCategory;
  action: string;
  entityType?: string;
  entityId?: string | number | null;
  summary: string;
  details?: Record<string, unknown> | null;
}

export async function logAudit(c: AppContext, input: AuditInput): Promise<void> {
  c.set('auditLogged', true);
  try {
    const admin = c.get('admin');
    if (!admin) return;
    await c.get('db').run(
      `INSERT INTO audit_logs (actor_admin_id, actor_username, actor_name, category, action, entity_type, entity_id, summary, details_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        admin.adminId,
        admin.username,
        admin.fullName,
        input.category,
        input.action,
        input.entityType ?? '',
        input.entityId !== undefined && input.entityId !== null ? String(input.entityId) : null,
        input.summary,
        input.details ? JSON.stringify(input.details) : null,
        new Date().toISOString(),
      ]
    );
  } catch (err) {
    console.warn('[AUDIT] Failed to write audit log:', (err as Error).message);
  }
}

const SENSITIVE_AUDIT_KEYS = /password|pin|token|secret|proof_image|photo/i;

export function sanitizeAuditPayload(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (SENSITIVE_AUDIT_KEYS.test(k)) {
      out[k] = '[redacted]';
    } else if (typeof v === 'string' && (v.startsWith('data:image/') || v.length > 160)) {
      out[k] = v.startsWith('data:image/') ? '[image]' : `${v.slice(0, 120)}...`;
    } else if (Array.isArray(v)) {
      out[k] = v.length > 12 ? `[${v.length} items]` : v;
    } else {
      out[k] = v;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function classifyAuditPath(path: string, method: string): {
  category: AuditCategory;
  action: string;
  entityType: string;
  entityId: string | null;
  summary: string;
} {
  const clean = path.replace(/^\/api\/admin\/?/, '').split('?')[0];
  const parts = clean.split('/').filter(Boolean);
  const head = parts[0] ?? 'admin';
  const idMatch = parts.find((p) => /^\d+$/.test(p)) ?? null;
  const verb =
    method === 'POST' ? 'Created' : method === 'DELETE' ? 'Deleted' : 'Updated';

  if (head === 'employees') {
    if (parts.includes('pin')) {
      return {
        category: 'employees',
        action: 'employee.pin_reset',
        entityType: 'employee',
        entityId: idMatch,
        summary: `Reset kiosk PIN for employee #${idMatch ?? '?'}`,
      };
    }
    return {
      category: 'employees',
      action: `employee.${method.toLowerCase()}`,
      entityType: 'employee',
      entityId: idMatch,
      summary: `${verb} employee${idMatch ? ` #${idMatch}` : ''}`,
    };
  }
  if (head === 'attendance') {
    return {
      category: 'dtr',
      action: parts.includes('undertime') ? 'dtr.undertime_review' : `dtr.${method.toLowerCase()}`,
      entityType: 'attendance_log',
      entityId: idMatch,
      summary: parts.includes('undertime')
        ? `Reviewed undertime for attendance log #${idMatch ?? '?'}`
        : `${verb} attendance log${idMatch ? ` #${idMatch}` : ''}`,
    };
  }
  if (head === 'payroll') {
    if (parts.includes('finalize')) {
      return {
        category: 'payroll',
        action: 'payroll.finalized',
        entityType: 'payroll_run',
        entityId: idMatch,
        summary: `Finalized payroll run #${idMatch ?? '?'}`,
      };
    }
    if (parts.includes('run')) {
      return {
        category: 'payroll',
        action: 'payroll.created',
        entityType: 'payroll_run',
        entityId: null,
        summary: 'Generated a new payroll run',
      };
    }
    if (parts.includes('items')) {
      return {
        category: 'payroll',
        action: 'payroll.item_adjusted',
        entityType: 'payroll_item',
        entityId: parts[parts.length - 1] ?? idMatch,
        summary: `Adjusted payroll item in run #${idMatch ?? '?'}`,
      };
    }
    if (parts.includes('mark-all-adjusted')) {
      return {
        category: 'payroll',
        action: 'payroll.mark_all_adjusted',
        entityType: 'payroll_run',
        entityId: idMatch,
        summary: `Marked all items as adjusted in payroll run #${idMatch ?? '?'}`,
      };
    }
    return {
      category: 'payroll',
      action: `payroll.${method.toLowerCase()}`,
      entityType: 'payroll_run',
      entityId: idMatch,
      summary: `${verb} payroll run${idMatch ? ` #${idMatch}` : ''}`,
    };
  }
  if (head === 'schedules' || head === 'shift-presets') {
    const sub = parts[1] && !/^\d+$/.test(parts[1]) ? ` (${parts[1]})` : '';
    return {
      category: 'schedules',
      action: `${head}.${method.toLowerCase()}`,
      entityType: head === 'schedules' ? 'schedule' : 'shift_preset',
      entityId: idMatch,
      summary: `${verb} ${head === 'schedules' ? 'shift schedule' : 'shift preset'}${sub}${idMatch ? ` #${idMatch}` : ''}`,
    };
  }
  if (head === 'holidays') {
    return {
      category: 'holidays',
      action: `holiday.${method.toLowerCase()}`,
      entityType: 'holiday',
      entityId: idMatch,
      summary: `${verb} holiday${idMatch ? ` #${idMatch}` : ''}`,
    };
  }
  if (head === 'branches' || head === 'departments' || head === 'settings') {
    return {
      category: 'settings',
      action: `${head}.${method.toLowerCase()}`,
      entityType: head,
      entityId: idMatch,
      summary: `${verb} ${head === 'settings' ? 'company & payroll settings' : head.slice(0, -1)}${idMatch ? ` #${idMatch}` : ''}`,
    };
  }
  if (head === 'accounts') {
    return {
      category: 'accounts',
      action: `account.${method.toLowerCase()}`,
      entityType: 'admin_account',
      entityId: idMatch,
      summary: `${verb} admin account${idMatch ? ` #${idMatch}` : ''}`,
    };
  }
  if (head === 'system') {
    return {
      category: 'system',
      action: `system.${parts[1] ?? method.toLowerCase()}`,
      entityType: 'system',
      entityId: null,
      summary: `${verb} system action (${parts[1] ?? clean})`,
    };
  }
  return {
    category: 'settings',
    action: `${head}.${method.toLowerCase()}`,
    entityType: head,
    entityId: idMatch,
    summary: `${verb} ${clean}`,
  };
}

export async function autoAuditMiddleware(c: AppContext, next: Next): Promise<Response | void> {
  const method = c.req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    await next();
    return;
  }
  let bodySnapshot: Record<string, unknown> | null = null;
  try {
    const cloned = await c.req.raw.clone().json().catch(() => null);
    bodySnapshot = sanitizeAuditPayload(cloned);
  } catch {
    bodySnapshot = null;
  }
  await next();
  if (!c.get('auditLogged') && c.res.status >= 200 && c.res.status < 300) {
    const meta = classifyAuditPath(c.req.path, method);
    await logAudit(c, {
      category: meta.category,
      action: meta.action,
      entityType: meta.entityType,
      entityId: meta.entityId,
      summary: meta.summary,
      details: bodySnapshot,
    });
  }
}
