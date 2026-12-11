import { describe, expect, it } from 'vitest';
import { countContentLength, parsePostDate, toLocalDateKey } from '../src/core/text';

describe('text utilities', () => {
  it('counts Unicode characters without whitespace', () => {
    expect(countContentLength(' 树 洞\nA1。🙂 ')).toBe(6);
  });

  it('parses full and short post dates', () => {
    const now = new Date(2026, 5, 15, 12);
    expect(toLocalDateKey(parsePostDate('2025-02-03 04:05', now)!)).toBe('2025-02-03');
    const shortDate = parsePostDate('06-14 23:30', now)!;
    expect(toLocalDateKey(shortDate)).toBe('2026-06-14');
    expect(shortDate.getHours()).toBe(23);
  });

  it('assigns a recent future short date to the previous year', () => {
    const now = new Date(2026, 0, 2, 12);
    expect(toLocalDateKey(parsePostDate('12-31 23:00', now)!)).toBe('2025-12-31');
  });

  it('rejects invalid calendar dates', () => {
    expect(parsePostDate('2026-02-30 10:00')).toBeNull();
    expect(parsePostDate('没有时间')).toBeNull();
  });
});
