import { Hono } from 'hono';
import { hashPin } from '../tursoDb.ts';
import {
  buildPunchPhotoKey,
  decodePhotoDataUrl,
  isValidPhotoKey,
} from '../edgePhotoStorage.ts';
import {
  computeAttendanceMetrics,
  normalizeOtherDeductions,
  round2,
  toPhtDate,
} from '../phPayroll.ts';
import {
  authenticateKioskEmployee,
  formatMins,
  getAllowedActions,
  getEffectiveShift,
  getPhotoPolicy,
  getSettings,
  resolveActiveWorkDateAndLog,
  validateProofImage,
  type AppBindings,
  type AppVariables,
} from '../edgeContext.ts';
import type { AttendanceLog, PunchAction } from '../types.ts';

export const kioskRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

kioskRoutes.get('/employees', async (c) => {
  const db = c.get('db');
  const nowMs = Date.now();
  const today = toPhtDate(new Date(nowMs));
  const yesterday = toPhtDate(new Date(nowMs - 86400000));
  const settings = await getSettings(db);
  const branches = await db.all(
    'SELECT id, name, business_name, address FROM branches ORDER BY id ASC'
  );
  const rows = await db.all(
    `
    SELECT
      e.id, e.employee_code, e.full_name, e.branch_id, COALESCE(b.name, '') as branch_name,
      e.department, e.position,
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
    LEFT JOIN branches b ON b.id = e.branch_id
    LEFT JOIN shift_schedules s ON s.employee_id = e.id AND s.work_date = ?
    LEFT JOIN attendance_logs a ON a.employee_id = e.id AND a.work_date = ?
    LEFT JOIN attendance_logs oy
      ON oy.employee_id = e.id AND oy.work_date = ? AND oy.time_in IS NOT NULL AND oy.time_out IS NULL
    WHERE e.is_active = 1
    ORDER BY e.full_name ASC
    `,
    [today, today, yesterday]
  );

  return c.json({
    company_name: settings.company_name,
    today,
    server_time: new Date(nowMs).toISOString(),
    photo_policy: getPhotoPolicy(settings),
    branches,
    employees: rows,
  });
});

kioskRoutes.post('/verify', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    employee_id?: number;
    pin?: string;
  };
  const auth = await authenticateKioskEmployee(
    c,
    body.employee_id,
    body.pin,
    'Invalid 4-digit PIN. Please try again.'
  );
  if ('response' in auth) return auth.response;
  const { emp } = auth;
  const db = c.get('db');

  const { workDate, log: activeLog } = await resolveActiveWorkDateAndLog(db, emp.id);
  const effectiveShift = await getEffectiveShift(db, emp, workDate);
  const settings = await getSettings(db);
  const homeBranch = emp.branch_id
    ? await db.get<{ name: string }>('SELECT name FROM branches WHERE id = ?', [emp.branch_id])
    : undefined;

  return c.json({
    employee: {
      id: emp.id,
      employee_code: emp.employee_code,
      full_name: emp.full_name,
      branch_id: emp.branch_id ?? null,
      branch_name: homeBranch?.name ?? '',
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
    server_time: new Date().toISOString(),
    photo_policy: getPhotoPolicy(settings),
    today_log: activeLog ?? null,
    allowed_actions: getAllowedActions(activeLog),
  });
});

