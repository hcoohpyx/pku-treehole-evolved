export type DateShortcut = 'today' | 'yesterday' | 'last7' | 'previous' | 'next';

function parseDay(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T12:00:00`);
  return Number.isFinite(date.getTime()) && formatDay(date) === value ? date : null;
}

function formatDay(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function shiftDay(value: string, days: number): string | null {
  const date = parseDay(value);
  if (!date) return null;
  // Calendar days, not 24-hour durations (DST can shorten or lengthen a day).
  date.setDate(date.getDate() + days);
  return date.getFullYear() >= 1 && date.getFullYear() <= 9999 ? formatDay(date) : null;
}

/** Shift both bounds one day, preserving open bounds and the interval's length. */
export function applyDateShortcut(
  action: DateShortcut,
  dateFrom: string,
  dateTo: string,
  now = new Date(),
): { dateFrom: string; dateTo: string } | null {
  const today = formatDay(now);
  if (action === 'today') return { dateFrom: today, dateTo: today };
  if (action === 'yesterday') {
    const yesterday = shiftDay(today, -1);
    return yesterday ? { dateFrom: yesterday, dateTo: yesterday } : null;
  }
  if (action === 'last7') {
    const start = shiftDay(today, -6);
    return start ? { dateFrom: start, dateTo: today } : null;
  }
  if (dateFrom && dateTo && dateFrom > dateTo) return null;
  if (!dateFrom && !dateTo) dateFrom = dateTo = today;
  const delta = action === 'previous' ? -1 : 1;
  const start = dateFrom ? shiftDay(dateFrom, delta) : '';
  const end = dateTo ? shiftDay(dateTo, delta) : '';
  return start === null || end === null ? null : { dateFrom: start, dateTo: end };
}
