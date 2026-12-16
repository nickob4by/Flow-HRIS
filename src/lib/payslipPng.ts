import { normalizeOtherDeductions } from '../../server/phPayroll';
import type { OtherDeduction, PayBasis } from '../../server/types';

export interface PayslipPngItem {
  employee_name: string;
  employee_code: string;
  pay_basis: PayBasis;
  base_rate: number;
  regular_hours: number;
  absent_days?: number;
  basic_pay: number;
  overtime_pay: number;
  night_diff_pay: number;
  holiday_pay: number;
  allowance_pay: number;
  cash_incentive?: number;
  late_undertime_deduction: number;
  gross_pay: number;
  sss_ee: number;
  philhealth_ee: number;
  pagibig_ee: number;
  withholding_tax?: number;
  sss_loan?: number;
  pagibig_loan?: number;
  cash_borrow?: number;
  cash_advance?: number;
  other_deductions: OtherDeduction[];
  total_deductions: number;
  net_pay: number;
  adjustment_notes?: string;
}

export interface PayslipPngRun {
  period_start: string;
  period_end: string;
  pay_date?: string;
}

export interface PayslipPngHeader {
  businessName: string;
  branchName: string;
}

function formatSlipNumber(value: number, showZero = false): string {
  const n = Number(value) || 0;
  if (n === 0 && !showZero) return '';
  return n.toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatDateCovered(start: string, end: string): string {
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const fmt = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number);
    if (!y || !m || !d) return iso;
    return `${months[m - 1]} ${d}, ${y}`;
  };
  const [sy, sm, sd] = start.split('-').map(Number);
  const [ey, em, ed] = end.split('-').map(Number);
  if (sy && sm && sd && ey && em && ed && sy === ey) {
    return `${months[sm - 1]} ${sd} - ${months[em - 1]} ${ed}, ${ey}`;
  }
  return `${fmt(start)} - ${fmt(end)}`;
}

type RowSpec =
  | { kind: 'banner'; text: string; bg?: string; color?: string; fontSize: number; bold?: boolean; height: number }
  | { kind: 'spacer'; height: number }
  | {
      kind: 'pair';
      left: string;
      right: string;
      height: number;
      leftBold?: boolean;
      rightBold?: boolean;
      rightMono?: boolean;
      rightCenter?: boolean;
      rightColor?: string;
      thickRightBox?: boolean;
      rightFontSize?: number;
    };

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [''];
  const lines: string[] = [];
  let current = words[0];
  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
    }
  }
  lines.push(current);
  return lines;
}

