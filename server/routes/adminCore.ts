import crypto from 'node:crypto';
import { Hono } from 'hono';
import { hashPassword, hashPin, verifyPassword } from '../tursoDb.ts';
import { isValidPhotoKey } from '../edgePhotoStorage.ts';
import {
  computeAttendanceMetrics,
  computeDtrRecalculationDiffs,
  resolveAnnualFactor,
  round2,
  toPhtDate,
} from '../phPayroll.ts';
import {
  autoAuditMiddleware,
  clearAuthFailures,
  formatMins,
  getClientIp,
  getEffectiveShift,
  getSettings,
  isRateLimited,
  logAudit,
  recordAuthFailure,
  requireAdmin,
  requireAnyPermission,
  requirePermission,
  requireSuperAdmin,
  sanitizeEmployee,
  type AppBindings,
  type AppVariables,
} from '../edgeContext.ts';
import {
  ALL_ADMIN_PERMISSIONS,
  normalizeAdminRole,
  normalizePermissions,
  toAdminProfile,
  type AdminAccountRow,
  type AttendanceLog,
  type Branch,
  type Employee,
  type Holiday,
  type PayrollRun,
  type ShiftSchedule,
} from '../types.ts';

export const authRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();
export const adminCoreRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

// --- ADMIN AUTHENTICATION (Turso-backed sessions) ---

authRoutes.post('/login', async (c) => {
  const { username, password } = (await c.req.json().catch(() => ({}))) as {
    username?: string;
    password?: string;
  };
  if (!password) {
    return c.json({ error: 'Password is required.' }, 400);
  }

  const cleanUser = (username ?? '').trim().toLowerCase() || 'admin';
  const rateKey = `admin:${getClientIp(c)}:${cleanUser}`;
  if (isRateLimited(rateKey)) {
    return c.json({ error: 'Too many failed login attempts. Please wait 5 minutes.' }, 429);
  }

  const db = c.get('db');
  const admin = await db.get<{
    id: number;
    username: string;
    password_hash: string;
    full_name: string;
    role: string;
    permissions_json: string;
    is_active: number;
  }>('SELECT * FROM admins WHERE LOWER(username) = ?', [cleanUser]);

  if (!admin || !verifyPassword(password, admin.password_hash)) {
    recordAuthFailure(rateKey);
    return c.json({ error: 'Invalid username or password.' }, 401);
  }

  if (!admin.is_active) {
    return c.json({ error: 'This account has been disabled. Contact an administrator.' }, 403);
  }

  clearAuthFailures(rateKey);
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + 12 * 3600 * 1000;

  await db.run(
    `INSERT INTO admin_sessions (token, admin_id, username, full_name, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    [token, admin.id, admin.username, admin.full_name, expiresAt]
  );

  // Opportunistic cleanup of expired sessions
  await db.run('DELETE FROM admin_sessions WHERE expires_at < ?', [Date.now()]).catch(() => {});

  const profile = toAdminProfile(admin);
  return c.json({
    token,
    admin: profile,
  });
});

authRoutes.get('/me', requireAdmin, (c) => {
  const admin = c.get('admin')!;
  return c.json({
    admin: {
      id: admin.id,
      username: admin.username,
      fullName: admin.fullName,
      role: admin.role,
      permissions: admin.permissions,
      isActive: admin.isActive,
    },
  });
});

authRoutes.post('/logout', async (c) => {
  const auth = c.req.header('authorization');
  const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : null;
  if (token) {
    await c.get('db').run('DELETE FROM admin_sessions WHERE token = ?', [token]);
  }
  return c.json({ ok: true });
});

authRoutes.post('/change-password', requireAdmin, async (c) => {
  const { current_password, new_password } = (await c.req.json().catch(() => ({}))) as {
    current_password?: string;
    new_password?: string;
  };
  if (!current_password || !new_password || new_password.length < 6) {
    return c.json({ error: 'New password must be at least 6 characters.' }, 400);
  }
  const db = c.get('db');
  const curAdmin = c.get('admin')!;
  const admin = await db.get<{ id: number; password_hash: string }>(
    'SELECT * FROM admins WHERE id = ?',
    [curAdmin.adminId]
  );
  if (!admin || !verifyPassword(current_password, admin.password_hash)) {
    return c.json({ error: 'Current password is incorrect.' }, 401);
  }
  await db.run('UPDATE admins SET password_hash = ? WHERE id = ?', [
    hashPassword(new_password),
    admin.id,
  ]);
  return c.json({ message: 'Admin password updated successfully.' });
});

// All /api/admin/* routes require admin auth
adminCoreRoutes.use('*', requireAdmin, autoAuditMiddleware);

const methodGuard = (
  getMw: ReturnType<typeof requireAnyPermission>,
  writeMw: ReturnType<typeof requirePermission>
) => {
  return (c: AppContext, next: Parameters<typeof getMw>[1]) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD') return getMw(c, next);
    return writeMw(c, next);
  };
};

adminCoreRoutes.use('/dashboard*', requirePermission('dashboard'));
adminCoreRoutes.use(
  '/employees*',
  methodGuard(
    requireAnyPermission('employees', 'schedules', 'dtr', 'payroll', 'approvals'),
    requirePermission('employees')
  )
);
adminCoreRoutes.use(
  '/attendance*',
  methodGuard(requireAnyPermission('dtr', 'payroll'), requirePermission('dtr'))
);
adminCoreRoutes.use('/punch-photo*', requireAnyPermission('dtr', 'payroll'));
adminCoreRoutes.use('/requests*', requireAnyPermission('approvals', 'dashboard'));
adminCoreRoutes.use('/leaves/*', requirePermission('approvals'));
adminCoreRoutes.use('/overtimes/*', requirePermission('approvals'));
adminCoreRoutes.use('/corrections/*', requirePermission('approvals'));
adminCoreRoutes.use('/system/*', requireSuperAdmin);
adminCoreRoutes.use('/accounts*', requireSuperAdmin);
adminCoreRoutes.use('/audit-logs*', requireSuperAdmin);
adminCoreRoutes.use('/dtr/recalculate*', requireSuperAdmin);

async function buildTursoRecalcPreview(
  db: AppContext['var']['db'],
  start?: string,
  end?: string
) {
  const where: string[] = ['time_in IS NOT NULL', 'time_out IS NOT NULL'];
  const args: (string | number)[] = [];
  if (start && /^\d{4}-\d{2}-\d{2}$/.test(start)) {
    where.push('work_date >= ?');
    args.push(start);
  }
  if (end && /^\d{4}-\d{2}-\d{2}$/.test(end)) {
    where.push('work_date <= ?');
    args.push(end);
  }
  const [logs, employees, schedules, finalizedRanges, settings] = await Promise.all([
    db.all<AttendanceLog>(
      `SELECT * FROM attendance_logs WHERE ${where.join(' AND ')} ORDER BY work_date DESC, id DESC`,
      args
    ),
    db.all<Pick<Employee, 'id' | 'full_name' | 'employee_code' | 'shift_start' | 'shift_end'>>(
      'SELECT id, full_name, employee_code, shift_start, shift_end FROM employees'
    ),
    db.all<Pick<ShiftSchedule, 'employee_id' | 'work_date' | 'shift_start' | 'shift_end' | 'is_rest_day'>>(
      'SELECT employee_id, work_date, shift_start, shift_end, is_rest_day FROM shift_schedules'
    ),
    db.all<{ period_start: string; period_end: string }>(
      "SELECT period_start, period_end FROM payroll_runs WHERE status = 'finalized'"
    ),
    getSettings(db),
  ]);
  const empMap = new Map(employees.map((e) => [Number(e.id), e]));
  const schedMap = new Map(schedules.map((s) => [`${s.employee_id}:${s.work_date}`, s]));
  return computeDtrRecalculationDiffs(logs, empMap, schedMap, finalizedRanges, settings);
}

adminCoreRoutes.get('/dtr/recalculate/preview', async (c) => {
  const start = c.req.query('start') || undefined;
  const end = c.req.query('end') || undefined;
  const preview = await buildTursoRecalcPreview(c.get('db'), start, end);
  return c.json(preview);
});

adminCoreRoutes.post('/dtr/recalculate/apply', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    start?: string;
    end?: string;
    include_finalized?: boolean;
  };
  const includeFinalized = Boolean(body.include_finalized);
  const db = c.get('db');
  const preview = await buildTursoRecalcPreview(db, body.start, body.end);
  const targets = preview.items.filter((it) => includeFinalized || !it.in_finalized_payroll);
  const skippedFinalized = preview.items.length - targets.length;

  if (targets.length > 0) {
    await db.batch(
      targets.map((t) => ({
        sql: `UPDATE attendance_logs
              SET break_minutes = ?, regular_hours = ?, overtime_hours = ?, night_diff_hours = ?,
                  overtime_night_diff_hours = ?, late_minutes = ?, undertime_minutes = ?, status = ?
              WHERE id = ?`,
        args: [
          t.after.break_minutes,
          t.after.regular_hours,
          t.after.overtime_hours,
          t.after.night_diff_hours,
          t.after.overtime_night_diff_hours,
          t.after.late_minutes,
          t.after.undertime_minutes,
          t.after.status,
          t.id,
        ],
      }))
    );
  }

  await logAudit(c, {
    category: 'dtr',
    action: 'dtr.recalculated',
    entityType: 'attendance_log',
    entityId: null,
    summary: `Recalculated ${targets.length} attendance log(s) using current payroll rules${skippedFinalized > 0 ? ` (skipped ${skippedFinalized} finalized)` : ''}`,
    details: {
      total_scanned: preview.total_scanned,
      updated_count: targets.length,
      skipped_finalized: skippedFinalized,
      include_finalized: includeFinalized,
      date_range: body.start || body.end ? { start: body.start ?? null, end: body.end ?? null } : 'all',
      sample_ids: targets.slice(0, 20).map((t) => t.id),
    },
  });

  return c.json({
    ok: true,
    updated_count: targets.length,
    skipped_finalized: skippedFinalized,
    message: `Updated ${targets.length} DTR record(s).${skippedFinalized > 0 ? ` Skipped ${skippedFinalized} in finalized payroll cutoffs.` : ''}`,
  });
});

adminCoreRoutes.get('/audit-logs', async (c) => {
  const db = c.get('db');
  const category = (c.req.query('category') ?? '').trim().toLowerCase();
  const actor = (c.req.query('actor') ?? '').trim().toLowerCase();
  const q = (c.req.query('q') ?? '').trim().toLowerCase();
  const limitRaw = Number(c.req.query('limit') ?? 50);
  const offsetRaw = Number(c.req.query('offset') ?? 0);
  const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.floor(limitRaw))) : 50;
  const offset = Number.isFinite(offsetRaw) ? Math.max(0, Math.floor(offsetRaw)) : 0;

  const where: string[] = [];
  const args: (string | number)[] = [];
  if (category && category !== 'all') {
    where.push('category = ?');
    args.push(category);
  }
  if (actor && actor !== 'all') {
    where.push('LOWER(actor_username) = ?');
    args.push(actor);
  }
  if (q) {
    const like = `%${q}%`;
    where.push(
      '(LOWER(summary) LIKE ? OR LOWER(actor_name) LIKE ? OR LOWER(actor_username) LIKE ? OR LOWER(action) LIKE ?)'
    );
    args.push(like, like, like, like);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const [countRow, rows, actorRows] = await Promise.all([
    db.get<{ c: number }>(`SELECT COUNT(*) as c FROM audit_logs ${whereSql}`, args),
    db.all<{
      id: number;
      actor_admin_id: number | null;
      actor_username: string;
      actor_name: string;
      category: string;
      action: string;
      entity_type: string;
      entity_id: string | null;
      summary: string;
      details_json: string | null;
      created_at: string;
    }>(
      `SELECT * FROM audit_logs ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...args, limit, offset]
    ),
    db.all<{ actor_username: string; actor_name: string }>(
      `SELECT actor_username, MAX(actor_name) as actor_name FROM audit_logs GROUP BY actor_username ORDER BY LOWER(actor_username) ASC`
    ),
  ]);

  const logs = rows.map((r) => {
    let details: Record<string, unknown> | null = null;
    if (r.details_json) {
      try {
        details = JSON.parse(r.details_json);
      } catch {
        details = null;
      }
    }
    return {
      id: Number(r.id),
      actor_admin_id: r.actor_admin_id,
      actor_username: r.actor_username,
      actor_name: r.actor_name,
      category: r.category,
      action: r.action,
      entity_type: r.entity_type,
      entity_id: r.entity_id,
      summary: r.summary,
      details,
      created_at: r.created_at,
    };
  });

  return c.json({
    logs,
    total: Number(countRow?.c ?? 0),
    actors: actorRows.map((a) => ({ username: a.actor_username, fullName: a.actor_name })),
  });
});

