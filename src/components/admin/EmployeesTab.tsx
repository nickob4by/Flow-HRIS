import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Banknote,
  Check,
  Edit2,
  KeyRound,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { formatPeso, toPhtDateString } from '../../lib/format';
import { ConfirmDialog } from '../ConfirmDialog';
import { NotificationBanner } from '../NotificationBanner';
import type { Branch, Employee, EmploymentStatus, PayBasis } from '../../../server/types';
import {
  DOLE_ANNUAL_FACTORS,
  computeEemr,
  computeEquivalentDailyRate,
  resolveAnnualFactor,
} from '../../../server/phPayroll';

const EMPTY_FORM = {
  employee_code: '',
  full_name: '',
  branch_id: 0,
  position: '',
  employment_status: 'Regular' as EmploymentStatus,
  hire_date: toPhtDateString(),
  pay_basis: 'daily' as PayBasis,
  base_rate: '645',
  allowance_per_cutoff: '500',
  rest_days_per_week: 1,
  annual_factor: '',
  shift_start: '09:00',
  shift_end: '18:00',
  sss_no: '',
  philhealth_no: '',
  pagibig_no: '',
  has_sss: 0,
  has_philhealth: 0,
  has_pagibig: 0,
  tin_no: '',
  email: '',
  phone: '',
  vl_credits: '5',
  sl_credits: '5',
  sil_credits: '5',
  kiosk_pin: '1234',
  is_active: 1,
};

