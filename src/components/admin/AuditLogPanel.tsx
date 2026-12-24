import { useEffect, useState } from 'react';
import { Loader2, RefreshCw, Search, ChevronDown, ChevronRight } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { NotificationBanner } from '../NotificationBanner';
import type { AuditCategory, AuditLogEntry } from '../../../server/types';

const CATEGORY_OPTIONS: Array<{ id: AuditCategory | 'all'; label: string }> = [
  { id: 'all', label: 'All Categories' },
  { id: 'approvals', label: 'Approvals' },
  { id: 'dtr', label: 'DTR' },
  { id: 'payroll', label: 'Payroll' },
  { id: 'employees', label: 'Employees' },
  { id: 'schedules', label: 'Schedules' },
  { id: 'holidays', label: 'Holidays' },
  { id: 'settings', label: 'Settings' },
  { id: 'accounts', label: 'Accounts' },
  { id: 'system', label: 'System' },
];

const CATEGORY_BADGE_MAP: Record<AuditCategory, string> = {
  approvals: 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]',
  dtr: 'border-[var(--info-border)] bg-[var(--info-soft)] text-[var(--info)]',
  payroll: 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ok)]',
  employees: 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]',
  schedules: 'border-[var(--info-border)] bg-[var(--info-soft)] text-[var(--info)]',
  holidays: 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]',
  settings: 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]',
  accounts: 'border-[var(--accent)]/25 bg-[var(--accent-soft)] text-[var(--accent)]',
  system: 'border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]',
};

function formatAuditTimePht(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(dt);
}

const PAGE_SIZE = 40;

export function AuditLogPanel() {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [actors, setActors] = useState<Array<{ username: string; fullName: string }>>([]);
  const [category, setCategory] = useState<AuditCategory | 'all'>('all');
  const [actor, setActor] = useState('all');
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const fetchLogs = async (offset = 0, append = false) => {
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({
        limit: String(PAGE_SIZE),
        offset: String(offset),
      });
      if (category !== 'all') params.set('category', category);
      if (actor !== 'all') params.set('actor', actor);
      if (appliedQuery.trim()) params.set('q', appliedQuery.trim());

      const res = await apiFetch<{
        logs: AuditLogEntry[];
        total: number;
        actors: Array<{ username: string; fullName: string }>;
      }>(`/api/admin/audit-logs?${params.toString()}`, { auth: true });

      setLogs((prev) => (append ? [...prev, ...res.logs] : res.logs));
      setTotal(res.total);
      setActors(res.actors);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    const t = window.setTimeout(() => setAppliedQuery(query), 250);
    return () => window.clearTimeout(t);
  }, [query]);

  useEffect(() => {
    fetchLogs(0, false);
  }, [category, actor, appliedQuery]);

  const statusTone = (action: string) => {
    if (action.includes('rejected') || action.includes('disabled') || action.includes('deleted')) {
      return 'text-[var(--danger)]';
    }
    if (action.includes('approved') || action.includes('enabled') || action.includes('finalized')) {
      return 'text-[var(--ok)]';
    }
    return 'text-[var(--ink)]';
  };

  return (
    <div className="space-y-4">
      {/* Filters */}
      <div className="hris-panel flex flex-col gap-3 p-4 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative min-w-[200px] flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search summary, name, or action..."
            className="hris-input w-full py-2 pl-9 pr-3 text-sm"
          />
        </div>
        <select
          aria-label="Filter by category"
          value={category}
          onChange={(e) => setCategory(e.target.value as AuditCategory | 'all')}
          className="hris-input appearance-none px-3 py-2 pr-8 text-sm"
        >
          {CATEGORY_OPTIONS.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by account"
          value={actor}
          onChange={(e) => setActor(e.target.value)}
          className="hris-input appearance-none px-3 py-2 pr-8 text-sm"
        >
          <option value="all">All Accounts</option>
          {actors.map((a) => (
            <option key={a.username} value={a.username.toLowerCase()}>
              {a.fullName} (@{a.username})
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => fetchLogs(0, false)}
          disabled={loading}
          className="hris-btn-secondary inline-flex min-h-[40px] sm:min-h-0 items-center justify-center gap-1.5 px-3 py-2 text-xs"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      {error && (
        <NotificationBanner variant="error" message={error} onDismiss={() => setError('')} />
      )}

      {/* Results */}
      <div className="hris-panel overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3 text-xs text-[var(--ink-muted)]">
          <span>
            Showing <span className="font-mono font-semibold text-[var(--ink)]">{logs.length}</span>{' '}
            of <span className="font-mono font-semibold text-[var(--ink)]">{total}</span> changes
          </span>
          <span className="font-mono">Times in PHT</span>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-[var(--ink-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Loading activity log...
          </div>
        ) : logs.length === 0 ? (
          <div className="py-12 text-center">
            <p className="text-sm font-medium text-[var(--ink)]">No activity recorded yet</p>
            <p className="mt-1 text-xs text-[var(--ink-muted)]">
              Changes such as approving or rejecting requests, payroll runs, and account edits will
              appear here automatically.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {logs.map((entry) => {
              const isExpanded = expandedId === entry.id;
              const hasDetails = Boolean(entry.details && Object.keys(entry.details).length > 0);
              return (
                <div
                  key={entry.id}
                  className="px-4 py-3.5 transition-colors hover:bg-[var(--surface-hover)]/40 sm:px-5"
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold capitalize ${
                            CATEGORY_BADGE_MAP[entry.category] ?? CATEGORY_BADGE_MAP.settings
                          }`}
                        >
                          {entry.category}
                        </span>
                        <span className="text-xs font-semibold text-[var(--ink)]">
                          {entry.actor_name}
                        </span>
                        <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                          @{entry.actor_username}
                        </span>
                      </div>
                      <p className={`text-sm font-medium ${statusTone(entry.action)}`}>
                        {entry.summary}
                      </p>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--ink-muted)]">
                        <span className="font-mono">{entry.action}</span>
                        {hasDetails && (
                          <button
                            type="button"
                            onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                            className="inline-flex items-center gap-0.5 font-semibold text-[var(--accent)] hover:underline"
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-3 w-3" aria-hidden="true" />
                            ) : (
                              <ChevronRight className="h-3 w-3" aria-hidden="true" />
                            )}
                            {isExpanded ? 'Hide details' : 'View details'}
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="shrink-0 whitespace-nowrap font-mono text-xs text-[var(--ink-muted)]">
                      {formatAuditTimePht(entry.created_at)}
                    </p>
                  </div>

                  {isExpanded && hasDetails && (
                    <pre className="mt-2.5 overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-3 font-mono text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                      {JSON.stringify(entry.details, null, 2)}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {!loading && logs.length < total && (
          <div className="border-t border-[var(--border)] p-3 text-center">
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => fetchLogs(logs.length, true)}
              className="hris-btn-secondary inline-flex items-center gap-2 px-4 py-2 text-xs"
            >
              {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              Load More ({total - logs.length} remaining)
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