// --- ADMIN ACCOUNT MANAGEMENT (superadmin only) ---

const USERNAME_RE = /^[a-z0-9._-]{3,32}$/;

function mapAccountRow(row: {
  id: number;
  username: string;
  full_name: string;
  role: string;
  permissions_json: string;
  is_active: number;
  created_at: string;
  updated_at?: string;
}): AdminAccountRow {
  const role = normalizeAdminRole(row.role);
  return {
    id: Number(row.id),
    username: row.username,
    full_name: row.full_name,
    role,
    permissions:
      role === 'superadmin'
        ? [...ALL_ADMIN_PERMISSIONS]
        : normalizePermissions(row.permissions_json),
    is_active: Number(row.is_active) ? 1 : 0,
    created_at: row.created_at,
    updated_at: row.updated_at || row.created_at,
  };
}

adminCoreRoutes.get('/accounts', async (c) => {
  const rows = await c.get('db').all<{
    id: number;
    username: string;
    full_name: string;
    role: string;
    permissions_json: string;
    is_active: number;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT id, username, full_name, role, permissions_json, is_active, created_at, updated_at
     FROM admins
     ORDER BY CASE WHEN role = 'superadmin' THEN 0 ELSE 1 END ASC, LOWER(username) ASC`
  );
  return c.json({ accounts: rows.map(mapAccountRow) });
});

adminCoreRoutes.post('/accounts', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as {
    username?: string;
    full_name?: string;
    password?: string;
    role?: string;
    permissions?: unknown;
  };
  const username = String(b.username ?? '').trim().toLowerCase();
  const fullName = String(b.full_name ?? '').trim();
  const password = String(b.password ?? '');
  const role = normalizeAdminRole(b.role);
  const permissions =
    role === 'superadmin' ? [...ALL_ADMIN_PERMISSIONS] : normalizePermissions(b.permissions);

  if (!USERNAME_RE.test(username)) {
    return c.json(
      { error: 'Username must be 3-32 characters (letters, numbers, dot, underscore, or hyphen).' },
      400
    );
  }
  if (!fullName) {
    return c.json({ error: 'Full name is required.' }, 400);
  }
  if (password.length < 6) {
    return c.json({ error: 'Password must be at least 6 characters.' }, 400);
  }
  if (role === 'staff' && permissions.length === 0) {
    return c.json({ error: 'Assign at least one section to this account.' }, 400);
  }

  const db = c.get('db');
  const existing = await db.get<{ id: number }>(
    'SELECT id FROM admins WHERE LOWER(username) = ?',
    [username]
  );
  if (existing) {
    return c.json({ error: 'That username is already taken.' }, 409);
  }

  const info = await db.run(
    `INSERT INTO admins (username, password_hash, full_name, role, permissions_json, is_active, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, datetime('now'))`,
    [username, hashPassword(password), fullName, role, JSON.stringify(permissions)]
  );
  const created = await db.get<{
    id: number;
    username: string;
    full_name: string;
    role: string;
    permissions_json: string;
    is_active: number;
    created_at: string;
    updated_at: string;
  }>(
    'SELECT id, username, full_name, role, permissions_json, is_active, created_at, updated_at FROM admins WHERE id = ?',
    [info.lastInsertRowid]
  );
  await logAudit(c, {
    category: 'accounts',
    action: 'account.created',
    entityType: 'admin_account',
    entityId: info.lastInsertRowid,
    summary: `Created ${role === 'superadmin' ? 'Administrator' : 'staff'} account @${username} (${fullName})`,
    details: { username, full_name: fullName, role, permissions },
  });
  return c.json({ account: mapAccountRow(created!) }, 201);
});

adminCoreRoutes.put('/accounts/:id', async (c) => {
  const targetId = Number(c.req.param('id'));
  const curAdmin = c.get('admin')!;
  const db = c.get('db');
  const existing = await db.get<{
    id: number;
    username: string;
    full_name: string;
    role: string;
    permissions_json: string;
    is_active: number;
  }>('SELECT * FROM admins WHERE id = ?', [targetId]);
  if (!existing) {
    return c.json({ error: 'Account not found.' }, 404);
  }

  const b = (await c.req.json().catch(() => ({}))) as {
    username?: string;
    full_name?: string;
    role?: string;
    permissions?: unknown;
    is_active?: boolean | number;
  };
  const nextUsername =
    b.username !== undefined ? String(b.username).trim().toLowerCase() : existing.username;
  const fullName = b.full_name !== undefined ? String(b.full_name).trim() : existing.full_name;
  const role = b.role !== undefined ? normalizeAdminRole(b.role) : normalizeAdminRole(existing.role);
  const isActive =
    b.is_active !== undefined ? (Boolean(b.is_active) ? 1 : 0) : Number(existing.is_active) ? 1 : 0;
  const permissions =
    role === 'superadmin'
      ? [...ALL_ADMIN_PERMISSIONS]
      : b.permissions !== undefined
        ? normalizePermissions(b.permissions)
        : normalizePermissions(existing.permissions_json);

  if (!USERNAME_RE.test(nextUsername)) {
    return c.json(
      { error: 'Username must be 3-32 characters (letters, numbers, dot, underscore, or hyphen).' },
      400
    );
  }
  if (nextUsername !== existing.username.toLowerCase()) {
    const clash = await db.get<{ id: number }>(
      'SELECT id FROM admins WHERE LOWER(username) = ? AND id != ?',
      [nextUsername, targetId]
    );
    if (clash) {
      return c.json({ error: 'That username is already taken.' }, 409);
    }
  }

  if (!fullName) {
    return c.json({ error: 'Full name is required.' }, 400);
  }
  if (role === 'staff' && permissions.length === 0) {
    return c.json({ error: 'Assign at least one section to this account.' }, 400);
  }
  if (targetId === curAdmin.adminId && (!isActive || role !== 'superadmin')) {
    return c.json({ error: 'You cannot disable or demote your own account.' }, 400);
  }
  if (
    existing.role === 'superadmin' &&
    Boolean(existing.is_active) &&
    (!isActive || role !== 'superadmin')
  ) {
    const countRow = await db.get<{ c: number }>(
      "SELECT COUNT(*) as c FROM admins WHERE role = 'superadmin' AND is_active = 1"
    );
    if ((countRow?.c ?? 0) <= 1) {
      return c.json({ error: 'Cannot remove or disable the last active Administrator.' }, 400);
    }
  }

  await db.run(
    `UPDATE admins
     SET username = ?, full_name = ?, role = ?, permissions_json = ?, is_active = ?, updated_at = datetime('now')
     WHERE id = ?`,
    [nextUsername, fullName, role, JSON.stringify(permissions), isActive, targetId]
  );

  if (!isActive) {
    await db.run('DELETE FROM admin_sessions WHERE admin_id = ?', [targetId]);
  } else if (nextUsername !== existing.username) {
    await db.run('UPDATE admin_sessions SET username = ?, full_name = ? WHERE admin_id = ?', [
      nextUsername,
      fullName,
      targetId,
    ]);
  }

  const updated = await db.get<{
    id: number;
    username: string;
    full_name: string;
    role: string;
    permissions_json: string;
    is_active: number;
    created_at: string;
    updated_at: string;
  }>(
    'SELECT id, username, full_name, role, permissions_json, is_active, created_at, updated_at FROM admins WHERE id = ?',
    [targetId]
  );
  const actionVerb =
    b.is_active !== undefined && Number(existing.is_active) !== isActive
      ? isActive
        ? 'Re-enabled'
        : 'Disabled'
      : 'Updated';
  const usernameChanged = nextUsername !== existing.username;
  await logAudit(c, {
    category: 'accounts',
    action:
      actionVerb === 'Disabled'
        ? 'account.disabled'
        : actionVerb === 'Re-enabled'
          ? 'account.enabled'
          : 'account.updated',
    entityType: 'admin_account',
    entityId: targetId,
    summary: usernameChanged
      ? `${actionVerb} account @${existing.username} → @${nextUsername} (${fullName})`
      : `${actionVerb} account @${nextUsername} (${fullName})`,
    details: {
      previous_username: existing.username,
      username: nextUsername,
      role,
      permissions,
      is_active: Boolean(isActive),
    },
  });
  return c.json({ account: mapAccountRow(updated!) });
});

adminCoreRoutes.post('/accounts/:id/reset-password', async (c) => {
  const targetId = Number(c.req.param('id'));
  const { new_password } = (await c.req.json().catch(() => ({}))) as { new_password?: string };
  if (!new_password || new_password.length < 6) {
    return c.json({ error: 'New password must be at least 6 characters.' }, 400);
  }
  const db = c.get('db');
  const existing = await db.get<{ id: number }>('SELECT id FROM admins WHERE id = ?', [targetId]);
  if (!existing) {
    return c.json({ error: 'Account not found.' }, 404);
  }
  await db.run(
    "UPDATE admins SET password_hash = ?, updated_at = datetime('now') WHERE id = ?",
    [hashPassword(new_password), targetId]
  );
  // Force sign-in with the new password on other sessions (keep current if resetting self)
  const curAdmin = c.get('admin')!;
  if (targetId !== curAdmin.adminId) {
    await db.run('DELETE FROM admin_sessions WHERE admin_id = ?', [targetId]);
  }
  await logAudit(c, {
    category: 'accounts',
    action: 'account.password_reset',
    entityType: 'admin_account',
    entityId: targetId,
    summary: `Reset password for account #${targetId}`,
  });
  return c.json({ message: 'Password reset successfully.' });
});

