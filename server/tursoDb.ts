import crypto from 'node:crypto';
import { createClient, type Client, type InValue, type ResultSet } from '@libsql/client/web';

export type SqlArgs = InValue[];

export interface TursoDb {
  client: Client;
  all<T = Record<string, unknown>>(sql: string, args?: SqlArgs): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, args?: SqlArgs): Promise<T | undefined>;
  run(sql: string, args?: SqlArgs): Promise<{ rowsAffected: number; lastInsertRowid: number }>;
  exec(sql: string): Promise<void>;
  batch(statements: Array<{ sql: string; args?: SqlArgs }>): Promise<ResultSet[]>;
}

function rowToObject<T>(columns: string[], row: unknown): T {
  const rec = row as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const col of columns) {
    out[col] = rec[col];
  }
  return out as T;
}

export function createTursoDb(url: string, authToken?: string): TursoDb {
  const client = createClient({
    url,
    authToken: authToken || undefined,
  });

  return {
    client,
    async all<T = Record<string, unknown>>(sql: string, args: SqlArgs = []): Promise<T[]> {
      const rs = await client.execute({ sql, args });
      return rs.rows.map((r) => rowToObject<T>(rs.columns, r));
    },
    async get<T = Record<string, unknown>>(
      sql: string,
      args: SqlArgs = []
    ): Promise<T | undefined> {
      const rs = await client.execute({ sql, args });
      if (rs.rows.length === 0) return undefined;
      return rowToObject<T>(rs.columns, rs.rows[0]);
    },
    async run(sql: string, args: SqlArgs = []) {
      const rs = await client.execute({ sql, args });
      return {
        rowsAffected: rs.rowsAffected ?? 0,
        lastInsertRowid: rs.lastInsertRowid !== undefined ? Number(rs.lastInsertRowid) : 0,
      };
    },
    async exec(sql: string): Promise<void> {
      await client.executeMultiple(sql);
    },
    async batch(statements: Array<{ sql: string; args?: SqlArgs }>): Promise<ResultSet[]> {
      return client.batch(
        statements.map((s) => ({ sql: s.sql, args: s.args ?? [] })),
        'write'
      );
    },
  };
}

