import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { formatTimePht } from '../../lib/format';
import { ConfirmDialog } from '../ConfirmDialog';
import { NotificationBanner } from '../NotificationBanner';

interface RecalcMetrics {
  break_minutes: number;
  regular_hours: number;
  overtime_hours: number;
  night_diff_hours: number;
  overtime_night_diff_hours: number;
  late_minutes: number;
  undertime_minutes: number;
  status: string;
}

interface RecalcItem {
  id: number;
  employee_id: number;
  employee_name: string;
  employee_code: string;
  work_date: string;
  shift_start: string;
  shift_end: string;
  time_in: string;
  time_out: string;
  in_finalized_payroll: boolean;
  before: RecalcMetrics;
  after: RecalcMetrics;
}

interface RecalcPreview {
  total_scanned: number;
  affected_count: number;
  finalized_count: number;
  items: RecalcItem[];
}

function fmtDiff(label: string, before: number, after: number, unit: string) {
  if (Math.abs((before || 0) - (after || 0)) <= 0.001) return null;
  const dropped = after < before;
  return (
    <span
      key={label}
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium ${
        dropped
          ? 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]'
          : 'border-[var(--info-border)] bg-[var(--info-soft)] text-[var(--info)]'
      }`}
    >
      {label}: {before}
      {unit} → {after}
      {unit}
    </span>
  );
}

export function DtrRecalculatePanel() {
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [includeFinalized, setIncludeFinalized] = useState(false);
  const [preview, setPreview] = useState<RecalcPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const runPreview = async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (start) params.set('start', start);
      if (end) params.set('end', end);
      const qs = params.toString();
      const res = await apiFetch<RecalcPreview>(
        `/api/admin/dtr/recalculate/preview${qs ? `?${qs}` : ''}`,
        { auth: true }
      );
      setPreview(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    runPreview();
  }, []);

  const eligibleCount = preview
    ? preview.items.filter((it) => includeFinalized || !it.in_finalized_payroll).length
    : 0;

  const handleApply = async () => {
    setConfirmOpen(false);
    setApplying(true);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{
        updated_count: number;
        skipped_finalized: number;
        message: string;
      }>('/api/admin/dtr/recalculate/apply', {
        method: 'POST',
        auth: true,
        body: JSON.stringify({
          start: start || undefined,
          end: end || undefined,
          include_finalized: includeFinalized,
        }),
      });
      setNotice(res.message);
      await runPreview();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="hris-panel space-y-3 p-4">
        <div className="flex flex-col gap-1">
          <p className="text-sm font-semibold text-[var(--ink)]">
            Recalculate Stored DTR Hours &amp; Overtime
          </p>
          <p className="text-xs text-[var(--ink-muted)]">
            Recomputes regular hours, overtime, night differential, late, and undertime from raw
            punch timestamps using the latest rules (including clamping early time-ins to scheduled
            shift start). Raw punch times are never altered.
          </p>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
          <div>
            <label htmlFor="recalc-start" className="block text-[11px] font-semibold text-[var(--ink-secondary)]">
              From Date (optional)
            </label>
            <input
              id="recalc-start"
              type="date"
              value={start}
              onChange={(e) => setStart(e.target.value)}
              className="hris-input mt-1 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="recalc-end" className="block text-[11px] font-semibold text-[var(--ink-secondary)]">
              To Date (optional)
            </label>
            <input
              id="recalc-end"
              type="date"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
              className="hris-input mt-1 px-3 py-2 text-sm"
            />
          </div>
          <button
            type="button"
            onClick={runPreview}
            disabled={loading || applying}
            className="hris-btn-secondary inline-flex min-h-[40px] sm:min-h-0 items-center justify-center gap-1.5 px-4 py-2 text-xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Scan &amp; Preview
          </button>
          <button
            type="button"
            disabled={loading || applying || eligibleCount === 0}
            onClick={() => setConfirmOpen(true)}
            className="hris-btn-primary inline-flex min-h-[40px] sm:min-h-0 items-center justify-center gap-1.5 px-4 py-2 text-xs disabled:opacity-40"
          >
            {applying && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            Apply Recalculation ({eligibleCount})
          </button>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--ink-secondary)]">
          <input
            type="checkbox"
            checked={includeFinalized}
            onChange={(e) => setIncludeFinalized(e.target.checked)}
            className="h-4 w-4 rounded border-[var(--border)] accent-[var(--accent)]"
          />
          Also include rows inside finalized payroll cutoffs (saved finalized payslips are not
          modified)
        </label>
      </div>

      {notice && (
        <NotificationBanner variant="success" message={notice} onDismiss={() => setNotice('')} />
      )}
      {error && (
        <NotificationBanner variant="error" message={error} onDismiss={() => setError('')} />
      )}

      {preview && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="hris-panel p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
              Completed Logs Scanned
            </p>
            <p className="mt-1 font-mono text-2xl font-bold text-[var(--ink)]">
              {preview.total_scanned}
            </p>
          </div>
          <div className="hris-panel p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
              Records With Changes
            </p>
            <p
              className={`mt-1 font-mono text-2xl font-bold ${
                preview.affected_count > 0 ? 'text-[var(--warn)]' : 'text-[var(--ok)]'
              }`}
            >
              {preview.affected_count}
            </p>
          </div>
          <div className="hris-panel p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
              In Finalized Payrolls
            </p>
            <p className="mt-1 font-mono text-2xl font-bold text-[var(--danger)]">
              {preview.finalized_count}
            </p>
          </div>
        </div>
      )}

      <div className="hris-panel overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-[var(--ink-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Scanning attendance logs...
          </div>
        ) : !preview || preview.items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-12 text-center">
            <CheckCircle2 className="h-6 w-6 text-[var(--ok)]" aria-hidden="true" />
            <p className="text-sm font-semibold text-[var(--ink)]">All DTR records are up to date</p>
            <p className="text-xs text-[var(--ink-muted)]">
              No completed logs differ from the current early time-in and payroll rules.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {preview.items.map((item) => {
              const skipped = item.in_finalized_payroll && !includeFinalized;
              const diffs = [
                fmtDiff('Reg', item.before.regular_hours, item.after.regular_hours, 'h'),
                fmtDiff('OT', item.before.overtime_hours, item.after.overtime_hours, 'h'),
                fmtDiff('NSD', item.before.night_diff_hours, item.after.night_diff_hours, 'h'),
                fmtDiff(
                  'OT NSD',
                  item.before.overtime_night_diff_hours,
                  item.after.overtime_night_diff_hours,
                  'h'
                ),
                fmtDiff('Break', item.before.break_minutes, item.after.break_minutes, 'm'),
                fmtDiff('Late', item.before.late_minutes, item.after.late_minutes, 'm'),
                fmtDiff('UT', item.before.undertime_minutes, item.after.undertime_minutes, 'm'),
              ].filter(Boolean);

              return (
                <div
                  key={item.id}
                  className={`space-y-2 px-4 py-3.5 sm:px-5 ${skipped ? 'opacity-65' : ''}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-[var(--ink)]">
                        {item.employee_name}
                      </span>
                      <span className="font-mono text-xs text-[var(--ink-muted)]">
                        {item.employee_code}
                      </span>
                      {item.in_finalized_payroll && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-[var(--danger-border)] bg-[var(--danger-soft)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--danger)]">
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          {skipped ? 'Finalized (Skipped)' : 'Finalized Cutoff'}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-xs text-[var(--ink-muted)]">
                      {item.work_date} · Shift {item.shift_start}–{item.shift_end}
                    </span>
                  </div>
                  <p className="font-mono text-xs text-[var(--ink-secondary)]">
                    Punched {formatTimePht(item.time_in)} – {formatTimePht(item.time_out)}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {diffs}
                    {item.before.status !== item.after.status && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                        Status: {item.before.status} → {item.after.status}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title="Apply DTR Recalculation?"
        message={`Update stored hours, OT, NSD, late, and undertime on ${eligibleCount} DTR record(s)? Raw clock-in and clock-out timestamps will not change. Draft payroll runs should be re-run afterward.`}
        confirmLabel={`Update ${eligibleCount} Record${eligibleCount === 1 ? '' : 's'}`}
        variant="warning"
        loading={applying}
        onConfirm={handleApply}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
