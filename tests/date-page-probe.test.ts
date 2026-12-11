import { describe, expect, it } from 'vitest';
import { probeDatePages } from '../src/core/date-page-probe';
import type { DateProbePost } from '../src/core/date-page-probe';
import { toLocalDateKey } from '../src/core/text';

function timestamp(value: string): number {
  return Math.floor(new Date(value).getTime() / 1000);
}

function timedPosts(
  start: string,
  count: number,
  stepMinutes: number,
): DateProbePost[] {
  const startTimestamp = timestamp(start);
  return Array.from({ length: count }, (_, index) => ({
    pid: 100000 - index,
    timestamp: startTimestamp - index * stepMinutes * 60,
  }));
}

function pageFetcher(posts: DateProbePost[], pageSize: number) {
  const requestedPages: number[] = [];
  return {
    requestedPages,
    fetchPage: async (page: number) => {
      requestedPages.push(page);
      return posts.slice((page - 1) * pageSize, page * pageSize);
    },
  };
}

describe('probeDatePages', () => {
  it('locates yesterday with fewer requests than sequential pagination', async () => {
    const fetcher = pageFetcher(timedPosts('2026-12-12T12:00:00', 500, 5), 5);
    const result = await probeDatePages({
      dateFrom: '2026-12-11',
      dateTo: '2026-12-11',
      fetchPage: fetcher.fetchPage,
    });

    expect(result.reason).toBe('match');
    expect(result.complete).toBe(true);
    expect(result.matchedPage).toBe(30);
    expect(result.requestCount).toBeLessThan(30);
    expect(result.matches.length).toBeGreaterThan(0);
    expect(
      result.matches.every(
        (match) => toLocalDateKey(new Date(match.timestamp * 1000)) === '2026-12-11',
      ),
    ).toBe(true);
  });

  it('supports a date range across a year boundary', async () => {
    const fetcher = pageFetcher(timedPosts('2026-01-10T12:00:00', 100, 360), 5);
    const result = await probeDatePages({
      dateFrom: '2025-12-31',
      dateTo: '2026-01-01',
      fetchPage: fetcher.fetchPage,
    });

    const dates = new Set(
      result.matches.map((match) => toLocalDateKey(new Date(match.timestamp * 1000))),
    );
    expect(result.reason).toBe('match');
    expect(dates).toEqual(new Set(['2026-01-01', '2025-12-31']));
  });

  it('reports no matches for a gap day without scanning the whole timeline', async () => {
    const posts = [
      { pid: 104, timestamp: timestamp('2026-01-05T12:00:00') },
      { pid: 103, timestamp: timestamp('2026-01-03T12:00:00') },
      { pid: 102, timestamp: timestamp('2026-01-03T10:00:00') },
      { pid: 101, timestamp: timestamp('2026-01-02T12:00:00') },
    ];
    const fetcher = pageFetcher(posts, 2);
    const result = await probeDatePages({
      dateFrom: '2026-01-04',
      dateTo: '2026-01-04',
      fetchPage: fetcher.fetchPage,
    });

    expect(result.reason).toBe('no-matches');
    expect(result.complete).toBe(true);
    expect(result.matches).toEqual([]);
    expect(result.requestCount).toBe(2);
  });

  it('uses non-pinned posts to calculate page time bounds', async () => {
    const posts = [
      { pid: 105, timestamp: timestamp('2026-12-12T12:00:00') },
      { pid: 1, timestamp: timestamp('2026-12-01T12:00:00'), isTop: true },
      { pid: 104, timestamp: timestamp('2026-12-11T12:00:00') },
      { pid: 103, timestamp: timestamp('2026-12-11T11:00:00') },
    ];
    const fetcher = pageFetcher(posts, 2);
    const result = await probeDatePages({
      dateFrom: '2026-12-11',
      dateTo: '2026-12-11',
      fetchPage: fetcher.fetchPage,
    });

    expect(result.matchedPage).toBe(2);
    expect(result.pages[0]).toMatchObject({
      page: 1,
      relation: 'newer',
      newest: timestamp('2026-12-12T12:00:00'),
      oldest: timestamp('2026-12-12T12:00:00'),
    });
  });

  it('fails a stalled page read without retrying it', async () => {
    let requestCount = 0;
    const pending = probeDatePages({
      dateFrom: '2026-12-11',
      dateTo: '2026-12-11',
      fetchPage: () => {
        requestCount += 1;
        return new Promise<DateProbePost[]>(() => {});
      },
      requestTimeoutMs: 5,
    });

    await expect(pending).rejects.toThrow('第 1 页等待超过 5ms');
    expect(requestCount).toBe(1);
  });

  it('stops at the request ceiling and reports an incomplete result', async () => {
    const fetcher = pageFetcher(timedPosts('2026-12-12T12:00:00', 100, 5), 5);
    const result = await probeDatePages({
      dateFrom: '2020-01-01',
      dateTo: '2020-01-01',
      fetchPage: fetcher.fetchPage,
      maxRequests: 3,
    });

    expect(result.reason).toBe('request-limit');
    expect(result.complete).toBe(false);
    expect(result.requestCount).toBe(3);
    expect(fetcher.requestedPages).toEqual([1, 2, 4]);
  });
});