adminCoreRoutes.delete('/accounts/:id', async (c) => {
  const targetId = Number(c.req.param('id'));
  const curAdmin = c.get('admin')!;
  if (targetId === curAdmin.adminId) {
    return c.json({ error: 'You cannot delete your own account.' }, 400);
  }
  const db = c.get('db');
  const existing = await db.get<{ id: number; role: string; is_active: number }>(
    'SELECT id, role, is_active FROM admins WHERE id = ?',
    [targetId]
  );
  if (!existing) {
    return c.json({ error: 'Account not found.' }, 404);
  }
  if (existing.role === 'superadmin' && Boolean(existing.is_active)) {
    const countRow = await db.get<{ c: number }>(
      "SELECT COUNT(*) as c FROM admins WHERE role = 'superadmin' AND is_active = 1"
    );
    if ((countRow?.c ?? 0) <= 1) {
      return c.json({ error: 'Cannot delete the last active Administrator.' }, 400);
    }
  }
  await db.run('DELETE FROM admin_sessions WHERE admin_id = ?', [targetId]);
  await db.run('DELETE FROM admins WHERE id = ?', [targetId]);
  await logAudit(c, {
    category: 'accounts',
    action: 'account.deleted',
    entityType: 'admin_account',
    entityId: targetId,
    summary: `Deleted admin account #${targetId}`,
  });
  return c.json({ ok: true });
});

// --- DASHBOARD ---