kioskRoutes.post('/punch', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    employee_id?: number;
    pin?: string;
    action?: PunchAction;
    branch_id?: number | null;
    proof_image?: string;
  };
  const { employee_id, pin, action, branch_id, proof_image } = body;

  if (!action) {
    return c.json({ error: 'Missing employee, PIN, or punch action.' }, 400);
  }

  const auth = await authenticateKioskEmployee(c, employee_id, pin);
  if ('response' in auth) return auth.response;
  const { emp } = auth;
  const db = c.get('db');
  const photos = c.get('photos');

  const { workDate, log: existing } = await resolveActiveWorkDateAndLog(db, emp.id);
  const nowIso = new Date().toISOString();
  const settings = await getSettings(db);
  const photoPolicy = getPhotoPolicy(settings);

  const allowed = getAllowedActions(existing);
  if (!allowed.includes(action)) {
    return c.json(
      { error: `Action "${action.replace('_', ' ')}" is not valid for your current shift state.` },
      400
    );
  }

  // 60-second anti-double-tap cooldown
  if (existing) {
    const timestamps = [existing.time_in, existing.break_out, existing.break_in, existing.time_out]
      .filter((t): t is string => Boolean(t))
      .map((t) => Date.parse(t));
    const latestMs = timestamps.length > 0 ? Math.max(...timestamps) : 0;
    const elapsedSec = Math.floor((Date.now() - latestMs) / 1000);
    if (latestMs > 0 && elapsedSec < 60) {
      return c.json(
        {
          error: `Anti-misclick cooldown active. Please wait ${60 - elapsedSec}s before recording your next punch.`,
        },
        429
      );
    }
  }

  // Validate & persist live proof photo when required (or provided)
  let savedPhotoKey: string | null = null;
  const requiresPhoto = photoPolicy[action];
  const hasPhotoInput = typeof proof_image === 'string' && proof_image.trim().length > 0;

  if (requiresPhoto || hasPhotoInput) {
    const photoCheck = validateProofImage(proof_image);
    if (!photoCheck.ok) return c.json({ error: photoCheck.error }, 400);
    const decoded = decodePhotoDataUrl(photoCheck.value);
    if (!decoded) {
      return c.json(
        { error: 'Proof photo could not be decoded. Please retake the photo.' },
        400
      );
    }
    const key = buildPunchPhotoKey(workDate, emp.id, action, decoded.ext);
    try {
      await photos.put(key, decoded.bytes, decoded.contentType);
      savedPhotoKey = key;
    } catch {
      return c.json({ error: 'Failed to save proof photo. Please try again.' }, 500);
    }
  }

  let punchBranchId: number | null = existing?.punch_branch_id ?? emp.branch_id ?? null;
  if (branch_id !== undefined && branch_id !== null && Number(branch_id) > 0) {
    const branchRow = await db.get<{ id: number }>('SELECT id FROM branches WHERE id = ?', [
      Number(branch_id),
    ]);
    if (branchRow) punchBranchId = branchRow.id;
  }

  let timeIn = existing?.time_in ?? null;
  let breakOut = existing?.break_out ?? null;
  let breakIn = existing?.break_in ?? null;
  let timeOut = existing?.time_out ?? null;

  let timeInPhoto = existing?.time_in_photo ?? null;
  let breakOutPhoto = existing?.break_out_photo ?? null;
  let breakInPhoto = existing?.break_in_photo ?? null;
  let timeOutPhoto = existing?.time_out_photo ?? null;

  if (action === 'time_in') {
    timeIn = nowIso;
    if (savedPhotoKey) timeInPhoto = savedPhotoKey;
  }
  if (action === 'break_out') {
    breakOut = nowIso;
    if (savedPhotoKey) breakOutPhoto = savedPhotoKey;
  }
  if (action === 'break_in') {
    breakIn = nowIso;
    if (savedPhotoKey) breakInPhoto = savedPhotoKey;
  }
  if (action === 'time_out') {
    timeOut = nowIso;
    if (savedPhotoKey) timeOutPhoto = savedPhotoKey;
  }

  const effectiveShift = await getEffectiveShift(db, emp, workDate);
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
    await db.run(
      `
      INSERT INTO attendance_logs (
        employee_id, punch_branch_id, work_date, time_in, break_out, break_in, time_out,
        time_in_photo, break_out_photo, break_in_photo, time_out_photo,
        break_minutes, regular_hours, overtime_hours, night_diff_hours, overtime_night_diff_hours,
        late_minutes, undertime_minutes, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')
      `,
      [
        emp.id,
        punchBranchId,
        workDate,
        timeIn,
        breakOut,
        breakIn,
        timeOut,
        timeInPhoto,
        breakOutPhoto,
        breakInPhoto,
        timeOutPhoto,
        metrics.break_minutes,
        metrics.regular_hours,
        metrics.overtime_hours,
        metrics.night_diff_hours,
        metrics.overtime_night_diff_hours,
        metrics.late_minutes,
        metrics.undertime_minutes,
        metrics.status,
      ]
    );
  } else {
    await db.run(
      `
      UPDATE attendance_logs
      SET punch_branch_id = ?,
          time_in = ?, break_out = ?, break_in = ?, time_out = ?,
          time_in_photo = ?, break_out_photo = ?, break_in_photo = ?, time_out_photo = ?,
          break_minutes = ?, regular_hours = ?, overtime_hours = ?,
          night_diff_hours = ?, overtime_night_diff_hours = ?, late_minutes = ?, undertime_minutes = ?, status = ?
      WHERE id = ?
      `,
      [
        punchBranchId,
        timeIn,
        breakOut,
        breakIn,
        timeOut,
        timeInPhoto,
        breakOutPhoto,
        breakInPhoto,
        timeOutPhoto,
        metrics.break_minutes,
        metrics.regular_hours,
        metrics.overtime_hours,
        metrics.night_diff_hours,
        metrics.overtime_night_diff_hours,
        metrics.late_minutes,
        metrics.undertime_minutes,
        metrics.status,
        existing.id,
      ]
    );
  }

  const updated = (await db.get<AttendanceLog>(
    `SELECT a.*, pb.name AS punch_branch_name
     FROM attendance_logs a
     LEFT JOIN branches pb ON pb.id = a.punch_branch_id
     WHERE a.employee_id = ? AND a.work_date = ?`,
    [emp.id, workDate]
  ))!;

  const labels: Record<PunchAction, string> = {
    time_in: 'Timed In',
    break_out: 'Started Break',
    break_in: 'Returned from Break',
    time_out: 'Timed Out',
  };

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
      const approvedOt = await db.get<{ total: number }>(
        `SELECT COALESCE(SUM(hours), 0) as total
         FROM overtime_requests
         WHERE employee_id = ? AND work_date = ? AND status = 'approved'`,
        [emp.id, workDate]
      );
      if ((approvedOt?.total ?? 0) < updated.overtime_hours) {
        alerts.push(
          `${updated.overtime_hours}h overtime logged — submit an Overtime Request in My DTR so HR can approve it for payroll.`
        );
      }
    }
  }

  return c.json({
    message: `${emp.full_name} — ${labels[action]} successfully.`,
    log: updated,
    allowed_actions: getAllowedActions(updated),
    alerts,
  });
});

