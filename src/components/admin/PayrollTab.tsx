import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Calculator,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  FileText,
  Play,
  Plus,
  Printer,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { DoleFinalPayModal } from './DoleFinalPayModal';
import {
  computePayPeriodRange,
  describePayCycle,
  formatPeso,
  ordinalDay,
  toPhtDateString,
} from '../../lib/format';
import { downloadStyledExcel } from '../../lib/excelExport';
import { ConfirmDialog } from '../ConfirmDialog';
import { PayslipSlip } from './PayslipSlip';
import {
  applyPayrollItemAdjustments,
  computeCutoffStatutory,
  normalizeOtherDeductions,
  round2,
} from '../../../server/phPayroll';
import type {
  Branch,
  CompanySettings,
  OtherDeduction,
  PayrollItem,
  PayrollRun,
} from '../../../server/types';

interface OtherDeductionRow {
  name: string;
  amount: string;
}

interface AdjustmentFormState {
  cash_incentive: string;
  apply_sss: boolean;
  apply_philhealth: boolean;
  apply_pagibig: boolean;
  sss_loan: string;
  pagibig_loan: string;
  cash_borrow: string;
  cash_advance: string;
  other_deductions: OtherDeductionRow[];
  adjustment_notes: string;
}

function getOtherDeductions(item: PayrollItem): OtherDeduction[] {
  return normalizeOtherDeductions(item.other_deductions);
}

function getOtherDeductionsTotal(item: PayrollItem): number {
  return round2(getOtherDeductions(item).reduce((s, d) => s + d.amount, 0));
}

function formatOtherDeductionsBreakdown(item: PayrollItem): string {
  const list = getOtherDeductions(item);
  if (list.length === 0) return '';
  return list.map((d) => `${d.name}: ${formatPeso(d.amount)}`).join('; ');
}

function itemToAdjustmentForm(item: PayrollItem): AdjustmentFormState {
  const others = getOtherDeductions(item).map((d) => ({
    name: d.name,
    amount: String(d.amount),
  }));
  return {
    cash_incentive: item.cash_incentive ? String(item.cash_incentive) : '',
    apply_sss: Boolean(item.apply_sss),
    apply_philhealth: Boolean(item.apply_philhealth),
    apply_pagibig: Boolean(item.apply_pagibig),
    sss_loan: item.sss_loan ? String(item.sss_loan) : '',
    pagibig_loan: item.pagibig_loan ? String(item.pagibig_loan) : '',
    cash_borrow: item.cash_borrow ? String(item.cash_borrow) : '',
    cash_advance: item.cash_advance ? String(item.cash_advance) : '',
    other_deductions: others,
    adjustment_notes: item.adjustment_notes ?? '',
  };
}

function getConstantTotal(item: PayrollItem): number {
  return round2(
    item.constant_deductions ?? item.sss_ee + item.philhealth_ee + item.pagibig_ee
  );
}

function getNonConstantTotal(item: PayrollItem): number {
  return round2(
    item.non_constant_deductions ??
      (item.sss_loan ?? 0) +
        (item.pagibig_loan ?? 0) +
        (item.cash_borrow ?? 0) +
        (item.cash_advance ?? 0) +
        getOtherDeductionsTotal(item)
  );
}

function getUncoveredAmount(item: PayrollItem): number {
  return round2(Math.max(0, item.total_deductions - item.gross_pay));
}

export interface PayrollTabProps {
  initialBranchId?: number | null;
  onInitialBranchConsumed?: () => void;
}