adminCoreRoutes.get('/dashboard', async (c) => {
  const db = c.get('db');
  const branchIdParam = c.req.query('branch_id') ? Number(c.req.query('branch_id')) : null;
  const filterBranchId =
    branchIdParam && Number.isFinite(branchIdParam) && branchIdParam > 0 ? branchIdParam : null;

  const today = toPhtDate();
  const [y, m, d] = today.split('-').map(Number);
  const mm = String(m).padStart(2, '0');
  const cutoffStart = d <= 15 ? `${y}-${mm}-01` : `${y}-${mm}-16`;
  const lastDay = new Date(y, m, 0).getDate();
  const cutoffEnd =
    d <= 15 ? `${y}-${mm}-15` : `${y}-${mm}-${String(lastDay).padStart(2, '0')}`;

  const [allBranches, allActiveEmployees, allTodayLogs, todaySchedules, todayLeaves, settings] =
    await Promise.all([
      db.all<Branch>('SELECT * FROM branches ORDER BY id ASC'),
      db.all<{
        id: number;
        employee_code: string;
        full_name: string;
        branch_id: number | null;
        branch_name: string | null;
        department: string;
        position: string;
        shift_start: string;
        shift_end: string;
      }>(
        `SELECT e.id, e.employee_code, e.full_name, e.branch_id, b.name AS branch_name,
                e.department, e.position, e.shift_start, e.shift_end
         FROM employees e
         LEFT JOIN branches b ON b.id = e.branch_id
         WHERE e.is_active = 1
         ORDER BY e.full_name ASC`
      ),
      db.all<AttendanceLog>(
        `SELECT a.*, e.full_name as employee_name, e.employee_code, e.department, e.position,
                e.branch_id, b.name AS branch_name
         FROM attendance_logs a
         JOIN employees e ON e.id = a.employee_id
         LEFT JOIN branches b ON b.id = e.branch_id
         WHERE a.work_date = ?
         ORDER BY a.time_in DESC`,
        [today]
      ),
      db.all<ShiftSchedule>('SELECT * FROM shift_schedules WHERE work_date = ?', [today]),
      db.all<{ employee_id: number; leave_type: string }>(
        `SELECT employee_id, leave_type FROM leave_requests
         WHERE status = 'approved' AND start_date <= ? AND end_date >= ?`,
        [today, today]
      ),
      getSettings(db),
    ]);

  const activeEmployees = filterBranchId
    ? allActiveEmployees.filter((e) => e.branch_id === filterBranchId)
    : allActiveEmployees;
  const totalEmployees = activeEmployees.length;

  const todayLogs = filterBranchId
    ? allTodayLogs.filter((l) => l.branch_id === filterBranchId)
    : allTodayLogs;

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
      branch_id: emp.branch_id,
      branch_name: emp.branch_name ?? '',
      department: emp.department,
      position: emp.position,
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

  const rosterRank = (status: string) => {
    if (status === 'Clocked In' || status === 'On Break') return 0;
    if (status === 'Late' || status === 'Present') return 1;
    if (status === 'Not In Yet') return 2;
    return 3;
  };
  todayRoster.sort(
    (a, b) =>
      rosterRank(a.status) - rosterRank(b.status) || a.employee_name.localeCompare(b.employee_name)
  );

  const clockedIn = todayLogs.filter((l) => l.status === 'Clocked In').length;
  const onBreak = todayLogs.filter((l) => l.status === 'On Break').length;
  const completedToday = todayLogs.filter((l) => Boolean(l.time_out)).length;
  const lateToday = todayLogs.filter((l) => l.late_minutes > 0).length;
  const undertimeToday = todayLogs.filter((l) => l.undertime_minutes > 0).length;

  const cutoffLogs = filterBranchId
    ? await db.all<AttendanceLog>(
        `SELECT a.*, e.full_name as employee_name, e.department, e.position, e.branch_id
         FROM attendance_logs a
         JOIN employees e ON e.id = a.employee_id
         WHERE e.branch_id = ? AND (a.work_date >= ? OR (a.work_date < ? AND a.time_out IS NULL))
         ORDER BY a.work_date DESC, e.full_name ASC`,
        [filterBranchId, cutoffStart, today]
      )
    : await db.all<AttendanceLog>(
        `SELECT a.*, e.full_name as employee_name, e.department, e.position, e.branch_id
         FROM attendance_logs a
         JOIN employees e ON e.id = a.employee_id
         WHERE a.work_date >= ? OR (a.work_date < ? AND a.time_out IS NULL)
         ORDER BY a.work_date DESC, e.full_name ASC`,
        [cutoffStart, today]
      );

  const approvedOtRows = await db.all<{ employee_id: number; work_date: string; hours: number }>(
    `SELECT employee_id, work_date, SUM(hours) as hours
     FROM overtime_requests
     WHERE status = 'approved' AND work_date >= ?
     GROUP BY employee_id, work_date`,
    [cutoffStart]
  );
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
    position: string;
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
        position: log.position ?? '',
        work_date: log.work_date,
        detail: 'Missing Time Out (skipped in payroll)',
      });
    }
    if (log.undertime_minutes > 0) {
      const eoStatus = log.early_out_status ?? 'unreviewed';
      const utLeave = log.undertime_leave_type
        ? ` · Charged to ${log.undertime_leave_type} (${log.undertime_leave_hours ?? 0}h)`
        : '';
      const eoLabel =
        eoStatus === 'unapproved'
          ? 'Unapproved Early-Out (HR Review)'
          : eoStatus === 'approved'
            ? 'Approved Early-Out'
            : 'Undertime';
      exceptions.push({
        id: `ut-${log.id}`,
        kind: 'undertime',
        employee_id: log.employee_id,
        employee_name: log.employee_name ?? '',
        department: log.department ?? '',
        position: log.position ?? '',
        work_date: log.work_date,
        detail: `${eoLabel} ${formatMins(log.undertime_minutes)} (${log.regular_hours}h worked)${utLeave}`,
      });
    }
    if (log.late_minutes > 0) {
      exceptions.push({
        id: `late-${log.id}`,
        kind: 'late',
        employee_id: log.employee_id,
        employee_name: log.employee_name ?? '',
        department: log.department ?? '',
        position: log.position ?? '',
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
        position: log.position ?? '',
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
        position: log.position ?? '',
        work_date: log.work_date,
        detail: `No break punched (${log.break_minutes}m auto-deducted)`,
      });
    }
  }

  const openPreviousDays = exceptions.filter((e) => e.kind === 'open_prev').length;

  const [pendingLeaves, pendingOvertimes, pendingCorrections, latestRunByBranch, nextHoliday] =
    await Promise.all([
      filterBranchId
        ? db.get<{ c: number }>(
            `SELECT COUNT(*) as c FROM leave_requests r JOIN employees e ON e.id = r.employee_id WHERE r.status = 'pending' AND e.branch_id = ?`,
            [filterBranchId]
          )
        : db.get<{ c: number }>("SELECT COUNT(*) as c FROM leave_requests WHERE status = 'pending'"),
      filterBranchId
        ? db.get<{ c: number }>(
            `SELECT COUNT(*) as c FROM overtime_requests r JOIN employees e ON e.id = r.employee_id WHERE r.status = 'pending' AND e.branch_id = ?`,
            [filterBranchId]
          )
        : db.get<{ c: number }>(
            "SELECT COUNT(*) as c FROM overtime_requests WHERE status = 'pending'"
          ),
      filterBranchId
        ? db.get<{ c: number }>(
            `SELECT COUNT(*) as c FROM time_correction_requests r JOIN employees e ON e.id = r.employee_id WHERE r.status = 'pending' AND e.branch_id = ?`,
            [filterBranchId]
          )
        : db.get<{ c: number }>(
            "SELECT COUNT(*) as c FROM time_correction_requests WHERE status = 'pending'"
          ),
      db.all<PayrollRun & { item_count: number; pending_count: number }>(
        `SELECT pr.*,
          (SELECT COUNT(*) FROM payroll_items pi WHERE pi.payroll_run_id = pr.id) AS item_count,
          (SELECT COUNT(*) FROM payroll_items pi WHERE pi.payroll_run_id = pr.id AND pi.is_adjusted = 0) AS pending_count
         FROM payroll_runs pr
         WHERE pr.id IN (SELECT MAX(id) FROM payroll_runs GROUP BY branch_id)`
      ),
      db.get<Holiday>(
        'SELECT * FROM holidays WHERE holiday_date >= ? ORDER BY holiday_date ASC LIMIT 1',
        [today]
      ),
    ]);

  const latestRunMap = new Map<number, PayrollRun & { item_count: number; pending_count: number }>();
  for (const r of latestRunByBranch) {
    if (r.branch_id) latestRunMap.set(r.branch_id, r);
  }

  const branchSummaries = allBranches.map((br) => {
    const brEmps = allActiveEmployees.filter((e) => e.branch_id === br.id);
    const brLogs = allTodayLogs.filter((l) => l.branch_id === br.id);
    const lr = latestRunMap.get(br.id) ?? null;
    return {
      id: br.id,
      name: br.name,
      business_name: br.business_name,
      address: br.address,
      active_employees: brEmps.length,
      clocked_in: brLogs.filter((l) => l.status === 'Clocked In' || l.status === 'On Break').length,
      late_today: brLogs.filter((l) => l.late_minutes > 0).length,
      latest_run: lr
        ? {
            id: lr.id,
            period_start: lr.period_start,
            period_end: lr.period_end,
            status: lr.status,
            total_net: lr.total_net,
            item_count: lr.item_count,
            pending_count: lr.pending_count,
          }
        : null,
    };
  });

  const latestPayroll = filterBranchId
    ? latestRunMap.get(filterBranchId) ?? null
    : (await db.get<PayrollRun>('SELECT * FROM payroll_runs ORDER BY id DESC LIMIT 1')) ?? null;

  const latestPayrollNet = filterBranchId
    ? latestPayroll?.total_net ?? 0
    : round2(branchSummaries.reduce((sum, b) => sum + (b.latest_run?.total_net ?? 0), 0));

  return c.json({
    today,
    cutoff: { start: cutoffStart, end: cutoffEnd },
    nextHoliday: nextHoliday ?? null,
    branchSummaries,
    stats: {
      totalEmployees,
      clockedIn,
      onBreak,
      completedToday,
      lateToday,
      undertimeToday,
      openPreviousDays,
      exceptionsCount: exceptions.length,
      pendingRequests:
        (pendingLeaves?.c ?? 0) + (pendingOvertimes?.c ?? 0) + (pendingCorrections?.c ?? 0),
      latestPayrollNet,
    },
    todayLogs,
    todayRoster,
    exceptions: exceptions.slice(0, 15),
    latestPayroll,
  });
});