kioskRoutes.post('/leave', async (c) => {
  const { employee_id, pin, leave_type, start_date, end_date, reason } = (await c.req
    .json()
    .catch(() => ({}))) as {
    employee_id?: number;
    pin?: string;
    leave_type?: string;
    start_date?: string;
    end_date?: string;
    reason?: string;
  };
  const auth = await authenticateKioskEmployee(c, employee_id, pin);
  if ('response' in auth) return auth.response;
  const { emp } = auth;
  const db = c.get('db');

  const allowedLeaveTypes = ['VL', 'SL', 'SIL', 'Solo Parent', 'Paternity', 'Emergency', 'Unpaid'];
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
    return c.json(
      { error: 'Please enter a valid leave type, date range (1–30 days), and reason.' },
      400
    );
  }

  if (leave_type === 'VL' || leave_type === 'SL' || leave_type === 'SIL') {
    const baseCredits =
      leave_type === 'VL'
        ? emp.vl_credits
        : leave_type === 'SL'
          ? emp.sl_credits
          : emp.sil_credits;
    const pendingRow = await db.get<{ total: number }>(
      `SELECT COALESCE(SUM(days), 0) as total
       FROM leave_requests
       WHERE employee_id = ? AND leave_type = ? AND status = 'pending'`,
      [emp.id, leave_type]
    );
    const remaining = Math.max(0, round2(baseCredits - (pendingRow?.total ?? 0)));
    if (computedDays > remaining) {
      return c.json(
        {
          error: `Insufficient ${leave_type} credits: you have ${remaining} day${remaining === 1 ? '' : 's'} available${
            (pendingRow?.total ?? 0) > 0 ? ` (${pendingRow?.total}d pending HR approval)` : ''
          }.`,
        },
        400
      );
    }
  }

  await db.run(
    `INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, days, reason)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [emp.id, leave_type, start_date, end_date, computedDays, reason.trim()]
  );

  return c.json({ message: 'Leave request submitted for HR approval.' }, 201);
});

kioskRoutes.post('/overtime', async (c) => {
  const { employee_id, pin, work_date, hours, reason } = (await c.req
    .json()
    .catch(() => ({}))) as {
    employee_id?: number;
    pin?: string;
    work_date?: string;
    hours?: number;
    reason?: string;
  };
  const auth = await authenticateKioskEmployee(c, employee_id, pin);
  if ('response' in auth) return auth.response;
  const { emp } = auth;
  const db = c.get('db');

  const parsedHours = Number(hours);
  if (!work_date || !Number.isInteger(parsedHours) || parsedHours < 1 || !reason?.trim()) {
    return c.json(
      { error: 'Overtime must be claimed in whole completed hours (1, 2, 3...) with a reason.' },
      400
    );
  }

  const dup = await db.get<{ id: number; status: string }>(
    `SELECT id, status FROM overtime_requests
     WHERE employee_id = ? AND work_date = ? AND status IN ('pending', 'approved')
     LIMIT 1`,
    [emp.id, work_date]
  );
  if (dup) {
    return c.json({ error: `An overtime request for ${work_date} is already ${dup.status}.` }, 409);
  }

  const dayLog = await db.get<{ overtime_hours: number }>(
    'SELECT overtime_hours FROM attendance_logs WHERE employee_id = ? AND work_date = ?',
    [emp.id, work_date]
  );
  const maxWholeOt = dayLog ? Math.floor(dayLog.overtime_hours) : null;
  if (maxWholeOt !== null && parsedHours > maxWholeOt) {
    return c.json(
      { error: `Requested OT (${parsedHours}h) cannot exceed completed overtime (${maxWholeOt}h).` },
      400
    );
  }

  await db.run(
    `INSERT INTO overtime_requests (employee_id, work_date, hours, reason)
     VALUES (?, ?, ?, ?)`,
    [emp.id, work_date, parsedHours, reason.trim()]
  );
  return c.json({ message: 'Overtime request submitted for HR approval.' }, 201);
});

kioskRoutes.post('/time-correction', async (c) => {
  const { employee_id, pin, work_date, field, requested_time, reason, proof_image } = (await c.req
    .json()
    .catch(() => ({}))) as {
    employee_id?: number;
    pin?: string;
    work_date?: string;
    field?: string;
    requested_time?: string;
    reason?: string;
    proof_image?: string;
  };
  const auth = await authenticateKioskEmployee(c, employee_id, pin);
  if ('response' in auth) return auth.response;
  const { emp } = auth;
  const db = c.get('db');

  const validFields = ['time_in', 'break_out', 'break_in', 'time_out', 'clear_time_out'];
  if (!work_date || !field || !validFields.includes(field) || !reason?.trim()) {
    return c.json({ error: 'Please choose date, correction type, and reason.' }, 400);
  }
  if (field !== 'clear_time_out' && !requested_time) {
    return c.json({ error: 'Please specify the correct time (HH:MM).' }, 400);
  }

  const proofCheck = validateProofImage(proof_image);
  if (!proofCheck.ok) return c.json({ error: proofCheck.error }, 400);

  await db.run(
    `INSERT INTO time_correction_requests (employee_id, work_date, field, requested_time, reason, proof_image)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      emp.id,
      work_date,
      field,
      field === 'clear_time_out' ? '' : requested_time ?? '',
      reason.trim(),
      proofCheck.value,
    ]
  );
  return c.json({ message: 'DTR correction request submitted for HR approval.' }, 201);
});

