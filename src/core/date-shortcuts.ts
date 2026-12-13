export type DateShortcut = 'today' | 'yesterday' | 'last7' | 'previous' | 'next';

function parseDay(value: string): Date | null {
  const match = /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d)?$/.exec(value);
  if (!match) return null;
  const date = new Date(`${match[1]}T12:00:00`);
  return Number.isFinite(date.getTime()) && formatDay(date) === match[1] ? date : null;
}

function formatDay(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function shiftDay(value: string, days: number): string | null {
  const date = parseDay(value);
  if (!date) return null;
  // Calendar days, not 24-hour durations (DST can shorten or lengthen a day).
  date.setDate(date.getDate() + days);
  return date.getFullYear() >= 1 && date.getFullYear() <= 9999
    ? formatDay(date) + value.slice(10)
    : null;
}

function wholeDay(day: string): { dateFrom: string; dateTo: string } {
  return { dateFrom: `${day}T00:00`, dateTo: `${day}T23:59` };
}

/** Shift both bounds one day, preserving times, open bounds and interval length. */
export function applyDateShortcut(
  action: DateShortcut,
  dateFrom: string,
  dateTo: string,
  now = new Date(),
): { dateFrom: string; dateTo: string } | null {
  const today = formatDay(now);
  if (action === 'today') return wholeDay(today);
  if (action === 'yesterday') {
    const yesterday = shiftDay(today, -1);
    return yesterday ? wholeDay(yesterday) : null;
  }
  if (action === 'last7') {
    const start = shiftDay(today, -6);
    return start ? { dateFrom: `${start}T00:00`, dateTo: `${today}T23:59` } : null;
  }
  const startKey = dateFrom.length === 10 ? `${dateFrom}T00:00` : dateFrom;
  const endKey = dateTo.length === 10 ? `${dateTo}T23:59` : dateTo;
  if (dateFrom && dateTo && startKey > endKey) return null;
  if (!dateFrom && !dateTo) {
    dateFrom = `${today}T00:00`;
    dateTo = `${today}T23:59`;
  }
  const delta = action === 'previous' ? -1 : 1;
  const start = dateFrom ? shiftDay(dateFrom, delta) : '';
  const end = dateTo ? shiftDay(dateTo, delta) : '';
  return start === null || end === null ? null : { dateFrom: start, dateTo: end };
}
