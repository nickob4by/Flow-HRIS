import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Edit2, Plus, Search, Trash2, X } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { formatPeso, toPhtDateString } from '../../lib/format';
import { ConfirmDialog } from '../ConfirmDialog';
import type { Department, Employee, EmploymentStatus, PayBasis } from '../../../server/types';

const EMPTY_FORM = {
  employee_code: '',
  full_name: '',
  department: 'Operations',
  position: '',
  employment_status: 'Regular' as EmploymentStatus,
  hire_date: toPhtDateString(),
  pay_basis: 'daily' as PayBasis,
  base_rate: '645',
  allowance_per_cutoff: '500',
  rest_days_per_week: 1,
  shift_start: '09:00',
  shift_end: '18:00',
  sss_no: '',
  philhealth_no: '',
  pagibig_no: '',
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
  const [configuredDepts, setConfiguredDepts] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [basisFilter, setBasisFilter] = useState<'' | PayBasis>('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [error, setError] = useState('');
  const [deleteEmpTarget, setDeleteEmpTarget] = useState<Employee | null>(null);

  const departments = useMemo(() => {
    const names = new Set<string>([
      ...configuredDepts.map((d) => d.name),
      ...employees.map((e) => e.department).filter(Boolean),
    ]);
    return Array.from(names).sort();
  }, [configuredDepts, employees]);

  const filteredEmployees = useMemo(() => {
    const q = search.trim().toLowerCase();
    return employees.filter((e) => {
      if (deptFilter && e.department !== deptFilter) return false;
      if (basisFilter && e.pay_basis !== basisFilter) return false;
      if (!q) return true;
      return (
        e.full_name.toLowerCase().includes(q) ||
        e.employee_code.toLowerCase().includes(q) ||
        e.position.toLowerCase().includes(q) ||
        e.department.toLowerCase().includes(q) ||
        e.sss_no.toLowerCase().includes(q) ||
        e.tin_no.toLowerCase().includes(q)
      );
    });
  }, [employees, search, deptFilter, basisFilter]);

  const load = async () => {
    setLoading(true);
    try {
      const [empRes, deptRes] = await Promise.all([
        apiFetch<{ employees: Employee[] }>('/api/admin/employees', { auth: true }),
        apiFetch<{ departments: Department[] }>('/api/admin/departments', { auth: true }),
      ]);
      setEmployees(empRes.employees);
      setConfiguredDepts(deptRes.departments);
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
    setForm({ ...EMPTY_FORM, employee_code: nextCode });
    setError('');
    setModalOpen(true);
  };

  const openEdit = (emp: Employee) => {
    setEditingId(emp.id);
    setForm({
      employee_code: emp.employee_code,
      full_name: emp.full_name,
      department: emp.department,
      position: emp.position,
      employment_status: emp.employment_status,
      hire_date: emp.hire_date,
      pay_basis: emp.pay_basis,
      base_rate: String(emp.base_rate),
      allowance_per_cutoff: String(emp.allowance_per_cutoff),
      rest_days_per_week: emp.rest_days_per_week === 2 ? 2 : 1,
      shift_start: emp.shift_start,
      shift_end: emp.shift_end,
      sss_no: emp.sss_no,
      philhealth_no: emp.philhealth_no,
      pagibig_no: emp.pagibig_no,
      tin_no: emp.tin_no,
      email: emp.email,
      phone: emp.phone,
      vl_credits: String(emp.vl_credits),
      sl_credits: String(emp.sl_credits),
      sil_credits: String(emp.sil_credits),
      kiosk_pin: '',
      is_active: emp.is_active,
    });
    setError('');
    setModalOpen(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const payload = {
        ...form,
        base_rate: Number(form.base_rate),
        allowance_per_cutoff: Number(form.allowance_per_cutoff),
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

      {/* Search & Filter Toolbar */}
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
          value={deptFilter}
          onChange={(e) => setDeptFilter(e.target.value)}
          aria-label="Filter by department"
          className="hris-input px-3 py-2 text-sm"
        >
          <option value="">All Departments</option>
          {departments.map((d) => (
            <option key={d} value={d}>
              {d}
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

      <div className="hris-panel overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)] text-xs font-semibold text-[var(--ink-muted)]">
            <tr>
              <th className="px-4 py-3">Employee ({filteredEmployees.length})</th>
              <th className="px-4 py-3">Dept / Position</th>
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
                    <p className="text-xs text-[var(--ink-muted)]">{emp.department}</p>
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
                  <td className="px-4 py-3.5 text-xs font-mono text-[var(--ink-secondary)] space-y-0.5">
                    <div>SSS: {emp.sss_no || '—'}</div>
                    <div>PHIC: {emp.philhealth_no || '—'}</div>
                    <div>HDMF: {emp.pagibig_no || '—'} · TIN: {emp.tin_no || '—'}</div>
                  </td>
                  <td className="px-4 py-3.5 text-xs font-mono text-[var(--ink-secondary)]">
                    VL {emp.vl_credits} · SL {emp.sl_credits} · SIL {emp.sil_credits}
                  </td>
                  <td className="px-4 py-3.5">
                    <span
                      title="PIN is securely hashed; edit employee to reset"
                      className="rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-xs font-bold text-[var(--ink-muted)]"
                    >
                      ••••
                    </span>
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

      {/* Add / Edit Employee 201 Modal */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="employee-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
        >
          <div className="hris-panel max-h-[90vh] w-full max-w-2xl overflow-y-auto p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
              <h3 id="employee-modal-title" className="text-base font-bold text-[var(--ink)]">
                {editingId ? 'Edit Employee' : 'New Employee'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close modal"
                className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleSave} className="mt-4 space-y-4">
              {error && (
                <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-xs font-medium text-[var(--danger)]">
                  {error}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">Employee Code</label>
                  <input
                    required
                    value={form.employee_code}
                    onChange={(e) => setForm({ ...form, employee_code: e.target.value })}
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">Full Name</label>
                  <input
                    required
                    value={form.full_name}
                    onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">Department</label>
                  <select
                    required
                    value={form.department}
                    onChange={(e) => setForm({ ...form, department: e.target.value })}
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  >
                    {departments.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">Position</label>
                  <input
                    required
                    value={form.position}
                    onChange={(e) => setForm({ ...form, position: e.target.value })}
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">Status</label>
                  <select
                    value={form.employment_status}
                    onChange={(e) =>
                      setForm({ ...form, employment_status: e.target.value as EmploymentStatus })
                    }
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  >
                    <option value="Regular">Regular</option>
                    <option value="Probationary">Probationary</option>
                    <option value="Contractual">Contractual</option>
                    <option value="Part-Time">Part-Time</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">Pay Basis</label>
                  <select
                    value={form.pay_basis}
                    onChange={(e) => setForm({ ...form, pay_basis: e.target.value as PayBasis })}
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  >
                    <option value="daily">Daily Rate</option>
                    <option value="monthly">Monthly Fixed</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">Base Rate (₱)</label>
                  <input
                    type="number"
                    required
                    value={form.base_rate}
                    onChange={(e) => setForm({ ...form, base_rate: e.target.value })}
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">Allowance</label>
                  <input
                    type="number"
                    value={form.allowance_per_cutoff}
                    onChange={(e) => setForm({ ...form, allowance_per_cutoff: e.target.value })}
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                    {editingId ? 'Reset PIN (optional)' : '4-Digit PIN'}
                  </label>
                  <input
                    required={!editingId}
                    maxLength={4}
                    placeholder={editingId ? 'Keep current' : '1234'}
                    value={form.kiosk_pin}
                    onChange={(e) =>
                      setForm({ ...form, kiosk_pin: e.target.value.replace(/\D/g, '').slice(0, 4) })
                    }
                    className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                    Rest Days / Week
                  </label>
                  <select
                    value={form.rest_days_per_week}
                    onChange={(e) =>
                      setForm({ ...form, rest_days_per_week: Number(e.target.value) === 2 ? 2 : 1 })
                    }
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  >
                    <option value={1}>1 Rest Day / wk (26 days/mo)</option>
                    <option value={2}>2 Rest Days / wk (22 days/mo)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">Hire Date</label>
                  <input
                    type="date"
                    value={form.hire_date}
                    onChange={(e) => setForm({ ...form, hire_date: e.target.value })}
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">Phone</label>
                  <input
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">SSS No.</label>
                  <input
                    value={form.sss_no}
                    onChange={(e) => setForm({ ...form, sss_no: e.target.value })}
                    className="hris-input mt-1 w-full px-3 py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">PhilHealth No.</label>
                  <input
                    value={form.philhealth_no}
                    onChange={(e) => setForm({ ...form, philhealth_no: e.target.value })}
                    className="hris-input mt-1 w-full px-3 py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">Pag-IBIG No.</label>
                  <input
                    value={form.pagibig_no}
                    onChange={(e) => setForm({ ...form, pagibig_no: e.target.value })}
                    className="hris-input mt-1 w-full px-3 py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">TIN</label>
                  <input
                    value={form.tin_no}
                    onChange={(e) => setForm({ ...form, tin_no: e.target.value })}
                    className="hris-input mt-1 w-full px-3 py-2 font-mono text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">VL Credits</label>
                  <input
                    type="number"
                    step="0.5"
                    value={form.vl_credits}
                    onChange={(e) => setForm({ ...form, vl_credits: e.target.value })}
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">SL Credits</label>
                  <input
                    type="number"
                    step="0.5"
                    value={form.sl_credits}
                    onChange={(e) => setForm({ ...form, sl_credits: e.target.value })}
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">SIL Credits</label>
                  <input
                    type="number"
                    step="0.5"
                    value={form.sil_credits}
                    onChange={(e) => setForm({ ...form, sil_credits: e.target.value })}
                    className="hris-input mt-1 w-full px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[var(--border)]">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="hris-btn-secondary px-4 py-2 text-sm"
                >
                  Cancel
                </button>
                <button type="submit" className="hris-btn-primary px-5 py-2 text-sm">
                  Save Employee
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