export function PayrollTab({ initialBranchId, onInitialBranchConsumed }: PayrollTabProps = {}) {
  const [branches, setBranches] = useState<Branch[]>([]);
  const [activeBranchId, setActiveBranchId] = useState<number | null>(
    () => initialBranchId ?? null
  );
  const [runs, setRuns] = useState<PayrollRun[]>([]);
  const [finalPayOpen, setFinalPayOpen] = useState(false);
  const [selectedRun, setSelectedRun] = useState<PayrollRun | null>(null);
  const [items, setItems] = useState<PayrollItem[]>([]);
  const [settings, setSettings] = useState<CompanySettings | null>(null);
  const [payslip, setPayslip] = useState<PayrollItem | null>(null);
  const [batchPrintItems, setBatchPrintItems] = useState<PayrollItem[] | null>(null);

  const activeBranch = useMemo(
    () => branches.find((b) => b.id === activeBranchId) ?? null,
    [branches, activeBranchId]
  );

  const [viewTab, setViewTab] = useState<'pending' | 'adjusted'>('pending');
  const [showGenerator, setShowGenerator] = useState(false);

  const [adjustItem, setAdjustItem] = useState<PayrollItem | null>(null);
  const [adjustForm, setAdjustForm] = useState<AdjustmentFormState | null>(null);
  const [savingAdjust, setSavingAdjust] = useState(false);
  const [adjustError, setAdjustError] = useState('');
  const [busyItemId, setBusyItemId] = useState<number | null>(null);
  const [confirmMarkAll, setConfirmMarkAll] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [actionError, setActionError] = useState('');

  const [periodStart, setPeriodStart] = useState(() =>
    toPhtDateString(new Date(Date.now() - 14 * 86400000))
  );
  const [periodEnd, setPeriodEnd] = useState(() => toPhtDateString());
  const [payDate, setPayDate] = useState(() => toPhtDateString());
  const [running, setRunning] = useState(false);
  const [deleteRunId, setDeleteRunId] = useState<number | null>(null);
  const [runStatusFilter, setRunStatusFilter] = useState<'all' | 'draft' | 'finalized'>('all');
  const [search, setSearch] = useState('');
  const [positionFilter, setPositionFilter] = useState('');

  const filteredRuns = useMemo(
    () =>
      runs.filter((r) => (runStatusFilter === 'all' ? true : r.status === runStatusFilter)),
    [runs, runStatusFilter]
  );

  const currentRunIdx = useMemo(
    () => (selectedRun ? filteredRuns.findIndex((r) => r.id === selectedRun.id) : -1),
    [filteredRuns, selectedRun]
  );

  const positions = useMemo(
    () => Array.from(new Set(items.map((i) => i.position).filter(Boolean))).sort(),
    [items]
  );

  const pendingItems = useMemo(
    () => items.filter((i) => !i.is_adjusted),
    [items]
  );

  const adjustedItems = useMemo(
    () => items.filter((i) => Boolean(i.is_adjusted)),
    [items]
  );

  const activeList = useMemo(() => {
    const base =
      selectedRun?.status === 'finalized'
        ? items
        : viewTab === 'pending'
          ? pendingItems
          : adjustedItems;
    const q = search.trim().toLowerCase();
    return base.filter((item) => {
      if (positionFilter && item.position !== positionFilter) return false;
      if (!q) return true;
      return (
        item.employee_name.toLowerCase().includes(q) ||
        item.employee_code.toLowerCase().includes(q) ||
        item.position.toLowerCase().includes(q)
      );
    });
  }, [selectedRun?.status, viewTab, items, pendingItems, adjustedItems, search, positionFilter]);

  const runSubtotals = useMemo(() => {
    const constant = round2(items.reduce((s, i) => s + getConstantTotal(i), 0));
    const nonConstant = round2(items.reduce((s, i) => s + getNonConstantTotal(i), 0));
    const incentives = round2(items.reduce((s, i) => s + (i.cash_incentive ?? 0), 0));
    return { constant, nonConstant, incentives };
  }, [items]);

  const progressPct = useMemo(() => {
    if (items.length === 0) return 0;
    return Math.round((adjustedItems.length / items.length) * 100);
  }, [items.length, adjustedItems.length]);

  const canFinalize =
    selectedRun?.status === 'draft' && items.length > 0 && pendingItems.length === 0;

  const canExport =
    Boolean(selectedRun) &&
    (selectedRun?.status === 'finalized' ||
      (viewTab === 'adjusted' && adjustedItems.length > 0));

  const adjustIdx = useMemo(
    () => (adjustItem ? activeList.findIndex((i) => i.id === adjustItem.id) : -1),
    [activeList, adjustItem]
  );

  const liveStatutory = useMemo(() => {
    if (!adjustItem || !settings || !selectedRun) return null;
    return computeCutoffStatutory(
      adjustItem.pay_basis,
      adjustItem.base_rate,
      adjustItem.rest_days_per_week,
      settings,
      selectedRun.pay_frequency
    );
  }, [adjustItem, settings, selectedRun]);

  const livePreview = useMemo(() => {
    if (!adjustItem || !adjustForm || !settings || !selectedRun) return null;
    return applyPayrollItemAdjustments(
      adjustItem,
      {
        cash_incentive: Number(adjustForm.cash_incentive) || 0,
        apply_sss: adjustForm.apply_sss,
        apply_philhealth: adjustForm.apply_philhealth,
        apply_pagibig: adjustForm.apply_pagibig,
        sss_loan: Number(adjustForm.sss_loan) || 0,
        pagibig_loan: Number(adjustForm.pagibig_loan) || 0,
        cash_borrow: Number(adjustForm.cash_borrow) || 0,
        cash_advance: Number(adjustForm.cash_advance) || 0,
        other_deductions: adjustForm.other_deductions
          .map((row) => ({
            name: row.name.trim() || 'Other',
            amount: Number(row.amount) || 0,
          }))
          .filter((row) => row.amount > 0),
        adjustment_notes: adjustForm.adjustment_notes,
      },
      adjustItem.rest_days_per_week,
      settings,
      selectedRun.pay_frequency
    );
  }, [adjustItem, adjustForm, settings, selectedRun]);

  const applyPeriodMode = (
    mode: 'current' | 'previous' | 'first' | 'second',
    cfg: CompanySettings | null = settings
  ) => {
    const activeCfg = cfg ?? { pay_frequency: 'semi-monthly' as const };
    const range = computePayPeriodRange(activeCfg, mode);
    setPeriodStart(range.start);
    setPeriodEnd(range.end);
    setPayDate(range.payDate);
  };

  const openAdjustModal = (item: PayrollItem) => {
    setAdjustItem(item);
    setAdjustForm(itemToAdjustmentForm(item));
    setAdjustError('');
  };

  const closeAdjustModal = () => {
    if (savingAdjust) return;
    setAdjustItem(null);
    setAdjustForm(null);
    setAdjustError('');
  };

  useEffect(() => {
    if (!payslip && !batchPrintItems) return;
    document.body.classList.add('printing-payslip');
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPayslip(null);
        setBatchPrintItems(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.classList.remove('printing-payslip');
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [payslip, batchPrintItems]);

  useEffect(() => {
    if (!adjustItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !savingAdjust) closeAdjustModal();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [adjustItem, savingAdjust]);

  const saveAdjustment = async (andNext: boolean) => {
    if (!selectedRun || !adjustItem || !adjustForm) return;
    const fields = [
      ['Cash Incentive', adjustForm.cash_incentive],
      ['SSS Loan', adjustForm.sss_loan],
      ['Pag-IBIG Loan', adjustForm.pagibig_loan],
      ['Cash Borrow', adjustForm.cash_borrow],
      ['Cash Advance', adjustForm.cash_advance],
    ] as const;

    for (const [label, raw] of fields) {
      const val = raw.trim() === '' ? 0 : Number(raw);
      if (!Number.isFinite(val) || val < 0) {
        setAdjustError(`${label} must be a non-negative number.`);
        return;
      }
    }

    const cleanedOthers: OtherDeduction[] = [];
    for (const row of adjustForm.other_deductions) {
      const name = row.name.trim();
      const rawAmt = row.amount.trim();
      if (!name && !rawAmt) continue;
      const amt = rawAmt === '' ? 0 : Number(rawAmt);
      if (!Number.isFinite(amt) || amt < 0) {
        setAdjustError('Other deduction amounts must be non-negative numbers.');
        return;
      }
      if (amt > 0 && !name) {
        setAdjustError('Please enter a name for every other deduction with an amount.');
        return;
      }
      if (amt > 0) {
        cleanedOthers.push({ name, amount: round2(amt) });
      }
    }

    // Determine next employee before mutating state
    const nextInList =
      andNext && adjustIdx >= 0 && adjustIdx < activeList.length - 1
        ? activeList[adjustIdx + 1]
        : null;
    const wasLastPending =
      viewTab === 'pending' && pendingItems.length === 1 && pendingItems[0].id === adjustItem.id;

    setSavingAdjust(true);
    setAdjustError('');
    try {
      const res = await apiFetch<{ run: PayrollRun; item: PayrollItem }>(
        `/api/admin/payroll/${selectedRun.id}/items/${adjustItem.id}`,
        {
          method: 'PATCH',
          auth: true,
          body: JSON.stringify({
            cash_incentive: Number(adjustForm.cash_incentive) || 0,
            apply_sss: adjustForm.apply_sss,
            apply_philhealth: adjustForm.apply_philhealth,
            apply_pagibig: adjustForm.apply_pagibig,
            sss_loan: Number(adjustForm.sss_loan) || 0,
            pagibig_loan: Number(adjustForm.pagibig_loan) || 0,
            cash_borrow: Number(adjustForm.cash_borrow) || 0,
            cash_advance: Number(adjustForm.cash_advance) || 0,
            other_deductions: cleanedOthers,
            adjustment_notes: adjustForm.adjustment_notes.trim(),
          }),
        }
      );

      setSelectedRun(res.run);
      setRuns((prev) => prev.map((r) => (r.id === res.run.id ? res.run : r)));
      setItems((prev) => prev.map((i) => (i.id === res.item.id ? res.item : i)));
      void refreshBranches();

      if (nextInList) {
        setAdjustItem(nextInList);
        setAdjustForm(itemToAdjustmentForm(nextInList));
      } else {
        setAdjustItem(null);
        setAdjustForm(null);
        if (wasLastPending) {
          setViewTab('adjusted');
        }
      }
    } catch (err) {
      setAdjustError((err as Error).message);
    } finally {
      setSavingAdjust(false);
    }
  };

  const handleToggleItemStatus = async (item: PayrollItem, isAdjusted: boolean) => {
    if (!selectedRun) return;
    setBusyItemId(item.id);
    setActionError('');
    const wasLastPending =
      isAdjusted && pendingItems.length === 1 && pendingItems[0].id === item.id;
    try {
      const res = await apiFetch<{ item: PayrollItem }>(
        `/api/admin/payroll/${selectedRun.id}/items/${item.id}/status`,
        {
          method: 'PATCH',
          auth: true,
          body: JSON.stringify({ is_adjusted: isAdjusted }),
        }
      );
      setItems((prev) => prev.map((i) => (i.id === res.item.id ? res.item : i)));
      void refreshBranches();
      if (wasLastPending) {
        setViewTab('adjusted');
      }
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setBusyItemId(null);
    }
  };

  const handleMarkAllReady = async () => {
    if (!selectedRun) return;
    setConfirmMarkAll(false);
    setMarkingAll(true);
    setActionError('');
    try {
      const res = await apiFetch<{ run: PayrollRun; items: PayrollItem[] }>(
        `/api/admin/payroll/${selectedRun.id}/mark-all-adjusted`,
        { method: 'POST', auth: true }
      );
      setSelectedRun(res.run);
      setItems(res.items);
      setViewTab('adjusted');
      void refreshBranches();
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setMarkingAll(false);
    }
  };

  const handleExportPayroll = () => {
    if (!selectedRun || !canExport) return;
    const exportRows = activeList;
    const statusLabel =
      selectedRun.status === 'finalized' ? 'Finalized' : 'Adjusted (Draft)';
    const branchSlug = activeBranch
      ? `${activeBranch.name.replace(/\s+/g, '_')}_`
      : '';
    const companyHeader =
      activeBranch?.business_name?.trim() || settings?.company_name || 'FLOW Lounge & Bar';
    const branchSubtitle = activeBranch ? `Branch: ${activeBranch.name} · ` : '';
    void downloadStyledExcel({
      filename: `Payroll_${branchSlug}${selectedRun.period_start}_to_${selectedRun.period_end}.xlsx`,
      sheetName: 'Payroll Register',
      companyName: companyHeader,
      title: 'Payroll Register (Adjusted / Final)',
      subtitle: `${branchSubtitle}Cutoff: ${selectedRun.period_start} to ${selectedRun.period_end} · Pay Date: ${selectedRun.pay_date} · Status: ${statusLabel}`,
      columns: [
        { header: 'Code', format: 'text', minWidth: 11 },
        { header: 'Employee', format: 'text', minWidth: 20, bold: true },
        { header: 'Position', format: 'text', minWidth: 16 },
        { header: 'Days', format: 'integer', minWidth: 8, sum: true },
        { header: 'Reg Hrs', format: 'decimal', minWidth: 10, sum: true },
        { header: 'Basic Pay', format: 'currency', minWidth: 13, sum: true },
        { header: 'OT Pay', format: 'currency', minWidth: 12, sum: true },
        { header: 'Night Diff', format: 'currency', minWidth: 12, sum: true },
        { header: 'Holiday Pay', format: 'currency', minWidth: 13, sum: true },
        { header: 'Allowance', format: 'currency', minWidth: 12, sum: true },
        { header: 'Cash Incentive', format: 'currency', minWidth: 14, sum: true },
        { header: 'Gross Pay', format: 'currency', minWidth: 14, bold: true, sum: true },
        { header: 'SSS EE', format: 'currency', minWidth: 12, sum: true },
        { header: 'PhilHealth EE', format: 'currency', minWidth: 14, sum: true },
        { header: 'Pag-IBIG EE', format: 'currency', minWidth: 13, sum: true },
        { header: 'Constant Deductions', format: 'currency', minWidth: 18, bold: true, sum: true },
        { header: 'SSS Loan', format: 'currency', minWidth: 12, sum: true },
        { header: 'Pag-IBIG Loan', format: 'currency', minWidth: 14, sum: true },
        { header: 'Cash Borrow', format: 'currency', minWidth: 13, sum: true },
        { header: 'Cash Advance', format: 'currency', minWidth: 14, sum: true },
        { header: 'Other Deductions', format: 'currency', minWidth: 16, sum: true },
        { header: 'Other Deductions Breakdown', format: 'text', minWidth: 26 },
        {
          header: 'Non-Constant Deductions',
          format: 'currency',
          minWidth: 22,
          bold: true,
          sum: true,
        },
        { header: 'Total Deductions', format: 'currency', minWidth: 16, bold: true, sum: true },
        { header: 'Net Pay', format: 'currency', minWidth: 14, bold: true, sum: true },
        { header: '13th Month Accrual', format: 'currency', minWidth: 18, sum: true },
        { header: 'Remarks', format: 'text', minWidth: 24 },
      ],
      rows: exportRows.map((i) => [
        i.employee_code,
        i.employee_name,
        i.position,
        i.days_worked,
        i.regular_hours,
        i.basic_pay,
        i.overtime_pay,
        i.night_diff_pay,
        i.holiday_pay,
        i.allowance_pay,
        i.cash_incentive ?? 0,
        i.gross_pay,
        i.sss_ee,
        i.philhealth_ee,
        i.pagibig_ee,
        getConstantTotal(i),
        i.sss_loan ?? 0,
        i.pagibig_loan ?? 0,
        i.cash_borrow ?? 0,
        i.cash_advance ?? 0,
        getOtherDeductionsTotal(i),
        formatOtherDeductionsBreakdown(i),
        getNonConstantTotal(i),
        i.total_deductions,
        i.net_pay,
        i.thirteenth_month_accrual,
        i.adjustment_notes ?? '',
      ]),
      totalsLabel: `TOTALS (${exportRows.length} ${exportRows.length === 1 ? 'employee' : 'employees'})`,
      cellStyle: (_rIdx, cIdx) => {
        if (cIdx === 24) return { fillHex: 'FFECFDF5', fontHex: 'FF065F46', bold: true };
        return null;
      },
    });
  };

  const refreshBranches = async () => {
    const res = await apiFetch<{ branches: Branch[] }>('/api/admin/branches', { auth: true });
    setBranches(res.branches);
    return res.branches;
  };

  const loadRuns = async (branchId: number | null = activeBranchId, forceSelectFirst = false) => {
    if (!branchId) {
      setRuns([]);
      setSelectedRun(null);
      setItems([]);
      return [];
    }
    const data = await apiFetch<{ runs: PayrollRun[] }>(
      `/api/admin/payroll?branch_id=${branchId}`,
      { auth: true }
    );
    setRuns(data.runs);
    if (data.runs.length === 0) {
      setSelectedRun(null);
      setItems([]);
      setShowGenerator(true);
      return data.runs;
    }
    setShowGenerator(false);
    const stillExists = selectedRun && data.runs.some((r) => r.id === selectedRun.id);
    if (forceSelectFirst || !stillExists) {
      await loadRunDetails(data.runs[0].id);
    }
    return data.runs;
  };

  const loadRunDetails = async (runId: number) => {
    const data = await apiFetch<{
      run: PayrollRun;
      items: PayrollItem[];
      settings: CompanySettings;
    }>(`/api/admin/payroll/${runId}`, { auth: true });
    setSelectedRun(data.run);
    setItems(data.items);
    setSettings(data.settings);
    setActionError('');

    const hasPending = data.items.some((i) => !i.is_adjusted);
    setViewTab(data.run.status === 'finalized' || !hasPending ? 'adjusted' : 'pending');
  };

  useEffect(() => {
    apiFetch<{ settings: CompanySettings }>('/api/admin/settings', { auth: true })
      .then((res) => {
        setSettings(res.settings);
        applyPeriodMode('current', res.settings);
      })
      .catch(() => {});
    refreshBranches().then((list) => {
      if (list.length === 0) return;
      const targetId =
        initialBranchId && list.some((b) => b.id === initialBranchId)
          ? initialBranchId
          : list[0].id;
      setActiveBranchId(targetId);
      if (initialBranchId && onInitialBranchConsumed) {
        onInitialBranchConsumed();
      }
    });
  }, []);

  useEffect(() => {
    if (initialBranchId && branches.some((b) => b.id === initialBranchId)) {
      setActiveBranchId(initialBranchId);
      onInitialBranchConsumed?.();
    }
  }, [initialBranchId, branches]);

  useEffect(() => {
    if (!activeBranchId) return;
    setSelectedRun(null);
    setItems([]);
    setSearch('');
    setPositionFilter('');
    setRunStatusFilter('all');
    void loadRuns(activeBranchId, true);
  }, [activeBranchId]);

  const handleGenerate = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeBranchId) return;
    setRunning(true);
    setActionError('');
    try {
      const res = await apiFetch<{ run: PayrollRun; items: PayrollItem[] }>(
        '/api/admin/payroll/run',
        {
          method: 'POST',
          auth: true,
          body: JSON.stringify({
            branch_id: activeBranchId,
            period_start: periodStart,
            period_end: periodEnd,
            pay_date: payDate,
          }),
        }
      );
      setShowGenerator(false);
      await refreshBranches();
      await loadRuns(activeBranchId);
      await loadRunDetails(res.run.id);
      setViewTab('pending');
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setRunning(false);
    }
  };

  const handleFinalize = async (id: number) => {
    setActionError('');
    try {
      await apiFetch(`/api/admin/payroll/${id}/finalize`, { method: 'PATCH', auth: true });
      setAdjustItem(null);
      setAdjustForm(null);
      await refreshBranches();
      await loadRuns(activeBranchId);
      await loadRunDetails(id);
    } catch (err) {
      setActionError((err as Error).message);
    }
  };

  const handleDelete = (id: number) => {
    setDeleteRunId(id);
  };

  const confirmDeleteRun = async () => {
    if (deleteRunId === null) return;
    const id = deleteRunId;
    setDeleteRunId(null);
    await apiFetch(`/api/admin/payroll/${id}`, { method: 'DELETE', auth: true });
    setSelectedRun(null);
    setItems([]);
    await refreshBranches();
    const remaining = await loadRuns(activeBranchId, true);
    if (runStatusFilter === 'draft' && !remaining.some((r) => r.status === 'draft')) {
      setRunStatusFilter('all');
    }
  };

  return (
    <div className="space-y-5">
      {/* Page Header + Toggle New Run Generator */}
      <div className="hris-page-header flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-[var(--ink)]">Payroll</h2>
          <p className="text-sm text-[var(--ink-muted)]">
            Step 1: Generate Gross Pay · Step 2: Review &amp; Adjust each employee · Step 3: Finalize &amp; Export
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setFinalPayOpen(true)}
            className="hris-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
          >
            <Calculator className="h-3.5 w-3.5" aria-hidden="true" />
            DOLE Final Pay
          </button>
          {runs.length > 0 && (
            <button
              type="button"
              onClick={() => setShowGenerator((prev) => !prev)}
              className={`${
                showGenerator ? 'hris-btn-secondary' : 'hris-btn-primary'
              } inline-flex items-center gap-1.5 px-4 py-2 text-xs`}
            >
              {showGenerator ? (
                <>
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  Close Generator
                </>
              ) : (
                <>
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  New Payroll Run
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Strictly Per-Branch Tabs (1 tab per branch, zero branch mix-ups) */}
      {branches.length > 0 && (
        <div
          role="tablist"
          aria-label="Select branch for payroll"
          className="flex flex-wrap gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-1.5"
        >
          {branches.map((br) => {
            const active = br.id === activeBranchId;
            const pending = br.pending_adjustments ?? 0;
            return (
              <button
                key={br.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveBranchId(br.id)}
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                  active
                    ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs ring-1 ring-[var(--border)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                <Building2
                  className={`h-3.5 w-3.5 ${
                    active ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'
                  }`}
                  aria-hidden="true"
                />
                <span>{br.name}</span>
                {br.business_name && (
                  <span className="hidden text-[11px] font-normal text-[var(--ink-muted)] sm:inline">
                    · {br.business_name}
                  </span>
                )}
                {pending > 0 ? (
                  <span className="rounded-full bg-[var(--warn-soft)] px-2 py-0.5 font-mono text-[10px] font-bold text-[var(--warn)]">
                    {pending} pending
                  </span>
                ) : (
                  <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                    {br.employee_count ?? 0}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Step 1: Generate Gross Pay Form (expanded when no runs or toggled open) */}
      {(showGenerator || runs.length === 0) && activeBranch && (
        <form onSubmit={handleGenerate} className="hris-panel space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-2.5 text-xs">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] font-mono text-[11px] font-bold text-white">
                1
              </span>
              <span className="font-semibold text-[var(--ink)]">
                Generate Gross Pay — {activeBranch.name}
                {activeBranch.business_name ? ` (${activeBranch.business_name})` : ''}
              </span>
              {settings && (
                <span className="hidden text-[var(--ink-muted)] sm:inline">
                  · {describePayCycle(settings)}
                </span>
              )}
            </div>
            {settings && (
              <div className="flex items-center gap-1.5">
                {settings.pay_frequency === 'weekly' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => applyPeriodMode('current')}
                      className="hris-btn-secondary px-2.5 py-1 text-xs"
                    >
                      This Week
                    </button>
                    <button
                      type="button"
                      onClick={() => applyPeriodMode('previous')}
                      className="hris-btn-secondary px-2.5 py-1 text-xs"
                    >
                      Last Week
                    </button>
                  </>
                ) : settings.pay_frequency === 'monthly' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => applyPeriodMode('current')}
                      className="hris-btn-secondary px-2.5 py-1 text-xs"
                    >
                      This Month
                    </button>
                    <button
                      type="button"
                      onClick={() => applyPeriodMode('previous')}
                      className="hris-btn-secondary px-2.5 py-1 text-xs"
                    >
                      Last Month
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => applyPeriodMode('first')}
                      className="hris-btn-secondary px-2.5 py-1 text-xs"
                    >
                      {ordinalDay(settings.semi_cutoff_1_start ?? 1)}–
                      {ordinalDay(settings.semi_cutoff_1_end ?? 15)}
                    </button>
                    <button
                      type="button"
                      onClick={() => applyPeriodMode('second')}
                      className="hris-btn-secondary px-2.5 py-1 text-xs"
                    >
                      {ordinalDay((settings.semi_cutoff_1_end ?? 15) + 1)}–
                      {(settings.semi_cutoff_1_start ?? 1) === 1
                        ? 'End'
                        : ordinalDay((settings.semi_cutoff_1_start ?? 1) - 1)}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 items-end gap-3 sm:flex sm:flex-wrap">
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Cutoff Start
              </label>
              <input
                type="date"
                required
                value={periodStart}
                onChange={(e) => setPeriodStart(e.target.value)}
                className="hris-input mt-1 w-full px-3 py-2 text-sm sm:w-auto"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Cutoff End
              </label>
              <input
                type="date"
                required
                value={periodEnd}
                onChange={(e) => setPeriodEnd(e.target.value)}
                className="hris-input mt-1 w-full px-3 py-2 text-sm sm:w-auto"
              />
            </div>
            <div className="col-span-2 sm:col-span-1">
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                Pay Date
              </label>
              <input
                type="date"
                required
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
                className="hris-input mt-1 w-full px-3 py-2 text-sm sm:w-auto"
              />
            </div>
            <button
              type="submit"
              disabled={running}
              className="hris-btn-primary col-span-2 inline-flex w-full items-center justify-center gap-2 px-5 py-2.5 text-sm sm:ml-auto sm:w-auto"
            >
              <Play className="h-4 w-4" aria-hidden="true" />
              {running ? 'Generating...' : 'Generate Gross Pay'}
            </button>
          </div>
          <p className="text-[11px] text-[var(--ink-muted)]">
            Computes Gross Pay from attendance and pre-applies each employee&apos;s default Constant Deductions (SSS, PhilHealth, Pag-IBIG). All employees start in <strong>Not Adjusted</strong> for review.
          </p>
        </form>
      )}

      {/* Payroll Run History Selector Bar */}
      {runs.length > 0 && (
        <div className="hris-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex flex-1 flex-wrap items-center gap-2.5 min-w-[260px]">
            <label
              htmlFor="payroll-run-select"
              className="text-xs font-semibold text-[var(--ink-secondary)] whitespace-nowrap"
            >
              Payroll Run
            </label>
            <select
              id="payroll-run-select"
              value={selectedRun?.id ?? ''}
              onChange={(e) => {
                const nextId = Number(e.target.value);
                if (nextId) loadRunDetails(nextId);
              }}
              className="hris-input flex-1 min-w-[230px] max-w-md px-3 py-1.5 text-sm font-medium tabular-nums"
            >
              {filteredRuns.length === 0 ? (
                <option value="">No runs match filter</option>
              ) : (
                filteredRuns.map((run) => (
                  <option key={run.id} value={run.id}>
                    {run.period_start} → {run.period_end} · Net {formatPeso(run.total_net)} (
                    {run.status.toUpperCase()})
                  </option>
                ))
              )}
            </select>

            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                aria-label="Newer payroll run"
                disabled={currentRunIdx <= 0}
                onClick={() => {
                  if (currentRunIdx > 0) loadRunDetails(filteredRuns[currentRunIdx - 1].id);
                }}
                className="hris-btn-secondary p-1.5 disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Older payroll run"
                disabled={currentRunIdx < 0 || currentRunIdx >= filteredRuns.length - 1}
                onClick={() => {
                  if (currentRunIdx >= 0 && currentRunIdx < filteredRuns.length - 1) {
                    loadRunDetails(filteredRuns[currentRunIdx + 1].id);
                  }
                }}
                className="hris-btn-secondary p-1.5 disabled:opacity-40"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-0.5">
              {(
                [
                  { id: 'all', label: `All (${runs.length})` },
                  { id: 'draft', label: 'Draft' },
                  { id: 'finalized', label: 'Finalized' },
                ] as const
              ).map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => {
                    setRunStatusFilter(st.id);
                    const nextList = runs.filter((r) =>
                      st.id === 'all' ? true : r.status === st.id
                    );
                    if (nextList.length > 0 && !nextList.some((r) => r.id === selectedRun?.id)) {
                      loadRunDetails(nextList[0].id);
                    }
                  }}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                    runStatusFilter === st.id
                      ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>

            {selectedRun && (
              <span
                className={`rounded-md border px-2 py-1 text-[11px] font-semibold uppercase ${
                  selectedRun.status === 'finalized'
                    ? 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ok)]'
                    : 'border-[var(--warn-border)] bg-[var(--warn-soft)] text-[var(--warn)]'
                }`}
              >
                {selectedRun.status}
              </span>
            )}
          </div>
        </div>
      )}

      {actionError && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] px-4 py-2.5 text-xs font-medium text-[var(--danger)]">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError('')}
            aria-label="Dismiss error"
            className="rounded p-1 hover:bg-black/10"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Selected Payroll Run Workspace */}
      {selectedRun && (
        <div className="space-y-4">
          {/* Summary KPIs + Progress Bar + Actions */}
          <div className="hris-panel space-y-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:flex sm:flex-wrap sm:gap-6">
                <div>
                  <p className="text-xs font-medium text-[var(--ink-muted)]">Total Gross</p>
                  <p className="font-mono text-lg font-bold text-[var(--ink)]">
                    {formatPeso(selectedRun.total_gross)}
                  </p>
                  {runSubtotals.incentives > 0 && (
                    <p className="font-mono text-[11px] text-[var(--ok)]">
                      incl. +{formatPeso(runSubtotals.incentives)} incentives
                    </p>
                  )}
                </div>
                <div>
                  <p className="text-xs font-medium text-[var(--ink-muted)]">Constant Ded.</p>
                  <p className="font-mono text-lg font-bold text-[var(--ink-secondary)]">
                    -{formatPeso(runSubtotals.constant)}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-medium text-[var(--ink-muted)]">Non-Constant Ded.</p>
                  <p className="font-mono text-lg font-bold text-[var(--danger)]">
                    -{formatPeso(runSubtotals.nonConstant)}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-medium text-[var(--ink-muted)]">Total Net Payout</p>
                  <p className="font-mono text-lg font-bold text-[var(--ok)]">
                    {formatPeso(selectedRun.total_net)}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setBatchPrintItems(activeList)}
                  disabled={!canExport}
                  title={
                    canExport
                      ? 'Print cut-and-envelope payslips for all employees — auto-fits to your paper size and orientation'
                      : 'Switch to the Adjusted (Final) tab to print payslips'
                  }
                  className="hris-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                  Print All Slips
                </button>
                <button
                  type="button"
                  onClick={handleExportPayroll}
                  disabled={!canExport}
                  title={
                    canExport
                      ? 'Export Adjusted / Final payroll register to Excel'
                      : 'Switch to the Adjusted (Final) tab to export Excel'
                  }
                  className="hris-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Export Excel
                </button>
                {selectedRun.status === 'draft' && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleFinalize(selectedRun.id)}
                      disabled={!canFinalize}
                      title={
                        canFinalize
                          ? 'Lock and finalize this payroll run'
                          : `${pendingItems.length} employee(s) still in Not Adjusted`
                      }
                      className="hris-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      Finalize Run
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(selectedRun.id)}
                      className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] p-2 text-[var(--danger)]"
                      aria-label="Delete draft run"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Draft Adjustment Progress Bar */}
            {selectedRun.status === 'draft' && (
              <div className="border-t border-[var(--border)] pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[var(--ink-secondary)]">
                    Adjustment Progress:{' '}
                    <span className="font-mono text-[var(--ink)]">
                      {adjustedItems.length} / {items.length}
                    </span>{' '}
                    employees ready ({progressPct}%)
                  </span>
                  {pendingItems.length > 0 ? (
                    <span className="text-[var(--warn)] font-medium">
                      {pendingItems.length} remaining in Not Adjusted — finish all to unlock Finalize Run
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-semibold text-[var(--ok)]">
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      All employees adjusted — ready to Finalize Run
                    </span>
                  )}
                </div>
                <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      pendingItems.length === 0 ? 'bg-[var(--ok)]' : 'bg-[var(--accent)]'
                    }`}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          {/* Two-Tab Switcher (Draft Runs) + Filters */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            {selectedRun.status === 'draft' ? (
              <div
                role="tablist"
                aria-label="Payroll adjustment stage"
                className="inline-flex rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewTab === 'pending'}
                  onClick={() => setViewTab('pending')}
                  className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                    viewTab === 'pending'
                      ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Not Adjusted</span>
                  <span
                    className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-bold ${
                      pendingItems.length > 0
                        ? 'bg-[var(--warn-soft)] text-[var(--warn)]'
                        : 'bg-[var(--ok-soft)] text-[var(--ok)]'
                    }`}
                  >
                    {pendingItems.length}
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewTab === 'adjusted'}
                  onClick={() => setViewTab('adjusted')}
                  className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                    viewTab === 'adjusted'
                      ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Adjusted (Final)</span>
                  <span className="rounded-full bg-[var(--ok-soft)] px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--ok)]">
                    {adjustedItems.length}
                  </span>
                </button>
              </div>
            ) : (
              <div className="inline-flex items-center gap-2 rounded-lg border border-[var(--ok-border)] bg-[var(--ok-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--ok)]">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                Finalized Payroll Register ({items.length} employees)
              </div>
            )}

            <div className="flex flex-1 flex-wrap items-center justify-end gap-2 min-w-[240px]">
              {selectedRun.status === 'draft' &&
                viewTab === 'pending' &&
                pendingItems.length > 0 && (
                  <button
                    type="button"
                    disabled={markingAll}
                    onClick={() => setConfirmMarkAll(true)}
                    className="hris-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold"
                  >
                    <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    {markingAll
                      ? 'Marking...'
                      : `Mark All Remaining Ready (${pendingItems.length})`}
                  </button>
                )}

              <div className="relative flex-1 max-w-xs min-w-[180px]">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search employee..."
                  className="hris-input w-full py-2 pl-9 pr-3 text-xs"
                />
              </div>

              <select
                value={positionFilter}
                onChange={(e) => setPositionFilter(e.target.value)}
                aria-label="Filter payroll by position"
                className="hris-input px-3 py-2 text-xs"
              >
                <option value="">All Positions</option>
                {positions.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* TABLE VIEW: NOT ADJUSTED (Draft only) */}
          {selectedRun.status === 'draft' && viewTab === 'pending' ? (
            pendingItems.length === 0 ? (
              <div className="hris-panel flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--ok-soft)] text-[var(--ok)]">
                  <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
                </div>
                <div>
                  <p className="text-sm font-bold text-[var(--ink)]">
                    All employees have been reviewed!
                  </p>
                  <p className="mt-1 text-xs text-[var(--ink-muted)]">
                    Switch to the Adjusted (Final) tab to review final net payouts, export Excel, and finalize this payroll run.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setViewTab('adjusted')}
                  className="hris-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs"
                >
                  Open Adjusted (Final)
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <div className="hris-panel overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)] font-semibold text-[var(--ink-muted)]">
                    <tr>
                      <th className="px-3 py-3">Employee ({activeList.length})</th>
                      <th className="px-3 py-3 text-right whitespace-nowrap">Basic</th>
                      <th className="px-3 py-3 text-right whitespace-nowrap">OT / ND / Hol</th>
                      <th className="px-3 py-3 text-right whitespace-nowrap">Allowance</th>
                      <th className="px-3 py-3 text-right whitespace-nowrap">Gross Pay</th>
                      <th className="px-3 py-3 text-right whitespace-nowrap">Default Constant</th>
                      <th className="px-3 py-3 text-right whitespace-nowrap">Est. Net</th>
                      <th className="px-3 py-3 text-right whitespace-nowrap">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {activeList.length === 0 ? (
                      <tr>
                        <td
                          colSpan={8}
                          className="px-4 py-8 text-center text-xs text-[var(--ink-muted)]"
                        >
                          No unadjusted employees match your filter.
                        </td>
                      </tr>
                    ) : (
                      activeList.map((item) => {
                        const constantTotal = getConstantTotal(item);
                        const isBusy = busyItemId === item.id;
                        return (
                          <tr key={item.id} className="hover:bg-[var(--surface-hover)]">
                            <td className="px-3 py-3">
                              <p className="font-semibold text-[var(--ink)] whitespace-nowrap">
                                {item.employee_name}
                              </p>
                              <p className="text-[11px] text-[var(--ink-muted)] whitespace-nowrap">
                                {item.position} · {item.days_worked}d · {item.regular_hours}h reg
                                {(item.paid_leave_days ?? 0) > 0 &&
                                  ` · +${item.paid_leave_days}d leave`}
                                {(item.absent_days ?? 0) > 0 && ` · ${item.absent_days}d absent`}
                              </p>
                            </td>
                            <td className="px-3 py-3 text-right font-mono text-[var(--ink-secondary)] whitespace-nowrap">
                              {formatPeso(item.basic_pay)}
                            </td>
                            <td className="px-3 py-3 text-right font-mono text-[var(--ok)] whitespace-nowrap">
                              {formatPeso(
                                item.overtime_pay + item.night_diff_pay + item.holiday_pay
                              )}
                            </td>
                            <td className="px-3 py-3 text-right font-mono text-[var(--ink-secondary)] whitespace-nowrap">
                              {formatPeso(item.allowance_pay)}
                            </td>
                            <td className="px-3 py-3 text-right font-mono font-semibold text-[var(--ink)] whitespace-nowrap">
                              {formatPeso(item.gross_pay)}
                            </td>
                            <td className="px-3 py-3 text-right font-mono text-[var(--ink-secondary)] whitespace-nowrap">
                              <div>{formatPeso(constantTotal)}</div>
                              <div className="text-[10px] text-[var(--ink-muted)]">
                                {[
                                  item.apply_sss ? 'SSS' : null,
                                  item.apply_philhealth ? 'PHIC' : null,
                                  item.apply_pagibig ? 'HDMF' : null,
                                ]
                                  .filter(Boolean)
                                  .join(' · ') || 'None'}
                              </div>
                            </td>
                            <td className="px-3 py-3 text-right font-mono font-semibold text-[var(--ink)] whitespace-nowrap">
                              {formatPeso(item.net_pay)}
                            </td>
                            <td className="px-3 py-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openAdjustModal(item)}
                                  className="hris-btn-primary inline-flex items-center gap-1 px-3 py-1.5 text-xs"
                                >
                                  <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                                  Adjust
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleToggleItemStatus(item, true)}
                                  title="Confirm with no non-constant adjustments and move to Adjusted (Final)"
                                  className="hris-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs disabled:opacity-50"
                                >
                                  <Check className="h-3.5 w-3.5 text-[var(--ok)]" aria-hidden="true" />
                                  Mark Ready
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            )
          ) : (
            /* TABLE VIEW: ADJUSTED (FINAL) OR FINALIZED RUN */
            selectedRun.status === 'draft' && adjustedItems.length === 0 ? (
              <div className="hris-panel flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--surface-subtle)] text-[var(--ink-muted)]">
                  <Clock className="h-6 w-6" aria-hidden="true" />
                </div>
                <div>
                  <p className="text-sm font-bold text-[var(--ink)]">
                    No employees in Adjusted (Final) yet
                  </p>
                  <p className="mt-1 text-xs text-[var(--ink-muted)]">
                    Start in the Not Adjusted tab to enter incentives or non-constant deductions, or mark employees ready.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setViewTab('pending')}
                  className="hris-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs"
                >
                  Review Not Adjusted ({pendingItems.length})
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <div className="hris-panel overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)] font-semibold text-[var(--ink-muted)]">
                    <tr>
                      <th className="px-2.5 py-3">Employee ({activeList.length})</th>
                      <th className="px-2.5 py-3 text-right whitespace-nowrap">Basic</th>
                      <th className="px-2.5 py-3 text-right whitespace-nowrap">OT/ND/Hol</th>
                      <th className="px-2.5 py-3 text-right whitespace-nowrap">Incentive</th>
                      <th className="px-2.5 py-3 text-right whitespace-nowrap">Gross</th>
                      <th className="px-2.5 py-3 text-right whitespace-nowrap">Constant</th>
                      <th className="px-2.5 py-3 text-right whitespace-nowrap">Non-Constant</th>
                      <th className="px-2.5 py-3 text-right whitespace-nowrap">Net Pay</th>
                      <th className="px-2.5 py-3 text-right whitespace-nowrap">13th Mo.</th>
                      <th className="px-2.5 py-3 text-right whitespace-nowrap">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {activeList.length === 0 ? (
                      <tr>
                        <td
                          colSpan={10}
                          className="px-4 py-8 text-center text-xs text-[var(--ink-muted)]"
                        >
                          No employees match your filter.
                        </td>
                      </tr>
                    ) : (
                      activeList.map((item) => {
                        const constantTotal = getConstantTotal(item);
                        const nonConstantTotal = getNonConstantTotal(item);
                        const uncovered = getUncoveredAmount(item);
                        const cashIncentive = item.cash_incentive ?? 0;
                        const isBusy = busyItemId === item.id;

                        return (
                          <tr key={item.id} className="hover:bg-[var(--surface-hover)]">
                            <td className="px-2.5 py-3">
                              <p className="font-semibold text-[var(--ink)] whitespace-nowrap">
                                {item.employee_name}
                              </p>
                              <p className="text-[11px] text-[var(--ink-muted)] whitespace-nowrap">
                                {item.days_worked}d · {item.regular_hours}h reg
                                {(item.paid_leave_days ?? 0) > 0 &&
                                  ` · +${item.paid_leave_days}d leave`}
                                {(item.absent_days ?? 0) > 0 && ` · ${item.absent_days}d absent`}
                              </p>
                              {item.adjustment_notes && (
                                <p
                                  className="mt-0.5 max-w-[200px] truncate text-[11px] text-[var(--accent)]"
                                  title={item.adjustment_notes}
                                >
                                  Note: {item.adjustment_notes}
                                </p>
                              )}
                            </td>
                            <td className="px-2.5 py-3 text-right font-mono text-[var(--ink-secondary)] whitespace-nowrap">
                              {formatPeso(item.basic_pay)}
                            </td>
                            <td className="px-2.5 py-3 text-right font-mono text-[var(--ok)] whitespace-nowrap">
                              {formatPeso(
                                item.overtime_pay + item.night_diff_pay + item.holiday_pay
                              )}
                            </td>
                            <td
                              className={`px-2.5 py-3 text-right font-mono whitespace-nowrap ${
                                cashIncentive > 0
                                  ? 'font-semibold text-[var(--ok)]'
                                  : 'text-[var(--ink-muted)]'
                              }`}
                            >
                              {cashIncentive > 0 ? `+${formatPeso(cashIncentive)}` : '—'}
                            </td>
                            <td className="px-2.5 py-3 text-right font-mono font-semibold text-[var(--ink)] whitespace-nowrap">
                              {formatPeso(item.gross_pay)}
                            </td>
                            <td className="px-2.5 py-3 text-right font-mono text-[var(--ink-secondary)] whitespace-nowrap">
                              <div>{formatPeso(constantTotal)}</div>
                              <div className="text-[10px] text-[var(--ink-muted)]">
                                {[
                                  item.apply_sss ? 'SSS' : null,
                                  item.apply_philhealth ? 'PHIC' : null,
                                  item.apply_pagibig ? 'HDMF' : null,
                                ]
                                  .filter(Boolean)
                                  .join(' · ') || 'None'}
                              </div>
                            </td>
                            <td
                              className={`px-2.5 py-3 text-right font-mono whitespace-nowrap ${
                                nonConstantTotal > 0
                                  ? 'font-semibold text-[var(--danger)]'
                                  : 'text-[var(--ink-muted)]'
                              }`}
                            >
                              {nonConstantTotal > 0 ? `-${formatPeso(nonConstantTotal)}` : '—'}
                            </td>
                            <td className="px-2.5 py-3 text-right whitespace-nowrap">
                              <div className="font-mono text-sm font-bold text-[var(--ok)]">
                                {formatPeso(item.net_pay)}
                              </div>
                              {uncovered > 0 && (
                                <div
                                  className="mt-0.5 inline-flex items-center gap-1 rounded border border-[var(--danger-border)] bg-[var(--danger-soft)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--danger)]"
                                  title={`Deductions exceed gross pay by ${formatPeso(uncovered)}`}
                                >
                                  <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                                  Excess {formatPeso(uncovered)}
                                </div>
                              )}
                            </td>
                            <td className="px-2.5 py-3 text-right font-mono text-[var(--ink-muted)] whitespace-nowrap">
                              +{formatPeso(item.thirteenth_month_accrual)}
                            </td>
                            <td className="px-2.5 py-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                {selectedRun.status === 'draft' && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => openAdjustModal(item)}
                                      className="hris-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs"
                                    >
                                      <SlidersHorizontal
                                        className="h-3.5 w-3.5"
                                        aria-hidden="true"
                                      />
                                      Edit
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => handleToggleItemStatus(item, false)}
                                      title="Move back to Not Adjusted"
                                      aria-label={`Move ${item.employee_name} back to Not Adjusted`}
                                      className="hris-btn-secondary p-1.5 text-[var(--ink-muted)] hover:text-[var(--warn)] disabled:opacity-50"
                                    >
                                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                  </>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setPayslip(item)}
                                  className="hris-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs"
                                >
                                  <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                                  Payslip
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            )
          )}
        </div>
      )}

      {/* Draft Payroll Adjustment Modal */}
      {adjustItem && adjustForm && selectedRun && livePreview && liveStatutory && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="adjust-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
        >
          <div className="hris-panel flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-4">
              <div>
                <h3 id="adjust-modal-title" className="text-base font-bold text-[var(--ink)]">
                  Adjust Payroll — {adjustItem.employee_name}
                </h3>
                <p className="text-xs text-[var(--ink-muted)]">
                  {adjustItem.employee_code} · {adjustItem.position}
                  {adjustIdx >= 0 &&
                    ` · ${adjustIdx + 1} of ${activeList.length} ${
                      viewTab === 'pending' ? 'unadjusted' : 'adjusted'
                    }`}
                </p>
              </div>
              <button
                type="button"
                onClick={closeAdjustModal}
                disabled={savingAdjust}
                aria-label="Close payroll adjustment modal"
                className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
              {adjustError && (
                <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3.5 py-2.5 text-xs font-medium text-[var(--danger)]">
                  {adjustError}
                </div>
              )}

              {/* Base Gross Recap */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs">
                <span className="text-[var(--ink-muted)]">
                  Base Gross ({adjustItem.days_worked}d · {adjustItem.regular_hours}h reg)
                </span>
                <span className="font-mono font-semibold text-[var(--ink)]">
                  {formatPeso(
                    round2(
                      Math.max(
                        0,
                        adjustItem.basic_pay +
                          adjustItem.overtime_pay +
                          adjustItem.night_diff_pay +
                          adjustItem.holiday_pay +
                          adjustItem.allowance_pay -
                          adjustItem.late_undertime_deduction
                      )
                    )
                  )}
                </span>
              </div>

              {/* Non-Constant Earnings: Cash Incentive */}
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                  Non-Constant Earnings
                </p>
                <div className="mt-2">
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                    Cash Incentive (₱)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={adjustForm.cash_incentive}
                    onChange={(e) =>
                      setAdjustForm({ ...adjustForm, cash_incentive: e.target.value })
                    }
                    className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
                  />
                  <p className="mt-1 text-[11px] text-[var(--ink-muted)]">
                    Added to Gross Pay for this cutoff only (excluded from 13th-month accrual).
                  </p>
                </div>
              </div>

              {/* Constant Deductions (PH Statutory) */}
              <div className="border-t border-[var(--border)] pt-4">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                    Constant Deductions (PH Statutory)
                  </p>
                  <span className="font-mono text-xs font-semibold text-[var(--ink-secondary)]">
                    Subtotal: {formatPeso(livePreview.constant_deductions)}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                  Toggle ON/OFF for this cutoff. Amounts auto-compute from the employee&apos;s salary bracket.
                </p>
                <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {(
                    [
                      {
                        key: 'apply_sss' as const,
                        label: 'SSS (EE)',
                        globalEnabled: Boolean(settings?.deduct_sss),
                        amount: liveStatutory.sss_ee,
                      },
                      {
                        key: 'apply_philhealth' as const,
                        label: 'PhilHealth (EE)',
                        globalEnabled: Boolean(settings?.deduct_philhealth),
                        amount: liveStatutory.philhealth_ee,
                      },
                      {
                        key: 'apply_pagibig' as const,
                        label: 'Pag-IBIG (EE)',
                        globalEnabled: Boolean(settings?.deduct_pagibig),
                        amount: liveStatutory.pagibig_ee,
                      },
                    ] as const
                  ).map((item) => {
                    const enabled = adjustForm[item.key] && item.globalEnabled;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        disabled={!item.globalEnabled}
                        onClick={() =>
                          setAdjustForm({
                            ...adjustForm,
                            [item.key]: !adjustForm[item.key],
                          })
                        }
                        className={`flex flex-col justify-between gap-1.5 rounded-lg border px-3 py-2.5 text-left transition disabled:opacity-50 ${
                          enabled
                            ? 'border-[var(--ok-border)] bg-[var(--ok-soft)] text-[var(--ink)]'
                            : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="text-xs font-semibold">{item.label}</span>
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                              enabled
                                ? 'bg-[var(--ok)] text-white'
                                : 'bg-[var(--border)] text-[var(--ink-muted)]'
                            }`}
                          >
                            {!item.globalEnabled ? 'OFF' : enabled ? 'ON' : 'OFF'}
                          </span>
                        </div>
                        <span className="font-mono text-xs">
                          {!item.globalEnabled
                            ? 'Off in Settings'
                            : enabled
                              ? formatPeso(livePreview.gross_pay > 0 ? item.amount : 0)
                              : '₱0.00'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Non-Constant Deductions */}
              <div className="border-t border-[var(--border)] pt-4">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold uppercase tracking-wider text-[var(--ink-muted)]">
                    Non-Constant Deductions (Manual)
                  </p>
                  <span className="font-mono text-xs font-semibold text-[var(--danger)]">
                    Subtotal: -{formatPeso(livePreview.non_constant_deductions)}
                  </span>
                </div>
                <div className="mt-2.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                      SSS Loan (₱)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={adjustForm.sss_loan}
                      onChange={(e) =>
                        setAdjustForm({ ...adjustForm, sss_loan: e.target.value })
                      }
                      className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                      Pag-IBIG Loan (₱)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={adjustForm.pagibig_loan}
                      onChange={(e) =>
                        setAdjustForm({ ...adjustForm, pagibig_loan: e.target.value })
                      }
                      className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                      Cash Borrow (₱)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={adjustForm.cash_borrow}
                      onChange={(e) =>
                        setAdjustForm({ ...adjustForm, cash_borrow: e.target.value })
                      }
                      className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                      Cash Advance (₱)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={adjustForm.cash_advance}
                      onChange={(e) =>
                        setAdjustForm({ ...adjustForm, cash_advance: e.target.value })
                      }
                      className="hris-input mt-1 w-full px-3 py-2 font-mono text-sm"
                    />
                  </div>
                </div>

                {/* Custom Other Deductions (multiple rows) */}
                <div className="mt-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-[var(--ink-secondary)]">
                      Other Deductions{' '}
                      <span className="font-normal text-[var(--ink-muted)]">(custom)</span>
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setAdjustForm({
                          ...adjustForm,
                          other_deductions: [
                            ...adjustForm.other_deductions,
                            { name: '', amount: '' },
                          ],
                        })
                      }
                      className="hris-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold"
                    >
                      <Plus className="h-3 w-3" aria-hidden="true" />
                      Add Other Deduction
                    </button>
                  </div>

                  {adjustForm.other_deductions.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-[var(--border)] px-3 py-2 text-[11px] text-[var(--ink-muted)]">
                      No custom deductions added. Click &ldquo;Add Other Deduction&rdquo; for items like Uniform, Breakage, or Shortage.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {adjustForm.other_deductions.map((row, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <input
                            type="text"
                            maxLength={100}
                            placeholder="Deduction name (e.g. Uniform, Breakage)"
                            value={row.name}
                            onChange={(e) => {
                              const next = adjustForm.other_deductions.map((r, i) =>
                                i === idx ? { ...r, name: e.target.value } : r
                              );
                              setAdjustForm({ ...adjustForm, other_deductions: next });
                            }}
                            className="hris-input flex-1 px-3 py-2 text-xs"
                          />
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            placeholder="0.00"
                            aria-label="Other deduction amount"
                            value={row.amount}
                            onChange={(e) => {
                              const next = adjustForm.other_deductions.map((r, i) =>
                                i === idx ? { ...r, amount: e.target.value } : r
                              );
                              setAdjustForm({ ...adjustForm, other_deductions: next });
                            }}
                            className="hris-input w-28 px-3 py-2 font-mono text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const next = adjustForm.other_deductions.filter(
                                (_, i) => i !== idx
                              );
                              setAdjustForm({ ...adjustForm, other_deductions: next });
                            }}
                            aria-label="Remove other deduction"
                            className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] p-2 text-[var(--danger)] hover:opacity-85"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Optional Remarks */}
              <div className="border-t border-[var(--border)] pt-4">
                <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                  Remarks / Notes{' '}
                  <span className="font-normal text-[var(--ink-muted)]">(optional)</span>
                </label>
                <input
                  type="text"
                  maxLength={500}
                  placeholder="e.g. 2nd installment of cash borrow, top sales incentive"
                  value={adjustForm.adjustment_notes}
                  onChange={(e) =>
                    setAdjustForm({ ...adjustForm, adjustment_notes: e.target.value })
                  }
                  className="hris-input mt-1 w-full px-3 py-2 text-xs"
                />
              </div>

              {/* Live Calculation Preview */}
              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-3.5 text-xs space-y-2">
                <div className="flex justify-between">
                  <span className="text-[var(--ink-muted)]">Gross Pay (incl. Incentive)</span>
                  <span className="font-mono font-semibold text-[var(--ink)]">
                    {formatPeso(livePreview.gross_pay)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ink-muted)]">
                    Total Deductions (Const. {formatPeso(livePreview.constant_deductions)} +
                    Non-Const. {formatPeso(livePreview.non_constant_deductions)})
                  </span>
                  <span className="font-mono font-semibold text-[var(--danger)]">
                    -{formatPeso(livePreview.total_deductions)}
                  </span>
                </div>
                <div className="flex justify-between border-t border-[var(--border)] pt-2 text-sm font-bold">
                  <span className="text-[var(--ink)]">Net Take-Home Pay</span>
                  <span className="font-mono text-[var(--ok)]">
                    {formatPeso(livePreview.net_pay)}
                  </span>
                </div>
                {livePreview.uncovered_deductions > 0 && (
                  <div className="flex items-start gap-2 rounded-md border border-[var(--danger-border)] bg-[var(--danger-soft)] px-2.5 py-2 text-[11px] font-medium text-[var(--danger)]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      Total deductions exceed Gross Pay by{' '}
                      <strong className="font-mono">
                        {formatPeso(livePreview.uncovered_deductions)}
                      </strong>
                      . Net Pay is clamped to ₱0.00.
                    </span>
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3.5">
              <button
                type="button"
                onClick={closeAdjustModal}
                disabled={savingAdjust}
                className="hris-btn-secondary px-4 py-2 text-xs"
              >
                Cancel
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => saveAdjustment(false)}
                  disabled={savingAdjust}
                  className="hris-btn-secondary px-4 py-2 text-xs font-semibold"
                >
                  {savingAdjust
                    ? 'Saving...'
                    : viewTab === 'pending'
                      ? 'Save & Move to Adjusted'
                      : 'Save Changes'}
                </button>
                {adjustIdx >= 0 && adjustIdx < activeList.length - 1 && (
                  <button
                    type="button"
                    onClick={() => saveAdjustment(true)}
                    disabled={savingAdjust}
                    className="hris-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs"
                  >
                    {savingAdjust ? 'Saving...' : 'Save & Next'}
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Printable Cut-and-Envelope Payslip Modal (single employee) */}
      {payslip &&
        selectedRun &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="payslip-modal-title"
            className="payslip-print-root fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          >
            <div className="payslip-print-sheet hris-panel max-h-[92vh] w-full max-w-md overflow-y-auto p-5 shadow-2xl">
              <div className="no-print mb-4 flex items-center justify-between border-b border-[var(--border)] pb-3">
                <div>
                  <h3 id="payslip-modal-title" className="text-base font-bold text-[var(--ink)]">
                    Payslip Preview
                  </h3>
                  <p className="text-[11px] text-[var(--ink-muted)]">
                    Envelope-ready cut format (86mm width)
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="hris-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
                  >
                    <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                    Print / Save PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => setPayslip(null)}
                    aria-label="Close payslip preview"
                    className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="payslip-single-wrap mx-auto max-w-[340px]">
                <PayslipSlip
                  item={payslip}
                  run={selectedRun}
                  settings={settings}
                  branch={activeBranch}
                />
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Batch Print All Payslips Modal (3-up cut-and-envelope layout per landscape sheet) */}
      {batchPrintItems &&
        selectedRun &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="batch-payslip-title"
            className="payslip-print-root fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          >
            <div className="payslip-print-sheet hris-panel max-h-[92vh] w-full max-w-5xl overflow-y-auto p-5 shadow-2xl">
              <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
                <div>
                  <h3 id="batch-payslip-title" className="text-base font-bold text-[var(--ink)]">
                    Print All Payslips ({batchPrintItems.length}{' '}
                    {batchPrintItems.length === 1 ? 'employee' : 'employees'})
                  </h3>
                  <p className="text-[11px] text-[var(--ink-muted)]">
                    Automatically fits as many slips per page as your paper size &amp; orientation allow (2-up Portrait, 3-up A4/Letter Landscape, 4-up Legal Landscape).
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="hris-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
                  >
                    <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                    Print All ({batchPrintItems.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setBatchPrintItems(null)}
                    aria-label="Close batch payslip preview"
                    className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="payslip-batch-grid grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {batchPrintItems.map((empItem) => (
                  <PayslipSlip
                    key={empItem.id}
                    item={empItem}
                    run={selectedRun}
                    settings={settings}
                    branch={activeBranch}
                  />
                ))}
              </div>
            </div>
          </div>,
          document.body
        )}

      <ConfirmDialog
        open={confirmMarkAll}
        variant="warning"
        title={`Mark All ${pendingItems.length} Remaining Employees Ready?`}
        message="This will move all remaining employees in Not Adjusted to Adjusted (Final) using their current Gross Pay and default Constant Deductions (with ₱0 non-constant deductions/incentives). You can still edit any employee before finalizing."
        confirmLabel="Mark All Ready"
        onConfirm={handleMarkAllReady}
        onCancel={() => setConfirmMarkAll(false)}
      />

      <ConfirmDialog
        open={deleteRunId !== null}
        variant="danger"
        title="Delete Draft Payroll Run?"
        message="This will permanently delete this draft payroll run and its computed payslip lines. Attendance logs will not be affected."
        confirmLabel="Delete Draft"
        onConfirm={confirmDeleteRun}
        onCancel={() => setDeleteRunId(null)}
      />

      <DoleFinalPayModal open={finalPayOpen} onClose={() => setFinalPayOpen(false)} />
    </div>
  );
}
