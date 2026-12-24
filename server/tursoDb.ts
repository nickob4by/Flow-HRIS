import { ALL_ADMIN_PERMISSIONS } from './types.ts';
import crypto from 'node:crypto';

export type SqlArg = string | number | boolean | Uint8Array | null | undefined;
export type SqlArgs = SqlArg[];

export interface TursoExecResult {
  rowsAffected: number;
  lastInsertRowid: number;
}

export interface TursoDb {
  all<T = Record<string, unknown>>(sql: string, args?: SqlArgs): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, args?: SqlArgs): Promise<T | undefined>;
  run(sql: string, args?: SqlArgs): Promise<TursoExecResult>;
  exec(sql: string): Promise<void>;
  batch(statements: Array<{ sql: string; args?: SqlArgs }>): Promise<TursoExecResult[]>;
}

interface HranaValue {
  type: 'null' | 'integer' | 'float' | 'text' | 'blob';
  value?: string | number;
  base64?: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function encodeArg(val: SqlArg): HranaValue {
  if (val === null || val === undefined) return { type: 'null' };
  if (typeof val === 'boolean') return { type: 'integer', value: val ? '1' : '0' };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { type: 'integer', value: String(val) };
    return { type: 'float', value: val };
  }
  if (val instanceof Uint8Array) return { type: 'blob', base64: bytesToBase64(val) };
  return { type: 'text', value: String(val) };
}

function decodeCell(cell: HranaValue): unknown {
  if (!cell || cell.type === 'null') return null;
  if (cell.type === 'integer') return Number(cell.value);
  if (cell.type === 'float') return Number(cell.value);
  if (cell.type === 'blob') return cell.base64 ? base64ToBytes(cell.base64) : new Uint8Array(0);
  return cell.value ?? '';
}

interface HranaExecuteResult {
  cols: Array<{ name: string | null }>;
  rows: HranaValue[][];
  affected_row_count: number;
  last_insert_rowid: string | null;
}

