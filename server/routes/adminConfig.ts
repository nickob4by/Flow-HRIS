import { Hono } from 'hono';
import { toPhtDate } from '../phPayroll.ts';
import {
  autoAuditMiddleware,
  getSettings,
  requireAdmin,
  requirePermission,
  type AppBindings,
  type AppVariables,
} from '../edgeContext.ts';
import type { Branch, CompanySettings, Holiday, ShiftPreset, ShiftSchedule } from '../types.ts';

export const adminConfigRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

adminConfigRoutes.use('*', requireAdmin, autoAuditMiddleware);

const writeOnly = (mw: ReturnType<typeof requirePermission>) => {
  return (c: Parameters<typeof mw>[0], next: Parameters<typeof mw>[1]) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD') return next();
    return mw(c, next);
  };
};

adminConfigRoutes.use('/holidays*', writeOnly(requirePermission('holidays')));
adminConfigRoutes.use('/settings*', writeOnly(requirePermission('settings')));
adminConfigRoutes.use('/branches*', writeOnly(requirePermission('settings')));
adminConfigRoutes.use('/departments*', writeOnly(requirePermission('settings')));
adminConfigRoutes.use('/shift-presets*', writeOnly(requirePermission('schedules')));
adminConfigRoutes.use('/schedules*', requirePermission('schedules'));

// --- PH HOLIDAYS ---

adminConfigRoutes.get('/holidays', async (c) => {
  const holidays = await c.get('db').all('SELECT * FROM holidays ORDER BY holiday_date ASC');
  return c.json({ holidays });
});

adminConfigRoutes.post('/holidays', async (c) => {
  const { holiday_date, name, holiday_type } = (await c.req.json().catch(() => ({}))) as Partial<Holiday>;
  if (!holiday_date || !name) {
    return c.json({ error: 'Date and holiday name are required.' }, 400);
  }
  const db = c.get('db');
  try {
    const info = await db.run(
      'INSERT INTO holidays (holiday_date, name, holiday_type) VALUES (?, ?, ?)',
      [holiday_date, name.trim(), holiday_type ?? 'regular']
    );
    const created = await db.get('SELECT * FROM holidays WHERE id = ?', [info.lastInsertRowid]);
    return c.json({ holiday: created }, 201);
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
});

adminConfigRoutes.put('/holidays/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const { holiday_date, name, holiday_type } = (await c.req.json().catch(() => ({}))) as Partial<Holiday>;
  if (!holiday_date || !name) {
    return c.json({ error: 'Date and holiday name are required.' }, 400);
  }
  const db = c.get('db');
  try {
    await db.run('UPDATE holidays SET holiday_date = ?, name = ?, holiday_type = ? WHERE id = ?', [
      holiday_date,
      name.trim(),
      holiday_type ?? 'regular',
      id,
    ]);
    const updated = await db.get('SELECT * FROM holidays WHERE id = ?', [id]);
    return c.json({ holiday: updated });
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
});

adminConfigRoutes.delete('/holidays/:id', async (c) => {
  await c.get('db').run('DELETE FROM holidays WHERE id = ?', [Number(c.req.param('id'))]);
  return c.json({ ok: true });
});

// --- SETTINGS ---

adminConfigRoutes.get('/settings', async (c) => {
  return c.json({ settings: await getSettings(c.get('db')) });
});

adminConfigRoutes.put('/settings', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as Partial<CompanySettings>;
  const db = c.get('db');
  const cur = await getSettings(db);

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
    return c.json(
      { error: 'Invalid payroll settings: hours/days must be positive and multipliers must be valid.' },
      400
    );
  }

  const weekStartDay = Math.min(6, Math.max(0, Math.round(Number(b.week_start_day ?? cur.week_start_day ?? 1))));
  const semiStart = Math.min(28, Math.max(1, Math.round(Number(b.semi_cutoff_1_start ?? cur.semi_cutoff_1_start ?? 1))));
  const semiEnd = Math.min(28, Math.max(1, Math.round(Number(b.semi_cutoff_1_end ?? cur.semi_cutoff_1_end ?? 15))));
  const monthlyStart = Math.min(28, Math.max(1, Math.round(Number(b.monthly_cutoff_start_day ?? cur.monthly_cutoff_start_day ?? 1))));

  await db.run(
    `UPDATE settings SET
      company_name = ?, company_address = ?, company_tin = ?, pay_frequency = ?,
      week_start_day = ?, semi_cutoff_1_start = ?, semi_cutoff_1_end = ?, monthly_cutoff_start_day = ?,
      standard_hours_per_day = ?, working_days_per_month = ?, late_grace_minutes = ?,
      allowed_break_minutes = ?, overtime_multiplier = ?, night_diff_rate = ?,
      regular_holiday_multiplier = ?, special_holiday_multiplier = ?,
      deduct_sss = ?, deduct_philhealth = ?, deduct_pagibig = ?, deduct_withholding_tax = ?,
      auto_deduct_break = ?, require_approved_ot = ?,
      require_photo_time_in = ?, require_photo_break_out = ?,
      require_photo_break_in = ?, require_photo_time_out = ?
     WHERE id = 1`,
    [
      b.company_name ?? cur.company_name,
      b.company_address ?? cur.company_address,
      b.company_tin ?? cur.company_tin,
      b.pay_frequency ?? cur.pay_frequency,
      weekStartDay,
      semiStart,
      semiEnd,
      monthlyStart,
      stdHours,
      workDays,
      graceMins,
      breakMins,
      otMult,
      ndRate,
      regHol,
      specHol,
      b.deduct_sss !== undefined ? (b.deduct_sss ? 1 : 0) : cur.deduct_sss,
      b.deduct_philhealth !== undefined ? (b.deduct_philhealth ? 1 : 0) : cur.deduct_philhealth,
      b.deduct_pagibig !== undefined ? (b.deduct_pagibig ? 1 : 0) : cur.deduct_pagibig,
      b.deduct_withholding_tax !== undefined
        ? b.deduct_withholding_tax
          ? 1
          : 0
        : cur.deduct_withholding_tax,
      b.auto_deduct_break !== undefined ? (b.auto_deduct_break ? 1 : 0) : cur.auto_deduct_break,
      b.require_approved_ot !== undefined ? (b.require_approved_ot ? 1 : 0) : cur.require_approved_ot,
      b.require_photo_time_in !== undefined
        ? b.require_photo_time_in
          ? 1
          : 0
        : cur.require_photo_time_in ?? 1,
      b.require_photo_break_out !== undefined
        ? b.require_photo_break_out
          ? 1
          : 0
        : cur.require_photo_break_out ?? 1,
      b.require_photo_break_in !== undefined
        ? b.require_photo_break_in
          ? 1
          : 0
        : cur.require_photo_break_in ?? 1,
      b.require_photo_time_out !== undefined
        ? b.require_photo_time_out
          ? 1
          : 0
        : cur.require_photo_time_out ?? 1,
    ]
  );

  return c.json({ settings: await getSettings(db) });
});

