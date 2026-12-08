export function formatPeso(amount: number): string {
  return `₱${(Number(amount) || 0).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatTimePht(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-PH', {
    timeZone: 'Asia/Manila',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export function formatDurationMinutes(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(Number(totalMinutes) || 0));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function toPhtDateString(date: Date = new Date()): string {
  const shifted = new Date(date.getTime() + 8 * 3600 * 1000);
  return shifted.toISOString().slice(0, 10);
}

export const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export interface PayCycleConfig {
  pay_frequency: 'semi-monthly' | 'weekly' | 'monthly';
  week_start_day?: number;
  semi_cutoff_1_start?: number;
  semi_cutoff_1_end?: number;
  monthly_cutoff_start_day?: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function daysInMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function clampDay(year: number, month1Based: number, day: number): string {
  const d = Math.min(Math.max(1, day), daysInMonth(year, month1Based));
  return `${year}-${pad2(month1Based)}-${pad2(d)}`;
}

function shiftMonth(year: number, month1Based: number, deltaMonths: number): [number, number] {
  const dt = new Date(Date.UTC(year, month1Based - 1 + deltaMonths, 1));
  return [dt.getUTCFullYear(), dt.getUTCMonth() + 1];
}

export function ordinalDay(day: number): string {
  if (day >= 11 && day <= 13) return `${day}th`;
  const mod = day % 10;
  if (mod === 1) return `${day}st`;
  if (mod === 2) return `${day}nd`;
  if (mod === 3) return `${day}rd`;
  return `${day}th`;
}

/**
 * Compute start/end/payDate for a configured pay cycle.
 * - mode 'current' | 'previous' works for weekly, monthly, and semi-monthly
 * - mode 'first' | 'second' selects the 1st or 2nd half for semi-monthly
 */
export function computePayPeriodRange(
  cfg: PayCycleConfig,
  mode: 'current' | 'previous' | 'first' | 'second' = 'current',
  todayIso: string = toPhtDateString()
): { start: string; end: string; payDate: string } {
  const [y, m, d] = todayIso.split('-').map(Number);

  if (cfg.pay_frequency === 'weekly') {
    const startDow = Math.min(6, Math.max(0, Math.round(cfg.week_start_day ?? 1)));
    const todayUtc = new Date(Date.UTC(y, m - 1, d));
    const currentDow = todayUtc.getUTCDay();
    const diffBack = (currentDow - startDow + 7) % 7;
    const offsetDays = mode === 'previous' ? -7 : 0;
    const startMs = todayUtc.getTime() + (offsetDays - diffBack) * 86400000;
    const endMs = startMs + 6 * 86400000;
    const start = new Date(startMs).toISOString().slice(0, 10);
    const end = new Date(endMs).toISOString().slice(0, 10);
    return { start, end, payDate: end };
  }

  if (cfg.pay_frequency === 'monthly') {
    const startDay = Math.min(28, Math.max(1, Math.round(cfg.monthly_cutoff_start_day ?? 1)));
    if (startDay === 1) {
      const [ty, tm] = mode === 'previous' ? shiftMonth(y, m, -1) : [y, m];
      const start = `${ty}-${pad2(tm)}-01`;
      const end = `${ty}-${pad2(tm)}-${pad2(daysInMonth(ty, tm))}`;
      return { start, end, payDate: end };
    }
    // Rolling monthly cutoff, e.g. 26th of prev month to 25th of this month
    const baseOffset = d >= startDay ? 0 : -1;
    const finalOffset = baseOffset + (mode === 'previous' ? -1 : 0);
    const [sy, sm] = shiftMonth(y, m, finalOffset);
    const [ey, em] = shiftMonth(sy, sm, 1);
    const start = clampDay(sy, sm, startDay);
    const end = clampDay(ey, em, startDay - 1);
    return { start, end, payDate: end };
  }

  // Semi-monthly
  const c1Start = Math.min(28, Math.max(1, Math.round(cfg.semi_cutoff_1_start ?? 1)));
  const c1End = Math.min(28, Math.max(c1Start, Math.round(cfg.semi_cutoff_1_end ?? 15)));

  const buildFirst = (yr: number, mo: number) => {
    const start = clampDay(yr, mo, c1Start);
    const end = clampDay(yr, mo, c1End);
    return { start, end, payDate: end };
  };

  const buildSecond = (yr: number, mo: number) => {
    const start = clampDay(yr, mo, c1End + 1);
    if (c1Start === 1) {
      const end = `${yr}-${pad2(mo)}-${pad2(daysInMonth(yr, mo))}`;
      return { start, end, payDate: end };
    }
    const [ny, nm] = shiftMonth(yr, mo, 1);
    const end = clampDay(ny, nm, c1Start - 1);
    return { start, end, payDate: end };
  };

  if (mode === 'first') return buildFirst(y, m);
  if (mode === 'second') return buildSecond(y, m);

  // Determine active half for 'current' / 'previous'
  const inFirstHalf = d >= c1Start && d <= c1End;
  if (mode === 'current') {
    if (inFirstHalf) return buildFirst(y, m);
    if (d > c1End) return buildSecond(y, m);
    const [py, pm] = shiftMonth(y, m, -1);
    return buildSecond(py, pm);
  }
  // previous
  if (inFirstHalf) {
    const [py, pm] = shiftMonth(y, m, -1);
    return buildSecond(py, pm);
  }
  if (d > c1End) return buildFirst(y, m);
  const [py, pm] = shiftMonth(y, m, -1);
  return buildFirst(py, pm);
}

export function describePayCycle(cfg: PayCycleConfig): string {
  if (cfg.pay_frequency === 'weekly') {
    const day = WEEKDAY_NAMES[Math.min(6, Math.max(0, Math.round(cfg.week_start_day ?? 1)))];
    return `Weekly · Starts ${day}`;
  }
  if (cfg.pay_frequency === 'monthly') {
    const startDay = Math.min(28, Math.max(1, Math.round(cfg.monthly_cutoff_start_day ?? 1)));
    return startDay === 1
      ? 'Monthly · 1st – End of Month'
      : `Monthly · ${ordinalDay(startDay)} – ${ordinalDay(startDay - 1)}`;
  }
  const c1Start = Math.min(28, Math.max(1, Math.round(cfg.semi_cutoff_1_start ?? 1)));
  const c1End = Math.min(28, Math.max(c1Start, Math.round(cfg.semi_cutoff_1_end ?? 15)));
  const secondEnd = c1Start === 1 ? 'End' : ordinalDay(c1Start - 1);
  return `Semi-Monthly · ${ordinalDay(c1Start)}–${ordinalDay(c1End)} & ${ordinalDay(c1End + 1)}–${secondEnd}`;
}

export function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>): void {
  const escape = (v: string | number) => {
    const s = String(v ?? '');
    return s.includes(',') || s.includes('"') || s.includes('\n')
      ? `"${s.replace(/"/g, '""')}"`
      : s;
  };
  const csv = [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n');
  const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
