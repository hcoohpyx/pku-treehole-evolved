export function normalizeContent(value: string | null | undefined): string {
  return (value ?? '').replace(/\r\n?/g, '\n').trim();
}

export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[\s\p{Cf}]+/gu, '');
}

export function countContentLength(value: string): number {
  return Array.from(value.replace(/\s/gu, '')).length;
}

export function parsePostDate(value: string, now = new Date()): Date | null {
  const match = value.match(
    /(?:(\d{4})[-/.年])?(\d{1,2})[-/.月](\d{1,2})(?:日)?(?:\s+(\d{1,2}):(\d{2}))?/,
  );
  if (!match) return null;

  const [, yearText, monthText, dayText, hourText = '0', minuteText = '0'] = match;
  let year = yearText ? Number(yearText) : now.getFullYear();
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);

  if (!yearText) {
    const currentYearDate = new Date(year, month - 1, day, hour, minute);
    const thirtyOneDays = 31 * 24 * 60 * 60 * 1000;
    if (currentYearDate.getTime() - now.getTime() > thirtyOneDays) year -= 1;
  }

  const date = new Date(year, month - 1, day, hour, minute);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return null;
  }
  return date;
}

export function toLocalDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function toLocalDateTimeKey(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${toLocalDateKey(date)}T${hours}:${minutes}`;
}
