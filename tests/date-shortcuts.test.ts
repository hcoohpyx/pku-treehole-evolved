import { describe, expect, it } from 'vitest';
import { applyDateShortcut } from '../src/core/date-shortcuts';

describe('local calendar shortcuts', () => {
  const now = new Date(2026, 11, 11, 23, 59);
  it('uses local today, yesterday, and seven inclusive calendar days', () => {
    expect(applyDateShortcut('today', '', '', now)).toEqual({
      dateFrom: '2026-12-11T00:00',
      dateTo: '2026-12-11T23:59',
    });
    expect(applyDateShortcut('yesterday', '', '', now)).toEqual({
      dateFrom: '2026-12-10T00:00',
      dateTo: '2026-12-10T23:59',
    });
    expect(applyDateShortcut('last7', '', '', now)).toEqual({
      dateFrom: '2026-12-05T00:00',
      dateTo: '2026-12-11T23:59',
    });
    expect(applyDateShortcut('previous', '', '', now)).toEqual(
      applyDateShortcut('yesterday', '', '', now),
    );
  });
  it('shifts a whole interval without changing its duration or closing open bounds', () => {
    expect(applyDateShortcut('previous', '2026-01-01', '2026-01-07')).toEqual({
      dateFrom: '2025-12-31',
      dateTo: '2026-01-06',
    });
    expect(applyDateShortcut('next', '', '2024-02-28')).toEqual({
      dateFrom: '',
      dateTo: '2024-02-29',
    });
    expect(applyDateShortcut('next', '2024-02-29', '')).toEqual({
      dateFrom: '2024-03-01',
      dateTo: '',
    });
    expect(applyDateShortcut('next', '2026-03-08', '2026-03-08')).toEqual({
      dateFrom: '2026-03-09',
      dateTo: '2026-03-09',
    });
  });
  it('preserves minute-precise times while shifting calendar days', () => {
    expect(applyDateShortcut('next', '2026-03-08T09:30', '2026-03-08T18:45')).toEqual({
      dateFrom: '2026-03-09T09:30',
      dateTo: '2026-03-09T18:45',
    });
  });
  it('rejects impossible, reversed and overflowing ranges', () => {
    expect(applyDateShortcut('next', '2026-02-30', '')).toBeNull();
    expect(applyDateShortcut('next', '2026-12-10', '2026-12-01')).toBeNull();
    expect(applyDateShortcut('previous', '0001-01-01', '')).toBeNull();
    expect(applyDateShortcut('next', '', '9999-12-31')).toBeNull();
  });
});