// --- EMPLOYEES (201 FILE) ---

adminCoreRoutes.get('/employees', async (c) => {
  const rows = await c.get('db').all<Record<string, unknown>>(
    `SELECT e.*, b.name AS branch_name, b.business_name AS business_name
     FROM employees e
     LEFT JOIN branches b ON b.id = e.branch_id
     ORDER BY e.employee_code ASC`
  );
  return c.json({ employees: rows.map((emp) => sanitizeEmployee(emp)) });
});

adminCoreRoutes.post('/employees', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as Partial<Employee>;
  if (!b.employee_code || !b.full_name || !b.position || !b.base_rate || !b.kiosk_pin) {
    return c.json(
      { error: 'Code, Name, Position, Base Rate, and 4-digit PIN are required.' },
      400
    );
  }
  if (!/^\d{4}$/.test(String(b.kiosk_pin).trim())) {
    return c.json({ error: 'Kiosk PIN must be exactly 4 numeric digits.' }, 400);
  }
  if (
    !Number.isFinite(Number(b.base_rate)) ||
    Number(b.base_rate) < 0 ||
    Number(b.allowance_per_cutoff ?? 0) < 0
  ) {
    return c.json({ error: 'Base rate and allowance must be non-negative numbers.' }, 400);
  }
  const db = c.get('db');
  try {
    const defaultBranch = await db.get<{ id: number }>(
      'SELECT id FROM branches ORDER BY id ASC LIMIT 1'
    );
    const resolvedBranchId =
      b.branch_id && Number.isFinite(Number(b.branch_id))
        ? Number(b.branch_id)
        : defaultBranch?.id ?? null;

    const info = await db.run(
      `INSERT INTO employees (
        employee_code, full_name, branch_id, department, position, employment_status,
        hire_date, pay_basis, base_rate, allowance_per_cutoff, rest_days_per_week, annual_factor,
        shift_start, shift_end, sss_no, philhealth_no, pagibig_no,
        has_sss, has_philhealth, has_pagibig, tin_no,
        email, phone, vl_credits, sl_credits, sil_credits, kiosk_pin, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        b.employee_code.trim(),
        b.full_name.trim(),
        resolvedBranchId,
        b.department?.trim() ?? '',
        b.position.trim(),
        b.employment_status ?? 'Regular',
        b.hire_date ?? toPhtDate(),
        b.pay_basis ?? 'daily',
        Number(b.base_rate),
        Number(b.allowance_per_cutoff ?? 0),
        Number(b.rest_days_per_week) === 2 ? 2 : 1,
        resolveAnnualFactor(b.annual_factor),
        b.shift_start ?? '09:00',
        b.shift_end ?? '18:00',
        b.sss_no ?? '',
        b.philhealth_no ?? '',
        b.pagibig_no ?? '',
        b.has_sss ? 1 : 0,
        b.has_philhealth ? 1 : 0,
        b.has_pagibig ? 1 : 0,
        b.tin_no ?? '',
        b.email ?? '',
        b.phone ?? '',
        Number(b.vl_credits ?? 5),
        Number(b.sl_credits ?? 5),
        Number(b.sil_credits ?? 5),
        hashPin(String(b.kiosk_pin).trim()),
        b.is_active ?? 1,
      ]
    );
    const created = await db.get<Record<string, unknown>>(
      'SELECT * FROM employees WHERE id = ?',
      [info.lastInsertRowid]
    );
    return c.json({ employee: sanitizeEmployee(created) }, 201);
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
});

adminCoreRoutes.put('/employees/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const db = c.get('db');
  const existing = await db.get<{ id: number; kiosk_pin: string }>(
    'SELECT id, kiosk_pin FROM employees WHERE id = ?',
    [id]
  );
  if (!existing) return c.json({ error: 'Employee not found.' }, 404);

  const b = (await c.req.json().catch(() => ({}))) as Partial<Employee>;
  const rawPin = b.kiosk_pin !== undefined ? String(b.kiosk_pin).trim() : '';
  let nextPinHash = existing.kiosk_pin;
  if (rawPin.length > 0) {
    if (!/^\d{4}$/.test(rawPin)) {
      return c.json({ error: 'Kiosk PIN must be exactly 4 numeric digits.' }, 400);
    }
    nextPinHash = hashPin(rawPin);
  }
  if (
    !Number.isFinite(Number(b.base_rate ?? 0)) ||
    Number(b.base_rate ?? 0) < 0 ||
    Number(b.allowance_per_cutoff ?? 0) < 0
  ) {
    return c.json({ error: 'Base rate and allowance must be non-negative numbers.' }, 400);
  }

  try {
    const defaultBranch = await db.get<{ id: number }>(
      'SELECT id FROM branches ORDER BY id ASC LIMIT 1'
    );
    const resolvedBranchId =
      b.branch_id && Number.isFinite(Number(b.branch_id))
        ? Number(b.branch_id)
        : defaultBranch?.id ?? null;

    await db.run(
      `UPDATE employees SET
        employee_code = ?, full_name = ?, branch_id = ?, department = ?, position = ?,
        employment_status = ?, hire_date = ?, pay_basis = ?, base_rate = ?,
        allowance_per_cutoff = ?, rest_days_per_week = ?, annual_factor = ?, shift_start = ?, shift_end = ?,
        sss_no = ?, philhealth_no = ?, pagibig_no = ?,
        has_sss = ?, has_philhealth = ?, has_pagibig = ?, tin_no = ?,
        email = ?, phone = ?, vl_credits = ?, sl_credits = ?, sil_credits = ?,
        kiosk_pin = ?, is_active = ?
      WHERE id = ?`,
      [
        b.employee_code?.trim() ?? '',
        b.full_name?.trim() ?? '',
        resolvedBranchId,
        b.department?.trim() ?? '',
        b.position?.trim() ?? '',
        b.employment_status ?? 'Regular',
        b.hire_date ?? toPhtDate(),
        b.pay_basis ?? 'daily',
        Number(b.base_rate ?? 0),
        Number(b.allowance_per_cutoff ?? 0),
        Number(b.rest_days_per_week) === 2 ? 2 : 1,
        resolveAnnualFactor(b.annual_factor),
        b.shift_start ?? '09:00',
        b.shift_end ?? '18:00',
        b.sss_no ?? '',
        b.philhealth_no ?? '',
        b.pagibig_no ?? '',
        b.has_sss ? 1 : 0,
        b.has_philhealth ? 1 : 0,
        b.has_pagibig ? 1 : 0,
        b.tin_no ?? '',
        b.email ?? '',
        b.phone ?? '',
        Number(b.vl_credits ?? 5),
        Number(b.sl_credits ?? 5),
        Number(b.sil_credits ?? 5),
        nextPinHash,
        Number(b.is_active ?? 1),
        id,
      ]
    );
    const updated = await db.get<Record<string, unknown>>(
      'SELECT * FROM employees WHERE id = ?',
      [id]
    );
    return c.json({ employee: sanitizeEmployee(updated) });
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
});

adminCoreRoutes.patch('/employees/:id/pin', async (c) => {
  const id = Number(c.req.param('id'));
  const { kiosk_pin } = (await c.req.json().catch(() => ({}))) as { kiosk_pin?: string };
  const cleanPin = String(kiosk_pin ?? '').trim();
  if (!/^\d{4}$/.test(cleanPin)) {
    return c.json({ error: 'Kiosk PIN must be exactly 4 numeric digits.' }, 400);
  }
  const db = c.get('db');
  const existing = await db.get<{ id: number; full_name: string }>(
    'SELECT id, full_name FROM employees WHERE id = ?',
    [id]
  );
  if (!existing) return c.json({ error: 'Employee not found.' }, 404);
  await db.run('UPDATE employees SET kiosk_pin = ? WHERE id = ?', [hashPin(cleanPin), id]);
  return c.json({ ok: true, message: `Kiosk PIN updated for ${existing.full_name}.` });
});

adminCoreRoutes.delete('/employees/:id', async (c) => {
  await c.get('db').run('DELETE FROM employees WHERE id = ?', [Number(c.req.param('id'))]);
  return c.json({ ok: true });
});

// --- DTR / ATTENDANCE & PUNCH PHOTOS ---

adminCoreRoutes.get('/attendance', async (c) => {
  const db = c.get('db');
  const start = c.req.query('start');
  const end = c.req.query('end');
  const employee_id = c.req.query('employee_id');
  const branch_id = c.req.query('branch_id');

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
  if (branch_id && Number(branch_id) > 0) {
    conditions.push('(e.branch_id = ? OR a.punch_branch_id = ?)');
    params.push(Number(branch_id), Number(branch_id));
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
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

  const [logs, approved_ot, settings] = await Promise.all([
    db.all(
      `SELECT a.*, e.full_name as employee_name, e.employee_code, e.department, e.position,
              e.branch_id, b.name AS branch_name, pb.name AS punch_branch_name
       FROM attendance_logs a
       JOIN employees e ON e.id = a.employee_id
       LEFT JOIN branches b ON b.id = e.branch_id
       LEFT JOIN branches pb ON pb.id = a.punch_branch_id
       ${where}
       ORDER BY a.work_date DESC, e.full_name ASC`,
      params
    ),
    db.all(
      `SELECT employee_id, work_date, SUM(hours) as hours
       FROM overtime_requests
       WHERE ${otConditions.join(' AND ')}
       GROUP BY employee_id, work_date`,
      otParams
    ),
    getSettings(db),
  ]);

  return c.json({
    logs,
    approved_ot,
    policy: {
      auto_deduct_break: Boolean(settings.auto_deduct_break),
      require_approved_ot: Boolean(settings.require_approved_ot),
      allowed_break_minutes: settings.allowed_break_minutes,
    },
  });
});

adminCoreRoutes.get('/punch-photo', async (c) => {
  const key = (c.req.query('key') ?? '').trim();
  if (!key || !isValidPhotoKey(key)) {
    return c.json({ error: 'Invalid photo key.' }, 400);
  }
  const item = await c.get('photos').get(key);
  if (!item) return c.json({ error: 'Punch photo not found.' }, 404);
  const copy = new Uint8Array(item.data.byteLength);
  copy.set(item.data);
  return new Response(copy.buffer, {
    headers: {
      'Content-Type': item.contentType,
      'Cache-Control': 'private, max-age=3600',
    },
  });
});

adminCoreRoutes.put('/attendance/:id/undertime', async (c) => {
  const id = Number(c.req.param('id'));
  const db = c.get('db');
  const log = await db.get<AttendanceLog>('SELECT * FROM attendance_logs WHERE id = ?', [id]);
  if (!log) return c.json({ error: 'Attendance log not found.' }, 404);
  if ((log.undertime_minutes ?? 0) <= 0) {
    return c.json({ error: 'This attendance log has no undertime recorded.' }, 400);
  }
  if (await isRangeInFinalizedPayroll(db, log.work_date, log.work_date)) {
    return c.json(
      { error: 'Cannot modify undertime review — this date falls within a finalized payroll cutoff.' },
      409
    );
  }

  const body = (await c.req.json().catch(() => ({}))) as {
    early_out_status?: string;
    charge_leave_type?: string | null;
    hr_discipline_note?: string;
  };
  const nextStatus =
    body.early_out_status === 'approved' || body.early_out_status === 'unapproved'
      ? body.early_out_status
      : 'unreviewed';
  const nextLeaveType =
    body.charge_leave_type === 'VL' ||
    body.charge_leave_type === 'SL' ||
    body.charge_leave_type === 'SIL'
      ? body.charge_leave_type
      : null;
  const note = String(body.hr_discipline_note ?? '').trim().slice(0, 500);

  const [emp, settings] = await Promise.all([
    db.get<Employee>('SELECT * FROM employees WHERE id = ?', [log.employee_id]),
    getSettings(db),
  ]);
  if (!emp) return c.json({ error: 'Employee not found.' }, 404);

  const stdHours = settings.standard_hours_per_day || 8;
  const colFor = (lt: string | null | undefined) =>
    lt === 'VL' ? 'vl_credits' : lt === 'SL' ? 'sl_credits' : lt === 'SIL' ? 'sil_credits' : null;

  const prevLeaveType = log.undertime_leave_type ?? null;
  const prevHours = Number(log.undertime_leave_hours ?? 0);
  const prevCreditDays = prevLeaveType && prevHours > 0 ? round2(prevHours / stdHours) : 0;

  const nextHours = nextLeaveType ? round2(log.undertime_minutes / 60) : 0;
  const nextCreditDays = nextLeaveType ? round2(nextHours / stdHours) : 0;

  if (nextLeaveType) {
    const col = colFor(nextLeaveType)!;
    const currentBalance = Number(emp[col] ?? 0);
    const effectiveBalance =
      prevLeaveType === nextLeaveType ? round2(currentBalance + prevCreditDays) : currentBalance;
    if (nextCreditDays > effectiveBalance + 0.001) {
      return c.json(
        {
          error: `Insufficient ${nextLeaveType} credits: requires ${nextCreditDays}d (${nextHours}h), available ${effectiveBalance}d.`,
        },
        400
      );
    }
  }

  const stmts: Array<{ sql: string; args: (string | number | null)[] }> = [];
  if (prevLeaveType && prevCreditDays > 0) {
    const prevCol = colFor(prevLeaveType);
    if (prevCol) {
      stmts.push({
        sql: `UPDATE employees SET ${prevCol} = ROUND(${prevCol} + ?, 3) WHERE id = ?`,
        args: [prevCreditDays, emp.id],
      });
    }
  }
  if (nextLeaveType && nextCreditDays > 0) {
    const nextCol = colFor(nextLeaveType)!;
    stmts.push({
      sql: `UPDATE employees SET ${nextCol} = MAX(0, ROUND(${nextCol} - ?, 3)) WHERE id = ?`,
      args: [nextCreditDays, emp.id],
    });
  }
  stmts.push({
    sql: `UPDATE attendance_logs
          SET early_out_status = ?, undertime_leave_type = ?, undertime_leave_hours = ?, hr_discipline_note = ?
          WHERE id = ?`,
    args: [nextStatus, nextLeaveType, nextHours, note, id],
  });

  await db.batch(stmts);
  const updated = await db.get<AttendanceLog>('SELECT * FROM attendance_logs WHERE id = ?', [id]);
  const updatedEmp = await db.get<Employee>('SELECT * FROM employees WHERE id = ?', [emp.id]);
  return c.json({
    log: updated,
    credits: updatedEmp
      ? {
          vl_credits: updatedEmp.vl_credits,
          sl_credits: updatedEmp.sl_credits,
          sil_credits: updatedEmp.sil_credits,
        }
      : undefined,
  });
});

adminCoreRoutes.put('/attendance/:id', (c) =>
  c.json(
    {
      error:
        'Direct DTR editing is disabled. Employees must submit a DTR correction request with proof for approval.',
    },
    403
  )
);

// --- REQUESTS & APPROVALS ---

async function isRangeInFinalizedPayroll(
  db: ReturnType<AppContext['get']> extends never ? never : import('../tursoDb.ts').TursoDb,
  startDate: string,
  endDate: string = startDate
): Promise<boolean> {
  const row = await db.get<{ id: number }>(
    `SELECT id FROM payroll_runs
     WHERE status = 'finalized' AND period_start <= ? AND period_end >= ?
     LIMIT 1`,
    [endDate, startDate]
  );
  return Boolean(row);
}

adminCoreRoutes.get('/requests', async (c) => {
  const db = c.get('db');
  const [leaves, overtimes, corrections, finalized_ranges] = await Promise.all([
    db.all(
      `SELECT l.*, e.full_name as employee_name, e.department, e.position
       FROM leave_requests l
       JOIN employees e ON e.id = l.employee_id
       ORDER BY l.id DESC`
    ),
    db.all(
      `SELECT o.*, e.full_name as employee_name, e.department, e.position
       FROM overtime_requests o
       JOIN employees e ON e.id = o.employee_id
       ORDER BY o.id DESC`
    ),
    db.all(
      `SELECT c.*, e.full_name as employee_name, e.department, e.position
       FROM time_correction_requests c
       JOIN employees e ON e.id = c.employee_id
       ORDER BY c.id DESC`
    ),
    db.all("SELECT period_start, period_end FROM payroll_runs WHERE status = 'finalized'"),
  ]);
  return c.json({ leaves, overtimes, corrections, finalized_ranges });
});

adminCoreRoutes.patch('/leaves/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const { status } = (await c.req.json().catch(() => ({}))) as {
    status?: 'approved' | 'rejected' | 'pending';
  };
  if (status !== 'approved' && status !== 'rejected' && status !== 'pending') {
    return c.json({ error: 'Invalid status.' }, 400);
  }
  const db = c.get('db');
  const leave = await db.get<{
    id: number;
    employee_id: number;
    leave_type: string;
    start_date: string;
    end_date: string;
    days: number;
    status: string;
  }>('SELECT * FROM leave_requests WHERE id = ?', [id]);
  if (!leave) return c.json({ error: 'Leave request not found.' }, 404);

  if (status === 'pending' && (await isRangeInFinalizedPayroll(db, leave.start_date, leave.end_date))) {
    return c.json(
      { error: 'Cannot revoke — this leave falls within a finalized payroll cutoff.' },
      409
    );
  }

  const stmts: Array<{ sql: string; args: (string | number)[] }> = [
    { sql: 'UPDATE leave_requests SET status = ? WHERE id = ?', args: [status, id] },
  ];
  if (leave.status === 'pending' && status === 'approved') {
    const col =
      leave.leave_type === 'VL'
        ? 'vl_credits'
        : leave.leave_type === 'SL'
          ? 'sl_credits'
          : leave.leave_type === 'SIL'
            ? 'sil_credits'
            : null;
    if (col) {
      stmts.push({
        sql: `UPDATE employees SET ${col} = MAX(0, ${col} - ?) WHERE id = ?`,
        args: [leave.days, leave.employee_id],
      });
    }
  }
  if (leave.status === 'approved' && status === 'pending') {
    const col =
      leave.leave_type === 'VL'
        ? 'vl_credits'
        : leave.leave_type === 'SL'
          ? 'sl_credits'
          : leave.leave_type === 'SIL'
            ? 'sil_credits'
            : null;
    if (col) {
      stmts.push({
        sql: `UPDATE employees SET ${col} = ${col} + ? WHERE id = ?`,
        args: [leave.days, leave.employee_id],
      });
    }
  }
  await db.batch(stmts);
  const empRow = await db.get<{ full_name: string }>('SELECT full_name FROM employees WHERE id = ?', [
    leave.employee_id,
  ]);
  const verb =
    status === 'approved' ? 'Approved' : status === 'rejected' ? 'Rejected' : 'Reopened';
  await logAudit(c, {
    category: 'approvals',
    action: `leave.${status}`,
    entityType: 'leave_request',
    entityId: id,
    summary: `${verb} ${leave.days}-day ${leave.leave_type} leave for ${empRow?.full_name ?? `employee #${leave.employee_id}`} (${leave.start_date} to ${leave.end_date})`,
    details: {
      employee_name: empRow?.full_name ?? null,
      leave_type: leave.leave_type,
      days: leave.days,
      previous_status: leave.status,
      new_status: status,
      start_date: leave.start_date,
      end_date: leave.end_date,
    },
  });
  return c.json({ ok: true });
});

adminCoreRoutes.patch('/overtimes/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const { status } = (await c.req.json().catch(() => ({}))) as {
    status?: 'approved' | 'rejected' | 'pending';
  };
  if (status !== 'approved' && status !== 'rejected' && status !== 'pending') {
    return c.json({ error: 'Invalid status.' }, 400);
  }
  const db = c.get('db');
  const ot = await db.get<{
    id: number;
    employee_id: number;
    hours: number;
    work_date: string;
    status: string;
  }>('SELECT id, employee_id, hours, work_date, status FROM overtime_requests WHERE id = ?', [id]);
  if (!ot) return c.json({ error: 'Overtime request not found.' }, 404);
  if (status === 'pending' && (await isRangeInFinalizedPayroll(db, ot.work_date))) {
    return c.json(
      { error: 'Cannot revoke — this overtime date falls within a finalized payroll cutoff.' },
      409
    );
  }
  await db.run('UPDATE overtime_requests SET status = ? WHERE id = ?', [status, id]);
  const empRow = await db.get<{ full_name: string }>('SELECT full_name FROM employees WHERE id = ?', [
    ot.employee_id,
  ]);
  const verb =
    status === 'approved' ? 'Approved' : status === 'rejected' ? 'Rejected' : 'Reopened';
  await logAudit(c, {
    category: 'approvals',
    action: `overtime.${status}`,
    entityType: 'overtime_request',
    entityId: id,
    summary: `${verb} ${ot.hours}h overtime request for ${empRow?.full_name ?? `employee #${ot.employee_id}`} (${ot.work_date})`,
    details: {
      employee_name: empRow?.full_name ?? null,
      hours: ot.hours,
      work_date: ot.work_date,
      previous_status: ot.status,
      new_status: status,
    },
  });
  return c.json({ ok: true });
});

adminCoreRoutes.patch('/corrections/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const { status } = (await c.req.json().catch(() => ({}))) as {
    status?: 'approved' | 'rejected' | 'pending';
  };
  if (status !== 'approved' && status !== 'rejected' && status !== 'pending') {
    return c.json({ error: 'Invalid status.' }, 400);
  }
  const db = c.get('db');
  const corr = await db.get<{
    id: number;
    employee_id: number;
    work_date: string;
    field: string;
    requested_time: string;
    reason: string;
    status: string;
  }>('SELECT * FROM time_correction_requests WHERE id = ?', [id]);
  if (!corr) return c.json({ error: 'Time correction request not found.' }, 404);
  if (
    (status === 'pending' || status === 'approved') &&
    (await isRangeInFinalizedPayroll(db, corr.work_date))
  ) {
    return c.json(
      { error: 'Cannot modify — this DTR date falls within a finalized payroll cutoff.' },
      409
    );
  }

  await db.run('UPDATE time_correction_requests SET status = ? WHERE id = ?', [status, id]);

  if (corr.status === 'pending' && status === 'approved') {
    const emp = await db.get<Employee>('SELECT * FROM employees WHERE id = ?', [corr.employee_id]);
    if (emp) {
      const settings = await getSettings(db);
      const existing = await db.get<AttendanceLog>(
        'SELECT * FROM attendance_logs WHERE employee_id = ? AND work_date = ?',
        [corr.employee_id, corr.work_date]
      );
      let timeIn = existing?.time_in ?? null;
      let breakOut = existing?.break_out ?? null;
      let breakIn = existing?.break_in ?? null;
      let timeOut = existing?.time_out ?? null;

      let targetIso: string | null = null;
      if (corr.field !== 'clear_time_out' && corr.requested_time) {
        const [y, m, d] = corr.work_date.split('-').map(Number);
        const [hh, mm] = corr.requested_time.split(':').map(Number);
        let ms = Date.UTC(y, m - 1, d, hh - 8, mm, 0, 0);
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

      const effectiveShift = await getEffectiveShift(db, emp, corr.work_date);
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
        await db.run(
          `INSERT INTO attendance_logs (
            employee_id, punch_branch_id, work_date, time_in, break_out, break_in, time_out,
            break_minutes, regular_hours, overtime_hours, night_diff_hours, overtime_night_diff_hours,
            late_minutes, undertime_minutes, status, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            corr.employee_id,
            emp.branch_id ?? null,
            corr.work_date,
            timeIn,
            breakOut,
            breakIn,
            timeOut,
            metrics.break_minutes,
            metrics.regular_hours,
            metrics.overtime_hours,
            metrics.night_diff_hours,
            metrics.overtime_night_diff_hours,
            metrics.late_minutes,
            metrics.undertime_minutes,
            metrics.status,
            auditNote,
          ]
        );
      } else {
        await db.run(
          `UPDATE attendance_logs
           SET time_in = ?, break_out = ?, break_in = ?, time_out = ?,
               break_minutes = ?, regular_hours = ?, overtime_hours = ?,
               night_diff_hours = ?, overtime_night_diff_hours = ?, late_minutes = ?, undertime_minutes = ?,
               status = ?, notes = ?
           WHERE id = ?`,
          [
            timeIn,
            breakOut,
            breakIn,
            timeOut,
            metrics.break_minutes,
            metrics.regular_hours,
            metrics.overtime_hours,
            metrics.night_diff_hours,
            metrics.overtime_night_diff_hours,
            metrics.late_minutes,
            metrics.undertime_minutes,
            metrics.status,
            auditNote,
            existing.id,
          ]
        );
      }
    }
  }

  const empRow = await db.get<{ full_name: string }>('SELECT full_name FROM employees WHERE id = ?', [
    corr.employee_id,
  ]);
  const verb =
    status === 'approved' ? 'Approved' : status === 'rejected' ? 'Rejected' : 'Reopened';
  await logAudit(c, {
    category: 'approvals',
    action: `correction.${status}`,
    entityType: 'time_correction_request',
    entityId: id,
    summary: `${verb} ${corr.field}${corr.requested_time ? ` (${corr.requested_time})` : ''} correction for ${empRow?.full_name ?? `employee #${corr.employee_id}`} (${corr.work_date})`,
    details: {
      employee_name: empRow?.full_name ?? null,
      field: corr.field,
      requested_time: corr.requested_time,
      work_date: corr.work_date,
      previous_status: corr.status,
      new_status: status,
    },
  });

  return c.json({ ok: true });
});