// --- BRANCHES ---

adminConfigRoutes.get('/branches', async (c) => {
  const branches = await c.get('db').all(
    `SELECT b.id, b.name, b.business_name, b.address, b.tin, b.created_at,
      (SELECT COUNT(*) FROM employees e WHERE e.branch_id = b.id AND e.is_active = 1) AS employee_count,
      (SELECT COUNT(*) FROM payroll_runs pr WHERE pr.branch_id = b.id AND pr.status = 'draft') AS draft_runs,
      (SELECT COUNT(*) FROM payroll_items pi
         JOIN payroll_runs pr ON pr.id = pi.payroll_run_id
        WHERE pr.branch_id = b.id AND pr.status = 'draft' AND pi.is_adjusted = 0) AS pending_adjustments
     FROM branches b
     ORDER BY b.id ASC`
  );
  return c.json({ branches });
});

adminConfigRoutes.post('/branches', async (c) => {
  const { name, business_name, address, tin } = (await c.req.json().catch(() => ({}))) as Partial<Branch>;
  const cleanName = name?.trim();
  if (!cleanName) return c.json({ error: 'Branch name is required.' }, 400);
  const db = c.get('db');
  try {
    const info = await db.run(
      'INSERT INTO branches (name, business_name, address, tin) VALUES (?, ?, ?, ?)',
      [cleanName, (business_name ?? '').trim(), (address ?? '').trim(), (tin ?? '').trim()]
    );
    const created = await db.get(
      `SELECT id, name, business_name, address, tin, created_at,
              0 AS employee_count, 0 AS draft_runs, 0 AS pending_adjustments
       FROM branches WHERE id = ?`,
      [info.lastInsertRowid]
    );
    return c.json({ branch: created }, 201);
  } catch {
    return c.json({ error: `Branch "${cleanName}" already exists.` }, 400);
  }
});

