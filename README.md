# FLOW HRIS — Local Time Kiosk & Philippine Payroll

Self-hosted HRIS, PIN Time Kiosk, DTR, Shift Scheduling, Leave/OT Approvals, and Philippine DOLE/BIR/SSS/PhilHealth/Pag-IBIG Payroll app powered by **React 19 + Express 5 + Node built-in SQLite (`node:sqlite`)**.

## Zero-Prerequisite 1-Line Install (Brand-New Windows PC)
Open **PowerShell as Administrator** and paste this single line — it automatically installs **Git** and **Node.js 22 LTS** (via built-in `winget`), clones the repo to `C:\Flow-HRIS`, builds the app, creates the Desktop & Startup shortcuts + LAN firewall rule, and launches FLOW HRIS:

```powershell
irm https://raw.githubusercontent.com/nickob4by/Flow-HRIS/main/scripts/bootstrap.ps1 | iex
```

---

## Manual Install (If Git & Node.js 22+ Are Already Installed)
- **Windows 10 / 11**
- **Node.js 22 LTS or newer** ([nodejs.org](https://nodejs.org/)) — required for `node:sqlite`
- **Git** ([git-scm.com](https://git-scm.com/))

```powershell
git clone https://github.com/nickob4by/Flow-HRIS.git C:\Flow-HRIS
cd C:\Flow-HRIS
powershell -ExecutionPolicy Bypass -File .\scripts\setup.ps1
```

What `setup.ps1` does automatically:
1. Verifies Node.js 22+ is installed
2. Runs `npm ci` and `npm run build`
3. Creates the **FLOW HRIS** Desktop shortcut + Windows Startup auto-start entry
4. Adds the Windows Firewall rule for TCP port `3001` (when run as Administrator)
5. Starts the background server and opens FLOW HRIS in a frameless app window

## First-Time Setup
- **Default Admin Login**: `admin` / `admin123` — change this immediately in **Settings → Admin Password**.
- **Go Live**: Sample employees and DTR logs are pre-seeded for testing. When ready for production, go to **Settings → Reset Demo Data** (a safety backup is automatically saved in `backups/`).
- **LAN Kiosk Access**: Other devices on the same Wi-Fi/LAN can open `http://<SERVER-LAN-IP>:3001` (shown in **Settings → System & LAN Access**).

## Updating a Client Unit
Your SQLite database (`data/hris.db`) and `backups/` are gitignored and preserved across updates. On startup, FLOW HRIS automatically backs up the database and runs any pending versioned migrations in `server/db.ts` (`schema_migrations`) transactionally:

```powershell
cd C:\Flow-HRIS
powershell -ExecutionPolicy Bypass -File .\scripts\update.ps1
```

### Shipping Future Database Schema Changes
When adding new columns or tables in a future update, append a new entry to `MIGRATIONS` in `server/db.ts` (using `ensureColumn(table, col, def)` or `CREATE TABLE IF NOT EXISTS ...`). Existing client units will upgrade automatically on restart with zero data loss.

## Useful Commands
```powershell
npm run dev       # Development mode (Vite + tsx watch)
npm run build     # Production build (client + server bundle)
npm start         # Run production server directly
```