// --- CLOUD SYSTEM INFO, JSON BACKUP & RESET ---

adminCoreRoutes.get('/system/info', async (c) => {
  const origin = new URL(c.req.url).origin;
  const photoBackend = c.get('photoBackend');
  return c.json({
    local_url: origin,
    lan_url: origin,
    lan_ip: null,
    port: 443,
    db_size_bytes: 0,
    backup_count: 0,
    last_backup: null,
    backup_dir: `Turso Cloud DB (${photoBackend === 'r2' ? 'Cloudflare R2' : 'Turso'} photo storage)`,
  });
});

adminCoreRoutes.get('/system/backup', async (c) => {
  const db = c.get('db');
  const [settings, branches, departments, employees, attendance_logs, schedules, payroll_runs] =
    await Promise.all([
      db.all('SELECT * FROM settings'),
      db.all('SELECT * FROM branches'),
      db.all('SELECT * FROM departments'),
      db.all('SELECT * FROM employees'),
      db.all('SELECT * FROM attendance_logs'),
      db.all('SELECT * FROM shift_schedules'),
      db.all('SELECT * FROM payroll_runs'),
    ]);
  const payload = JSON.stringify(
    {
      exported_at: new Date().toISOString(),
      settings,
      branches,
      departments,
      employees: employees.map((e) => sanitizeEmployee(e)),
      attendance_logs,
      schedules,
      payroll_runs,
    },
    null,
    2
  );
  return new Response(payload, {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="flow-hris-backup-${toPhtDate()}.json"`,
    },
  });
});

adminCoreRoutes.post('/system/restore', (c) =>
  c.json(
    {
      error:
        'Binary .db restore is only available in local offline mode. On Cloudflare + Turso, use Turso point-in-time recovery.',
    },
    400
  )
);

adminCoreRoutes.post('/system/reset-demo', async (c) => {
  const { password } = (await c.req.json().catch(() => ({}))) as { password?: string };
  if (!password) {
    return c.json({ error: 'Enter your Admin password to confirm reset.' }, 400);
  }
  const db = c.get('db');
  const curAdmin = c.get('admin')!;
  const admin = await db.get<{ id: number; password_hash: string }>(
    'SELECT id, password_hash FROM admins WHERE id = ?',
    [curAdmin.adminId]
  );
  if (!admin || !verifyPassword(password, admin.password_hash)) {
    return c.json({ error: 'Incorrect Admin password.' }, 401);
  }

  await db.batch([
    { sql: 'DELETE FROM payroll_items' },
    { sql: 'DELETE FROM payroll_runs' },
    { sql: 'DELETE FROM time_correction_requests' },
    { sql: 'DELETE FROM overtime_requests' },
    { sql: 'DELETE FROM leave_requests' },
    { sql: 'DELETE FROM shift_schedules' },
    { sql: 'DELETE FROM attendance_logs' },
    { sql: 'DELETE FROM punch_photos' },
    { sql: 'DELETE FROM employees' },
  ]);

  return c.json({
    ok: true,
    backup_file: null,
    message: 'Operational records cleared in Turso. Settings, Branches, and Admin account were preserved.',
  });
});

import type { AppContext } from '../edgeContext.ts';
