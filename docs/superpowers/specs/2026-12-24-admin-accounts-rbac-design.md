# Admin Accounts & Tab-Based Access Control (RBAC) — Design Doc

**Date:** 2026-12-24
**Scope:** Project (multi-file: dual-backend DB schema, auth & route guards, login UI, sidebar filtering, new Administrator tab)

## 1. Intent & Why

Currently, Flow-HRIS has a single shared admin login (`username: 'admin'`, password-only modal) giving full access to every section of the Admin Portal. The business needs separate logins for different people — such as staff assigned to **Payroll**, staff assigned to **DTR**, and the **Owner** — so each person only sees and accesses the sections assigned to them. A main **Administrator** account manages all accounts and their tab permissions from a dedicated **Administrator** tab in the Admin Portal sidebar.

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- Support multiple admin portal accounts with individual `username`, `full_name`, and password.
- Add `role` (`'superadmin' | 'staff'`), `permissions_json` (JSON array of allowed tab IDs), and `is_active` (`0 | 1`) to the existing `admins` table across **both** backends (local Express/SQLite and Cloudflare Worker/Hono/Turso).
- Migrate existing `admin` account seamlessly to `role = 'superadmin'` with all permissions — zero lockout risk on upgrade.
- Add a dedicated **Administrator** sidebar tab (visible only to `superadmin`) to create accounts, edit full name / active status / assigned tabs, apply quick role presets (*Payroll Staff*, *DTR / Timekeeper*, *Owner*, *Full Access*), reset passwords, and delete non-current accounts.
- Update `AdminLoginModal.tsx` to include a **Username** field alongside Password.
- Filter sidebar tabs and landing tab in `AdminPortal.tsx` to only what the logged-in account is allowed to access.
- Enforce permissions on the **backend** for every protected admin API route across both Express (`server/index.ts`) and Hono (`server/routes/*.ts`), returning `403 Forbidden` when an account lacks access.
- Make permission changes and account deactivation take effect immediately (even on active sessions).

### Non-Goals (deferred to future iterations)
- Branch-scoped access restrictions (accounts see all branches within their allowed tabs).
- Split read-only vs. edit/write permissions per tab (tab access grants full capability of that tab).
- Separate `admin_roles` DB table with editable reusable roles (using UI quick-fill presets instead).
- Per-account audit log of who performed each payroll/DTR mutation (can be added later if needed).
- Kiosk employee PIN authentication changes (kiosk remains completely unchanged).

### Anti-Goals (would make this a failure)
- **Locking out the last active superadmin** — backend must prevent deleting, disabling, or demoting the last active `superadmin` account (and prevent a superadmin from deleting/disabling themselves).
- **UI-only security** — hiding a sidebar tab without enforcing `403` on the backend API is unacceptable.
- **Backend drift** — implementing on Express/SQLite only and forgetting Hono/Turso (or vice versa).
- **Breaking existing sessions or default `admin` login** — existing admin password must keep working, and leaving username blank or typing `admin` still logs in as `admin` (wait: see Builder Call below on blank vs required username).

## 3. Constraints
- **Dual backends must stay in parity:**
  - Local Node/Express + `node:sqlite`: `server/db.ts`, `server/index.ts`
  - Cloudflare Worker/Hono + Turso: `server/tursoDb.ts`, `server/edgeContext.ts`, `server/routes/adminCore.ts`, `server/routes/adminConfig.ts`, `server/routes/adminPayroll.ts`
- **Database migrations:**
  - SQLite: append version `13` to `MIGRATIONS` in `server/db.ts` using `ensureColumn(...)`.
  - Turso: add idempotent `ensureTursoColumn` checks in `server/tursoDb.ts` (and include the new columns in `CREATE TABLE IF NOT EXISTS admins`).