export function hashPassword(password: string, salt?: string): string {
  const actualSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, actualSalt, 64).toString('hex');
  return `${actualSalt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const actualHex = crypto.scryptSync(password, salt, 64).toString('hex');
  const a = Buffer.from(actualHex, 'hex');
  const b = Buffer.from(expectedHex, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function hashPin(pin: string, salt?: string): string {
  const actualSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pin, actualSalt, 32).toString('hex');
  return `pin:${actualSalt}:${derived}`;
}

export function verifyPinHash(pin: string, stored: string): boolean {
  if (!stored) return false;
  if (!stored.startsWith('pin:')) {
    const a = Buffer.from(pin);
    const b = Buffer.from(stored);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  const parts = stored.split(':');
  if (parts.length !== 3) return false;
  const [, salt, expectedHex] = parts;
  const actualHex = crypto.scryptSync(pin, salt, 32).toString('hex');
  const a = Buffer.from(actualHex, 'hex');
  const b = Buffer.from(expectedHex, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const initPromises = new Map<string, Promise<void>>();

export async function ensureTursoInitialized(
  db: TursoDb,
  cacheKey: string,
  initialAdminPassword?: string
): Promise<void> {
  const existing = initPromises.get(cacheKey);
  if (existing) return existing;

  const promise = (async () => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        company_name TEXT NOT NULL DEFAULT 'FLOW Lounge & Bar',
        company_address TEXT NOT NULL DEFAULT 'BGC, Taguig City, Metro Manila, Philippines',
        company_tin TEXT NOT NULL DEFAULT '009-482-716-000',
        pay_frequency TEXT NOT NULL DEFAULT 'semi-monthly',
        week_start_day INTEGER NOT NULL DEFAULT 1,
        semi_cutoff_1_start INTEGER NOT NULL DEFAULT 1,
        semi_cutoff_1_end INTEGER NOT NULL DEFAULT 15,
        monthly_cutoff_start_day INTEGER NOT NULL DEFAULT 1,
        standard_hours_per_day REAL NOT NULL DEFAULT 8,
        working_days_per_month INTEGER NOT NULL DEFAULT 22,
        late_grace_minutes INTEGER NOT NULL DEFAULT 10,
        allowed_break_minutes INTEGER NOT NULL DEFAULT 60,
        overtime_multiplier REAL NOT NULL DEFAULT 1.25,
        night_diff_rate REAL NOT NULL DEFAULT 0.10,
        regular_holiday_multiplier REAL NOT NULL DEFAULT 2.0,
        special_holiday_multiplier REAL NOT NULL DEFAULT 1.3,
        deduct_sss INTEGER NOT NULL DEFAULT 1,
        deduct_philhealth INTEGER NOT NULL DEFAULT 1,
        deduct_pagibig INTEGER NOT NULL DEFAULT 1,
        deduct_withholding_tax INTEGER NOT NULL DEFAULT 1,
        auto_deduct_break INTEGER NOT NULL DEFAULT 1,
        require_approved_ot INTEGER NOT NULL DEFAULT 1,
        require_photo_time_in INTEGER NOT NULL DEFAULT 1,
        require_photo_break_out INTEGER NOT NULL DEFAULT 1,
        require_photo_break_in INTEGER NOT NULL DEFAULT 1,
        require_photo_time_out INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS admins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        full_name TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS admin_sessions (
        token TEXT PRIMARY KEY,
        admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
        username TEXT NOT NULL,
        full_name TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS branches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        business_name TEXT NOT NULL DEFAULT '',
        address TEXT NOT NULL DEFAULT '',
        tin TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS employees (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_code TEXT NOT NULL UNIQUE,
        full_name TEXT NOT NULL,
        branch_id INTEGER REFERENCES branches(id),
        department TEXT NOT NULL,
        position TEXT NOT NULL,
        employment_status TEXT NOT NULL DEFAULT 'Regular',
        hire_date TEXT NOT NULL,
        pay_basis TEXT NOT NULL DEFAULT 'daily',
        base_rate REAL NOT NULL,
        allowance_per_cutoff REAL NOT NULL DEFAULT 0,
        rest_days_per_week INTEGER NOT NULL DEFAULT 1,
        shift_start TEXT NOT NULL DEFAULT '09:00',
        shift_end TEXT NOT NULL DEFAULT '18:00',
        sss_no TEXT NOT NULL DEFAULT '',
        philhealth_no TEXT NOT NULL DEFAULT '',
        pagibig_no TEXT NOT NULL DEFAULT '',
        has_sss INTEGER NOT NULL DEFAULT 0,
        has_philhealth INTEGER NOT NULL DEFAULT 0,
        has_pagibig INTEGER NOT NULL DEFAULT 0,
        tin_no TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        vl_credits REAL NOT NULL DEFAULT 5,
        sl_credits REAL NOT NULL DEFAULT 5,
        sil_credits REAL NOT NULL DEFAULT 5,
        kiosk_pin TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS attendance_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        punch_branch_id INTEGER REFERENCES branches(id),
        work_date TEXT NOT NULL,
        time_in TEXT,
        break_out TEXT,
        break_in TEXT,
        time_out TEXT,
        time_in_photo TEXT,
        break_out_photo TEXT,
        break_in_photo TEXT,
        time_out_photo TEXT,
        break_minutes INTEGER NOT NULL DEFAULT 0,
        regular_hours REAL NOT NULL DEFAULT 0,
        overtime_hours REAL NOT NULL DEFAULT 0,
        night_diff_hours REAL NOT NULL DEFAULT 0,
        late_minutes INTEGER NOT NULL DEFAULT 0,
        undertime_minutes INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'Present',
        notes TEXT NOT NULL DEFAULT '',
        UNIQUE(employee_id, work_date)
      );

      CREATE TABLE IF NOT EXISTS punch_photos (
        key TEXT PRIMARY KEY,
        content_type TEXT NOT NULL DEFAULT 'image/jpeg',
        data BLOB NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS leave_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        leave_type TEXT NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        days REAL NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS overtime_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        work_date TEXT NOT NULL,
        hours REAL NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS time_correction_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        work_date TEXT NOT NULL,
        field TEXT NOT NULL,
        requested_time TEXT NOT NULL DEFAULT '',
        reason TEXT NOT NULL DEFAULT '',
        proof_image TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS holidays (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        holiday_date TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        holiday_type TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS departments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS shift_presets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        shift_start TEXT NOT NULL DEFAULT '',
        shift_end TEXT NOT NULL DEFAULT '',
        is_rest_day INTEGER NOT NULL DEFAULT 0,
        color TEXT NOT NULL DEFAULT 'info'
      );

      CREATE TABLE IF NOT EXISTS shift_schedules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        work_date TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        shift_start TEXT NOT NULL DEFAULT '',
        shift_end TEXT NOT NULL DEFAULT '',
        is_rest_day INTEGER NOT NULL DEFAULT 0,
        color TEXT NOT NULL DEFAULT 'info',
        notes TEXT NOT NULL DEFAULT '',
        UNIQUE(employee_id, work_date)
      );

      CREATE TABLE IF NOT EXISTS payroll_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        branch_id INTEGER REFERENCES branches(id),
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        pay_date TEXT NOT NULL,
        pay_frequency TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        total_gross REAL NOT NULL DEFAULT 0,
        total_deductions REAL NOT NULL DEFAULT 0,
        total_net REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS payroll_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        payroll_run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        employee_name TEXT NOT NULL,
        employee_code TEXT NOT NULL,
        department TEXT NOT NULL,
        position TEXT NOT NULL,
        pay_basis TEXT NOT NULL,
        base_rate REAL NOT NULL,
        days_worked REAL NOT NULL DEFAULT 0,
        absent_days REAL NOT NULL DEFAULT 0,
        paid_leave_days REAL NOT NULL DEFAULT 0,
        regular_hours REAL NOT NULL DEFAULT 0,
        overtime_hours REAL NOT NULL DEFAULT 0,
        night_diff_hours REAL NOT NULL DEFAULT 0,
        late_minutes INTEGER NOT NULL DEFAULT 0,
        undertime_minutes INTEGER NOT NULL DEFAULT 0,
        basic_pay REAL NOT NULL DEFAULT 0,
        overtime_pay REAL NOT NULL DEFAULT 0,
        night_diff_pay REAL NOT NULL DEFAULT 0,
        holiday_pay REAL NOT NULL DEFAULT 0,
        allowance_pay REAL NOT NULL DEFAULT 0,
        cash_incentive REAL NOT NULL DEFAULT 0,
        late_undertime_deduction REAL NOT NULL DEFAULT 0,
        gross_pay REAL NOT NULL DEFAULT 0,
        apply_sss INTEGER NOT NULL DEFAULT 0,
        apply_philhealth INTEGER NOT NULL DEFAULT 0,
        apply_pagibig INTEGER NOT NULL DEFAULT 0,
        sss_ee REAL NOT NULL DEFAULT 0,
        sss_er REAL NOT NULL DEFAULT 0,
        philhealth_ee REAL NOT NULL DEFAULT 0,
        philhealth_er REAL NOT NULL DEFAULT 0,
        pagibig_ee REAL NOT NULL DEFAULT 0,
        pagibig_er REAL NOT NULL DEFAULT 0,
        withholding_tax REAL NOT NULL DEFAULT 0,
        constant_deductions REAL NOT NULL DEFAULT 0,
        sss_loan REAL NOT NULL DEFAULT 0,
        pagibig_loan REAL NOT NULL DEFAULT 0,
        cash_borrow REAL NOT NULL DEFAULT 0,
        cash_advance REAL NOT NULL DEFAULT 0,
        other_deductions TEXT NOT NULL DEFAULT '[]',
        non_constant_deductions REAL NOT NULL DEFAULT 0,
        total_deductions REAL NOT NULL DEFAULT 0,
        net_pay REAL NOT NULL DEFAULT 0,
        thirteenth_month_accrual REAL NOT NULL DEFAULT 0,
        adjustment_notes TEXT NOT NULL DEFAULT '',
        is_adjusted INTEGER NOT NULL DEFAULT 0
      );
    `);

    // Seed defaults idempotently (clean fresh DB — no sample employees)
    const hasSettings = await db.get<{ id: number }>('SELECT id FROM settings WHERE id = 1');
    if (!hasSettings) {
      await db.run('INSERT OR IGNORE INTO settings (id) VALUES (1)');
    }

    const hasAdmin = await db.get<{ id: number }>('SELECT id FROM admins LIMIT 1');
    if (!hasAdmin) {
      const pwd = initialAdminPassword?.trim() || 'admin123';
      await db.run(
        'INSERT OR IGNORE INTO admins (username, password_hash, full_name) VALUES (?, ?, ?)',
        ['admin', hashPassword(pwd), 'HR Administrator']
      );
    }

    const hasBranch = await db.get<{ id: number }>('SELECT id FROM branches LIMIT 1');
    if (!hasBranch) {
      await db.run(
        `INSERT OR IGNORE INTO branches (name, business_name, address, tin)
         VALUES ('Main Branch', 'FLOW Lounge & Bar', '', '')`
      );
    }

    const holidayCount = await db.get<{ c: number }>('SELECT COUNT(*) as c FROM holidays');
    if ((holidayCount?.c ?? 0) === 0) {
      const phHolidays: Array<[string, string, 'regular' | 'special']> = [
        ['2026-01-01', "New Year's Day", 'regular'],
        ['2026-02-17', 'Chinese New Year', 'special'],
        ['2026-04-02', 'Maundy Thursday', 'regular'],
        ['2026-04-03', 'Good Friday', 'regular'],
        ['2026-04-04', 'Black Saturday', 'special'],
        ['2026-04-09', 'Araw ng Kagitingan', 'regular'],
        ['2026-05-01', 'Labor Day', 'regular'],
        ['2026-06-12', 'Independence Day', 'regular'],
        ['2026-08-21', 'Ninoy Aquino Day', 'special'],
        ['2026-08-31', 'National Heroes Day', 'regular'],
        ['2026-11-01', "All Saints' Day", 'special'],
        ['2026-11-30', 'Bonifacio Day', 'regular'],
        ['2026-12-08', 'Feast of the Immaculate Conception', 'special'],
        ['2026-12-25', 'Christmas Day', 'regular'],
        ['2026-12-30', 'Rizal Day', 'regular'],
        ['2026-12-31', 'Last Day of the Year', 'special'],
      ];
      await db.batch(
        phHolidays.map(([date, name, type]) => ({
          sql: 'INSERT OR IGNORE INTO holidays (holiday_date, name, holiday_type) VALUES (?, ?, ?)',
          args: [date, name, type],
        }))
      );
    }

    const presetCount = await db.get<{ c: number }>('SELECT COUNT(*) as c FROM shift_presets');
    if ((presetCount?.c ?? 0) === 0) {
      const defaults: Array<[string, string, string, number, string]> = [
        ['Opening', '09:00', '18:00', 0, 'ok'],
        ['Mid Shift', '14:00', '23:00', 0, 'info'],
        ['Closing', '17:00', '02:00', 0, 'accent'],
        ['Kitchen Prep', '15:00', '00:00', 0, 'warn'],
        ['Rest Day / OFF', '', '', 1, 'muted'],
      ];
      await db.batch(
        defaults.map(([name, s, e, rest, color]) => ({
          sql: 'INSERT OR IGNORE INTO shift_presets (name, shift_start, shift_end, is_rest_day, color) VALUES (?, ?, ?, ?, ?)',
          args: [name, s, e, rest, color],
        }))
      );
    }

    const deptCount = await db.get<{ c: number }>('SELECT COUNT(*) as c FROM departments');
    if ((deptCount?.c ?? 0) === 0) {
      await db.batch(
        ['Operations', 'Bar', 'Service', 'Kitchen', 'Finance & Admin'].map((name) => ({
          sql: 'INSERT OR IGNORE INTO departments (name) VALUES (?)',
          args: [name],
        }))
      );
    }
  })().catch((err) => {
    initPromises.delete(cacheKey);
    throw err;
  });

  initPromises.set(cacheKey, promise);
  return promise;
}