kioskRoutes.post('/schedule', async (c) => {
  const { employee_id, pin, week } = (await c.req.json().catch(() => ({}))) as {
    employee_id?: number;
    pin?: string;
    week?: 'current' | 'next';
  };
  const auth = await authenticateKioskEmployee(c, employee_id, pin);
  if ('response' in auth) return auth.response;
  const { emp } = auth;
  const db = c.get('db');

  const today = toPhtDate();
  const [y, m, d] = today.split('-').map(Number);
  const utcDate = new Date(Date.UTC(y, m - 1, d));
  const dow = utcDate.getUTCDay();
  const diffToMonday = dow === 0 ? -6 : 1 - dow;
  const weekOffsetDays = week === 'next' ? 7 : 0;
  const mondayMs = utcDate.getTime() + (diffToMonday + weekOffsetDays) * 86400000;
  const sundayMs = mondayMs + 6 * 86400000;
  const week_start = new Date(mondayMs).toISOString().slice(0, 10);
  const week_end = new Date(sundayMs).toISOString().slice(0, 10);

  const [schedules, holidays, approved_leaves] = await Promise.all([
    db.all(
      `SELECT * FROM shift_schedules
       WHERE employee_id = ? AND work_date >= ? AND work_date <= ?
       ORDER BY work_date ASC`,
      [emp.id, week_start, week_end]
    ),
    db.all(
      `SELECT * FROM holidays
       WHERE holiday_date >= ? AND holiday_date <= ?
       ORDER BY holiday_date ASC`,
      [week_start, week_end]
    ),
    db.all(
      `SELECT id, leave_type, start_date, end_date, days
       FROM leave_requests
       WHERE employee_id = ? AND status = 'approved' AND start_date <= ? AND end_date >= ?
       ORDER BY start_date ASC`,
      [emp.id, week_end, week_start]
    ),
  ]);

  return c.json({ week_start, week_end, today, schedules, holidays, approved_leaves });
});

kioskRoutes.post('/requests', async (c) => {
  const { employee_id, pin } = (await c.req.json().catch(() => ({}))) as {
    employee_id?: number;
    pin?: string;
  };
  const auth = await authenticateKioskEmployee(c, employee_id, pin);
  if ('response' in auth) return auth.response;
  const { emp } = auth;
  const db = c.get('db');

  const [leaves, overtimes, corrections] = await Promise.all([
    db.all('SELECT * FROM leave_requests WHERE employee_id = ? ORDER BY id DESC LIMIT 50', [
      emp.id,
    ]),
    db.all('SELECT * FROM overtime_requests WHERE employee_id = ? ORDER BY id DESC LIMIT 50', [
      emp.id,
    ]),
    db.all(
      'SELECT * FROM time_correction_requests WHERE employee_id = ? ORDER BY id DESC LIMIT 50',
      [emp.id]
    ),
  ]);

  return c.json({ leaves, overtimes, corrections });
});

