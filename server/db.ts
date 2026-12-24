import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeAttendanceMetrics, toPhtDate } from './phPayroll.ts';
import { ALL_ADMIN_PERMISSIONS, type CompanySettings, type Employee } from './types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

export const DB_PATH = path.join(DATA_DIR, 'hris.db');
export let db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

/**
 * Validate an uploaded SQLite backup file, save a pre-restore safety snapshot of the
 * current database, swap hris.db cleanly on disk, reopen the live connection, and run
 * any pending schema migrations.
 */
export function restoreDatabaseFromFile(tempFilePath: string, safetyBackupPath: string): void {
  // 1. Validate candidate SQLite file before touching the live DB
  const probe = new DatabaseSync(tempFilePath, { readOnly: true });
  try {
    const check = probe.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined;
    if (check?.quick_check !== 'ok') {
      throw new Error('Backup file failed SQLite integrity check.');
    }
    const tables = new Set(
      (
        probe
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as Array<{ name: string }>
      ).map((r) => r.name)
    );
    const required = ['settings', 'admins', 'employees', 'attendance_logs'];
    const missing = required.filter((t) => !tables.has(t));
    if (missing.length > 0) {
      throw new Error(`Not a valid FLOW HRIS backup (missing tables: ${missing.join(', ')}).`);
    }
  } finally {
    probe.close();
  }

  // 2. Checkpoint & save pre-restore safety snapshot
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // ignore if busy
  }
  fs.mkdirSync(path.dirname(safetyBackupPath), { recursive: true });
  fs.copyFileSync(DB_PATH, safetyBackupPath);

  // 3. Close live handle, swap file, reopen & run migrations
  db.close();
  try {
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${DB_PATH}${suffix}`;
      if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
    }
    fs.copyFileSync(tempFilePath, DB_PATH);
    db = new DatabaseSync(DB_PATH);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    initDatabase();
  } catch (err) {
    // Roll back to safety snapshot so the server always stays online
    try {
      for (const suffix of ['-wal', '-shm']) {
        const sidecar = `${DB_PATH}${suffix}`;
        if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
      }
      fs.copyFileSync(safetyBackupPath, DB_PATH);
      db = new DatabaseSync(DB_PATH);
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA foreign_keys = ON;');
    } catch {
      // ignore secondary recovery error
    }
    throw err;
  }
}

export function hashPassword(password: string, salt?: string): string {
  const actualSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, actualSalt, 64).toString('hex');
  return `${actualSalt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = String(stored ?? '').split(':');
  if (!salt || !hash) return false;
  const expected = Buffer.from(hash, 'hex');
  if (expected.length === 0) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  if (expected.length !== candidate.length) return false;
  return crypto.timingSafeEqual(expected, candidate);
}

export function hashPin(pin: string): string {
  return hashPassword(String(pin).trim());
}

export function verifyPinHash(inputPin: string, stored: string): boolean {
  const cleanInput = String(inputPin ?? '').trim();
  const cleanStored = String(stored ?? '').trim();
  if (!cleanInput || !cleanStored) return false;
  if (cleanStored.includes(':')) {
    return verifyPassword(cleanInput, cleanStored);
  }
  // Legacy fallback for any unmigrated plaintext PIN
  const a = Buffer.from(cleanStored, 'utf8');
  const b = Buffer.from(cleanInput, 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function withTransaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback failure if already rolled back
    }
    throw err;
  }
}