- **Session validation:** Read current `role`, `permissions_json`, `is_active`, and `full_name` from `admins` on authenticated requests (or join `admin_sessions` with `admins` on Turso), so disabling an account or changing its tabs takes effect immediately without waiting for 12-hour token expiry.
- **Password hashing:** Reuse existing `hashPassword` / `verifyPassword` (`scrypt`) in both backends.
- **UI conventions:** Match existing Tailwind CSS variable theme (`--canvas`, `--sidebar`, `--surface`, `--accent`, `--border`, `--ink`, `--ok`, `--warn`, `--danger`), light/dark mode, responsive layout (44px tap targets on mobile), and `ConfirmDialog` / `NotificationBanner` components.

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Status |
|---|---|---|---|
| **A. Per-account tab checkboxes (`role` + `permissions_json` on `admins`)** | Extend existing `admins` table with `role`, `permissions_json`, `is_active`. UI quick-fill presets (*Payroll*, *DTR*, *Owner*). Enforce via middleware on both backends. | Simplest, zero extra tables, matches exact need. Minor repetition only if managing 20+ identical accounts. | **Chosen** |
| **B. Separate `admin_roles` table** | Reusable named roles linked via foreign key to `admins`. | Better for dozens of managers sharing one evolving role, but extra schema/CRUD across two DB backends is overkill for a small team. | Rejected |
| **C. Tab + Read/Write matrix** | Separate view and edit toggles per tab. | Enables read-only auditors, but doubles UI matrix and splits every GET vs mutating route guard. Deferred unless needed. | Rejected |

User also specified placing account management in a dedicated **Administrator** tab in the sidebar (rather than inside Settings) for cleaner organization.

## 5. Design Details

### 5.1 Shared Permission Vocabulary (`server/types.ts`)
Add shared constants and types used by both backends and the React frontend:

```ts
export type AdminRole = 'superadmin' | 'staff';

export type AdminPermission =
  | 'dashboard'
  | 'employees'
  | 'schedules'
  | 'dtr'
  | 'payroll'
  | 'approvals'
  | 'holidays'
  | 'settings';

export const ALL_ADMIN_PERMISSIONS: readonly AdminPermission[] = [
  'dashboard',
  'employees',
  'schedules',
  'dtr',
  'payroll',
  'approvals',
  'holidays',
  'settings',
];

export interface AdminProfile {
  id: number;
  username: string;
  fullName: string;
  role: AdminRole;
  permissions: AdminPermission[];
  isActive: boolean;
}
```

- `superadmin` implicitly has all `ALL_ADMIN_PERMISSIONS` plus exclusive access to the **Administrator** tab (`admin_accounts` API routes).
- Note: The `administrator` tab is **never** assignable to `'staff'` via `permissions_json`; only `role === 'superadmin'` can see or call `/api/admin/accounts/*`.
- Helper function `hasPermission(admin, perm)`: returns `true` if `admin.role === 'superadmin'`, else `admin.permissions.includes(perm)`.
- Helper `hasAnyPermission(admin, perms)`: returns `true` if `admin.role === 'superadmin'` or `perms.some(p => admin.permissions.includes(p))`.

### 5.2 Quick Presets (UI-only helpers in `AccountsTab.tsx`)
When creating or editing a staff/owner account, provide one-click preset buttons that populate the checkboxes (the Administrator can still toggle individual boxes afterward):
- **Payroll** → `['dashboard', 'payroll', 'dtr', 'holidays']` (role: `'staff'`)
- **DTR** → `['dashboard', 'dtr', 'schedules', 'approvals']` (role: `'staff'`)
- **Owner** → all 8 tabs `['dashboard', 'employees', 'schedules', 'dtr', 'payroll', 'approvals', 'holidays', 'settings']` (role: `'staff'`, or toggleable to `'superadmin'` if the owner should also manage accounts — default Owner preset to `'staff'` with all 8 tabs so account management stays explicitly controlled)
- **Clear All** → `[]`

