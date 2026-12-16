import { useEffect, useMemo, useState } from 'react';
import { Check, Lock, RotateCcw, Search, X } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { ConfirmDialog } from '../ConfirmDialog';
import { NotificationBanner } from '../NotificationBanner';
import type {
  LeaveRequest,
  OvertimeRequest,
  RequestStatus,
  TimeCorrectionRequest,
} from '../../../server/types';

const FIELD_LABELS: Record<TimeCorrectionRequest['field'], string> = {
  clear_time_out: 'Clear Accidental Time Out',
  time_in: 'Fix Time In',
  break_out: 'Fix Break Out',
  break_in: 'Fix Break In',
  time_out: 'Fix Time Out',
};

type RequestKind = 'correction' | 'leave' | 'overtime';

interface UnifiedRequest {
  uid: string;
  id: number;
  kind: RequestKind;
  typeLabel: string;
  employeeName: string;
  position: string;
  dateDetail: string;
  rangeStart: string;
  rangeEnd: string;
  subDetail: string;
  reason: string;
  proofImage?: string;
  status: RequestStatus;
  createdAt: string;
}

interface FinalizedRange {
  period_start: string;
  period_end: string;
}

interface ApprovalsTabProps {
  onDecision?: () => void;
}

export function ApprovalsTab({ onDecision }: ApprovalsTabProps) {
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [overtimes, setOvertimes] = useState<OvertimeRequest[]>([]);
  const [corrections, setCorrections] = useState<TimeCorrectionRequest[]>([]);
  const [finalizedRanges, setFinalizedRanges] = useState<FinalizedRange[]>([]);
  const [banner, setBanner] = useState<{ variant: 'success' | 'error'; message: string } | null>(
    null
  );
  const [revokeTarget, setRevokeTarget] = useState<UnifiedRequest | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [proofPreview, setProofPreview] = useState<UnifiedRequest | null>(null);
  const [loading, setLoading] = useState(true);
  const [kindFilter, setKindFilter] = useState<'all' | RequestKind>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | RequestStatus>('all');
  const [search, setSearch] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const reqRes = await apiFetch<{
        leaves: LeaveRequest[];
        overtimes: OvertimeRequest[];
        corrections: TimeCorrectionRequest[];
        finalized_ranges?: FinalizedRange[];
      }>('/api/admin/requests', { auth: true });
      setLeaves(reqRes.leaves);
      setOvertimes(reqRes.overtimes);
      setCorrections(reqRes.corrections ?? []);
      setFinalizedRanges(reqRes.finalized_ranges ?? []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const allRows = useMemo<UnifiedRequest[]>(() => {
    const corrRows: UnifiedRequest[] = corrections.map((c) => ({
      uid: `corr-${c.id}`,
      id: c.id,
      kind: 'correction',
      typeLabel: 'DTR Correction',
      employeeName: c.employee_name ?? 'Unknown',
      position: c.position ?? '',
      dateDetail: c.work_date,
      rangeStart: c.work_date,
      rangeEnd: c.work_date,
      subDetail: c.requested_time
        ? `${FIELD_LABELS[c.field]} → ${c.requested_time} PHT`
        : FIELD_LABELS[c.field],
      reason: c.reason,
      proofImage: c.proof_image || '',
      status: c.status,
      createdAt: c.created_at,
    }));

    const leaveRows: UnifiedRequest[] = leaves.map((l) => ({
      uid: `leave-${l.id}`,
      id: l.id,
      kind: 'leave',
      typeLabel: `Leave · ${l.leave_type}`,
      employeeName: l.employee_name ?? 'Unknown',
      position: l.position ?? '',
      dateDetail:
        l.start_date === l.end_date ? l.start_date : `${l.start_date} → ${l.end_date}`,
      rangeStart: l.start_date,
      rangeEnd: l.end_date,
      subDetail: `${l.days} ${l.days === 1 ? 'day' : 'days'}`,
      reason: l.reason,
      status: l.status,
      createdAt: l.created_at,
    }));

    const otRows: UnifiedRequest[] = overtimes.map((o) => ({
      uid: `ot-${o.id}`,
      id: o.id,
      kind: 'overtime',
      typeLabel: 'Overtime',
      employeeName: o.employee_name ?? 'Unknown',
      position: o.position ?? '',
      dateDetail: o.work_date,
      rangeStart: o.work_date,
      rangeEnd: o.work_date,
      subDetail: `${o.hours} hrs OT`,
      reason: o.reason,
      status: o.status,
      createdAt: o.created_at,
    }));

    // Sort pending first, then newest first
    const statusRank: Record<RequestStatus, number> = {
      pending: 0,
      approved: 1,
      rejected: 2,
    };

    return [...corrRows, ...leaveRows, ...otRows].sort((a, b) => {
      const rankDiff = statusRank[a.status] - statusRank[b.status];
      if (rankDiff !== 0) return rankDiff;
      return b.createdAt.localeCompare(a.createdAt);
    });
  }, [corrections, leaves, overtimes]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allRows.filter((row) => {
      if (kindFilter !== 'all' && row.kind !== kindFilter) return false;
      if (statusFilter !== 'all' && row.status !== statusFilter) return false;
      if (!q) return true;
      return (
        row.employeeName.toLowerCase().includes(q) ||
        row.position.toLowerCase().includes(q) ||
        row.typeLabel.toLowerCase().includes(q) ||
        row.subDetail.toLowerCase().includes(q) ||
        row.reason.toLowerCase().includes(q) ||
        row.dateDetail.includes(q)
      );
    });
  }, [allRows, kindFilter, statusFilter, search]);

  const counts = useMemo(
    () => ({
      all: allRows.length,
      pending: allRows.filter((x) => x.status === 'pending').length,
      approved: allRows.filter((x) => x.status === 'approved').length,
      rejected: allRows.filter((x) => x.status === 'rejected').length,
      correction: corrections.length,
      leave: leaves.length,
      overtime: overtimes.length,
    }),
    [allRows, corrections.length, leaves.length, overtimes.length]
  );

  const isRowLocked = (row: UnifiedRequest) =>
    finalizedRanges.some(
      (r) => r.period_start <= row.rangeEnd && r.period_end >= row.rangeStart
    );

  const decide = async (row: UnifiedRequest, status: 'approved' | 'rejected' | 'pending') => {
    setBanner(null);

    const endpoint =
      row.kind === 'correction'
        ? `/api/admin/corrections/${row.id}`
        : row.kind === 'leave'
          ? `/api/admin/leaves/${row.id}`
          : `/api/admin/overtimes/${row.id}`;

    try {
      await apiFetch(endpoint, {
        method: 'PATCH',
        auth: true,
        body: JSON.stringify({ status }),
      });
      await load();
      onDecision?.();
      if (status === 'pending') {
        const refundNote =
          row.kind === 'leave' && row.status === 'approved'
            ? ' Leave credits have been refunded.'
            : '';
        setBanner({
          variant: 'success',
          message: `${row.typeLabel} for ${row.employeeName} reverted to Pending.${refundNote}`,
        });
      }
    } catch (err) {
      setBanner({ variant: 'error', message: (err as Error).message });
    }
  };

  const confirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      await decide(revokeTarget, 'pending');
    } finally {
      setRevoking(false);
      setRevokeTarget(null);
    }
  };

  const statusBadge = (status: RequestStatus) =>
    status === 'approved'
      ? 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ok)]'
      : status === 'rejected'
        ? 'border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]'
        : 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]';

  const kindBadge = (kind: RequestKind) =>
    kind === 'correction'
      ? 'border-[var(--info-border)] bg-[var(--info-soft)] text-[var(--info)]'
      : kind === 'leave'
        ? 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
        : 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]';

  return (
    <div className="space-y-5">
      <div className="hris-page-header">
        <h2 className="text-xl font-bold tracking-tight text-[var(--ink)]">Approvals</h2>
        <p className="text-sm text-[var(--ink-muted)]">
          Unified queue for DTR time corrections, leave filings, and overtime requests (pending items pinned at top)
        </p>
      </div>

      {banner && (
        <NotificationBanner
          variant={banner.variant}
          message={banner.message}
          onDismiss={() => setBanner(null)}
        />
      )}

      {/* Search, Category & Status Filter Toolbar */}
      <div className="hris-panel space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]"
              aria-hidden="true"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search employee, type, date, or reason..."
              className="hris-input w-full py-2 pl-9 pr-3 text-sm"
            />
          </div>

          <select
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value as 'all' | RequestKind)}
            aria-label="Filter by request category"
            className="hris-input px-3 py-2 text-sm"
          >
            <option value="all">All Categories ({counts.all})</option>
            <option value="correction">DTR Corrections ({counts.correction})</option>
            <option value="leave">Leave Requests ({counts.leave})</option>
            <option value="overtime">Overtime ({counts.overtime})</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
          <div className="inline-flex flex-wrap gap-1">
            {(
              [
                { id: 'all', label: `All (${counts.all})` },
                { id: 'pending', label: `Pending (${counts.pending})` },
                { id: 'approved', label: `Approved (${counts.approved})` },
                { id: 'rejected', label: `Rejected (${counts.rejected})` },
              ] as const
            ).map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setStatusFilter(s.id)}
                className={`min-h-[44px] sm:min-h-0 rounded-md px-3 py-2 sm:px-2.5 sm:py-1 text-xs font-semibold transition ${
                  statusFilter === s.id
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
          <span className="text-xs text-[var(--ink-muted)]">
            Showing {filteredRows.length} of {allRows.length} requests
          </span>
        </div>
      </div>

      {/* Mobile Stacked Approval Cards (avoids 489px table overflow on phones) */}
      <div className="space-y-3 md:hidden">
        {loading ? (
          <div className="hris-panel px-4 py-8 text-center text-sm text-[var(--ink-muted)]">
            Loading requests...
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="hris-panel px-4 py-10 text-center text-sm text-[var(--ink-muted)]">
            No requests match your current filter.
          </div>
        ) : (
          filteredRows.map((row) => (
            <div key={row.uid} className="hris-panel space-y-2.5 p-4">
              <div className="flex items-start justify-between gap-2">
                <span
                  className={`inline-flex rounded-md border px-2 py-0.5 text-xs font-semibold ${kindBadge(
                    row.kind
                  )}`}
                >
                  {row.typeLabel}
                </span>
                <span
                  className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold uppercase ${statusBadge(
                    row.status
                  )}`}
                >
                  {row.status}
                </span>
              </div>
              <div>
                <p className="font-semibold text-[var(--ink)]">{row.employeeName}</p>
                <p className="text-xs text-[var(--ink-muted)]">
                  {row.position} · <span className="font-mono font-semibold text-[var(--ink-secondary)]">{row.dateDetail}</span>
                </p>
                {row.subDetail && (
                  <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">{row.subDetail}</p>
                )}
              </div>
              {row.reason && (
                <p className="text-xs text-[var(--ink-secondary)]">{row.reason}</p>
              )}
              {row.proofImage && (
                <button
                  type="button"
                  onClick={() => setProofPreview(row)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ink)]"
                >
                  <img
                    src={row.proofImage}
                    alt={`Proof for ${row.employeeName}`}
                    className="h-7 w-7 rounded object-cover"
                  />
                  <span>View proof</span>
                </button>
              )}
              {row.status === 'pending' && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => decide(row, 'approved')}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[var(--ok-border)] bg-[var(--ok-soft)] px-3 text-xs font-semibold text-[var(--ok)]"
                  >
                    <Check className="h-4 w-4" aria-hidden="true" />
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => decide(row, 'rejected')}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 text-xs font-semibold text-[var(--danger)]"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                    Reject
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Unified Scrollable Approvals Table (md+) */}
      <div className="hris-panel hidden max-h-[64vh] overflow-auto md:block">
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--surface-subtle)] text-xs font-semibold text-[var(--ink-muted)]">
            <tr>
              <th className="px-4 py-3 whitespace-nowrap">Type</th>
              <th className="px-4 py-3 whitespace-nowrap">Employee</th>
              <th className="px-4 py-3 whitespace-nowrap">Date &amp; Details</th>
              <th className="px-4 py-3">Reason</th>
              <th className="px-4 py-3 whitespace-nowrap">Status</th>
              <th className="px-4 py-3 text-right whitespace-nowrap">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-[var(--ink-muted)]">
                  Loading requests...
                </td>
              </tr>
            ) : filteredRows.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-[var(--ink-muted)]">
                  No requests match your current filter.
                </td>
              </tr>
            ) : (
              filteredRows.map((row) => (
                <tr key={row.uid} className="hover:bg-[var(--surface-hover)]">
                  <td className="px-4 py-3.5 whitespace-nowrap">
                    <span
                      className={`inline-flex rounded-md border px-2 py-0.5 text-xs font-semibold ${kindBadge(
                        row.kind
                      )}`}
                    >
                      {row.typeLabel}
                    </span>
                  </td>
                  <td className="px-4 py-3.5 whitespace-nowrap">
                    <p className="font-semibold text-[var(--ink)]">{row.employeeName}</p>
                    <p className="text-xs text-[var(--ink-muted)]">{row.position}</p>
                  </td>
                  <td className="px-4 py-3.5 whitespace-nowrap">
                    <p className="font-mono text-xs font-semibold text-[var(--ink)]">
                      {row.dateDetail}
                    </p>
                    <p className="text-xs text-[var(--ink-secondary)]">{row.subDetail}</p>
                  </td>
                  <td className="px-4 py-3.5 text-xs text-[var(--ink-secondary)] max-w-[260px]">
                    <p className="line-clamp-2">{row.reason || '—'}</p>
                    {row.proofImage ? (
                      <button
                        type="button"
                        onClick={() => setProofPreview(row)}
                        className="mt-1.5 inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-1 pr-2.5 text-[11px] font-semibold text-[var(--ink)] transition hover:border-[var(--accent)]/50 hover:bg-[var(--surface-hover)]"
                      >
                        <img
                          src={row.proofImage}
                          alt={`Proof for ${row.employeeName}`}
                          className="h-7 w-7 rounded object-cover"
                        />
                        <span>View proof</span>
                      </button>
                    ) : row.kind === 'correction' ? (
                      <span className="mt-1 inline-block text-[11px] text-[var(--ink-muted)]">
                        No proof attached
                      </span>
                    ) : null}
                  </td>
                  <td className="px-4 py-3.5 whitespace-nowrap">
                    <span
                      className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold uppercase ${statusBadge(
                        row.status
                      )}`}
                    >
                      {row.status}
                    </span>
                  </td>
                  <td className="px-4 py-3.5 text-right whitespace-nowrap">
                    {row.status === 'pending' ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => decide(row, 'approved')}
                          aria-label={`Approve ${row.typeLabel} for ${row.employeeName}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--ok-border)] bg-[var(--ok-soft)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ok)] hover:brightness-95"
                        >
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => decide(row, 'rejected')}
                          aria-label={`Reject ${row.typeLabel} for ${row.employeeName}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-xs font-semibold text-[var(--danger)] hover:brightness-95"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                          Reject
                        </button>
                      </div>
                    ) : isRowLocked(row) ? (
                      <span
                        title="Locked because payroll for this cutoff is already finalized"
                        className="inline-flex items-center gap-1 text-xs text-[var(--ink-muted)]"
                      >
                        <Lock className="h-3 w-3" aria-hidden="true" />
                        Finalized
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setRevokeTarget(row)}
                        aria-label={`Revoke ${row.typeLabel} for ${row.employeeName}`}
                        className="hris-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs"
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        variant="warning"
        title="Revoke Approval Decision?"
        message={
          revokeTarget
            ? `Revert ${revokeTarget.status} ${revokeTarget.typeLabel} for ${revokeTarget.employeeName} (${revokeTarget.dateDetail}) back to Pending?${
                revokeTarget.kind === 'leave' && revokeTarget.status === 'approved'
                  ? ' Deducted leave credits will be automatically refunded.'
                  : revokeTarget.kind === 'correction' && revokeTarget.status === 'approved'
                    ? ' If the employee needs a different timestamp, ask them to submit a new DTR correction request.'
                    : ''
              }`
            : ''
        }
        confirmLabel="Revoke to Pending"
        loading={revoking}
        onConfirm={confirmRevoke}
        onCancel={() => setRevokeTarget(null)}
      />

      {proofPreview && proofPreview.proofImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="approval-proof-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setProofPreview(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        >
          <div className="hris-panel flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
              <div className="min-w-0">
                <h3 id="approval-proof-title" className="text-sm font-bold text-[var(--ink)]">
                  Proof Photo — {proofPreview.employeeName}
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  <span className="font-mono font-semibold text-[var(--ink-secondary)]">
                    {proofPreview.dateDetail}
                  </span>{' '}
                  · {proofPreview.subDetail}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProofPreview(null)}
                aria-label="Close proof photo"
                className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="flex flex-1 items-center justify-center overflow-auto bg-black/90 p-3">
              <img
                src={proofPreview.proofImage}
                alt={`Proof photo for ${proofPreview.employeeName}`}
                className="max-h-[70vh] w-auto max-w-full rounded-lg object-contain"
              />
            </div>
            {proofPreview.reason && (
              <div className="border-t border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3 text-xs text-[var(--ink-secondary)]">
                <span className="font-semibold text-[var(--ink)]">Reason:</span>{' '}
                {proofPreview.reason}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
