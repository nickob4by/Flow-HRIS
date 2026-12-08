export type ExcelColumnFormat = 'text' | 'integer' | 'decimal' | 'currency';

export interface ExcelColumn {
  header: string;
  format?: ExcelColumnFormat;
  align?: 'left' | 'center' | 'right';
  minWidth?: number;
  maxWidth?: number;
  bold?: boolean;
  sum?: boolean;
}

export interface ExcelCellStyleOverride {
  fillHex?: string;
  fontHex?: string;
  bold?: boolean;
}

export interface StyledExcelOptions {
  filename: string;
  sheetName: string;
  companyName?: string;
  title: string;
  subtitle?: string;
  columns: ExcelColumn[];
  rows: Array<Array<string | number | null | undefined>>;
  totalsLabel?: string;
  customFooterRow?: Array<string | number>;
  cellStyle?: (
    rowIdx: number,
    colIdx: number,
    value: string | number | null | undefined
  ) => ExcelCellStyleOverride | null;
}

function colLetter(colIndex1Based: number): string {
  let n = colIndex1Based;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function formatNumFmt(format?: ExcelColumnFormat): string | undefined {
  switch (format) {
    case 'currency':
      return '"₱"#,##0.00;-"₱"#,##0.00;"₱"0.00';
    case 'decimal':
      return '#,##0.00';
    case 'integer':
      return '#,##0';
    default:
      return undefined;
  }
}

function defaultAlign(format?: ExcelColumnFormat): 'left' | 'right' {
  return format === 'currency' || format === 'decimal' || format === 'integer' ? 'right' : 'left';
}

function displayLength(val: string | number | null | undefined, format?: ExcelColumnFormat): number {
  if (val === null || val === undefined || val === '') return 2;
  if (typeof val === 'number') {
    if (format === 'currency') return `₱${val.toFixed(2)}`.length + 2;
    if (format === 'decimal') return val.toFixed(2).length + 1;
    return String(val).length + 1;
  }
  const s = String(val);
  // Handle multiline cells by taking longest line
  return Math.max(...s.split('\n').map((line) => line.length));
}

export async function downloadStyledExcel(options: StyledExcelOptions): Promise<void> {
  const ExcelJS = (await import('exceljs')).default;

  const wb = new ExcelJS.Workbook();
  wb.creator = 'FLOW HRIS';
  wb.created = new Date();

  const safeSheetName = options.sheetName.replace(/[\\/*?:[\]]/g, ' ').slice(0, 31) || 'Report';
  const ws = wb.addWorksheet(safeSheetName, {
    pageSetup: {
      orientation: 'landscape',
      paperSize: 9, // A4
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: {
        left: 0.4,
        right: 0.4,
        top: 0.5,
        bottom: 0.5,
        header: 0.25,
        footer: 0.25,
      },
    },
  });

  const colCount = options.columns.length;
  const lastCol = colLetter(colCount);

  // Row 1: Company Name
  const companyName = options.companyName?.trim() || 'FLOW Lounge & Bar';
  ws.mergeCells(`A1:${lastCol}1`);
  const companyCell = ws.getCell('A1');
  companyCell.value = companyName;
  companyCell.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FF0F172A' } };
  companyCell.alignment = { vertical: 'middle', horizontal: 'left' };
  ws.getRow(1).height = 24;

  // Row 2: Report Title + Subtitle
  ws.mergeCells(`A2:${lastCol}2`);
  const titleCell = ws.getCell('A2');
  titleCell.value = options.subtitle ? `${options.title}  —  ${options.subtitle}` : options.title;
  titleCell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF334155' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left' };
  ws.getRow(2).height = 19;

  // Row 3: Generated timestamp (PHT)
  const generatedAt = new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date());
  ws.mergeCells(`A3:${lastCol}3`);
  const metaCell = ws.getCell('A3');
  metaCell.value = `Generated on ${generatedAt} (PHT) · FLOW HRIS`;
  metaCell.font = { name: 'Calibri', size: 9, italic: true, color: { argb: 'FF64748B' } };
  metaCell.alignment = { vertical: 'middle', horizontal: 'left' };
  ws.getRow(3).height = 16;

  // Row 4: Blank spacer
  ws.getRow(4).height = 8;

  // Row 5: Styled Table Header
  const headerRowIdx = 5;
  const headerRow = ws.getRow(headerRowIdx);
  headerRow.height = 26;

  const colWidths = options.columns.map((c) => Math.max(c.minWidth ?? 10, c.header.length + 4));

  options.columns.forEach((col, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = col.header;
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
    cell.alignment = {
      vertical: 'middle',
      horizontal: col.align ?? defaultAlign(col.format),
      wrapText: true,
    };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF1E293B' } },
      bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
      left: { style: 'thin', color: { argb: 'FF334155' } },
      right: { style: 'thin', color: { argb: 'FF334155' } },
    };
  });

  // Data Rows
  const dataStartRow = headerRowIdx + 1;
  options.rows.forEach((rowVals, rIdx) => {
    const excelRow = ws.getRow(dataStartRow + rIdx);
    excelRow.height = 21;
    const isAlt = rIdx % 2 === 1;

    options.columns.forEach((col, cIdx) => {
      const raw = rowVals[cIdx];
      const cell = excelRow.getCell(cIdx + 1);
      const isEmpty = raw === null || raw === undefined || raw === '';
      cell.value = isEmpty ? '—' : raw;

      const numFmt = typeof raw === 'number' ? formatNumFmt(col.format) : undefined;
      if (numFmt) cell.numFmt = numFmt;

      const override = options.cellStyle?.(rIdx, cIdx, raw) ?? null;

      cell.font = {
        name: 'Calibri',
        size: 10,
        bold: override?.bold ?? col.bold ?? false,
        color: { argb: override?.fontHex ?? (isEmpty ? 'FF94A3B8' : 'FF0F172A') },
      };

      const fillArgb = override?.fillHex ?? (isAlt ? 'FFF8FAFC' : 'FFFFFFFF');
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillArgb } };

      cell.alignment = {
        vertical: 'middle',
        horizontal: isEmpty && col.format === 'text' ? 'center' : col.align ?? defaultAlign(col.format),
        wrapText: false,
      };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };

      const len = displayLength(raw, col.format) + 3;
      if (len > colWidths[cIdx]) colWidths[cIdx] = len;
    });
  });

  const dataEndRow = dataStartRow + options.rows.length - 1;

  // Optional Totals Row (with live Excel SUM formulas)
  if (options.totalsLabel && options.rows.length > 0) {
    const totalRow = ws.getRow(dataEndRow + 1);
    totalRow.height = 24;

    options.columns.forEach((col, cIdx) => {
      const cell = totalRow.getCell(cIdx + 1);
      if (cIdx === 0) {
        cell.value = options.totalsLabel!;
      } else if (col.sum) {
        const colLtr = colLetter(cIdx + 1);
        cell.value = { formula: `SUM(${colLtr}${dataStartRow}:${colLtr}${dataEndRow})` };
        const numFmt = formatNumFmt(col.format);
        if (numFmt) cell.numFmt = numFmt;
        // Reserve width for summed total
        const sumVal = options.rows.reduce((acc, r) => acc + (typeof r[cIdx] === 'number' ? Number(r[cIdx]) : 0), 0);
        const len = displayLength(sumVal, col.format) + 4;
        if (len > colWidths[cIdx]) colWidths[cIdx] = len;
      } else {
        cell.value = '';
      }

      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      cell.alignment = {
        vertical: 'middle',
        horizontal: cIdx === 0 ? 'left' : col.align ?? defaultAlign(col.format),
      };
      cell.border = {
        top: { style: 'medium', color: { argb: 'FF94A3B8' } },
        bottom: { style: 'double', color: { argb: 'FF0F172A' } },
        left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      };
    });
  }

  // Optional Custom Footer Row (e.g., Daily Headcount)
  if (options.customFooterRow && options.customFooterRow.length > 0) {
    const footerRowIdx = Math.max(dataStartRow, dataEndRow + 1);
    const footerRow = ws.getRow(footerRowIdx);
    footerRow.height = 23;

    options.columns.forEach((col, cIdx) => {
      const cell = footerRow.getCell(cIdx + 1);
      const val = options.customFooterRow?.[cIdx] ?? '';
      cell.value = val;
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      cell.alignment = {
        vertical: 'middle',
        horizontal: col.align ?? defaultAlign(col.format),
      };
      cell.border = {
        top: { style: 'medium', color: { argb: 'FF94A3B8' } },
        bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
        left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      };
      const len = displayLength(val, col.format) + 3;
      if (len > colWidths[cIdx]) colWidths[cIdx] = len;
    });
  }

  // Apply auto-fitted column widths
  options.columns.forEach((col, idx) => {
    const maxW = col.maxWidth ?? 42;
    const minW = col.minWidth ?? 10;
    ws.getColumn(idx + 1).width = Math.min(maxW, Math.max(minW, colWidths[idx]));
  });

  // Freeze title + table header rows & enable AutoFilter on header row
  ws.views = [{ state: 'frozen', ySplit: headerRowIdx }];
  if (options.rows.length > 0) {
    ws.autoFilter = {
      from: { row: headerRowIdx, column: 1 },
      to: { row: dataEndRow, column: colCount },
    };
  }

  // Generate .xlsx buffer and trigger browser download
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = options.filename.endsWith('.xlsx') ? options.filename : `${options.filename}.xlsx`;
  a.click();
  URL.revokeObjectURL(url);
}