export function EmployeesTab() {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [loading, setLoading] = useState(true);
  const [branchFilter, setBranchFilter] = useState<number | 'all'>('all');
  const [search, setSearch] = useState('');
  const [positionFilter, setPositionFilter] = useState('');
  const [basisFilter, setBasisFilter] = useState<'' | PayBasis>('');
  const [modalOpen, setModalOpen] = useState(false);
  const [modalStep, setModalStep] = useState<0 | 1 | 2>(0);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [deleteEmpTarget, setDeleteEmpTarget] = useState<Employee | null>(null);
  const [pinTarget, setPinTarget] = useState<Employee | null>(null);
  const [quickPin, setQuickPin] = useState('');
  const [pinSaving, setPinSaving] = useState(false);
  const [pinError, setPinError] = useState('');

  const FORM_STEPS = [
    { id: 0 as const, label: 'Profile & Role', icon: User },
    { id: 1 as const, label: 'Pay & Kiosk', icon: Banknote },
    { id: 2 as const, label: 'IDs & Leave', icon: ShieldCheck },
  ];

  useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) setModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalOpen, saving]);

  const positions = useMemo(() => {
    const names = new Set<string>(employees.map((e) => e.position).filter(Boolean));
    return Array.from(names).sort();
  }, [employees]);

  const filteredEmployees = useMemo(() => {
    const q = search.trim().toLowerCase();
    return employees.filter((e) => {
      if (branchFilter !== 'all' && e.branch_id !== branchFilter) return false;
      if (positionFilter && e.position !== positionFilter) return false;
      if (basisFilter && e.pay_basis !== basisFilter) return false;
      if (!q) return true;
      return (
        e.full_name.toLowerCase().includes(q) ||
        e.employee_code.toLowerCase().includes(q) ||
        e.position.toLowerCase().includes(q) ||
        (e.branch_name ?? '').toLowerCase().includes(q) ||
        e.sss_no.toLowerCase().includes(q) ||
        e.tin_no.toLowerCase().includes(q)
      );
    });
  }, [employees, branchFilter, search, positionFilter, basisFilter]);

  const load = async () => {
    setLoading(true);
    try {
      const [empRes, branchRes] = await Promise.all([
        apiFetch<{ employees: Employee[] }>('/api/admin/employees', { auth: true }),
        apiFetch<{ branches: Branch[] }>('/api/admin/branches', { auth: true }),
      ]);
      setEmployees(empRes.employees);
      setBranches(branchRes.branches);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const openAdd = () => {
    setEditingId(null);
    const nextCode = `EMP-${String(employees.length + 1).padStart(3, '0')}`;
    const defaultBranchId =
      branchFilter !== 'all' ? branchFilter : branches[0]?.id ?? 0;
    setForm({ ...EMPTY_FORM, employee_code: nextCode, branch_id: defaultBranchId });
    setModalStep(0);
    setError('');
    setModalOpen(true);
  };

  const openEdit = (emp: Employee) => {
    setEditingId(emp.id);
    setForm({
      employee_code: emp.employee_code,
      full_name: emp.full_name,
      branch_id: emp.branch_id ?? branches[0]?.id ?? 0,
      position: emp.position,
      employment_status: emp.employment_status,
      hire_date: emp.hire_date,
      pay_basis: emp.pay_basis,
      base_rate: String(emp.base_rate),
      allowance_per_cutoff: String(emp.allowance_per_cutoff),
      rest_days_per_week: emp.rest_days_per_week === 2 ? 2 : 1,
      annual_factor: emp.annual_factor ? String(emp.annual_factor) : '',
      shift_start: emp.shift_start,
      shift_end: emp.shift_end,
      sss_no: emp.sss_no,
      philhealth_no: emp.philhealth_no,
      pagibig_no: emp.pagibig_no,
      has_sss: emp.has_sss ? 1 : 0,
      has_philhealth: emp.has_philhealth ? 1 : 0,
      has_pagibig: emp.has_pagibig ? 1 : 0,
      tin_no: emp.tin_no,
      email: emp.email,
      phone: emp.phone,
      vl_credits: String(emp.vl_credits),
      sl_credits: String(emp.sl_credits),
      sil_credits: String(emp.sil_credits),
      kiosk_pin: '',
      is_active: emp.is_active,
    });
    setModalStep(0);
    setError('');
    setModalOpen(true);
  };

  const validateStep = (step: 0 | 1 | 2): string | null => {
    if (step === 0) {
      if (!form.employee_code.trim()) return 'Employee Code is required.';
      if (!form.full_name.trim()) return 'Full Name is required.';
      if (!form.position.trim()) return 'Position is required.';
    }
    if (step === 1) {
      const rate = Number(form.base_rate);
      if (!Number.isFinite(rate) || rate <= 0) return 'Enter a valid Base Rate greater than 0.';
      const pin = form.kiosk_pin.trim();
      if (!editingId && !/^\d{4}$/.test(pin)) return '4-Digit Kiosk PIN is required for new employees.';
      if (editingId && pin.length > 0 && !/^\d{4}$/.test(pin)) return 'Kiosk PIN must be exactly 4 numeric digits.';
    }
    return null;
  };

  const handleNextStep = () => {
    const err = validateStep(modalStep);
    if (err) {
      setError(err);
      return;
    }
    setError('');
    setModalStep((prev) => (prev < 2 ? ((prev + 1) as 0 | 1 | 2) : prev));
  };

  const handleJumpStep = (target: 0 | 1 | 2) => {
    if (target > modalStep && !editingId) {
      for (let s = modalStep; s < target; s++) {
        const err = validateStep(s as 0 | 1 | 2);
        if (err) {
          setError(err);
          return;
        }
      }
    }
    setError('');
    setModalStep(target);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingId && modalStep < 2) {
      handleNextStep();
      return;
    }
    const err0 = validateStep(0);
    if (err0) {
      setModalStep(0);
      setError(err0);
      return;
    }
    const err1 = validateStep(1);
    if (err1) {
      setModalStep(1);
      setError(err1);
      return;
    }
    setError('');
    setSaving(true);
    try {
      const payload = {
        ...form,
        base_rate: Number(form.base_rate),
        allowance_per_cutoff: Number(form.allowance_per_cutoff),
        annual_factor: form.annual_factor ? Number(form.annual_factor) : null,
        vl_credits: Number(form.vl_credits),
        sl_credits: Number(form.sl_credits),
        sil_credits: Number(form.sil_credits),
      };
      if (editingId) {
        await apiFetch(`/api/admin/employees/${editingId}`, {
          method: 'PUT',
          auth: true,
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/admin/employees', {
          method: 'POST',
          auth: true,
          body: JSON.stringify(payload),
        });
      }
      setModalOpen(false);
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const openQuickPin = (emp: Employee) => {
    setPinTarget(emp);
    setQuickPin('');
    setPinError('');
  };

  const handleQuickPinSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!pinTarget) return;
    if (!/^\d{4}$/.test(quickPin.trim())) {
      setPinError('PIN must be exactly 4 numeric digits.');
      return;
    }
    setPinSaving(true);
    setPinError('');
    try {
      const res = await apiFetch<{ message: string }>(`/api/admin/employees/${pinTarget.id}/pin`, {
        method: 'PATCH',
        auth: true,
        body: JSON.stringify({ kiosk_pin: quickPin.trim() }),
      });
      setPinTarget(null);
      setQuickPin('');
      setNotice(res.message);
    } catch (err) {
      setPinError((err as Error).message);
    } finally {
      setPinSaving(false);
    }
  };

  const handleDelete = (emp: Employee) => {
    setDeleteEmpTarget(emp);
  };

  const confirmDeleteEmployee = async () => {
    if (!deleteEmpTarget) return;
    const emp = deleteEmpTarget;
    setDeleteEmpTarget(null);
    await apiFetch(`/api/admin/employees/${emp.id}`, { method: 'DELETE', auth: true });
    load();
  };

  return (
    <div className="space-y-5">
      <div className="hris-page-header flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-[var(--ink)]">Employees</h2>
          <p className="text-sm text-[var(--ink-muted)]">
            Master directory with PH statutory IDs (SSS, PhilHealth, Pag-IBIG, TIN), rates, and Kiosk PINs
          </p>
        </div>
        <button
          type="button"
          onClick={openAdd}
          className="hris-btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Add Employee
        </button>
      </div>

      {/* Branch Tabs */}
      {branches.length > 0 && (
        <div
          role="tablist"
          aria-label="Filter employees by branch"
          className="inline-flex flex-wrap gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={branchFilter === 'all'}
            onClick={() => setBranchFilter('all')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              branchFilter === 'all'
                ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
            }`}
          >
            <span>All Branches</span>
            <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
              {employees.length}
            </span>
          </button>
          {branches.map((br) => {
            const count = employees.filter((e) => e.branch_id === br.id).length;
            const active = branchFilter === br.id;
            return (
              <button
                key={br.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setBranchFilter(br.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                <span>{br.name}</span>
                {br.business_name && (
                  <span className="hidden text-[10px] font-normal text-[var(--ink-muted)] md:inline">
                    · {br.business_name}
                  </span>
                )}
                <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Search & Filter Toolbar */}
      {notice && (
        <NotificationBanner variant="success" message={notice} onDismiss={() => setNotice('')} />
      )}
      <div className="hris-panel flex flex-wrap items-center gap-3 p-3.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]"
            aria-hidden="true"
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, code, position, or SSS/TIN..."
            className="hris-input w-full py-2 pl-9 pr-3 text-sm"
          />
        </div>
        <select
          value={positionFilter}
          onChange={(e) => setPositionFilter(e.target.value)}
          aria-label="Filter by position"
          className="hris-input px-3 py-2 text-sm"
        >
          <option value="">All Positions</option>
          {positions.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <select
          value={basisFilter}
          onChange={(e) => setBasisFilter(e.target.value as '' | PayBasis)}
          aria-label="Filter by pay basis"
          className="hris-input px-3 py-2 text-sm"
        >
          <option value="">All Pay Types</option>
          <option value="daily">Daily-Rated</option>
          <option value="monthly">Monthly Fixed</option>
        </select>
      </div>

      {/* Mobile Card List (avoids 521px horizontal table overflow on phones) */}
      <div className="space-y-3 md:hidden">
        {loading ? (
          <div className="hris-panel px-4 py-8 text-center text-sm text-[var(--ink-muted)]">
            Loading employees...
          </div>
        ) : filteredEmployees.length === 0 ? (
          <div className="hris-panel px-4 py-8 text-center text-sm text-[var(--ink-muted)]">
            No employees match your search or filter.
          </div>
        ) : (
          filteredEmployees.map((emp) => (
            <div key={emp.id} className="hris-panel space-y-3 p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-semibold text-[var(--ink)]">{emp.full_name}</p>
                  <p className="text-xs text-[var(--ink-muted)]">
                    <span className="font-mono">{emp.employee_code}</span> · {emp.position}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="font-mono text-sm font-semibold text-[var(--ink)]">
                    {formatPeso(emp.base_rate)}
                    <span className="text-xs font-normal text-[var(--ink-muted)]">
                      /{emp.pay_basis === 'daily' ? 'day' : 'mo'}
                    </span>
                  </p>
                  <p className="text-[11px] text-[var(--ink-muted)]">
                    {emp.rest_days_per_week === 2 ? '2d off/wk' : '1d off/wk'}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-2.5 text-xs text-[var(--ink-secondary)]">
                <span className="font-mono">
                  VL {emp.vl_credits} · SL {emp.sl_credits} · SIL {emp.sil_credits}
                </span>
                <div className="flex flex-wrap gap-1">
                  {[
                    { active: Boolean(emp.has_sss), label: 'SSS' },
                    { active: Boolean(emp.has_philhealth), label: 'PHIC' },
                    { active: Boolean(emp.has_pagibig), label: 'Pag-IBIG' },
                  ].map((b) => (
                    <span
                      key={b.label}
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                        b.active
                          ? 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ok)]'
                          : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-muted)] line-through opacity-60'
                      }`}
                    >
                      {b.label}
                    </span>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => openQuickPin(emp)}
                  className="hris-btn-secondary inline-flex min-h-[44px] items-center justify-center gap-1.5 px-2.5 text-xs"
                >
                  <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                  PIN
                </button>
                <button
                  type="button"
                  onClick={() => openEdit(emp)}
                  className="hris-btn-secondary inline-flex min-h-[44px] items-center justify-center gap-1.5 px-2.5 text-xs"
                >
                  <Edit2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(emp)}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-[0.625rem] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-2.5 text-xs font-semibold text-[var(--danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Delete
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      <div className="hris-panel hidden overflow-x-auto md:block">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)] text-xs font-semibold text-[var(--ink-muted)]">
            <tr>
              <th className="px-4 py-3">Employee ({filteredEmployees.length})</th>
              <th className="px-4 py-3">Position</th>
              <th className="px-4 py-3">Pay Rate</th>
              <th className="px-4 py-3">PH Statutory IDs</th>
              <th className="px-4 py-3">Leave Credits</th>
              <th className="px-4 py-3">PIN</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {loading ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-[var(--ink-muted)]">
                  Loading employees...
                </td>
              </tr>
            ) : filteredEmployees.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-[var(--ink-muted)]">
                  No employees match your search or filter.
                </td>
              </tr>
            ) : (
              filteredEmployees.map((emp) => (
                <tr key={emp.id} className="hover:bg-[var(--surface-hover)]">
                  <td className="px-4 py-3.5">
                    <p className="font-semibold text-[var(--ink)]">{emp.full_name}</p>
                    <p className="text-xs text-[var(--ink-muted)]">
                      <span className="font-mono">{emp.employee_code}</span> · {emp.employment_status} ·{' '}
                      {emp.rest_days_per_week === 2 ? '2d off/wk' : '1d off/wk'}
                    </p>
                  </td>
                  <td className="px-4 py-3.5">
                    <p className="font-medium text-[var(--ink-secondary)]">{emp.position}</p>
                    {emp.branch_name && (
                      <p className="text-xs text-[var(--ink-muted)]">{emp.branch_name}</p>
                    )}
                  </td>
                  <td className="px-4 py-3.5">
                    <p className="font-mono font-semibold text-[var(--ink)]">
                      {formatPeso(emp.base_rate)}
                      <span className="text-xs font-normal text-[var(--ink-muted)]">
                        /{emp.pay_basis === 'daily' ? 'day' : 'mo'}
                      </span>
                    </p>
                    {emp.allowance_per_cutoff > 0 && (
                      <p className="text-xs font-mono text-[var(--ink-muted)]">
                        +{formatPeso(emp.allowance_per_cutoff)}/cutoff
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-3.5 text-xs font-mono text-[var(--ink-secondary)] space-y-1">
                    <div className="flex flex-wrap gap-1">
                      {[
                        { active: Boolean(emp.has_sss), label: 'SSS' },
                        { active: Boolean(emp.has_philhealth), label: 'PHIC' },
                        { active: Boolean(emp.has_pagibig), label: 'Pag-IBIG' },
                      ].map((b) => (
                        <span
                          key={b.label}
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                            b.active
                              ? 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ok)]'
                              : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-muted)] line-through opacity-60'
                          }`}
                        >
                          {b.label}
                        </span>
                      ))}
                    </div>
                    <div className="text-[11px] text-[var(--ink-muted)]">
                      SSS: {emp.sss_no || '—'} · PHIC: {emp.philhealth_no || '—'}
                    </div>
                    <div className="text-[11px] text-[var(--ink-muted)]">
                      HDMF: {emp.pagibig_no || '—'}
                    </div>
                  </td>
                  <td className="px-4 py-3.5 text-xs font-mono text-[var(--ink-secondary)]">
                    VL {emp.vl_credits} · SL {emp.sl_credits} · SIL {emp.sil_credits}
                  </td>
                  <td className="px-4 py-3.5">
                    <button
                      type="button"
                      onClick={() => openQuickPin(emp)}
                      title={`Change kiosk PIN for ${emp.full_name}`}
                      className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1 text-xs font-semibold text-[var(--ink-secondary)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                    >
                      <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                      Change PIN
                    </button>
                  </td>
                  <td className="px-4 py-3.5 text-right">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEdit(emp)}
                        aria-label={`Edit ${emp.full_name}`}
                        className="rounded-lg p-2 text-[var(--ink-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink)]"
                      >
                        <Edit2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(emp)}
                        aria-label={`Delete ${emp.full_name}`}
                        className="rounded-lg p-2 text-[var(--ink-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Add / Edit Employee 201 Modal (Categorized Stepper) */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="employee-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[3px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !saving) setModalOpen(false);
          }}
        >
          <div className="hris-panel kiosk-fade-up flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden shadow-[0_24px_60px_-16px_rgba(17,17,19,0.28)]">
            {/* Top Progress Bar */}
            <div className="h-1 w-full bg-[var(--surface-subtle)]" aria-hidden="true">
              <div
                className="h-full bg-[var(--accent)] transition-[width] duration-300 ease-out"
                style={{ width: `${((modalStep + 1) / FORM_STEPS.length) * 100}%` }}
              />
            </div>

            {/* Header */}
            <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-4">
              <div>
                <h3
                  id="employee-modal-title"
                  className="text-[17px] font-semibold tracking-[-0.02em] text-[var(--ink)]"
                >
                  {editingId ? 'Edit Employee' : 'New Employee'}
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  Step {modalStep + 1} of {FORM_STEPS.length} · {FORM_STEPS[modalStep].label}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                disabled={saving}
                aria-label="Close modal"
                className="rounded-lg p-1.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {/* Category Stepper Tabs */}
            <div className="grid grid-cols-3 gap-2 border-y border-[var(--border)] bg-[var(--surface-subtle)]/55 px-6 py-2.5">
              {FORM_STEPS.map((step) => {
                const Icon = step.icon;
                const isActive = modalStep === step.id;
                const isDone = modalStep > step.id;
                return (
                  <button
                    key={step.id}
                    type="button"
                    onClick={() => handleJumpStep(step.id)}
                    className={`flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold transition ${
                      isActive
                        ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs ring-1 ring-[var(--border)]'
                        : isDone
                          ? 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
                          : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]'
                    }`}
                  >
                    <span
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                        isActive
                          ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                          : isDone
                            ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                            : 'bg-[var(--surface)] text-[var(--ink-muted)] ring-1 ring-[var(--border)]'
                      }`}
                    >
                      {isDone ? (
                        <Check className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <Icon className="h-3 w-3" aria-hidden="true" />
                      )}
                    </span>
                    <span className="truncate">{step.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Form Body */}
            <form onSubmit={handleSave} className="flex flex-1 flex-col overflow-hidden">
              <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
                {error && (
                  <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3.5 py-2.5 text-xs font-medium text-[var(--danger)]">
                    {error}
                  </div>
                )}

                {/* STEP 1: Profile & Role */}
                {modalStep === 0 && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                      <div>
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                          Employee Code <span className="text-[var(--danger)]">*</span>
                        </label>
                        <input
                          required
                          value={form.employee_code}
                          onChange={(e) => setForm({ ...form, employee_code: e.target.value })}
                          className="hris-input mt-1.5 w-full px-3 py-2 font-mono text-sm"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                          Full Name <span className="text-[var(--danger)]">*</span>
                        </label>
                        <input
                          required
                          autoFocus
                          placeholder="e.g. Juan Miguel Dela Cruz"
                          value={form.full_name}
                          onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                          className="hris-input mt-1.5 w-full px-3 py-2 text-sm"
                        />
                      </div>
                    </div>

                    {branches.length > 0 && (
                      <div>
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                          Branch / Business <span className="text-[var(--danger)]">*</span>
                        </label>
                        <select
                          required
                          value={form.branch_id || branches[0]?.id || ''}
                          onChange={(e) =>
                            setForm({ ...form, branch_id: Number(e.target.value) })
                          }
                          className="hris-input mt-1.5 w-full px-3 py-2 text-sm"
                        >
                          {branches.map((br) => (
                            <option key={br.id} value={br.id}>
                              {br.name}
                              {br.business_name ? ` — ${br.business_name}` : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                      <div>
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                          Position <span className="text-[var(--danger)]">*</span>
                        </label>
                        <input
                          required
                          list="employee-position-suggestions"
                          placeholder="e.g. Cashier, Cook, Server"
                          value={form.position}
                          onChange={(e) => setForm({ ...form, position: e.target.value })}
                          className="hris-input mt-1.5 w-full px-3 py-2 text-sm"
                        />
                        <datalist id="employee-position-suggestions">
                          {positions.map((p) => (
                            <option key={p} value={p} />
                          ))}
                        </datalist>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                          Status
                        </label>
                        <select
                          value={form.employment_status}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              employment_status: e.target.value as EmploymentStatus,
                            })
                          }
                          className="hris-input mt-1.5 w-full px-3 py-2 text-sm"
                        >
                          <option value="Regular">Regular</option>
                          <option value="Probationary">Probationary</option>
                          <option value="Contractual">Contractual</option>
                          <option value="Part-Time">Part-Time</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                      <div>
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                          Hire Date
                        </label>
                        <input
                          type="date"
                          value={form.hire_date}
                          onChange={(e) => setForm({ ...form, hire_date: e.target.value })}
                          className="hris-input mt-1.5 w-full px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                          Phone Number
                        </label>
                        <input
                          placeholder="0917-000-0000"
                          value={form.phone}
                          onChange={(e) => setForm({ ...form, phone: e.target.value })}
                          className="hris-input mt-1.5 w-full px-3 py-2 text-sm"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* STEP 2: Pay, Rest Days & Kiosk */}
                {modalStep === 1 && (
                  <div className="space-y-4">
                    <div>
                      <span className="block text-xs font-semibold text-[var(--ink-secondary)]">
                        Pay Basis
                      </span>
                      <div className="mt-1.5 grid grid-cols-2 gap-2.5">
                        {(
                          [
                            {
                              value: 'daily' as PayBasis,
                              title: 'Daily Rate',
                              sub: 'Paid per regular hours worked',
                            },
                            {
                              value: 'monthly' as PayBasis,
                              title: 'Monthly Fixed',
                              sub: 'Fixed salary less absences/late',
                            },
                          ] as const
                        ).map((opt) => {
                          const selected = form.pay_basis === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => setForm({ ...form, pay_basis: opt.value })}
                              className={`rounded-xl border px-3.5 py-2.5 text-left transition ${
                                selected
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]/70 text-[var(--ink)]'
                                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
                              }`}
                            >
                              <p className="text-sm font-semibold text-[var(--ink)]">{opt.title}</p>
                              <p className="mt-0.5 text-xs text-[var(--ink-muted)]">{opt.sub}</p>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                      <div>
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                          {form.pay_basis === 'daily' ? 'Daily Rate (₱)' : 'Monthly Salary (₱)'}{' '}
                          <span className="text-[var(--danger)]">*</span>
                        </label>
                        <input
                          type="number"
                          required
                          value={form.base_rate}
                          onChange={(e) => setForm({ ...form, base_rate: e.target.value })}
                          className="hris-input mt-1.5 w-full px-3 py-2 font-mono text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                          Allowance / Cutoff (₱)
                        </label>
                        <input
                          type="number"
                          value={form.allowance_per_cutoff}
                          onChange={(e) =>
                            setForm({ ...form, allowance_per_cutoff: e.target.value })
                          }
                          className="hris-input mt-1.5 w-full px-3 py-2 font-mono text-sm"
                        />
                      </div>
                    </div>

                    <div>
                      <span className="block text-xs font-semibold text-[var(--ink-secondary)]">
                        Weekly Rest Days
                      </span>
                      <div className="mt-1.5 grid grid-cols-2 gap-2.5">
                        {(
                          [
                            {
                              value: 1,
                              title: '1 Rest Day / week',
                              sub: '6-day workweek · 26 days/mo',
                            },
                            {
                              value: 2,
                              title: '2 Rest Days / week',
                              sub: '5-day workweek · 22 days/mo',
                            },
                          ] as const
                        ).map((opt) => {
                          const selected = form.rest_days_per_week === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => setForm({ ...form, rest_days_per_week: opt.value })}
                              className={`rounded-xl border px-3.5 py-2.5 text-left transition ${
                                selected
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]/70 text-[var(--ink)]'
                                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]'
                              }`}
                            >
                              <p className="text-sm font-semibold text-[var(--ink)]">{opt.title}</p>
                              <p className="mt-0.5 text-xs text-[var(--ink-muted)]">{opt.sub}</p>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                        DOLE Annual Factor (EEMR / Daily Rate Conversion)
                      </label>
                      <select
                        value={form.annual_factor}
                        onChange={(e) => setForm({ ...form, annual_factor: e.target.value })}
                        className="hris-input mt-1.5 w-full px-3 py-2 text-sm"
                      >
                        <option value="">
                          Auto (uses {form.rest_days_per_week === 2 ? '22' : '26'} days/mo)
                        </option>
                        {DOLE_ANNUAL_FACTORS.map((f) => (
                          <option key={f.factor} value={String(f.factor)}>
                            {f.label}
                          </option>
                        ))}
                      </select>
                      {(() => {
                        const rate = Number(form.base_rate);
                        const factor = resolveAnnualFactor(
                          form.annual_factor ? Number(form.annual_factor) : null
                        );
                        if (!Number.isFinite(rate) || rate <= 0) return null;
                        const defaultDays = form.rest_days_per_week === 2 ? 22 : 26;
                        const adr =
                          form.pay_basis === 'daily'
                            ? rate
                            : factor
                              ? computeEquivalentDailyRate(rate, factor)
                              : rate / defaultDays;
                        const eemr =
                          form.pay_basis === 'monthly'
                            ? rate
                            : factor
                              ? computeEemr(rate, factor)
                              : rate * defaultDays;
                        const hr = adr / 8;
                        return (
                          <p className="mt-1.5 text-xs text-[var(--ink-muted)]">
                            ADR: <span className="font-mono font-semibold text-[var(--ink)]">{formatPeso(adr)}</span>
                            {' · '}Hourly: <span className="font-mono font-semibold text-[var(--ink)]">{formatPeso(hr)}</span>
                            {' · '}EEMR: <span className="font-mono font-semibold text-[var(--ink)]">{formatPeso(eemr)}</span>
                          </p>
                        );
                      })()}
                    </div>

                    <div className="max-w-xs">
                      <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                        {editingId ? 'Reset Kiosk PIN (optional)' : '4-Digit Kiosk PIN'}{' '}
                        {!editingId && <span className="text-[var(--danger)]">*</span>}
                      </label>
                      <input
                        required={!editingId}
                        maxLength={4}
                        placeholder={editingId ? 'Leave blank to keep current' : 'e.g. 1234'}
                        value={form.kiosk_pin}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            kiosk_pin: e.target.value.replace(/\D/g, '').slice(0, 4),
                          })
                        }
                        className="hris-input mt-1.5 w-full px-3 py-2 font-mono text-sm tracking-widest"
                      />
                    </div>
                  </div>
                )}

                {/* STEP 3: Statutory Benefits, IDs & Leave Credits */}
                {modalStep === 2 && (
                  <div className="space-y-5">
                    <div>
                      <p className="text-xs font-semibold text-[var(--ink-secondary)]">
                        Constant Payroll Deductions (Benefits)
                      </p>
                      <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                        Toggle ON if this employee has the benefit. Auto-computed from PH statutory tables on every payroll run.
                      </p>
                      <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
                        {(
                          [
                            { key: 'has_sss', label: 'SSS (2025)' },
                            { key: 'has_philhealth', label: 'PhilHealth (5%)' },
                            { key: 'has_pagibig', label: 'Pag-IBIG (HDMF)' },
                          ] as const
                        ).map((b) => {
                          const enabled = Boolean(form[b.key]);
                          return (
                            <button
                              key={b.key}
                              type="button"
                              role="switch"
                              aria-checked={enabled}
                              onClick={() =>
                                setForm({ ...form, [b.key]: enabled ? 0 : 1 })
                              }
                              className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition ${
                                enabled
                                  ? 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ink)]'
                                  : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]'
                              }`}
                            >
                              <span className="text-xs font-semibold">{b.label}</span>
                              <span
                                className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                                  enabled
                                    ? 'bg-[var(--ok)] text-white'
                                    : 'bg-[var(--border)] text-[var(--ink-muted)]'
                                }`}
                              >
                                {enabled ? 'ON' : 'OFF'}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="border-t border-[var(--border)] pt-4">
                      <p className="text-xs font-semibold text-[var(--ink-secondary)]">
                        PH Government Statutory IDs{' '}
                        <span className="font-normal text-[var(--ink-muted)]">(optional)</span>
                      </p>
                      <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="block text-xs font-medium text-[var(--ink-muted)]">
                            SSS No.
                          </label>
                          <input
                            placeholder="34-1234567-8"
                            value={form.sss_no}
                            onChange={(e) => setForm({ ...form, sss_no: e.target.value })}
                            className="hris-input mt-1 w-full px-3 py-2 font-mono text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[var(--ink-muted)]">
                            PhilHealth No.
                          </label>
                          <input
                            placeholder="02-012345678-9"
                            value={form.philhealth_no}
                            onChange={(e) => setForm({ ...form, philhealth_no: e.target.value })}
                            className="hris-input mt-1 w-full px-3 py-2 font-mono text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[var(--ink-muted)]">
                            Pag-IBIG (HDMF) No.
                          </label>
                          <input
                            placeholder="1210-1234-5678"
                            value={form.pagibig_no}
                            onChange={(e) => setForm({ ...form, pagibig_no: e.target.value })}
                            className="hris-input mt-1 w-full px-3 py-2 font-mono text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[var(--ink-muted)]">
                            TIN
                          </label>
                          <input
                            placeholder="123-456-789-000"
                            value={form.tin_no}
                            onChange={(e) => setForm({ ...form, tin_no: e.target.value })}
                            className="hris-input mt-1 w-full px-3 py-2 font-mono text-xs"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="border-t border-[var(--border)] pt-4">
                      <p className="text-xs font-semibold text-[var(--ink-secondary)]">
                        Annual Leave Credits (days)
                      </p>
                      <div className="mt-2 grid grid-cols-3 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-[var(--ink-muted)]">
                            Vacation (VL)
                          </label>
                          <input
                            type="number"
                            step="0.5"
                            value={form.vl_credits}
                            onChange={(e) => setForm({ ...form, vl_credits: e.target.value })}
                            className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[var(--ink-muted)]">
                            Sick (SL)
                          </label>
                          <input
                            type="number"
                            step="0.5"
                            value={form.sl_credits}
                            onChange={(e) => setForm({ ...form, sl_credits: e.target.value })}
                            className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[var(--ink-muted)]">
                            Service Incentive (SIL)
                          </label>
                          <input
                            type="number"
                            step="0.5"
                            value={form.sil_credits}
                            onChange={(e) => setForm({ ...form, sil_credits: e.target.value })}
                            className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Footer Actions */}
              <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--surface-subtle)]/65 px-6 py-4">
                <div>
                  {modalStep > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        setModalStep((prev) => (prev > 0 ? ((prev - 1) as 0 | 1 | 2) : prev));
                      }}
                      className="hris-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-sm"
                    >
                      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                      Back
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setModalOpen(false)}
                      className="hris-btn-secondary px-4 py-2 text-sm"
                    >
                      Cancel
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {editingId && modalStep < 2 && (
                    <button
                      type="submit"
                      disabled={saving}
                      className="hris-btn-secondary px-4 py-2 text-sm"
                    >
                      {saving ? 'Saving...' : 'Save Changes'}
                    </button>
                  )}

                  {modalStep < 2 ? (
                    <button
                      key="btn-next"
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        handleNextStep();
                      }}
                      className="hris-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-sm"
                    >
                      Continue
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </button>
                  ) : (
                    <button
                      key="btn-submit"
                      type="submit"
                      disabled={saving}
                      className="hris-btn-primary inline-flex items-center gap-1.5 px-5 py-2 text-sm"
                    >
                      <Check className="h-4 w-4" aria-hidden="true" />
                      {saving ? 'Saving...' : editingId ? 'Save Changes' : 'Create Employee'}
                    </button>
                  )}
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick Change PIN Modal */}
      {pinTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="quick-pin-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[3px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !pinSaving) setPinTarget(null);
          }}
        >
          <div className="hris-panel kiosk-fade-up w-full max-w-sm overflow-hidden shadow-[0_24px_60px_-16px_rgba(17,17,19,0.28)]">
            <div className="flex items-start justify-between gap-3 px-5 pt-5 pb-4">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--accent)]/15 bg-[var(--accent-soft)] text-[var(--accent)]">
                  <KeyRound className="h-4 w-4" aria-hidden="true" />
                </div>
                <div>
                  <h3
                    id="quick-pin-title"
                    className="text-base font-semibold tracking-[-0.02em] text-[var(--ink)]"
                  >
                    Change Kiosk PIN
                  </h3>
                  <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                    {pinTarget.full_name} · <span className="font-mono">{pinTarget.employee_code}</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPinTarget(null)}
                disabled={pinSaving}
                aria-label="Close change PIN dialog"
                className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleQuickPinSave}>
              <div className="space-y-3 px-5 pb-5">
                <div>
                  <label
                    htmlFor="quick-pin-input"
                    className="block text-xs font-semibold text-[var(--ink-secondary)]"
                  >
                    New 4-Digit PIN
                  </label>
                  <input
                    id="quick-pin-input"
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    required
                    autoFocus
                    placeholder="e.g. 4821"
                    value={quickPin}
                    onChange={(e) => {
                      setQuickPin(e.target.value.replace(/\D/g, '').slice(0, 4));
                      if (pinError) setPinError('');
                    }}
                    className="hris-input mt-1.5 w-full px-3.5 py-2.5 text-center font-mono text-lg font-bold tracking-[0.4em]"
                  />
                </div>
                {pinError && (
                  <p className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-xs font-medium text-[var(--danger)]">
                    {pinError}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--surface-subtle)]/65 px-5 py-3.5">
                <button
                  type="button"
                  onClick={() => setPinTarget(null)}
                  disabled={pinSaving}
                  className="hris-btn-secondary px-3.5 py-2 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={pinSaving || quickPin.length !== 4}
                  className="hris-btn-primary px-4 py-2 text-xs"
                >
                  {pinSaving ? 'Updating...' : 'Update PIN'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteEmpTarget)}
        variant="danger"
        title="Delete Employee?"
        message={
          deleteEmpTarget
            ? `Permanently delete ${deleteEmpTarget.full_name} (${deleteEmpTarget.employee_code}) and all of their DTR logs? This cannot be undone.`
            : ''
        }
        confirmLabel="Delete Employee"
        onConfirm={confirmDeleteEmployee}
        onCancel={() => setDeleteEmpTarget(null)}
      />
    </div>
  );
}