/** Idempotently add a column to an existing table if it does not already exist. */
export function ensureColumn(table: string, column: string, definition: string): void {
  const cols = (
    db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>
  ).map((c) => c.name);
  if (!cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

interface Migration {
  version: number;
  name: string;
  up: () => void;
}

/**
 * Ordered, idempotent schema & data migrations.
 * For future updates, append a new entry with the next integer version.
 * Each migration runs inside a transaction after an automatic safety backup.
 */
const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'settings_policy_flags',
    up: () => {
      ensureColumn('settings', 'auto_deduct_break', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('settings', 'require_approved_ot', 'INTEGER NOT NULL DEFAULT 1');
    },
  },
  {
    version: 2,
    name: 'hash_legacy_kiosk_pins',
    up: () => {
      const legacyPins = db
        .prepare("SELECT id, kiosk_pin FROM employees WHERE kiosk_pin NOT LIKE '%:%'")
        .all() as Array<{ id: number; kiosk_pin: string }>;
      const updatePin = db.prepare('UPDATE employees SET kiosk_pin = ? WHERE id = ?');
      for (const row of legacyPins) {
        updatePin.run(hashPin(row.kiosk_pin), row.id);
      }
    },
  },
  {
    version: 3,
    name: 'payroll_items_absence_and_leave_days',
    up: () => {
      ensureColumn('payroll_items', 'absent_days', 'REAL NOT NULL DEFAULT 0');
      ensureColumn('payroll_items', 'paid_leave_days', 'REAL NOT NULL DEFAULT 0');
    },
  },
  {
    version: 4,
    name: 'employees_rest_days_per_week',
    up: () => {
      ensureColumn('employees', 'rest_days_per_week', 'INTEGER NOT NULL DEFAULT 1');
    },
  },
  {
    version: 5,
    name: 'settings_pay_cycle_rules',
    up: () => {
      ensureColumn('settings', 'week_start_day', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('settings', 'semi_cutoff_1_start', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('settings', 'semi_cutoff_1_end', 'INTEGER NOT NULL DEFAULT 15');
      ensureColumn('settings', 'monthly_cutoff_start_day', 'INTEGER NOT NULL DEFAULT 1');
    },
  },
  {
    version: 6,
    name: 'time_correction_proof_image',
    up: () => {
      ensureColumn('time_correction_requests', 'proof_image', "TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    version: 7,
    name: 'payroll_constant_non_constant_and_incentive',
    up: () => {
      ensureColumn('employees', 'has_sss', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn('employees', 'has_philhealth', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn('employees', 'has_pagibig', 'INTEGER NOT NULL DEFAULT 0');

      // Existing employees with statutory IDs already on file default to ON
      db.exec(`
        UPDATE employees
        SET
          has_sss = CASE WHEN TRIM(COALESCE(sss_no, '')) != '' THEN 1 ELSE 0 END,
          has_philhealth = CASE WHEN TRIM(COALESCE(philhealth_no, '')) != '' THEN 1 ELSE 0 END,
          has_pagibig = CASE WHEN TRIM(COALESCE(pagibig_no, '')) != '' THEN 1 ELSE 0 END;
      `);

      ensureColumn('payroll_items', 'cash_incentive', 'REAL NOT NULL DEFAULT 0');
      ensureColumn('payroll_items', 'apply_sss', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn('payroll_items', 'apply_philhealth', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn('payroll_items', 'apply_pagibig', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn('payroll_items', 'constant_deductions', 'REAL NOT NULL DEFAULT 0');
      ensureColumn('payroll_items', 'sss_loan', 'REAL NOT NULL DEFAULT 0');
      ensureColumn('payroll_items', 'pagibig_loan', 'REAL NOT NULL DEFAULT 0');
      ensureColumn('payroll_items', 'cash_borrow', 'REAL NOT NULL DEFAULT 0');
      ensureColumn('payroll_items', 'cash_advance', 'REAL NOT NULL DEFAULT 0');
      ensureColumn('payroll_items', 'non_constant_deductions', 'REAL NOT NULL DEFAULT 0');
      ensureColumn('payroll_items', 'adjustment_notes', "TEXT NOT NULL DEFAULT ''");

      // Backfill historical payroll items so existing runs display cleanly
      db.exec(`
        UPDATE payroll_items
        SET
          apply_sss = CASE WHEN sss_ee > 0 THEN 1 ELSE 0 END,
          apply_philhealth = CASE WHEN philhealth_ee > 0 THEN 1 ELSE 0 END,
          apply_pagibig = CASE WHEN pagibig_ee > 0 THEN 1 ELSE 0 END,
          constant_deductions = ROUND(sss_ee + philhealth_ee + pagibig_ee, 2);
      `);
    },
  },
  {
    version: 8,
    name: 'payroll_items_is_adjusted',
    up: () => {
      ensureColumn('payroll_items', 'is_adjusted', 'INTEGER NOT NULL DEFAULT 0');

      // Historical finalized runs are already complete; mark their items adjusted
      db.exec(`
        UPDATE payroll_items
        SET is_adjusted = 1
        WHERE payroll_run_id IN (
          SELECT id FROM payroll_runs WHERE status = 'finalized'
        );
      `);
    },
  },
  {
    version: 9,
    name: 'payroll_items_other_deductions',
    up: () => {
      ensureColumn('payroll_items', 'other_deductions', "TEXT NOT NULL DEFAULT '[]'");
    },
  },
  {
    version: 10,
    name: 'multi_branch_support',
    up: () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS branches (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE,
          business_name TEXT NOT NULL DEFAULT '',
          address TEXT NOT NULL DEFAULT '',
          tin TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `);
      ensureColumn('employees', 'branch_id', 'INTEGER REFERENCES branches(id)');
      ensureColumn('payroll_runs', 'branch_id', 'INTEGER REFERENCES branches(id)');

      const existingBranch = db
        .prepare('SELECT id FROM branches ORDER BY id ASC LIMIT 1')
        .get() as { id: number } | undefined;

      let defaultBranchId = existingBranch?.id;
      if (!defaultBranchId) {
        const cfg = db
          .prepare('SELECT company_name, company_address, company_tin FROM settings WHERE id = 1')
          .get() as
          | { company_name: string; company_address: string; company_tin: string }
          | undefined;
        const info = db
          .prepare(
            `INSERT INTO branches (name, business_name, address, tin)
             VALUES (?, ?, ?, ?)`
          )
          .run(
            'Main Branch',
            cfg?.company_name ?? 'FLOW Lounge & Bar',
            cfg?.company_address ?? '',
            cfg?.company_tin ?? ''
          );
        defaultBranchId = Number(info.lastInsertRowid);
      }

      db.prepare('UPDATE employees SET branch_id = ? WHERE branch_id IS NULL').run(defaultBranchId);
      db.prepare('UPDATE payroll_runs SET branch_id = ? WHERE branch_id IS NULL').run(
        defaultBranchId
      );
    },
  },
  {
    version: 11,
    name: 'punch_photo_proof_and_branch',
    up: () => {
      ensureColumn('settings', 'require_photo_time_in', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('settings', 'require_photo_break_out', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('settings', 'require_photo_break_in', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('settings', 'require_photo_time_out', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('attendance_logs', 'punch_branch_id', 'INTEGER REFERENCES branches(id)');
      ensureColumn('attendance_logs', 'time_in_photo', 'TEXT');
      ensureColumn('attendance_logs', 'break_out_photo', 'TEXT');
      ensureColumn('attendance_logs', 'break_in_photo', 'TEXT');
      ensureColumn('attendance_logs', 'time_out_photo', 'TEXT');
    },
  },
  {
    version: 12,
    name: 'dole_annual_factor_and_undertime_review',
    up: () => {
      ensureColumn('employees', 'annual_factor', 'INTEGER');
      ensureColumn('attendance_logs', 'overtime_night_diff_hours', 'REAL NOT NULL DEFAULT 0');
      ensureColumn('attendance_logs', 'early_out_status', "TEXT NOT NULL DEFAULT 'unreviewed'");
      ensureColumn('attendance_logs', 'undertime_leave_type', 'TEXT');
      ensureColumn('attendance_logs', 'undertime_leave_hours', 'REAL NOT NULL DEFAULT 0');
      ensureColumn('attendance_logs', 'hr_discipline_note', "TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    version: 13,
    name: 'admin_accounts_rbac',
    up: () => {
      ensureColumn('admins', 'role', "TEXT NOT NULL DEFAULT 'staff'");
      ensureColumn('admins', 'permissions_json', "TEXT NOT NULL DEFAULT '[]'");
      ensureColumn('admins', 'is_active', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn('admins', 'updated_at', "TEXT NOT NULL DEFAULT ''");

      const existingSuper = db
        .prepare("SELECT id FROM admins WHERE role = 'superadmin' LIMIT 1")
        .get() as { id: number } | undefined;
      if (!existingSuper) {
        const target =
          (db.prepare("SELECT id FROM admins WHERE LOWER(username) = 'admin' LIMIT 1").get() as
            | { id: number }
            | undefined) ??
          (db.prepare('SELECT id FROM admins ORDER BY id ASC LIMIT 1').get() as
            | { id: number }
            | undefined);
        if (target) {
          db.prepare(
            "UPDATE admins SET role = 'superadmin', permissions_json = ?, is_active = 1, updated_at = datetime('now') WHERE id = ?"
          ).run(JSON.stringify(ALL_ADMIN_PERMISSIONS), target.id);
        }
      }
    },
  },
  {
    version: 14,
    name: 'admin_audit_logs',
    up: () => {
      db.exec(`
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
      `);
    },
  },
];

function runMigrations(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const applied = new Set(
    (
      db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>
    ).map((r) => r.version)
  );
  const pending = MIGRATIONS.filter((m) => !applied.has(m.version));
  if (pending.length === 0) return;

  // Save an automatic safety backup before applying any new migration to an existing DB
  if (fs.existsSync(DB_PATH) && fs.statSync(DB_PATH).size > 0) {
    try {
      const backupsDir = path.resolve(__dirname, '..', 'backups');
      fs.mkdirSync(backupsDir, { recursive: true });
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      const snapName = `hris_pre_migration_${toPhtDate()}_${Date.now()}.db`;
      fs.copyFileSync(DB_PATH, path.join(backupsDir, snapName));
    } catch {
      // non-fatal if backup snapshot fails on first boot
    }
  }

  const recordMigration = db.prepare(
    'INSERT INTO schema_migrations (version, name) VALUES (?, ?)'
  );
  for (const migration of pending) {
    withTransaction(() => {
      migration.up();
      recordMigration.run(migration.version, migration.name);
    });
    console.log(`[DB] Applied migration v${migration.version}: ${migration.name}`);
  }
}

export function initDatabase(): void {
  db.exec(`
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
      holiday_type TEXT NOT NULL DEFAULT 'regular'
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
      label TEXT NOT NULL,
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
      days_worked INTEGER NOT NULL DEFAULT 0,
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

  // Run versioned, transactional schema & data migrations (auto-backups before upgrading)
  runMigrations();

  seedDefaults();
}

function seedDefaults(): void {
  // 1. Default settings row
  const hasSettings = db.prepare('SELECT id FROM settings WHERE id = 1').get();
  if (!hasSettings) {
    db.prepare('INSERT INTO settings (id) VALUES (1)').run();
  }

  // 2. Default admin account (override via HRIS_ADMIN_PASSWORD env var)
  const hasAdmin = db.prepare('SELECT id, username, password_hash FROM admins LIMIT 1').get() as
    | { id: number; username: string; password_hash: string }
    | undefined;
  if (!hasAdmin) {
    const initialPassword = process.env.HRIS_ADMIN_PASSWORD?.trim() || 'admin123';
    db.prepare(
      "INSERT INTO admins (username, password_hash, full_name, role, permissions_json, is_active, updated_at) VALUES (?, ?, ?, 'superadmin', ?, 1, datetime('now'))"
    ).run(
      'admin',
      hashPassword(initialPassword),
      'HR Administrator',
      JSON.stringify(ALL_ADMIN_PERMISSIONS)
    );
    if (initialPassword === 'admin123') {
      console.warn(
        '[SECURITY] Default admin password ("admin123") is active. Change it in Settings -> Admin Password.'
      );
    }
  } else {
    const hasSuper = db
      .prepare("SELECT id FROM admins WHERE role = 'superadmin' AND is_active = 1 LIMIT 1")
      .get();
    if (!hasSuper) {
      const target =
        (db.prepare("SELECT id FROM admins WHERE LOWER(username) = 'admin' LIMIT 1").get() as
          | { id: number }
          | undefined) ??
        (db.prepare('SELECT id FROM admins ORDER BY id ASC LIMIT 1').get() as
          | { id: number }
          | undefined);
      if (target) {
        db.prepare(
          "UPDATE admins SET role = 'superadmin', permissions_json = ?, is_active = 1, updated_at = datetime('now') WHERE id = ?"
        ).run(JSON.stringify(ALL_ADMIN_PERMISSIONS), target.id);
      }
    }
    if (verifyPassword('admin123', hasAdmin.password_hash)) {
      console.warn(
        '[SECURITY] Admin account is still using the default password ("admin123"). Change it in Settings -> Admin Password.'
      );
    }
  }

  // 3. Seed 2026 Philippine Regular & Special Non-Working Holidays
  const holidayCount = (db.prepare('SELECT COUNT(*) as c FROM holidays').get() as { c: number }).c;
  if (holidayCount === 0) {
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
    const stmt = db.prepare(
      'INSERT OR IGNORE INTO holidays (holiday_date, name, holiday_type) VALUES (?, ?, ?)'
    );
    for (const [date, name, type] of phHolidays) {
      stmt.run(date, name, type);
    }
  }

  // 3b. Seed default Shift Presets (Opening, Mid, Closing, Rest Day / OFF)
  const presetCount = (
    db.prepare('SELECT COUNT(*) as c FROM shift_presets').get() as { c: number }
  ).c;
  if (presetCount === 0) {
    const defaults: Array<[string, string, string, number, string]> = [
      ['Opening', '09:00', '18:00', 0, 'ok'],
      ['Mid Shift', '14:00', '23:00', 0, 'info'],
      ['Closing', '17:00', '02:00', 0, 'accent'],
      ['Kitchen Prep', '15:00', '00:00', 0, 'warn'],
      ['Rest Day / OFF', '', '', 1, 'muted'],
    ];
    const insertPreset = db.prepare(
      'INSERT OR IGNORE INTO shift_presets (name, shift_start, shift_end, is_rest_day, color) VALUES (?, ?, ?, ?, ?)'
    );
    for (const [name, s, e, rest, color] of defaults) {
      insertPreset.run(name, s, e, rest, color);
    }
  }

  // 3c. Seed Departments from existing employees + defaults
  const insertDept = db.prepare('INSERT OR IGNORE INTO departments (name) VALUES (?)');
  const existingDepts = db
    .prepare("SELECT DISTINCT department FROM employees WHERE department != ''")
    .all() as Array<{ department: string }>;
  for (const row of existingDepts) {
    insertDept.run(row.department);
  }
  const deptCount = (db.prepare('SELECT COUNT(*) as c FROM departments').get() as { c: number }).c;
  if (deptCount === 0) {
    for (const name of ['Operations', 'Bar', 'Service', 'Kitchen', 'Finance & Admin']) {
      insertDept.run(name);
    }
  }

  // 4. Seed realistic Filipino employees + recent DTR logs & requests
  const empCount = (db.prepare('SELECT COUNT(*) as c FROM employees').get() as { c: number }).c;
  if (empCount === 0) {
    const sampleEmployees = [
      {
        code: 'EMP-001',
        name: 'Maria Clara Santos',
        dept: 'Operations',
        pos: 'Floor Manager',
        status: 'Regular',
        hire: '2024-03-15',
        basis: 'monthly',
        rate: 32000,
        allowance: 1500,
        start: '14:00',
        end: '23:00',
        sss: '34-1829401-2',
        ph: '02-051928374-1',
        pi: '1210-4829-1038',
        tin: '412-890-314-000',
        email: 'maria.santos@flowph.com',
        phone: '0917-512-3890',
        pin: '1234',
      },
      {
        code: 'EMP-002',
        name: 'Juan Miguel Dela Cruz',
        dept: 'Bar',
        pos: 'Head Bartender',
        status: 'Regular',
        hire: '2024-05-01',
        basis: 'daily',
        rate: 950,
        allowance: 1000,
        start: '17:00',
        end: '02:00',
        sss: '34-9021847-5',
        ph: '02-093847162-4',
        pi: '1210-9921-4402',
        tin: '489-120-775-000',
        email: 'juan.delacruz@flowph.com',
        phone: '0918-441-2910',
        pin: '2345',
      },
      {
        code: 'EMP-003',
        name: 'Katrina Mae Reyes',
        dept: 'Service',
        pos: 'VIP Server',
        status: 'Regular',
        hire: '2024-08-10',
        basis: 'daily',
        rate: 720,
        allowance: 750,
        start: '17:00',
        end: '02:00',
        sss: '33-7741209-8',
        ph: '02-077412983-0',
        pi: '1211-3304-8821',
        tin: '501-334-918-000',
        email: 'katrina.reyes@flowph.com',
        phone: '0927-883-1024',
        pin: '3456',
      },
      {
        code: 'EMP-004',
        name: 'Carlo Antonio Mendoza',
        dept: 'Kitchen',
        pos: 'Line Cook',
        status: 'Regular',
        hire: '2025-01-12',
        basis: 'daily',
        rate: 780,
        allowance: 500,
        start: '15:00',
        end: '00:00',
        sss: '34-5520918-1',
        ph: '02-044819203-7',
        pi: '1210-6671-2290',
        tin: '477-210-653-000',
        email: 'carlo.mendoza@flowph.com',
        phone: '0919-605-4412',
        pin: '4567',
      },
      {
        code: 'EMP-005',
        name: 'Angela Joy Villanueva',
        dept: 'Finance & Admin',
        pos: 'Cashier / Accounting Staff',
        status: 'Regular',
        hire: '2024-11-04',
        basis: 'monthly',
        rate: 24000,
        allowance: 1000,
        start: '09:00',
        end: '18:00',
        sss: '34-6192044-9',
        ph: '02-088192734-5',
        pi: '1212-1049-7731',
        tin: '495-611-208-000',
        email: 'angela.villanueva@flowph.com',
        phone: '0917-904-5521',
        pin: '5678',
      },
      {
        code: 'EMP-006',
        name: 'Mark Lester Bautista',
        dept: 'Bar',
        pos: 'Barback',
        status: 'Probationary',
        hire: '2026-09-01',
        basis: 'daily',
        rate: 645,
        allowance: 500,
        start: '17:00',
        end: '02:00',
        sss: '34-8821043-3',
        ph: '02-066129843-2',
        pi: '1212-5582-9014',
        tin: '519-042-881-000',
        email: 'mark.bautista@flowph.com',
        phone: '0995-218-7739',
        pin: '6789',
      },
    ];

    const insertEmp = db.prepare(`
      INSERT INTO employees (
        employee_code, full_name, department, position, employment_status,
        hire_date, pay_basis, base_rate, allowance_per_cutoff,
        shift_start, shift_end, sss_no, philhealth_no, pagibig_no, tin_no,
        email, phone, vl_credits, sl_credits, sil_credits, kiosk_pin
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 7, 7, 5, ?)
    `);

    for (const e of sampleEmployees) {
      insertEmp.run(
        e.code,
        e.name,
        e.dept,
        e.pos,
        e.status,
        e.hire,
        e.basis,
        e.rate,
        e.allowance,
        e.start,
        e.end,
        e.sss,
        e.ph,
        e.pi,
        e.tin,
        e.email,
        e.phone,
        hashPin(e.pin)
      );
    }

    // Seed 7 recent completed workdays of realistic DTR logs (including Nov 30 Bonifacio Day!)
    const settings = db.prepare('SELECT * FROM settings WHERE id = 1').get() as unknown as CompanySettings;
    const employees = db.prepare('SELECT * FROM employees').all() as unknown as Employee[];
    const insertLog = db.prepare(`
      INSERT OR IGNORE INTO attendance_logs (
        employee_id, work_date, time_in, break_out, break_in, time_out,
        break_minutes, regular_hours, overtime_hours, night_diff_hours,
        late_minutes, undertime_minutes, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const today = new Date();
    for (let daysAgo = 7; daysAgo >= 1; daysAgo--) {
      const d = new Date(today.getTime() - daysAgo * 86400000);
      const workDate = toPhtDate(d);

      for (const emp of employees) {
        const [sh, sm] = emp.shift_start.split(':').map(Number);
        const [eh, em] = emp.shift_end.split(':').map(Number);
        const [y, m, day] = workDate.split('-').map(Number);

        // Slight natural variance: some days 15 mins late or 1 hr OT
        const lateOffset = (emp.id + daysAgo) % 5 === 0 ? 18 : 0;
        const otOffset = (emp.id + daysAgo) % 4 === 0 ? 60 : 0;

        const inMs = Date.UTC(y, m - 1, day, sh - 8, sm + lateOffset);
        let outMs = Date.UTC(y, m - 1, day, eh - 8, em + otOffset);
        if (outMs <= inMs) outMs += 24 * 3600 * 1000;

        const breakOutMs = inMs + 4 * 3600 * 1000;
        const breakInMs = breakOutMs + 60 * 60000;

        const timeInIso = new Date(inMs).toISOString();
        const breakOutIso = new Date(breakOutMs).toISOString();
        const breakInIso = new Date(breakInMs).toISOString();
        const timeOutIso = new Date(outMs).toISOString();

        const metrics = computeAttendanceMetrics(
          workDate,
          timeInIso,
          breakOutIso,
          breakInIso,
          timeOutIso,
          emp,
          settings
        );

        insertLog.run(
          emp.id,
          workDate,
          timeInIso,
          breakOutIso,
          breakInIso,
          timeOutIso,
          metrics.break_minutes,
          metrics.regular_hours,
          metrics.overtime_hours,
          metrics.night_diff_hours,
          metrics.late_minutes,
          metrics.undertime_minutes,
          metrics.status,
          ''
        );
      }
    }

    // Seed 2 pending requests so the Leave & OT tab is immediately populated
    const tomorrow = toPhtDate(new Date(today.getTime() + 86400000));
    const yesterday = toPhtDate(new Date(today.getTime() - 86400000));
    db.prepare(
      'INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, days, reason, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(employees[2].id, 'VL', tomorrow, tomorrow, 1, 'Family errand in Quezon City', 'pending');

    db.prepare(
      'INSERT INTO overtime_requests (employee_id, work_date, hours, reason, status) VALUES (?, ?, ?, ?, ?)'
    ).run(employees[1].id, yesterday, 2, 'VIP private event closing & inventory', 'pending');
  }

  // Ensure every employee has a valid branch_id (handles fresh installs where seedDefaults runs after migrations)
  const firstBranch = db.prepare('SELECT id FROM branches ORDER BY id ASC LIMIT 1').get() as
    | { id: number }
    | undefined;
  if (firstBranch) {
    db.prepare('UPDATE employees SET branch_id = ? WHERE branch_id IS NULL').run(firstBranch.id);
    db.prepare('UPDATE payroll_runs SET branch_id = ? WHERE branch_id IS NULL').run(firstBranch.id);
  }
}