adminConfigRoutes.put('/branches/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const { name, business_name, address, tin } = (await c.req.json().catch(() => ({}))) as Partial<Branch>;
  const cleanName = name?.trim();
  if (!cleanName) return c.json({ error: 'Branch name is required.' }, 400);
  const db = c.get('db');
  const existing = await db.get('SELECT id FROM branches WHERE id = ?', [id]);
  if (!existing) return c.json({ error: 'Branch not found.' }, 404);
  try {
    await db.run(
      'UPDATE branches SET name = ?, business_name = ?, address = ?, tin = ? WHERE id = ?',
      [cleanName, (business_name ?? '').trim(), (address ?? '').trim(), (tin ?? '').trim(), id]
    );
    const updated = await db.get(
      `SELECT b.id, b.name, b.business_name, b.address, b.tin, b.created_at,
        (SELECT COUNT(*) FROM employees e WHERE e.branch_id = b.id AND e.is_active = 1) AS employee_count,
        (SELECT COUNT(*) FROM payroll_runs pr WHERE pr.branch_id = b.id AND pr.status = 'draft') AS draft_runs,
        (SELECT COUNT(*) FROM payroll_items pi
           JOIN payroll_runs pr ON pr.id = pi.payroll_run_id
          WHERE pr.branch_id = b.id AND pr.status = 'draft' AND pi.is_adjusted = 0) AS pending_adjustments
       FROM branches b WHERE b.id = ?`,
      [id]
    );
    return c.json({ branch: updated });
  } catch {
    return c.json({ error: `Branch "${cleanName}" already exists.` }, 400);
  }
});

adminConfigRoutes.delete('/branches/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const db = c.get('db');
  const total = await db.get<{ c: number }>('SELECT COUNT(*) AS c FROM branches');
  if ((total?.c ?? 0) <= 1) {
    return c.json({ error: 'Cannot delete the last remaining branch.' }, 409);
  }
  const empCount = (
    await db.get<{ c: number }>('SELECT COUNT(*) AS c FROM employees WHERE branch_id = ?', [id])
  )?.c ?? 0;
  if (empCount > 0) {
    return c.json(
      {
        error: `Cannot delete this branch — ${empCount} employee${empCount === 1 ? ' is' : 's are'} still assigned to it. Reassign them first.`,
      },
      409
    );
  }
  const runCount = (
    await db.get<{ c: number }>('SELECT COUNT(*) AS c FROM payroll_runs WHERE branch_id = ?', [id])
  )?.c ?? 0;
  if (runCount > 0) {
    return c.json(
      { error: `Cannot delete this branch — ${runCount} payroll run${runCount === 1 ? '' : 's'} belong to it.` },
      409
    );
  }
  await db.run('DELETE FROM branches WHERE id = ?', [id]);
  return c.json({ ok: true });
});

// --- DEPARTMENTS ---

adminConfigRoutes.get('/departments', async (c) => {
  const departments = await c.get('db').all(
    `SELECT d.id, d.name, d.created_at,
      (SELECT COUNT(*) FROM employees e WHERE e.department = d.name AND e.is_active = 1) as employee_count
     FROM departments d
     ORDER BY d.name ASC`
  );
  return c.json({ departments });
});

adminConfigRoutes.post('/departments', async (c) => {
  const { name } = (await c.req.json().catch(() => ({}))) as { name?: string };
  const clean = name?.trim();
  if (!clean) return c.json({ error: 'Department name is required.' }, 400);
  const db = c.get('db');
  try {
    const info = await db.run('INSERT INTO departments (name) VALUES (?)', [clean]);
    const created = await db.get(
      'SELECT id, name, created_at, 0 as employee_count FROM departments WHERE id = ?',
      [info.lastInsertRowid]
    );
    return c.json({ department: created }, 201);
  } catch {
    return c.json({ error: `Department "${clean}" already exists.` }, 400);
  }
});