### 5.3 Database Schema & Migration
Add columns to `admins` (both SQLite migration v13 in `server/db.ts` and Turso schema/migration in `server/tursoDb.ts`):
- `role TEXT NOT NULL DEFAULT 'staff'`
- `permissions_json TEXT NOT NULL DEFAULT '[]'`
- `is_active INTEGER NOT NULL DEFAULT 1`
- `updated_at TEXT NOT NULL DEFAULT (datetime('now'))`

Migration backfill (run once inside migration v13 on SQLite, and idempotently in Turso when promoting an existing DB with no superadmin):
- Promote existing `'admin'` user (or lowest-ID row if `'admin'` doesn't exist) where no `role = 'superadmin'` row exists:
  ```sql
  UPDATE admins
  SET role = 'superadmin',
      permissions_json = '["dashboard","employees","schedules","dtr","payroll","approvals","holidays","settings"]',
      is_active = 1
  WHERE id = (
    SELECT id FROM admins WHERE username = 'admin'
    UNION ALL
    SELECT id FROM admins ORDER BY id ASC LIMIT 1
  )
  AND NOT EXISTS (SELECT 1 FROM admins WHERE role = 'superadmin');
  ```
  (On SQLite/Turso compatibility: compute the target row in JS with two simple `SELECT` queries so there's zero dialect quirk with `UNION ALL` + `LIMIT`.)

### 5.4 Authentication & Session APIs
Update both Express (`server/index.ts`) and Hono (`server/routes/adminCore.ts` + `server/edgeContext.ts`):
- **`POST /api/auth/login`**:
  - Accepts `{ username?: string; password?: string }`.
  - Normalize `username`: `const cleanUser = (username ?? '').trim().toLowerCase() || 'admin';` — case-insensitive username lookup (`LOWER(username) = ?`).
  - Reject if account does not exist, password doesn't match, OR `is_active === 0` (generic error `'Invalid username or password.'` for missing/wrong password, `'This account has been disabled. Contact an administrator.'` when password matches but inactive).
  - Return `{ token, admin: AdminProfile }`.
- **`requireAdmin` middleware**:
  - Looks up live `admins` row by `session.adminId` (Express: in-memory `sessions` map -> `db.prepare('SELECT ... FROM admins WHERE id = ?')`; Hono/Turso: `JOIN admins a ON a.id = s.admin_id`).
  - If session expired OR admin missing OR `a.is_active === 0`: delete session row/entry and return `401`.
  - Attaches live `AdminProfile` (`id`, `username`, `fullName`, `role`, `permissions`, `isActive`) to request context.
- **`GET /api/auth/me`**: returns `{ admin: AdminProfile }`.
- **`POST /api/auth/change-password`**: any logged-in account (superadmin or staff) can change their **own** password with current password verification.
- **New `requirePermission(...perms: AdminPermission[])` & `requireSuperAdmin` middlewares**:
  - Return `403 { error: 'You do not have permission to access this section.' }`.

### 5.5 Account Management API (`/api/admin/accounts`) — `superadmin` ONLY
Implemented identically on both Express (`server/index.ts`) and Hono (`server/routes/adminCore.ts`), all protected by `requireAdmin, requireSuperAdmin`:
- **`GET /api/admin/accounts`**: list all accounts (never returning `password_hash`), ordered by `role DESC, username ASC` (superadmins first).
- **`POST /api/admin/accounts`**: create account.
  - Validates: `username` (required, 3–32 chars, `/^[a-zA-Z0-9._-]+$/`, stored lowercase, unique — `409` if duplicate), `full_name` (required, non-empty), `password` (required, min 6 chars), `role` (`'superadmin' | 'staff'`), `permissions` (filtered to valid `ALL_ADMIN_PERMISSIONS`; ignored/stored as all when `role === 'superadmin'`).
  - Note: a `'staff'` account must have at least 1 permission (return `400` otherwise).
  - Returns `201 { account }`.
- **`PUT /api/admin/accounts/:id`**: update `full_name`, `role`, `permissions`, `is_active`.
  - Safety checks:
    - Cannot set `is_active = false` or demote `role` from `'superadmin'` to `'staff'` on **yourself** (`400`).
    - Cannot disable or demote the **last active superadmin** (`400`).
    - A `'staff'` account must have at least 1 permission (`400`).
  - If `is_active` is set to `false`, immediately purge that account's sessions from `sessions` / `admin_sessions`.
  - Returns `{ account }`.
- **`POST /api/admin/accounts/:id/reset-password`**: superadmin sets a new password (min 6 chars) without needing the old one, and purges that account's existing sessions so the user must sign in again with the new password.
- **`DELETE /api/admin/accounts/:id`**:
  - Cannot delete yourself (`400`).
  - Cannot delete the last active superadmin (`400`).
  - Purges sessions and deletes row from `admins`.

### 5.6 Backend Route Permission Mapping (Both Express & Hono)
Keep shared read-only metadata accessible to any authenticated admin so cross-tab dropdowns never break, while locking down every domain endpoint:

| Endpoint Group | Required Permission | Notes |
|---|---|---|
| `/api/auth/me`, `/api/auth/logout`, `/api/auth/change-password` | `requireAdmin` only | Any signed-in account |
| `GET /api/admin/branches`, `GET /api/admin/departments`, `GET /api/admin/settings`, `GET /api/admin/shift-presets`, `GET /api/admin/holidays` | `requireAdmin` only | Shared read-only config lookups (names, shift presets, holiday dates, company branding for payslips/prints) |
| `GET /api/admin/employees` | `anyOf('employees', 'schedules', 'dtr', 'payroll', 'approvals')` | Needed by employee selectors/tables across operational tabs |
| `GET /api/admin/dashboard` | `requirePermission('dashboard')` | Overview stats & roster |
| `POST/PUT/PATCH/DELETE /api/admin/employees*` | `requirePermission('employees')` | Creating/editing/PIN reset/deleting employees |
| `GET/PUT/POST /api/admin/schedules*`, `POST/PUT/DELETE /api/admin/shift-presets*` | `requirePermission('schedules')` | Shift scheduling & preset management |
| `GET /api/admin/attendance`, `GET /api/admin/punch-photo`, `PUT /api/admin/attendance*` | `anyOf('dtr', 'payroll')` for `GET`; `requirePermission('dtr')` for `PUT` | Payroll may inspect DTR/punches; only DTR modifies undertime review |
| `GET /api/admin/requests` | `anyOf('approvals', 'dashboard')` | Pending badge & Approvals view (wait: if user has neither, frontend skips fetching badge) |
| `PATCH /api/admin/leaves/:id`, `/overtimes/:id`, `/corrections/:id` | `requirePermission('approvals')` | Approve/reject requests |
| `GET/POST/PATCH/DELETE /api/admin/payroll*` | `requirePermission('payroll')` | All payroll runs, items, finalization, deletion |
| `POST/PUT/DELETE /api/admin/holidays*` | `requirePermission('holidays')` | Holiday management |
| `PUT /api/admin/settings`, `POST/PUT/DELETE /api/admin/branches*`, `/departments*` | `requirePermission('settings')` | Company, payroll rules, branches, departments |
| `GET /api/admin/system/info`, `GET /api/admin/system/backup`, `POST /api/admin/system/restore`, `POST /api/admin/system/reset-demo` | `requireSuperAdmin` | Destructive/system-wide operations restricted to Administrator |
| `/api/admin/accounts*` | `requireSuperAdmin` | Account & permission management |

### 5.7 Frontend Changes
1. **`src/components/AdminLoginModal.tsx`**
   - Add a **Username** text input above the Password field (`autoComplete="username"`, placeholder `admin`, lowercase normalization on submit).
   - Focus Username if empty; focus Password otherwise (keep keyboard Escape & Caps Lock detection working).
   - Pass `{ username, password }` to `POST /api/auth/login`.
   - Update `onSuccess` signature to accept `AdminProfile`.
2. **`src/App.tsx`**
   - Update `admin` state type to `AdminProfile | null`.
   - Pass full `admin` object to `<AdminPortal admin={admin} onLockToKiosk={handleLockToKiosk} />`.
   - Add an event/handler (or callback) so if an API returns `401` (e.g., disabled mid-session), the user is bounced cleanly back to the login/kiosk screen.
3. **`src/components/AdminPortal.tsx`**
   - Add `'administrator'` to `AdminTab` with label **Administrator** and `ShieldCheck` / `UserCog` icon in the sidebar (placed right below `Settings` or in a small separated group at the bottom of the nav).
   - Filter `navItems` by `admin.role === 'superadmin'` (all items including `administrator`) or `admin.permissions.includes(item.id)`.
   - On mount/admin change, if the current `tab` is not allowed, automatically switch to the first allowed tab (e.g., a Payroll-only user lands directly on **Payroll** instead of hitting a 403 on Overview).
   - Only call `refreshDash()` when the account has `'dashboard'` permission; skip otherwise so non-dashboard users don't trigger 403 requests.
   - Show the logged-in account's `fullName` and role badge (`Administrator` vs username/role pill) in the sidebar header/footer.
   - Note on `SettingsTab`: hide the dangerous **System & Backup / Restore / Reset Demo** section for non-`superadmin` users (keep `Change My Password` accessible to every logged-in account? Or keep `SettingsTab` gated by `'settings'` while adding a compact "My Password" modal/button in the sidebar footer for staff without `'settings'` permission — see Builder Calls below).
4. **New `src/components/admin/AccountsTab.tsx`**
   - Rendered when `tab === 'administrator'` (and guarded by `admin.role === 'superadmin'`).
   - Account table/cards showing: Full Name, Username, Role badge (`Super Admin` / `Staff`), Status badge (`Active` / `Disabled`), Assigned Tabs chips (compact pills), and Actions (`Edit`, `Reset Password`, `Disable/Enable`, `Delete`).
   - Create / Edit Account modal:
     - Username (locked on edit, editable on create)
     - Full Name
     - Password (create only; min 6 chars, show/hide toggle)
     - Role toggle (`Staff / Custom Access` vs `Administrator (Full Access)`)
     - Quick-fill preset buttons: **Payroll**, **DTR**, **Owner**, **Clear**
     - Checkbox grid of the 8 admin tabs with short 1-line descriptions
     - Disable checkboxes & show note when Role is `Administrator (Full Access)`
   - Reset Password modal (min 6 chars, confirms sessions will be signed out).
   - `ConfirmDialog` for Disable and Delete actions; clear disabled state with tooltip/hint on the current logged-in account or last active superadmin.

## 6. Calls Made / Left to Builder
- **Case-insensitive usernames** stored lowercase (`admin`, `payroll1`, `owner`), trimmed on login and creation.
- **Blank username fallback:** Keeping `username || 'admin'` fallback on `/api/auth/login` avoids breaking any existing scripts/bookmarks, while the modal explicitly shows and requires a username field.
- **Sidebar password change:** Adding a small "Change Password" trigger near Lock/Sign Out in `AdminPortal` sidebar lets staff without the `settings` tab still update their own password.
- **Badge count for non-dashboard accounts:** Accounts with `approvals` permission but not `dashboard` still need the pending badge — builder should either fetch `/api/admin/requests` count lightly or call `refreshDash` only when `'dashboard'` is allowed (and fetch pending count from `/api/admin/requests` when `'approvals'` is allowed).
- **Exact preset defaults:** UI quick-fill presets (*Payroll* = Overview/Payroll/DTR/Holidays; *DTR* = Overview/DTR/Schedules/Approvals; *Owner* = all 8 tabs as `staff`). Administrator can tweak any checkbox after clicking a preset.
