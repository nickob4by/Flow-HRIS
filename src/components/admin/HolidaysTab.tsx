import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Check, Edit2, Plus, Search, Trash2, X } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { toPhtDateString } from '../../lib/format';
import type { Holiday, HolidayType } from '../../../server/types';

export function HolidaysTab() {
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [holDate, setHolDate] = useState('');
  const [holName, setHolName] = useState('');
  const [holType, setHolType] = useState<HolidayType>('regular');
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | HolidayType>('all');
  const [error, setError] = useState('');

  const today = toPhtDateString();
  const nextUpcomingId = useMemo(
    () => holidays.find((h) => h.holiday_date >= today)?.id ?? null,
    [holidays, today]
  );

  const filteredHolidays = useMemo(() => {
    const q = search.trim().toLowerCase();
    return holidays.filter((h) => {
      if (typeFilter !== 'all' && h.holiday_type !== typeFilter) return false;
      if (!q) return true;
      return h.name.toLowerCase().includes(q) || h.holiday_date.includes(q);
    });
  }, [holidays, search, typeFilter]);

  const load = async () => {
    const res = await apiFetch<{ holidays: Holiday[] }>('/api/admin/holidays', { auth: true });
    setHolidays(res.holidays);
  };

  useEffect(() => {
    load();
  }, []);

  const resetForm = () => {
    setEditingId(null);
    setHolDate('');
    setHolName('');
    setHolType('regular');
    setError('');
  };

  const startEdit = (h: Holiday) => {
    setEditingId(h.id);
    setHolDate(h.holiday_date);
    setHolName(h.name);
    setHolType(h.holiday_type);
    setError('');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!holDate || !holName) return;
    setError('');
    try {
      if (editingId) {
        await apiFetch(`/api/admin/holidays/${editingId}`, {
          method: 'PUT',
          auth: true,
          body: JSON.stringify({ holiday_date: holDate, name: holName, holiday_type: holType }),
        });
      } else {
        await apiFetch('/api/admin/holidays', {
          method: 'POST',
          auth: true,
          body: JSON.stringify({ holiday_date: holDate, name: holName, holiday_type: holType }),
        });
      }
      resetForm();
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const deleteHoliday = async (id: number) => {
    if (editingId === id) resetForm();
    await apiFetch(`/api/admin/holidays/${id}`, { method: 'DELETE', auth: true });
    load();
  };

  return (
    <div className="space-y-5">
      <div className="hris-page-header">
        <h2 className="text-xl font-bold tracking-tight text-[var(--ink)]">
          Philippine Holiday Calendar
        </h2>
        <p className="text-sm text-[var(--ink-muted)]">
          Regular holidays (200%) and Special Non-Working holidays (130%) applied automatically during payroll runs
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className={`hris-panel space-y-3 p-4 transition ${
          editingId ? 'ring-2 ring-[var(--accent)]' : ''
        }`}
      >
        {editingId && (
          <div className="flex items-center justify-between text-xs font-semibold text-[var(--accent)]">
            <span>Editing holiday</span>
            <button
              type="button"
              onClick={resetForm}
              className="inline-flex items-center gap-1 text-[var(--ink-muted)] hover:text-[var(--ink)]"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              Cancel edit
            </button>
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-xs font-medium text-[var(--danger)]">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-xs font-semibold text-[var(--ink-secondary)]">Date</label>
            <input
              type="date"
              required
              value={holDate}
              onChange={(e) => setHolDate(e.target.value)}
              className="hris-input mt-1 px-3 py-2 text-sm"
            />
          </div>
          <div className="flex-1 min-w-[200px]">
            <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
              Holiday Name
            </label>
            <input
              required
              value={holName}
              onChange={(e) => setHolName(e.target.value)}
              placeholder="e.g. Eid'l Fitr / Local City Holiday"
              className="hris-input mt-1 w-full px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[var(--ink-secondary)]">Type</label>
            <select
              value={holType}
              onChange={(e) => setHolType(e.target.value as HolidayType)}
              className="hris-input mt-1 px-3 py-2 text-sm"
            >
              <option value="regular">Regular (200%)</option>
              <option value="special">Special (130%)</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="submit"
              className="hris-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-sm"
            >
              {editingId ? (
                <>
                  <Check className="h-4 w-4" aria-hidden="true" />
                  Save Changes
                </>
              ) : (
                <>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Add Holiday
                </>
              )}
            </button>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="hris-btn-secondary px-3.5 py-2 text-sm"
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      </form>

      {/* Search & Holiday Type Filter */}
      <div className="hris-panel flex flex-wrap items-center justify-between gap-3 p-3.5">
        <div className="relative flex-1 min-w-[200px]">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]"
            aria-hidden="true"
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search holiday name or date..."
            className="hris-input w-full py-2 pl-9 pr-3 text-sm"
          />
        </div>
        <div className="inline-flex gap-1">
          {(
            [
              { id: 'all', label: `All (${holidays.length})` },
              {
                id: 'regular',
                label: `Regular 200% (${holidays.filter((h) => h.holiday_type === 'regular').length})`,
              },
              {
                id: 'special',
                label: `Special 130% (${holidays.filter((h) => h.holiday_type === 'special').length})`,
              },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setTypeFilter(f.id)}
              className={`min-h-[44px] sm:min-h-0 rounded-md px-2.5 py-1.5 text-xs font-semibold transition ${
                typeFilter === f.id
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {filteredHolidays.map((h) => {
          const isEditing = editingId === h.id;
          const isNext = nextUpcomingId === h.id;
          return (
            <div
              key={h.id}
              className={`hris-panel flex items-center justify-between gap-2 px-4 py-3 transition ${
                isEditing ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : ''
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className="font-semibold text-sm text-[var(--ink)] truncate">{h.name}</p>
                  {isNext && (
                    <span className="flex-none rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[var(--accent)]">
                      Next
                    </span>
                  )}
                </div>
                <p className="font-mono text-xs text-[var(--ink-muted)]">
                  {h.holiday_date} ·{' '}
                  <span
                    className={
                      h.holiday_type === 'regular'
                        ? 'font-semibold text-[var(--danger)]'
                        : 'font-semibold text-[var(--warn)]'
                    }
                  >
                    {h.holiday_type === 'regular' ? 'Regular 200%' : 'Special 130%'}
                  </span>
                </p>
              </div>
              <div className="flex flex-none items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => startEdit(h)}
                  aria-label={`Edit ${h.name}`}
                  className="inline-flex h-11 w-11 sm:h-8 sm:w-8 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                >
                  <Edit2 className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => deleteHoliday(h.id)}
                  aria-label={`Delete ${h.name}`}
                  className="inline-flex h-11 w-11 sm:h-8 sm:w-8 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