adminConfigRoutes.put('/departments/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const { name } = (await c.req.json().catch(() => ({}))) as { name?: string };
  const clean = name?.trim();
  if (!clean) return c.json({ error: 'Department name is required.' }, 400);
  const db = c.get('db');
  const existing = await db.get<{ id: number; name: string }>(
    'SELECT id, name FROM departments WHERE id = ?',
    [id]
  );
  if (!existing) return c.json({ error: 'Department not found.' }, 404);
  try {
    await db.run('UPDATE departments SET name = ? WHERE id = ?', [clean, id]);
    if (existing.name !== clean) {
      await db.run('UPDATE employees SET department = ? WHERE department = ?', [clean, existing.name]);
    }
    const updated = await db.get(
      `SELECT d.id, d.name, d.created_at,
        (SELECT COUNT(*) FROM employees e WHERE e.department = d.name AND e.is_active = 1) as employee_count
       FROM departments d WHERE d.id = ?`,
      [id]
    );
    return c.json({ department: updated });
  } catch {
    return c.json({ error: `Department "${clean}" already exists.` }, 400);
  }
});

adminConfigRoutes.delete('/departments/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const db = c.get('db');
  const existing = await db.get<{ id: number; name: string }>(
    'SELECT id, name FROM departments WHERE id = ?',
    [id]
  );
  if (!existing) return c.json({ error: 'Department not found.' }, 404);
  const assigned = (
    await db.get<{ c: number }>('SELECT COUNT(*) as c FROM employees WHERE department = ?', [
      existing.name,
    ])
  )?.c ?? 0;
  if (assigned > 0) {
    return c.json(
      {
        error: `Cannot delete "${existing.name}" while ${assigned} ${
          assigned === 1 ? 'employee is' : 'employees are'
        } still assigned. Reassign them in Employees first.`,
      },
      400
    );
  }
  await db.run('DELETE FROM departments WHERE id = ?', [id]);
  return c.json({ ok: true });
});

// --- SHIFT PRESETS & SCHEDULES ---

adminConfigRoutes.get('/shift-presets', async (c) => {
  const presets = await c
    .get('db')
    .all('SELECT * FROM shift_presets ORDER BY is_rest_day ASC, id ASC');
  return c.json({ presets });
});

adminConfigRoutes.post('/shift-presets', async (c) => {
  const { name, shift_start, shift_end, is_rest_day, color } = (await c.req
    .json()
    .catch(() => ({}))) as Partial<ShiftPreset>;
  if (!name?.trim()) return c.json({ error: 'Preset name is required.' }, 400);
  const db = c.get('db');
  try {
    const info = await db.run(
      'INSERT INTO shift_presets (name, shift_start, shift_end, is_rest_day, color) VALUES (?, ?, ?, ?, ?)',
      [
        name.trim(),
        is_rest_day ? '' : shift_start ?? '09:00',
        is_rest_day ? '' : shift_end ?? '18:00',
        is_rest_day ? 1 : 0,
        color ?? 'info',
      ]
    );
    const created = await db.get('SELECT * FROM shift_presets WHERE id = ?', [info.lastInsertRowid]);
    return c.json({ preset: created }, 201);
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
});

adminConfigRoutes.put('/shift-presets/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const { name, shift_start, shift_end, is_rest_day, color } = (await c.req
    .json()
    .catch(() => ({}))) as Partial<ShiftPreset>;
  if (!name?.trim()) return c.json({ error: 'Preset name is required.' }, 400);
  const db = c.get('db');
  const existing = await db.get<ShiftPreset>('SELECT * FROM shift_presets WHERE id = ?', [id]);
  if (!existing) return c.json({ error: 'Shift template not found.' }, 404);

  const nextName = name.trim();
  const nextRest = is_rest_day ? 1 : 0;
  const nextStart = nextRest ? '' : shift_start ?? '09:00';
  const nextEnd = nextRest ? '' : shift_end ?? '18:00';
  const nextColor = nextRest ? 'muted' : color ?? 'info';
  const today = toPhtDate();

  try {
    const [, syncRs] = await db.batch([
      {
        sql: 'UPDATE shift_presets SET name = ?, shift_start = ?, shift_end = ?, is_rest_day = ?, color = ? WHERE id = ?',
        args: [nextName, nextStart, nextEnd, nextRest, nextColor, id],
      },
      {
        sql: `UPDATE shift_schedules
              SET label = ?, shift_start = ?, shift_end = ?, is_rest_day = ?, color = ?
              WHERE label = ? AND work_date >= ?`,
        args: [nextName, nextStart, nextEnd, nextRest, nextColor, existing.name, today],
      },
    ]);
    const updated = await db.get('SELECT * FROM shift_presets WHERE id = ?', [id]);
    return c.json({ preset: updated, synced_upcoming: syncRs.rowsAffected ?? 0 });
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
});