kioskRoutes.post('/requests/cancel', async (c) => {
  const { employee_id, pin, kind, id } = (await c.req.json().catch(() => ({}))) as {
    employee_id?: number;
    pin?: string;
    kind?: 'leave' | 'overtime' | 'correction';
    id?: number;
  };
  const auth = await authenticateKioskEmployee(c, employee_id, pin);
  if ('response' in auth) return auth.response;
  const { emp } = auth;
  const db = c.get('db');

  const targetId = Number(id);
  if (!Number.isFinite(targetId) || targetId <= 0) {
    return c.json({ error: 'Invalid request ID.' }, 400);
  }
  const tableByKind: Record<string, string> = {
    leave: 'leave_requests',
    overtime: 'overtime_requests',
    correction: 'time_correction_requests',
  };
  const table = kind ? tableByKind[kind] : undefined;
  if (!table) return c.json({ error: 'Invalid request type.' }, 400);

  const existing = await db.get<{ id: number; status: string }>(
    `SELECT id, status FROM ${table} WHERE id = ? AND employee_id = ?`,
    [targetId, emp.id]
  );
  if (!existing) return c.json({ error: 'Request not found.' }, 404);
  if (existing.status !== 'pending') {
    return c.json(
      { error: `Cannot cancel — this request has already been ${existing.status} by HR.` },
      409
    );
  }

  await db.run(
    `DELETE FROM ${table} WHERE id = ? AND employee_id = ? AND status = 'pending'`,
    [targetId, emp.id]
  );
  return c.json({ ok: true, message: 'Pending request cancelled.' });
});

