import { normalizeOtherDeductions } from '../../../server/phPayroll';
import type { Branch, CompanySettings, PayrollItem, PayrollRun } from '../../../server/types';

function formatSlipNumber(value: number, showZero = false): string {
  const n = Number(value) || 0;
  if (n === 0 && !showZero) return '';
  return n.toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatDateCovered(start: string, end: string): string {
  const fmt = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number);
    if (!y || !m || !d) return iso;
    const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    return `${months[m - 1]} ${d}, ${y}`;
  };
  const [sy, sm, sd] = start.split('-').map(Number);
  const [ey, em, ed] = end.split('-').map(Number);
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  if (sy && sm && sd && ey && em && ed && sy === ey) {
    return `${months[sm - 1]} ${sd} - ${months[em - 1]} ${ed}, ${ey}`;
  }
  return `${fmt(start)} - ${fmt(end)}`;
}

export interface PayslipSlipProps {
  item: Pick<
    PayrollItem,
    | 'employee_name'
    | 'pay_basis'
    | 'base_rate'
    | 'regular_hours'
    | 'absent_days'
    | 'basic_pay'
    | 'overtime_pay'
    | 'night_diff_pay'
    | 'holiday_pay'
    | 'allowance_pay'
    | 'cash_incentive'
    | 'late_undertime_deduction'
    | 'gross_pay'
    | 'sss_ee'
    | 'philhealth_ee'
    | 'pagibig_ee'
    | 'withholding_tax'
    | 'sss_loan'
    | 'pagibig_loan'
    | 'cash_borrow'
    | 'cash_advance'
    | 'other_deductions'
    | 'total_deductions'
    | 'net_pay'
    | 'adjustment_notes'
  >;
  run: Pick<PayrollRun, 'period_start' | 'period_end'>;
  settings: Pick<CompanySettings, 'company_name' | 'company_address'> | null;
  branch?: Pick<Branch, 'name' | 'business_name'> | null;
}