adminConfigRoutes.delete('/shift-presets/:id', async (c) => {
  await c.get('db').run('DELETE FROM shift_presets WHERE id = ?', [Number(c.req.param('id'))]);
  return c.json({ ok: true });
});

adminConfigRoutes.get('/schedules', async (c) => {
  const start = c.req.query('start');
  const end = c.req.query('end');
  if (!start || !end) {
    return c.json({ error: 'start and end dates (YYYY-MM-DD) are required.' }, 400);
  }
  const db = c.get('db');
  const [settings, branches, employees, presets, schedules] = await Promise.all([
    getSettings(db),
    db.all('SELECT id, name, business_name, address, tin, created_at FROM branches ORDER BY id ASC'),
    db.all(
      `SELECT e.id, e.employee_code, e.full_name, e.branch_id, COALESCE(b.name, '') as branch_name,
              e.department, e.position, e.shift_start, e.shift_end
       FROM employees e
       LEFT JOIN branches b ON b.id = e.branch_id
       WHERE e.is_active = 1
       ORDER BY COALESCE(b.name, 'zzzz') ASC, e.department ASC, e.full_name ASC`
    ),
    db.all('SELECT * FROM shift_presets ORDER BY is_rest_day ASC, id ASC'),
    db.all('SELECT * FROM shift_schedules WHERE work_date >= ? AND work_date <= ?', [start, end]),
  ]);

  return c.json({
    company_name: settings.company_name,
    branches,
    employees,
    presets,
    schedules,
  });
});

adminConfigRoutes.put('/schedules', async (c) => {
  const { employee_id, work_date, label, shift_start, shift_end, is_rest_day, color, notes, clear } =
    (await c.req.json().catch(() => ({}))) as Partial<ShiftSchedule> & { clear?: boolean };
  if (!employee_id || !work_date) {
    return c.json({ error: 'employee_id and work_date are required.' }, 400);
  }
  const db = c.get('db');
  if (clear) {
    await db.run('DELETE FROM shift_schedules WHERE employee_id = ? AND work_date = ?', [
      Number(employee_id),
      work_date,
    ]);
    return c.json({ ok: true, schedule: null });
  }
  await db.run(
    `INSERT INTO shift_schedules (employee_id, work_date, label, shift_start, shift_end, is_rest_day, color, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(employee_id, work_date) DO UPDATE SET
       label = excluded.label, shift_start = excluded.shift_start, shift_end = excluded.shift_end,
       is_rest_day = excluded.is_rest_day, color = excluded.color, notes = excluded.notes`,
    [
      Number(employee_id),
      work_date,
      label ?? (is_rest_day ? 'Rest Day / OFF' : 'Custom'),
      is_rest_day ? '' : shift_start ?? '09:00',
      is_rest_day ? '' : shift_end ?? '18:00',
      is_rest_day ? 1 : 0,
      color ?? (is_rest_day ? 'muted' : 'info'),
      notes ?? '',
    ]
  );
  const saved = await db.get(
    'SELECT * FROM shift_schedules WHERE employee_id = ? AND work_date = ?',
    [Number(employee_id), work_date]
  );
  return c.json({ ok: true, schedule: saved });
});