kioskRoutes.post('/requests/update', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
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
    proof_image?: string;
  };
  const auth = await authenticateKioskEmployee(c, body.employee_id, body.pin);
  if ('response' in auth) return auth.response;
  const { emp } = auth;
  const db = c.get('db');

  const targetId = Number(body.id);
  const cleanReason = String(body.reason ?? '').trim();
  if (!Number.isFinite(targetId) || targetId <= 0 || !cleanReason) {
    return c.json({ error: 'Valid request ID and reason are required.' }, 400);
  }

  if (body.kind === 'leave') {
    const existing = await db.get<{ id: number; status: string }>(
      'SELECT id, status FROM leave_requests WHERE id = ? AND employee_id = ?',
      [targetId, emp.id]
    );
    if (!existing) return c.json({ error: 'Leave request not found.' }, 404);
    if (existing.status !== 'pending') {
      return c.json(
        { error: `Cannot edit — this leave has already been ${existing.status} by HR.` },
        409
      );
    }

    const allowedLeaveTypes = ['VL', 'SL', 'SIL', 'Solo Parent', 'Paternity', 'Emergency', 'Unpaid'];
    const startMs = body.start_date ? Date.parse(`${body.start_date}T00:00:00Z`) : Number.NaN;
    const endMs = body.end_date ? Date.parse(`${body.end_date}T00:00:00Z`) : Number.NaN;
    const computedDays =
      Number.isFinite(startMs) && Number.isFinite(endMs)
        ? Math.round((endMs - startMs) / 86400000) + 1
        : 0;
    if (
      !body.leave_type ||
      !allowedLeaveTypes.includes(body.leave_type) ||
      !body.start_date ||
      !body.end_date ||
      body.end_date < body.start_date ||
      computedDays <= 0 ||
      computedDays > 30
    ) {
      return c.json({ error: 'Please enter a valid leave type and date range (1–30 days).' }, 400);
    }
    if (body.leave_type === 'VL' || body.leave_type === 'SL' || body.leave_type === 'SIL') {
      const baseCredits =
        body.leave_type === 'VL'
          ? emp.vl_credits
          : body.leave_type === 'SL'
            ? emp.sl_credits
            : emp.sil_credits;
      const otherPending = await db.get<{ total: number }>(
        `SELECT COALESCE(SUM(days), 0) as total
         FROM leave_requests
         WHERE employee_id = ? AND leave_type = ? AND status = 'pending' AND id != ?`,
        [emp.id, body.leave_type, targetId]
      );
      const remaining = Math.max(0, round2(baseCredits - (otherPending?.total ?? 0)));
      if (computedDays > remaining) {
        return c.json(
          {
            error: `Insufficient ${body.leave_type} credits: you have ${remaining} day${remaining === 1 ? '' : 's'} available.`,
          },
          400
        );
      }
    }
    await db.run(
      `UPDATE leave_requests
       SET leave_type = ?, start_date = ?, end_date = ?, days = ?, reason = ?
       WHERE id = ? AND employee_id = ? AND status = 'pending'`,
      [body.leave_type, body.start_date, body.end_date, computedDays, cleanReason, targetId, emp.id]
    );
    return c.json({ ok: true, message: 'Pending leave request updated.' });
  }

  if (body.kind === 'overtime') {
    const existing = await db.get<{ id: number; status: string }>(
      'SELECT id, status FROM overtime_requests WHERE id = ? AND employee_id = ?',
      [targetId, emp.id]
    );
    if (!existing) return c.json({ error: 'Overtime request not found.' }, 404);
    if (existing.status !== 'pending') {
      return c.json(
        { error: `Cannot edit — this overtime request has already been ${existing.status} by HR.` },
        409
      );
    }
    const parsedHours = Number(body.hours);
    if (!body.work_date || !Number.isInteger(parsedHours) || parsedHours < 1) {
      return c.json(
        { error: 'Enter a valid date and whole completed overtime hours (1, 2, 3...).' },
        400
      );
    }
    const dup = await db.get<{ id: number; status: string }>(
      `SELECT id, status FROM overtime_requests
       WHERE employee_id = ? AND work_date = ? AND status IN ('pending', 'approved') AND id != ?
       LIMIT 1`,
      [emp.id, body.work_date, targetId]
    );
    if (dup) {
      return c.json(
        { error: `Another overtime request for ${body.work_date} is already ${dup.status}.` },
        409
      );
    }
    const dayLog = await db.get<{ overtime_hours: number }>(
      'SELECT overtime_hours FROM attendance_logs WHERE employee_id = ? AND work_date = ?',
      [emp.id, body.work_date]
    );
    const maxWholeOt = dayLog ? Math.floor(dayLog.overtime_hours) : null;
    if (maxWholeOt !== null && parsedHours > maxWholeOt) {
      return c.json(
        { error: `Requested OT (${parsedHours}h) cannot exceed completed overtime (${maxWholeOt}h).` },
        400
      );
    }
    await db.run(
      `UPDATE overtime_requests
       SET work_date = ?, hours = ?, reason = ?
       WHERE id = ? AND employee_id = ? AND status = 'pending'`,
      [body.work_date, parsedHours, cleanReason, targetId, emp.id]
    );
    return c.json({ ok: true, message: 'Pending overtime request updated.' });
  }

  if (body.kind === 'correction') {
    const existing = await db.get<{ id: number; status: string; proof_image: string }>(
      'SELECT id, status, proof_image FROM time_correction_requests WHERE id = ? AND employee_id = ?',
      [targetId, emp.id]
    );
    if (!existing) return c.json({ error: 'DTR correction request not found.' }, 404);
    if (existing.status !== 'pending') {
      return c.json(
        { error: `Cannot edit — this DTR correction has already been ${existing.status} by HR.` },
        409
      );
    }
    const validFields = ['time_in', 'break_out', 'break_in', 'time_out', 'clear_time_out'];
    if (!body.work_date || !body.field || !validFields.includes(body.field)) {
      return c.json({ error: 'Please choose a valid date and correction type.' }, 400);
    }
    if (body.field !== 'clear_time_out' && !body.requested_time) {
      return c.json({ error: 'Please specify the correct time (HH:MM).' }, 400);
    }
    const nextProof = body.proof_image !== undefined ? body.proof_image : existing.proof_image;
    const proofCheck = validateProofImage(nextProof);
    if (!proofCheck.ok) return c.json({ error: proofCheck.error }, 400);

    await db.run(
      `UPDATE time_correction_requests
       SET work_date = ?, field = ?, requested_time = ?, reason = ?, proof_image = ?
       WHERE id = ? AND employee_id = ? AND status = 'pending'`,
      [
        body.work_date,
        body.field,
        body.field === 'clear_time_out' ? '' : body.requested_time ?? '',
        cleanReason,
        proofCheck.value,
        targetId,
        emp.id,
      ]
    );
    return c.json({ ok: true, message: 'Pending DTR correction updated.' });
  }

  return c.json({ error: 'Invalid request type.' }, 400);
});