export function PayslipSlip({ item, run, settings, branch }: PayslipSlipProps) {
  const otherDeductions = normalizeOtherDeductions(item.other_deductions);
  const uncovered = Math.max(0, item.total_deductions - item.gross_pay);
  const headerBusiness =
    branch?.business_name?.trim() || settings?.company_name || 'FLOW Lounge & Bar';
  const headerBranch = branch?.name?.trim() || settings?.company_address || '';

  const earningsRows: Array<{ label: string; amount: number }> = [
    { label: 'HOLIDAY / REST DAY', amount: item.holiday_pay },
    { label: 'NIGHT DIFF', amount: item.night_diff_pay },
    { label: 'ALLOWANCE', amount: item.allowance_pay },
    { label: 'INCENTIVES', amount: item.cash_incentive ?? 0 },
    { label: 'OT', amount: item.overtime_pay },
  ];

  const deductionRows: Array<{ label: string; amount: number }> = [
    { label: 'SSS', amount: item.sss_ee },
    { label: 'PHILHEALTH', amount: item.philhealth_ee },
    { label: 'PAG-IBIG', amount: item.pagibig_ee },
    ...((item.withholding_tax ?? 0) > 0
      ? [{ label: 'WITHHOLDING TAX', amount: item.withholding_tax ?? 0 }]
      : []),
    { label: 'SSS LOAN', amount: item.sss_loan ?? 0 },
    { label: 'PAG-IBIG LOAN', amount: item.pagibig_loan ?? 0 },
    { label: 'CASH BORROW', amount: item.cash_borrow ?? 0 },
    { label: 'CASH ADVANCE', amount: item.cash_advance ?? 0 },
    ...otherDeductions.map((od) => ({
      label: od.name.toUpperCase(),
      amount: od.amount,
    })),
  ];

  return (
    <div className="payslip-ledger bg-white text-[#111111]">
      <table className="w-full border-collapse text-[11px] leading-tight">
        <colgroup>
          <col className="w-[54%]" />
          <col className="w-[46%]" />
        </colgroup>
        <tbody>
          {/* Company & Branch Header */}
          <tr>
            <td
              colSpan={2}
              className="border border-[#333333] px-2 py-1.5 text-center text-[13px] font-bold uppercase tracking-wide"
            >
              {headerBusiness}
            </td>
          </tr>
          {headerBranch && (
            <tr>
              <td
                colSpan={2}
                className="border border-[#333333] px-2 py-1 text-center text-[10px] font-semibold uppercase tracking-wide text-[#333333]"
              >
                {headerBranch}
              </td>
            </tr>
          )}

          {/* Employee & Cutoff Info */}
          <tr>
            <td className="border border-[#333333] px-2 py-1 font-medium uppercase">
              NAME OF EMPLOYEE
            </td>
            <td className="border border-[#333333] px-2 py-1 text-center font-bold uppercase">
              {item.employee_name}
            </td>
          </tr>
          <tr>
            <td className="border border-[#333333] px-2 py-1 font-medium uppercase">
              DATE COVERED
            </td>
            <td className="border border-[#333333] px-2 py-1 text-center font-mono text-[10px] font-semibold uppercase">
              {formatDateCovered(run.period_start, run.period_end)}
            </td>
          </tr>

          {/* Spacer */}
          <tr>
            <td className="border border-[#333333] h-3" />
            <td className="border border-[#333333] h-3" />
          </tr>

          {/* Hours, Rate & Basic Total */}
          <tr>
            <td className="border border-[#333333] px-2 py-1 uppercase">NO. OF HOURS</td>
            <td className="border border-[#333333] px-2 py-1 text-right font-mono">
              {item.regular_hours}
            </td>
          </tr>
          <tr>
            <td className="border border-[#333333] px-2 py-1 uppercase">
              RATE ({item.pay_basis === 'daily' ? 'DAILY' : 'MONTHLY'})
            </td>
            <td className="border border-[#333333] px-2 py-1 text-right font-mono">
              {formatSlipNumber(item.base_rate, true)}
            </td>
          </tr>
          <tr>
            <td className="border border-[#333333] px-2 py-1 uppercase">TOTAL</td>
            <td className="border border-[#333333] px-2 py-1 text-right font-mono">
              {formatSlipNumber(item.basic_pay, true)}
            </td>
          </tr>

          {/* Spacer */}
          <tr>
            <td className="border border-[#333333] h-3" />
            <td className="border border-[#333333] h-3" />
          </tr>

          {/* Additional Earnings */}
          {earningsRows.map((row) => (
            <tr key={row.label}>
              <td className="border border-[#333333] px-2 py-1 uppercase">{row.label}</td>
              <td className="border border-[#333333] px-2 py-1 text-right font-mono">
                {formatSlipNumber(row.amount)}
              </td>
            </tr>
          ))}

          {item.late_undertime_deduction > 0 && (
            <tr>
              <td className="border border-[#333333] px-2 py-1 uppercase">
                {(item.absent_days ?? 0) > 0 ? 'ABSENCE / LATE / UT' : 'LATE / UNDERTIME'}
              </td>
              <td className="border border-[#333333] px-2 py-1 text-right font-mono text-[#b91c1c]">
                -{formatSlipNumber(item.late_undertime_deduction, true)}
              </td>
            </tr>
          )}

          {/* Gross Income */}
          <tr>
            <td className="border border-[#333333] px-2 py-1 font-bold uppercase">GRS. INCOME</td>
            <td className="border border-[#333333] px-2 py-1 text-right font-mono font-bold">
              {formatSlipNumber(item.gross_pay, true)}
            </td>
          </tr>

          {/* Deductions Banner */}
          <tr>
            <td
              colSpan={2}
              className="border border-[#333333] bg-[#4b6b3c] px-2 py-1 text-center text-[11px] font-bold uppercase tracking-wider text-white"
            >
              DEDUCTIONS
            </td>
          </tr>

          {/* Deduction Rows */}
          {deductionRows.map((row, idx) => (
            <tr key={`${row.label}-${idx}`}>
              <td className="border border-[#333333] px-2 py-1 uppercase">{row.label}</td>
              <td className="border border-[#333333] px-2 py-1 text-right font-mono">
                {formatSlipNumber(row.amount)}
              </td>
            </tr>
          ))}

          {/* Total Deductions */}
          <tr>
            <td className="border border-[#333333] px-2 py-1 font-semibold uppercase">
              TOTAL DEDUCTIONS
            </td>
            <td className="border border-[#333333] px-2 py-1 text-right font-mono font-semibold">
              {formatSlipNumber(item.total_deductions, true)}
            </td>
          </tr>

          {/* Net Salary (thick emphasized box on amount cell) */}
          <tr>
            <td className="border border-[#333333] px-2 py-1.5 font-bold uppercase">NET SALARY</td>
            <td className="border-2 border-[#111111] px-2 py-1.5 text-right font-mono text-[12px] font-bold">
              {formatSlipNumber(item.net_pay, true)}
            </td>
          </tr>

          {uncovered > 0 && (
            <tr>
              <td
                colSpan={2}
                className="border border-[#333333] bg-[#fef2f2] px-2 py-1 text-[10px] font-semibold text-[#b91c1c]"
              >
                EXCESS DEDUCTIONS: {formatSlipNumber(uncovered, true)} (NET CLAMPED TO 0.00)
              </td>
            </tr>
          )}

          {item.adjustment_notes && (
            <tr>
              <td className="border border-[#333333] px-2 py-1 uppercase">REMARKS</td>
              <td className="border border-[#333333] px-2 py-1 text-[10px]">
                {item.adjustment_notes}
              </td>
            </tr>
          )}

          {/* Signatures */}
          <tr>
            <td className="border border-[#333333] px-2 py-2.5 uppercase">EMPLOYEE SIGNATURE:</td>
            <td className="border border-[#333333] px-2 py-2.5" />
          </tr>
          <tr>
            <td className="border border-[#333333] px-2 py-1.5 uppercase">PREPARED BY:</td>
            <td className="border border-[#333333] px-2 py-1.5" />
          </tr>
          <tr>
            <td className="border border-[#333333] px-2 py-1.5 uppercase">CHECKED BY:</td>
            <td className="border border-[#333333] px-2 py-1.5" />
          </tr>
        </tbody>
      </table>
    </div>
  );
}