adminConfigRoutes.post('/schedules/copy-week', async (c) => {
  const { source_start, target_start, branch_id } = (await c.req.json().catch(() => ({}))) as {
    source_start?: string;
    target_start?: string;
    branch_id?: number | null;
  };
  if (!source_start || !target_start) {
    return c.json({ error: 'source_start and target_start are required.' }, 400);
  }
  const db = c.get('db');
  const addDays = (isoDate: string, delta: number) => {
    const [y, m, d] = isoDate.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
  };
  const sourceEnd = addDays(source_start, 6);
  const filterBranchId = branch_id && Number(branch_id) > 0 ? Number(branch_id) : null;
  const sourceRows = filterBranchId
    ? await db.all<ShiftSchedule>(
        `SELECT s.* FROM shift_schedules s
         JOIN employees e ON e.id = s.employee_id
         WHERE s.work_date >= ? AND s.work_date <= ? AND e.branch_id = ?`,
        [source_start, sourceEnd, filterBranchId]
      )
    : await db.all<ShiftSchedule>(
        'SELECT * FROM shift_schedules WHERE work_date >= ? AND work_date <= ?',
        [source_start, sourceEnd]
      );

  if (sourceRows.length === 0) return c.json({ copied: 0 });
  const srcStartMs = Date.parse(`${source_start}T00:00:00Z`);
  await db.batch(
    sourceRows.map((row) => {
      const dayOffset = Math.round((Date.parse(`${row.work_date}T00:00:00Z`) - srcStartMs) / 86400000);
      const targetDate = addDays(target_start, dayOffset);
      return {
        sql: `INSERT INTO shift_schedules (employee_id, work_date, label, shift_start, shift_end, is_rest_day, color, notes)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(employee_id, work_date) DO UPDATE SET
                label = excluded.label, shift_start = excluded.shift_start, shift_end = excluded.shift_end,
                is_rest_day = excluded.is_rest_day, color = excluded.color, notes = excluded.notes`,
        args: [
          row.employee_id,
          targetDate,
          row.label,
          row.shift_start,
          row.shift_end,
          row.is_rest_day,
          row.color,
          row.notes,
        ],
      };
    })
  );
  return c.json({ copied: sourceRows.length });
});

adminConfigRoutes.post('/schedules/autofill', async (c) => {
  const { week_start } = (await c.req.json().catch(() => ({}))) as { week_start?: string };
  if (!week_start) return c.json({ error: 'week_start (Monday YYYY-MM-DD) is required.' }, 400);
  const db = c.get('db');
  const addDays = (isoDate: string, delta: number) => {
    const [y, m, d] = isoDate.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
  };
  const [employees, presets] = await Promise.all([
    db.all<{ id: number; shift_start: string; shift_end: string }>(
      'SELECT id, shift_start, shift_end FROM employees WHERE is_active = 1'
    ),
    db.all<ShiftPreset>('SELECT * FROM shift_presets'),
  ]);
  const stmts: Array<{ sql: string; args: (string | number)[] }> = [];
  for (const emp of employees) {
    const matched = presets.find(
      (p) => !p.is_rest_day && p.shift_start === emp.shift_start && p.shift_end === emp.shift_end
    );
    for (let i = 0; i < 7; i++) {
      const workDate = addDays(week_start, i);
      const isSunday = i === 6;
      stmts.push({
        sql: `INSERT OR IGNORE INTO shift_schedules (employee_id, work_date, label, shift_start, shift_end, is_rest_day, color, notes)
              VALUES (?, ?, ?, ?, ?, ?, ?, '')`,
        args: isSunday
          ? [emp.id, workDate, 'Rest Day / OFF', '', '', 1, 'muted']
          : [
              emp.id,
              workDate,
              matched?.name ?? 'Regular Shift',
              emp.shift_start,
              emp.shift_end,
              0,
              matched?.color ?? 'info',
            ],
      });
    }
  }
  if (stmts.length === 0) return c.json({ filled: 0 });
  const results = await db.batch(stmts);
  const filled = results.reduce((sum, r) => sum + (r.rowsAffected ?? 0), 0);
  return c.json({ filled });
});

adminConfigRoutes.post('/schedules/clear-week', async (c) => {
  const { start, end, department, branch_id } = (await c.req.json().catch(() => ({}))) as {
    start?: string;
    end?: string;
    department?: string;
    branch_id?: number | null;
  };
  if (!start || !end) return c.json({ error: 'start and end dates are required.' }, 400);
  const db = c.get('db');
  const empConditions: string[] = [];
  const params: Array<string | number> = [start, end];
  if (department) {
    empConditions.push('department = ?');
    params.push(department);
  }
  if (branch_id && Number(branch_id) > 0) {
    empConditions.push('branch_id = ?');
    params.push(Number(branch_id));
  }
  const info =
    empConditions.length > 0
      ? await db.run(
          `DELETE FROM shift_schedules
           WHERE work_date >= ? AND work_date <= ?
             AND employee_id IN (SELECT id FROM employees WHERE ${empConditions.join(' AND ')})`,
          params
        )
      : await db.run('DELETE FROM shift_schedules WHERE work_date >= ? AND work_date <= ?', [
          start,
          end,
        ]);
  return c.json({ cleared: info.rowsAffected });
});