kioskRoutes.post('/dtr', async (c) => {
  const { employee_id, pin, range } = (await c.req.json().catch(() => ({}))) as {
    employee_id?: number;
    pin?: string;
    range?: 'cutoff' | '30d';
  };
  const auth = await authenticateKioskEmployee(c, employee_id, pin);
  if ('response' in auth) return auth.response;
  const { emp } = auth;
  const db = c.get('db');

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

  const [logs, corrections, overtime_requests, settings] = await Promise.all([
    db.all(
      `SELECT a.*, pb.name AS punch_branch_name
       FROM attendance_logs a
       LEFT JOIN branches pb ON pb.id = a.punch_branch_id
       WHERE a.employee_id = ? AND a.work_date >= ? AND a.work_date <= ?
       ORDER BY a.work_date DESC`,
      [emp.id, start, end]
    ),
    db.all(
      `SELECT * FROM time_correction_requests
       WHERE employee_id = ? AND work_date >= ? AND work_date <= ?
       ORDER BY created_at DESC`,
      [emp.id, start, end]
    ),
    db.all(
      `SELECT * FROM overtime_requests
       WHERE employee_id = ? AND work_date >= ? AND work_date <= ?
       ORDER BY created_at DESC`,
      [emp.id, start, end]
    ),
    getSettings(db),
  ]);

  return c.json({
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

kioskRoutes.post('/punch-photo', async (c) => {
  const { employee_id, pin, work_date, action } = (await c.req.json().catch(() => ({}))) as {
    employee_id?: number;
    pin?: string;
    work_date?: string;
    action?: PunchAction;
  };
  if (
    !work_date ||
    !action ||
    !['time_in', 'break_out', 'break_in', 'time_out'].includes(action)
  ) {
    return c.json({ error: 'Invalid photo request.' }, 400);
  }
  const auth = await authenticateKioskEmployee(c, employee_id, pin);
  if ('response' in auth) return auth.response;
  const { emp } = auth;
  const db = c.get('db');
  const photos = c.get('photos');

  const log = await db.get<AttendanceLog>(
    'SELECT * FROM attendance_logs WHERE employee_id = ? AND work_date = ?',
    [emp.id, work_date]
  );
  const photoColMap: Record<PunchAction, string | null | undefined> = {
    time_in: log?.time_in_photo,
    break_out: log?.break_out_photo,
    break_in: log?.break_in_photo,
    time_out: log?.time_out_photo,
  };
  const key = photoColMap[action];
  if (!key || !isValidPhotoKey(key)) {
    return c.json({ error: 'Punch photo not found.' }, 404);
  }

  const item = await photos.get(key);
  if (!item) return c.json({ error: 'Punch photo file is unavailable.' }, 404);
  const copy = new Uint8Array(item.data.byteLength);
  copy.set(item.data);
  return new Response(copy.buffer, {
    headers: {
      'Content-Type': item.contentType,
      'Cache-Control': 'private, max-age=3600',
    },
  });
});

kioskRoutes.post('/change-pin', async (c) => {
  const { employee_id, current_pin, new_pin } = (await c.req.json().catch(() => ({}))) as {
    employee_id?: number;
    current_pin?: string;
    new_pin?: string;
  };
  const cur = String(current_pin ?? '').trim();
  const next = String(new_pin ?? '').trim();
  const auth = await authenticateKioskEmployee(
    c,
    employee_id,
    cur,
    'Current 4-digit PIN is incorrect.'
  );
  if ('response' in auth) return auth.response;
  const { emp } = auth;
  const db = c.get('db');

  if (!/^\d{4}$/.test(next)) {
    return c.json({ error: 'New PIN must be exactly 4 numeric digits.' }, 400);
  }
  if (next === cur) {
    return c.json({ error: 'New PIN must be different from your current PIN.' }, 400);
  }
  await db.run('UPDATE employees SET kiosk_pin = ? WHERE id = ?', [hashPin(next), emp.id]);
  return c.json({ message: 'Your 4-digit kiosk PIN has been updated.' });
});

kioskRoutes.post('/payslips', async (c) => {
  const { employee_id, pin } = (await c.req.json().catch(() => ({}))) as {
    employee_id?: number;
    pin?: string;
  };
  const auth = await authenticateKioskEmployee(c, employee_id, pin);
  if ('response' in auth) return auth.response;
  const { emp } = auth;
  const db = c.get('db');

  const [settings, rows] = await Promise.all([
    getSettings(db),
    db.all<Record<string, unknown>>(
      `
      SELECT
        pi.id, pi.payroll_run_id, pi.employee_id, pi.employee_name, pi.employee_code,
        pi.department, pi.position, pi.pay_basis, pi.base_rate,
        pi.days_worked, pi.absent_days, pi.paid_leave_days,
        pi.regular_hours, pi.overtime_hours, pi.night_diff_hours,
        pi.late_minutes, pi.undertime_minutes,
        pi.basic_pay, pi.overtime_pay, pi.night_diff_pay, pi.holiday_pay,
        pi.allowance_pay, pi.cash_incentive, pi.late_undertime_deduction, pi.gross_pay,
        pi.sss_ee, pi.philhealth_ee, pi.pagibig_ee, pi.withholding_tax, pi.constant_deductions,
        pi.sss_loan, pi.pagibig_loan, pi.cash_borrow, pi.cash_advance,
        pi.other_deductions, pi.non_constant_deductions,
        pi.total_deductions, pi.net_pay, pi.adjustment_notes,
        pr.branch_id AS run_branch_id,
        pr.period_start AS run_period_start,
        pr.period_end AS run_period_end,
        pr.pay_date AS run_pay_date,
        pr.pay_frequency AS run_pay_frequency,
        pr.status AS run_status,
        b.name AS branch_name,
        b.business_name AS branch_business_name,
        b.address AS branch_address
      FROM payroll_items pi
      INNER JOIN payroll_runs pr ON pr.id = pi.payroll_run_id
      LEFT JOIN branches b ON b.id = pr.branch_id
      WHERE pi.employee_id = ? AND pr.status = 'finalized'
      ORDER BY pr.period_end DESC, pr.id DESC
      LIMIT 24
      `,
      [emp.id]
    ),
  ]);

  const payslips = rows.map((r) => ({
    run: {
      id: Number(r.payroll_run_id),
      branch_id: r.run_branch_id != null ? Number(r.run_branch_id) : null,
      branch_name: String(r.branch_name ?? ''),
      business_name: String(r.branch_business_name ?? ''),
      period_start: String(r.run_period_start ?? ''),
      period_end: String(r.run_period_end ?? ''),
      pay_date: String(r.run_pay_date ?? ''),
      pay_frequency: String(r.run_pay_frequency ?? 'semi-monthly'),
      status: 'finalized' as const,
    },
    branch:
      r.run_branch_id != null
        ? {
            id: Number(r.run_branch_id),
            name: String(r.branch_name ?? ''),
            business_name: String(r.branch_business_name ?? ''),
            address: String(r.branch_address ?? ''),
          }
        : null,
    item: {
      id: Number(r.id),
      payroll_run_id: Number(r.payroll_run_id),
      employee_id: Number(r.employee_id),
      employee_name: String(r.employee_name ?? ''),
      employee_code: String(r.employee_code ?? ''),
      department: String(r.department ?? ''),
      position: String(r.position ?? ''),
      pay_basis: String(r.pay_basis ?? 'daily'),
      base_rate: Number(r.base_rate ?? 0),
      days_worked: Number(r.days_worked ?? 0),
      absent_days: Number(r.absent_days ?? 0),
      paid_leave_days: Number(r.paid_leave_days ?? 0),
      regular_hours: Number(r.regular_hours ?? 0),
      overtime_hours: Number(r.overtime_hours ?? 0),
      night_diff_hours: Number(r.night_diff_hours ?? 0),
      late_minutes: Number(r.late_minutes ?? 0),
      undertime_minutes: Number(r.undertime_minutes ?? 0),
      basic_pay: Number(r.basic_pay ?? 0),
      overtime_pay: Number(r.overtime_pay ?? 0),
      night_diff_pay: Number(r.night_diff_pay ?? 0),
      holiday_pay: Number(r.holiday_pay ?? 0),
      allowance_pay: Number(r.allowance_pay ?? 0),
      cash_incentive: Number(r.cash_incentive ?? 0),
      late_undertime_deduction: Number(r.late_undertime_deduction ?? 0),
      gross_pay: Number(r.gross_pay ?? 0),
      sss_ee: Number(r.sss_ee ?? 0),
      philhealth_ee: Number(r.philhealth_ee ?? 0),
      pagibig_ee: Number(r.pagibig_ee ?? 0),
      withholding_tax: Number(r.withholding_tax ?? 0),
      constant_deductions: Number(r.constant_deductions ?? 0),
      sss_loan: Number(r.sss_loan ?? 0),
      pagibig_loan: Number(r.pagibig_loan ?? 0),
      cash_borrow: Number(r.cash_borrow ?? 0),
      cash_advance: Number(r.cash_advance ?? 0),
      other_deductions: normalizeOtherDeductions(r.other_deductions),
      non_constant_deductions: Number(r.non_constant_deductions ?? 0),
      total_deductions: Number(r.total_deductions ?? 0),
      net_pay: Number(r.net_pay ?? 0),
      adjustment_notes: String(r.adjustment_notes ?? ''),
    },
  }));

  return c.json({
    company_name: settings.company_name,
    company_address: settings.company_address,
    payslips,
  });
});