export function createTursoDb(url: string, authToken?: string): TursoDb {
  const httpBase = url.trim().replace(/^libsql:\/\//i, 'https://').replace(/\/+$/, '');
  const cleanToken = authToken?.trim();
  const pipelineUrl = `${httpBase}/v2/pipeline`;

  async function runPipeline(
    stmts: Array<{ sql: string; args?: SqlArgs }>
  ): Promise<HranaExecuteResult[]> {
    const requests = [
      ...stmts.map((s) => ({
        type: 'execute',
        stmt: {
          sql: s.sql,
          args: (s.args ?? []).map(encodeArg),
        },
      })),
      { type: 'close' },
    ];

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (cleanToken) headers.Authorization = `Bearer ${cleanToken}`;

    const res = await fetch(pipelineUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ requests }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Turso HTTP ${res.status}: ${txt.slice(0, 200)}`);
    }
    const json = (await res.json()) as {
      results: Array<{
        type: 'ok' | 'error';
        response?: { result?: HranaExecuteResult };
        error?: { message?: string };
      }>;
    };

    const out: HranaExecuteResult[] = [];
    for (let i = 0; i < stmts.length; i++) {
      const r = json.results[i];
      if (!r || r.type === 'error') {
        throw new Error(r?.error?.message ?? 'Turso SQL execution failed.');
      }
      out.push(r.response!.result!);
    }
    return out;
  }

  function mapRows<T>(result: HranaExecuteResult): T[] {
    const cols = result.cols.map((c, idx) => c.name ?? `col_${idx}`);
    return result.rows.map((row) => {
      const obj: Record<string, unknown> = {};
      for (let i = 0; i < cols.length; i++) {
        obj[cols[i]] = decodeCell(row[i]);
      }
      return obj as T;
    });
  }

  return {
    async all<T = Record<string, unknown>>(sql: string, args: SqlArgs = []): Promise<T[]> {
      const [res] = await runPipeline([{ sql, args }]);
      return mapRows<T>(res);
    },
    async get<T = Record<string, unknown>>(
      sql: string,
      args: SqlArgs = []
    ): Promise<T | undefined> {
      const [res] = await runPipeline([{ sql, args }]);
      const rows = mapRows<T>(res);
      return rows[0];
    },
    async run(sql: string, args: SqlArgs = []): Promise<TursoExecResult> {
      const [res] = await runPipeline([{ sql, args }]);
      return {
        rowsAffected: res.affected_row_count ?? 0,
        lastInsertRowid: res.last_insert_rowid ? Number(res.last_insert_rowid) : 0,
      };
    },
    async exec(sql: string): Promise<void> {
      const stmts = sql
        .split(/;\s*(?:\r?\n|$)/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !s.startsWith('--'));
      if (stmts.length === 0) return;
      await runPipeline(stmts.map((s) => ({ sql: s })));
    },
    async batch(statements: Array<{ sql: string; args?: SqlArgs }>): Promise<TursoExecResult[]> {
      if (statements.length === 0) return [];
      const results = await runPipeline(statements);
      return results.map((res) => ({
        rowsAffected: res.affected_row_count ?? 0,
        lastInsertRowid: res.last_insert_rowid ? Number(res.last_insert_rowid) : 0,
      }));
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

const initializedKeys = new Set<string>();

export async function ensureTursoInitialized(
  db: TursoDb,
  cacheKey: string,
  initialAdminPassword?: string
): Promise<void> {
  if (initializedKeys.has(cacheKey)) return;

  await (async () => {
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
        role TEXT NOT NULL DEFAULT 'staff',
        permissions_json TEXT NOT NULL DEFAULT '[]',
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS admin_sessions (
        token TEXT PRIMARY KEY,
        admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
        username TEXT NOT NULL,
        full_name TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_admin_id INTEGER,
        actor_username TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        category TEXT NOT NULL,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL DEFAULT '',
        entity_id TEXT,
        summary TEXT NOT NULL,
        details_json TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_category ON audit_logs(category);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs(actor_username);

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
        department TEXT NOT NULL DEFAULT '',
        position TEXT NOT NULL,
        employment_status TEXT NOT NULL DEFAULT 'Regular',
        hire_date TEXT NOT NULL,
        pay_basis TEXT NOT NULL DEFAULT 'daily',
        base_rate REAL NOT NULL,
        allowance_per_cutoff REAL NOT NULL DEFAULT 0,
        rest_days_per_week INTEGER NOT NULL DEFAULT 1,
        annual_factor INTEGER,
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
        overtime_night_diff_hours REAL NOT NULL DEFAULT 0,
        late_minutes INTEGER NOT NULL DEFAULT 0,
        undertime_minutes INTEGER NOT NULL DEFAULT 0,
        early_out_status TEXT NOT NULL DEFAULT 'unreviewed',
        undertime_leave_type TEXT,
        undertime_leave_hours REAL NOT NULL DEFAULT 0,
        hr_discipline_note TEXT NOT NULL DEFAULT '',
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

    // Idempotent additive column migrations for existing live Turso databases
    const ensureTursoColumn = async (table: string, col: string, def: string) => {
      const cols = await db.all<{ name: string }>(`PRAGMA table_info(${table})`);
      if (!cols.some((c) => c.name === col)) {
        try {
          await db.run(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
        } catch (err) {
          if (!/duplicate column/i.test(String(err))) throw err;
        }
      }
    };
    await ensureTursoColumn('employees', 'annual_factor', 'INTEGER');
    await ensureTursoColumn('attendance_logs', 'overtime_night_diff_hours', 'REAL NOT NULL DEFAULT 0');
    await ensureTursoColumn('attendance_logs', 'early_out_status', "TEXT NOT NULL DEFAULT 'unreviewed'");
    await ensureTursoColumn('attendance_logs', 'undertime_leave_type', 'TEXT');
    await ensureTursoColumn('attendance_logs', 'undertime_leave_hours', 'REAL NOT NULL DEFAULT 0');
    await ensureTursoColumn('attendance_logs', 'hr_discipline_note', "TEXT NOT NULL DEFAULT ''");
    await ensureTursoColumn('admins', 'role', "TEXT NOT NULL DEFAULT 'staff'");
    await ensureTursoColumn('admins', 'permissions_json', "TEXT NOT NULL DEFAULT '[]'");
    await ensureTursoColumn('admins', 'is_active', 'INTEGER NOT NULL DEFAULT 1');
    await ensureTursoColumn('admins', 'updated_at', "TEXT NOT NULL DEFAULT ''");

    // Seed defaults idempotently (clean fresh DB — no sample employees)
    const hasSettings = await db.get<{ id: number }>('SELECT id FROM settings WHERE id = 1');
    if (!hasSettings) {
      await db.run('INSERT OR IGNORE INTO settings (id) VALUES (1)');
    }

    const hasAdmin = await db.get<{ id: number }>('SELECT id FROM admins LIMIT 1');
    if (!hasAdmin) {
      const pwd = initialAdminPassword?.trim() || 'admin123';
      await db.run(
        "INSERT OR IGNORE INTO admins (username, password_hash, full_name, role, permissions_json, is_active, updated_at) VALUES (?, ?, ?, 'superadmin', ?, 1, datetime('now'))",
        ['admin', hashPassword(pwd), 'HR Administrator', JSON.stringify(ALL_ADMIN_PERMISSIONS)]
      );
    } else {
      const hasSuper = await db.get<{ id: number }>(
        "SELECT id FROM admins WHERE role = 'superadmin' AND is_active = 1 LIMIT 1"
      );
      if (!hasSuper) {
        const target =
          (await db.get<{ id: number }>(
            "SELECT id FROM admins WHERE LOWER(username) = 'admin' LIMIT 1"
          )) ?? (await db.get<{ id: number }>('SELECT id FROM admins ORDER BY id ASC LIMIT 1'));
        if (target) {
          await db.run(
            "UPDATE admins SET role = 'superadmin', permissions_json = ?, is_active = 1, updated_at = datetime('now') WHERE id = ?",
            [JSON.stringify(ALL_ADMIN_PERMISSIONS), target.id]
          );
        }
      }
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
  })();

  initializedKeys.add(cacheKey);
}