export function downloadPayslipPng(
  item: PayslipPngItem,
  run: PayslipPngRun,
  header: PayslipPngHeader
): void {
  const otherDeductions = normalizeOtherDeductions(item.other_deductions);
  const uncovered = Math.max(0, item.total_deductions - item.gross_pay);

  const rows: RowSpec[] = [];
  rows.push({
    kind: 'banner',
    text: (header.businessName || 'FLOW Lounge & Bar').toUpperCase(),
    fontSize: 14,
    bold: true,
    height: 30,
  });
  if (header.branchName.trim()) {
    rows.push({
      kind: 'banner',
      text: header.branchName.trim().toUpperCase(),
      color: '#333333',
      fontSize: 11,
      bold: true,
      height: 24,
    });
  }

  rows.push({
    kind: 'pair',
    left: 'NAME OF EMPLOYEE',
    right: item.employee_name.toUpperCase(),
    height: 25,
    rightBold: true,
    rightCenter: true,
  });
  rows.push({
    kind: 'pair',
    left: 'DATE COVERED',
    right: formatDateCovered(run.period_start, run.period_end),
    height: 25,
    rightBold: true,
    rightMono: true,
    rightCenter: true,
    rightFontSize: 10.5,
  });

  rows.push({ kind: 'spacer', height: 12 });

  rows.push({
    kind: 'pair',
    left: 'NO. OF HOURS',
    right: String(item.regular_hours),
    height: 23,
    rightMono: true,
  });
  rows.push({
    kind: 'pair',
    left: `RATE (${item.pay_basis === 'daily' ? 'DAILY' : 'MONTHLY'})`,
    right: formatSlipNumber(item.base_rate, true),
    height: 23,
    rightMono: true,
  });
  rows.push({
    kind: 'pair',
    left: 'TOTAL',
    right: formatSlipNumber(item.basic_pay, true),
    height: 23,
    rightMono: true,
  });

  rows.push({ kind: 'spacer', height: 12 });

  const earningsRows = [
    { label: 'HOLIDAY / REST DAY', amount: item.holiday_pay },
    { label: 'NIGHT DIFF', amount: item.night_diff_pay },
    { label: 'ALLOWANCE', amount: item.allowance_pay },
    { label: 'INCENTIVES', amount: item.cash_incentive ?? 0 },
    { label: 'OT', amount: item.overtime_pay },
  ];
  for (const e of earningsRows) {
    rows.push({
      kind: 'pair',
      left: e.label,
      right: formatSlipNumber(e.amount),
      height: 23,
      rightMono: true,
    });
  }

  if (item.late_undertime_deduction > 0) {
    rows.push({
      kind: 'pair',
      left: (item.absent_days ?? 0) > 0 ? 'ABSENCE / LATE / UT' : 'LATE / UNDERTIME',
      right: `-${formatSlipNumber(item.late_undertime_deduction, true)}`,
      height: 23,
      rightMono: true,
      rightColor: '#b91c1c',
    });
  }

  rows.push({
    kind: 'pair',
    left: 'GRS. INCOME',
    right: formatSlipNumber(item.gross_pay, true),
    height: 25,
    leftBold: true,
    rightBold: true,
    rightMono: true,
  });

  rows.push({
    kind: 'banner',
    text: 'DEDUCTIONS',
    bg: '#4b6b3c',
    color: '#ffffff',
    fontSize: 11.5,
    bold: true,
    height: 24,
  });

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

  for (const d of deductionRows) {
    rows.push({
      kind: 'pair',
      left: d.label,
      right: formatSlipNumber(d.amount),
      height: 23,
      rightMono: true,
    });
  }

  rows.push({
    kind: 'pair',
    left: 'TOTAL DEDUCTIONS',
    right: formatSlipNumber(item.total_deductions, true),
    height: 25,
    leftBold: true,
    rightBold: true,
    rightMono: true,
  });

  rows.push({
    kind: 'pair',
    left: 'NET SALARY',
    right: formatSlipNumber(item.net_pay, true),
    height: 29,
    leftBold: true,
    rightBold: true,
    rightMono: true,
    thickRightBox: true,
    rightFontSize: 13,
  });

  if (uncovered > 0) {
    rows.push({
      kind: 'banner',
      text: `EXCESS DEDUCTIONS: ${formatSlipNumber(uncovered, true)} (NET CLAMPED TO 0.00)`,
      bg: '#fef2f2',
      color: '#b91c1c',
      fontSize: 10,
      bold: true,
      height: 24,
    });
  }

  const remarks = item.adjustment_notes?.trim() ?? '';

  const padding = 20;
  const tableWidth = 380;
  const leftColWidth = Math.round(tableWidth * 0.54);
  const rightColWidth = tableWidth - leftColWidth;

  // Pre-measure remarks height if present
  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d');
  let remarkLines: string[] = [];
  if (remarks && measureCtx) {
    measureCtx.font = '10.5px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    remarkLines = wrapText(measureCtx, remarks, rightColWidth - 16);
  }
  const remarksHeight = remarkLines.length > 0 ? Math.max(24, remarkLines.length * 14 + 10) : 0;

  const sigRows = [
    { label: 'EMPLOYEE SIGNATURE:', height: 34 },
    { label: 'PREPARED BY:', height: 26 },
    { label: 'CHECKED BY:', height: 26 },
  ];

  const totalTableHeight =
    rows.reduce((sum, r) => sum + r.height, 0) +
    remarksHeight +
    sigRows.reduce((sum, s) => sum + s.height, 0);

  const logicalWidth = tableWidth + padding * 2;
  const logicalHeight = totalTableHeight + padding * 2;
  const scale = 3;

  const canvas = document.createElement('canvas');
  canvas.width = logicalWidth * scale;
  canvas.height = logicalHeight * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.scale(scale, scale);

  // White background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, logicalWidth, logicalHeight);

  const x0 = padding;
  let y = padding;
  const sans = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const mono = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

  const drawCellBorder = (x: number, cy: number, w: number, h: number, stroke = '#333333', lw = 1) => {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.strokeRect(x + 0.5, cy + 0.5, w - 1, h - 1);
  };

  for (const row of rows) {
    if (row.kind === 'banner') {
      if (row.bg) {
        ctx.fillStyle = row.bg;
        ctx.fillRect(x0, y, tableWidth, row.height);
      }
      drawCellBorder(x0, y, tableWidth, row.height);
      ctx.fillStyle = row.color ?? '#111111';
      ctx.font = `${row.bold ? '700' : '500'} ${row.fontSize}px ${sans}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(row.text, x0 + tableWidth / 2, y + row.height / 2 + 0.5, tableWidth - 16);
      y += row.height;
    } else if (row.kind === 'spacer') {
      drawCellBorder(x0, y, leftColWidth, row.height);
      drawCellBorder(x0 + leftColWidth, y, rightColWidth, row.height);
      y += row.height;
    } else {
      drawCellBorder(x0, y, leftColWidth, row.height);
      drawCellBorder(x0 + leftColWidth, y, rightColWidth, row.height);

      // Left cell text
      ctx.fillStyle = '#111111';
      ctx.font = `${row.leftBold ? '700' : '500'} 11px ${sans}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(row.left, x0 + 8, y + row.height / 2 + 0.5, leftColWidth - 14);

      // Right cell text
      if (row.right) {
        ctx.fillStyle = row.rightColor ?? '#111111';
        const rSize = row.rightFontSize ?? 11;
        ctx.font = `${row.rightBold ? '700' : '500'} ${rSize}px ${row.rightMono ? mono : sans}`;
        ctx.textBaseline = 'middle';
        if (row.rightCenter) {
          ctx.textAlign = 'center';
          ctx.fillText(
            row.right,
            x0 + leftColWidth + rightColWidth / 2,
            y + row.height / 2 + 0.5,
            rightColWidth - 12
          );
        } else {
          ctx.textAlign = 'right';
          ctx.fillText(
            row.right,
            x0 + tableWidth - 8,
            y + row.height / 2 + 0.5,
            rightColWidth - 14
          );
        }
      }

      if (row.thickRightBox) {
        ctx.strokeStyle = '#111111';
        ctx.lineWidth = 2;
        ctx.strokeRect(x0 + leftColWidth + 1, y + 1, rightColWidth - 2, row.height - 2);
      }

      y += row.height;
    }
  }

  if (remarkLines.length > 0) {
    drawCellBorder(x0, y, leftColWidth, remarksHeight);
    drawCellBorder(x0 + leftColWidth, y, rightColWidth, remarksHeight);
    ctx.fillStyle = '#111111';
    ctx.font = `500 11px ${sans}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('REMARKS', x0 + 8, y + remarksHeight / 2 + 0.5);

    ctx.font = `400 10.5px ${sans}`;
    ctx.textBaseline = 'top';
    let ly = y + 6;
    for (const line of remarkLines) {
      ctx.fillText(line, x0 + leftColWidth + 8, ly, rightColWidth - 14);
      ly += 14;
    }
    y += remarksHeight;
  }

  for (const sig of sigRows) {
    drawCellBorder(x0, y, leftColWidth, sig.height);
    drawCellBorder(x0 + leftColWidth, y, rightColWidth, sig.height);
    ctx.fillStyle = '#111111';
    ctx.font = `500 10.5px ${sans}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(sig.label, x0 + 8, y + sig.height / 2 + 0.5);
    y += sig.height;
  }

  const safeCode = (item.employee_code || item.employee_name || 'employee')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .slice(0, 32);
  const filename = `Payslip_${safeCode}_${run.period_start}_to_${run.period_end}.png`;

  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, 'image/png');
}
