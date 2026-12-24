import { Hono } from 'hono';
import {
  applyPayrollItemAdjustments,
  computeEmployeePayroll,
  normalizeOtherDeductions,
  round2,
  shiftIsoDate,
} from '../phPayroll.ts';
import {
  autoAuditMiddleware,
  getSettings,
  requireAdmin,
  requirePermission,
  type AppBindings,
  type AppVariables,
} from '../edgeContext.ts';
import type {
  AttendanceLog,
  Employee,
  Holiday,
  LeaveRequest,
  OtherDeduction,
  OvertimeRequest,
  PayrollItem,
  PayrollRun,
  ShiftSchedule,
} from '../types.ts';

export const adminPayrollRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

adminPayrollRoutes.use('*', requireAdmin, requirePermission('payroll'), autoAuditMiddleware);

function hydratePayrollItem<T extends Record<string, unknown>>(row: T | undefined) {
  if (!row) return row;
  return {
    ...row,
    other_deductions: normalizeOtherDeductions(row.other_deductions),
  };
}

adminPayrollRoutes.get('/', async (c) => {
  const db = c.get('db');
  const branchIdParam = c.req.query('branch_id') ? Number(c.req.query('branch_id')) : null;
  const filterBranchId =
    branchIdParam && Number.isFinite(branchIdParam) && branchIdParam > 0 ? branchIdParam : null;

  const baseQuery = `
    SELECT pr.*,
      b.name AS branch_name,
      b.business_name AS business_name,
      (SELECT COUNT(*) FROM payroll_items pi WHERE pi.payroll_run_id = pr.id) AS item_count,
      (SELECT COUNT(*) FROM payroll_items pi WHERE pi.payroll_run_id = pr.id AND pi.is_adjusted = 0) AS pending_count
    FROM payroll_runs pr
    LEFT JOIN branches b ON b.id = pr.branch_id
  `;

  const runs = filterBranchId
    ? await db.all(`${baseQuery} WHERE pr.branch_id = ? ORDER BY pr.id DESC`, [filterBranchId])
    : await db.all(`${baseQuery} ORDER BY pr.id DESC`);

  return c.json({ runs });
});

adminPayrollRoutes.get('/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const db = c.get('db');
  const run = await db.get<PayrollRun & { branch_id?: number | null }>(
    `SELECT pr.*, b.name AS branch_name, b.business_name AS business_name
     FROM payroll_runs pr
     LEFT JOIN branches b ON b.id = pr.branch_id
     WHERE pr.id = ?`,
    [id]
  );
  if (!run) return c.json({ error: 'Payroll run not found.' }, 404);

  const [branch, rawItems, settings] = await Promise.all([
    run.branch_id ? db.get('SELECT * FROM branches WHERE id = ?', [run.branch_id]) : Promise.resolve(null),
    db.all<Record<string, unknown>>(
      `SELECT p.*, COALESCE(e.rest_days_per_week, 1) AS rest_days_per_week
       FROM payroll_items p
       LEFT JOIN employees e ON e.id = p.employee_id
       WHERE p.payroll_run_id = ?
       ORDER BY p.employee_code ASC`,
      [id]
    ),
    getSettings(db),
  ]);

  return c.json({
    run,
    branch: branch ?? null,
    items: rawItems.map((r) => hydratePayrollItem(r)),
    settings,
  });
});

adminPayrollRoutes.post('/run', async (c) => {
  const { period_start, period_end, pay_date, branch_id } = (await c.req
    .json()
    .catch(() => ({}))) as {
    period_start?: string;
    period_end?: string;
    pay_date?: string;
    branch_id?: number;
  };
  if (!period_start || !period_end || !pay_date) {
    return c.json({ error: 'Period start, period end, and pay date are required.' }, 400);
  }
  if (period_end < period_start) {
    return c.json({ error: 'Cutoff end date cannot be earlier than cutoff start date.' }, 400);
  }

  const db = c.get('db');
  const defaultBranch = await db.get<{ id: number }>(
    'SELECT id FROM branches ORDER BY id ASC LIMIT 1'
  );
  const resolvedBranchId =
    branch_id && Number.isFinite(Number(branch_id)) ? Number(branch_id) : defaultBranch?.id ?? null;

  if (!resolvedBranchId) {
    return c.json({ error: 'Please create a branch first before generating payroll.' }, 400);
  }
  const branch = await db.get('SELECT * FROM branches WHERE id = ?', [resolvedBranchId]);
  if (!branch) return c.json({ error: 'Selected branch not found.' }, 404);

  const lookbackStart = shiftIsoDate(period_start, -7);

  const [settings, employees, holidays, allLogs, allSchedules, allApprovedOt, allApprovedLeaves] =
    await Promise.all([
      getSettings(db),
      db.all<Employee>(
        'SELECT * FROM employees WHERE is_active = 1 AND branch_id = ? ORDER BY employee_code ASC',
        [resolvedBranchId]
      ),
      db.all<Holiday>('SELECT * FROM holidays WHERE holiday_date >= ? AND holiday_date <= ?', [
        lookbackStart,
        period_end,
      ]),
      db.all<AttendanceLog>(
        'SELECT * FROM attendance_logs WHERE work_date >= ? AND work_date <= ?',
        [lookbackStart, period_end]
      ),
      db.all<ShiftSchedule>(
        'SELECT * FROM shift_schedules WHERE work_date >= ? AND work_date <= ?',
        [lookbackStart, period_end]
      ),
      db.all<OvertimeRequest>(
        `SELECT * FROM overtime_requests
         WHERE status = 'approved' AND work_date >= ? AND work_date <= ?`,
        [period_start, period_end]
      ),
      db.all<LeaveRequest>(
        `SELECT * FROM leave_requests
         WHERE status = 'approved' AND start_date <= ? AND end_date >= ?`,
        [period_end, lookbackStart]
      ),
    ]);

  if (employees.length === 0) {
    return c.json({ error: 'No active employees are assigned to this branch yet.' }, 400);
  }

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

  const runInfo = await db.run(
    `INSERT INTO payroll_runs (branch_id, period_start, period_end, pay_date, pay_frequency, status, total_gross, total_deductions, total_net)
     VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
    [
      resolvedBranchId,
      period_start,
      period_end,
      pay_date,
      settings.pay_frequency,
      totalGross,
      totalDeductions,
      totalNet,
    ]
  );
  const runId = runInfo.lastInsertRowid;

  const insertSql = `
    INSERT INTO payroll_items (
      payroll_run_id, employee_id, employee_name, employee_code, department, position,
      pay_basis, base_rate, days_worked, absent_days, paid_leave_days, regular_hours, overtime_hours, night_diff_hours,
      late_minutes, undertime_minutes, basic_pay, overtime_pay, night_diff_pay, holiday_pay,
      allowance_pay, cash_incentive, late_undertime_deduction, gross_pay,
      apply_sss, apply_philhealth, apply_pagibig,
      sss_ee, sss_er, philhealth_ee, philhealth_er, pagibig_ee, pagibig_er,
      withholding_tax, constant_deductions,
      sss_loan, pagibig_loan, cash_borrow, cash_advance, other_deductions, non_constant_deductions,
      total_deductions, net_pay, thirteenth_month_accrual, adjustment_notes, is_adjusted
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  await db.batch(
    computedLines.map((line) => ({
      sql: insertSql,
      args: [
        runId,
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
        line.cash_incentive,
        line.late_undertime_deduction,
        line.gross_pay,
        line.apply_sss,
        line.apply_philhealth,
        line.apply_pagibig,
        line.sss_ee,
        line.sss_er,
        line.philhealth_ee,
        line.philhealth_er,
        line.pagibig_ee,
        line.pagibig_er,
        line.withholding_tax,
        line.constant_deductions,
        line.sss_loan,
        line.pagibig_loan,
        line.cash_borrow,
        line.cash_advance,
        JSON.stringify(line.other_deductions ?? []),
        line.non_constant_deductions,
        line.total_deductions,
        line.net_pay,
        line.thirteenth_month_accrual,
        line.adjustment_notes,
        line.is_adjusted,
      ],
    }))
  );

  const [run, rawItems] = await Promise.all([
    db.get('SELECT * FROM payroll_runs WHERE id = ?', [runId]),
    db.all<Record<string, unknown>>(
      `SELECT p.*, COALESCE(e.rest_days_per_week, 1) AS rest_days_per_week
       FROM payroll_items p
       LEFT JOIN employees e ON e.id = p.employee_id
       WHERE p.payroll_run_id = ?
       ORDER BY p.employee_code ASC`,
      [runId]
    ),
  ]);

  return c.json({ run, items: rawItems.map((r) => hydratePayrollItem(r)) }, 201);
});

adminPayrollRoutes.patch('/:id/items/:itemId', async (c) => {
  const runId = Number(c.req.param('id'));
  const itemId = Number(c.req.param('itemId'));
  const db = c.get('db');

  const run = await db.get<PayrollRun>('SELECT * FROM payroll_runs WHERE id = ?', [runId]);
  if (!run) return c.json({ error: 'Payroll run not found.' }, 404);
  if (run.status === 'finalized') {
    return c.json({ error: 'Cannot edit adjustments on a finalized payroll run.' }, 409);
  }

  const existingItem = await db.get<PayrollItem & { rest_days_per_week?: number }>(
    `SELECT p.*, COALESCE(e.rest_days_per_week, 1) AS rest_days_per_week
     FROM payroll_items p
     LEFT JOIN employees e ON e.id = p.employee_id
     WHERE p.id = ? AND p.payroll_run_id = ?`,
    [itemId, runId]
  );
  if (!existingItem) return c.json({ error: 'Payroll item not found in this run.' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as Partial<{
    cash_incentive: number;
    apply_sss: boolean | number;
    apply_philhealth: boolean | number;
    apply_pagibig: boolean | number;
    sss_loan: number;
    pagibig_loan: number;
    cash_borrow: number;
    cash_advance: number;
    other_deductions: Array<{ name?: string; amount?: number }>;
    adjustment_notes: string;
  }>;

  const numericFields = [
    ['Cash Incentive', body.cash_incentive ?? existingItem.cash_incentive],
    ['SSS Loan', body.sss_loan ?? existingItem.sss_loan],
    ['Pag-IBIG Loan', body.pagibig_loan ?? existingItem.pagibig_loan],
    ['Cash Borrow', body.cash_borrow ?? existingItem.cash_borrow],
    ['Cash Advance', body.cash_advance ?? existingItem.cash_advance],
  ] as const;

  for (const [label, rawVal] of numericFields) {
    const n = Number(rawVal);
    if (!Number.isFinite(n) || n < 0) {
      return c.json({ error: `${label} must be a non-negative number.` }, 400);
    }
  }

  let validatedOtherDeductions: OtherDeduction[] = normalizeOtherDeductions(
    existingItem.other_deductions
  );
  if (body.other_deductions !== undefined) {
    if (!Array.isArray(body.other_deductions)) {
      return c.json({ error: 'Other deductions must be a list.' }, 400);
    }
    validatedOtherDeductions = [];
    for (const entry of body.other_deductions) {
      const name = String(entry?.name ?? '').trim();
      const rawAmt =
        entry?.amount === undefined || entry?.amount === null ? 0 : Number(entry.amount);
      if (!name && (!Number.isFinite(rawAmt) || rawAmt === 0)) continue;
      if (!Number.isFinite(rawAmt) || rawAmt < 0) {
        return c.json({ error: 'Other deduction amounts must be non-negative numbers.' }, 400);
      }
      if (rawAmt > 0 && !name) {
        return c.json(
          { error: 'Please enter a name for every other deduction with an amount.' },
          400
        );
      }
      if (rawAmt > 0) {
        validatedOtherDeductions.push({ name: name.slice(0, 100), amount: round2(rawAmt) });
      }
    }
  }

  const settings = await getSettings(db);
  const recomputed = applyPayrollItemAdjustments(
    existingItem,
    {
      cash_incentive: Number(body.cash_incentive ?? existingItem.cash_incentive ?? 0),
      apply_sss:
        body.apply_sss !== undefined ? Boolean(body.apply_sss) : Boolean(existingItem.apply_sss),
      apply_philhealth:
        body.apply_philhealth !== undefined
          ? Boolean(body.apply_philhealth)
          : Boolean(existingItem.apply_philhealth),
      apply_pagibig:
        body.apply_pagibig !== undefined
          ? Boolean(body.apply_pagibig)
          : Boolean(existingItem.apply_pagibig),
      sss_loan: Number(body.sss_loan ?? existingItem.sss_loan ?? 0),
      pagibig_loan: Number(body.pagibig_loan ?? existingItem.pagibig_loan ?? 0),
      cash_borrow: Number(body.cash_borrow ?? existingItem.cash_borrow ?? 0),
      cash_advance: Number(body.cash_advance ?? existingItem.cash_advance ?? 0),
      other_deductions: validatedOtherDeductions,
      adjustment_notes:
        body.adjustment_notes !== undefined
          ? String(body.adjustment_notes)
          : existingItem.adjustment_notes ?? '',
    },
    existingItem.rest_days_per_week,
    settings,
    run.pay_frequency
  );

  await db.run(
    `UPDATE payroll_items SET
      cash_incentive = ?, gross_pay = ?, apply_sss = ?, apply_philhealth = ?, apply_pagibig = ?,
      sss_ee = ?, sss_er = ?, philhealth_ee = ?, philhealth_er = ?, pagibig_ee = ?, pagibig_er = ?,
      withholding_tax = ?, constant_deductions = ?, sss_loan = ?, pagibig_loan = ?,
      cash_borrow = ?, cash_advance = ?, other_deductions = ?, non_constant_deductions = ?,
      total_deductions = ?, net_pay = ?, adjustment_notes = ?, is_adjusted = 1
     WHERE id = ? AND payroll_run_id = ?`,
    [
      recomputed.cash_incentive,
      recomputed.gross_pay,
      recomputed.apply_sss,
      recomputed.apply_philhealth,
      recomputed.apply_pagibig,
      recomputed.sss_ee,
      recomputed.sss_er,
      recomputed.philhealth_ee,
      recomputed.philhealth_er,
      recomputed.pagibig_ee,
      recomputed.pagibig_er,
      recomputed.withholding_tax,
      recomputed.constant_deductions,
      recomputed.sss_loan,
      recomputed.pagibig_loan,
      recomputed.cash_borrow,
      recomputed.cash_advance,
      JSON.stringify(recomputed.other_deductions),
      recomputed.non_constant_deductions,
      recomputed.total_deductions,
      recomputed.net_pay,
      recomputed.adjustment_notes,
      itemId,
      runId,
    ]
  );

  const totals = await db.get<{
    total_gross: number;
    total_deductions: number;
    total_net: number;
  }>(
    `SELECT COALESCE(SUM(gross_pay), 0) AS total_gross,
            COALESCE(SUM(total_deductions), 0) AS total_deductions,
            COALESCE(SUM(net_pay), 0) AS total_net
     FROM payroll_items WHERE payroll_run_id = ?`,
    [runId]
  );

  await db.run(
    'UPDATE payroll_runs SET total_gross = ?, total_deductions = ?, total_net = ? WHERE id = ?',
    [
      round2(totals?.total_gross ?? 0),
      round2(totals?.total_deductions ?? 0),
      round2(totals?.total_net ?? 0),
      runId,
    ]
  );

  const [updatedRun, updatedItem] = await Promise.all([
    db.get('SELECT * FROM payroll_runs WHERE id = ?', [runId]),
    db.get<Record<string, unknown>>(
      `SELECT p.*, COALESCE(e.rest_days_per_week, 1) AS rest_days_per_week
       FROM payroll_items p
       LEFT JOIN employees e ON e.id = p.employee_id
       WHERE p.id = ? AND p.payroll_run_id = ?`,
      [itemId, runId]
    ),
  ]);

  return c.json({ run: updatedRun, item: hydratePayrollItem(updatedItem) });
});

adminPayrollRoutes.patch('/:id/items/:itemId/status', async (c) => {
  const runId = Number(c.req.param('id'));
  const itemId = Number(c.req.param('itemId'));
  const { is_adjusted } = (await c.req.json().catch(() => ({}))) as {
    is_adjusted?: boolean | number;
  };
  const db = c.get('db');
  const run = await db.get<{ id: number; status: string }>(
    'SELECT id, status FROM payroll_runs WHERE id = ?',
    [runId]
  );
  if (!run) return c.json({ error: 'Payroll run not found.' }, 404);
  if (run.status === 'finalized') {
    return c.json({ error: 'Cannot change status on a finalized payroll run.' }, 409);
  }
  const info = await db.run(
    'UPDATE payroll_items SET is_adjusted = ? WHERE id = ? AND payroll_run_id = ?',
    [is_adjusted ? 1 : 0, itemId, runId]
  );
  if (info.rowsAffected === 0) {
    return c.json({ error: 'Payroll item not found in this run.' }, 404);
  }
  const updatedItem = await db.get<Record<string, unknown>>(
    `SELECT p.*, COALESCE(e.rest_days_per_week, 1) AS rest_days_per_week
     FROM payroll_items p
     LEFT JOIN employees e ON e.id = p.employee_id
     WHERE p.id = ? AND p.payroll_run_id = ?`,
    [itemId, runId]
  );
  return c.json({ item: hydratePayrollItem(updatedItem) });
});

adminPayrollRoutes.post('/:id/mark-all-adjusted', async (c) => {
  const runId = Number(c.req.param('id'));
  const db = c.get('db');
  const run = await db.get<{ id: number; status: string }>(
    'SELECT id, status FROM payroll_runs WHERE id = ?',
    [runId]
  );
  if (!run) return c.json({ error: 'Payroll run not found.' }, 404);
  if (run.status === 'finalized') {
    return c.json({ error: 'Payroll run is already finalized.' }, 409);
  }
  await db.run('UPDATE payroll_items SET is_adjusted = 1 WHERE payroll_run_id = ?', [runId]);
  const [updatedRun, rawItems] = await Promise.all([
    db.get('SELECT * FROM payroll_runs WHERE id = ?', [runId]),
    db.all<Record<string, unknown>>(
      `SELECT p.*, COALESCE(e.rest_days_per_week, 1) AS rest_days_per_week
       FROM payroll_items p
       LEFT JOIN employees e ON e.id = p.employee_id
       WHERE p.payroll_run_id = ?
       ORDER BY p.employee_code ASC`,
      [runId]
    ),
  ]);
  return c.json({ run: updatedRun, items: rawItems.map((r) => hydratePayrollItem(r)) });
});

adminPayrollRoutes.patch('/:id/finalize', async (c) => {
  const id = Number(c.req.param('id'));
  const db = c.get('db');
  const existing = await db.get<{ id: number; status: string }>(
    'SELECT id, status FROM payroll_runs WHERE id = ?',
    [id]
  );
  if (!existing) return c.json({ error: 'Payroll run not found.' }, 404);
  const pendingRow = await db.get<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM payroll_items WHERE payroll_run_id = ? AND is_adjusted = 0',
    [id]
  );
  const cnt = pendingRow?.cnt ?? 0;
  if (cnt > 0) {
    return c.json(
      {
        error: `${cnt} employee${cnt === 1 ? ' is' : 's are'} still in Not Adjusted. Adjust or mark all employees ready before finalizing.`,
      },
      409
    );
  }
  await db.run("UPDATE payroll_runs SET status = 'finalized' WHERE id = ?", [id]);
  const run = await db.get('SELECT * FROM payroll_runs WHERE id = ?', [id]);
  return c.json({ run });
});

adminPayrollRoutes.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const db = c.get('db');
  const run = await db.get<{ id: number; status: string }>(
    'SELECT id, status FROM payroll_runs WHERE id = ?',
    [id]
  );
  if (!run) return c.json({ error: 'Payroll run not found.' }, 404);
  if (run.status === 'finalized') {
    return c.json({ error: 'Cannot delete a finalized payroll run.' }, 409);
  }
  await db.run('DELETE FROM payroll_runs WHERE id = ?', [id]);
  return c.json({ ok: true });
});
