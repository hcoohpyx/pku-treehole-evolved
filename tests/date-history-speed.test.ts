import { describe, expect, it } from 'vitest';
import { DateHistorySession, type DateHistoryProgress } from '../src/core/date-history';
import { createRateTimeline } from './fixtures/history-rate-timeline';

const stable = Array<number>(4000).fill(288);

describe('calibrated date location', () => {
  it.each([1, 10, 365, 3000])(
    'locates %i days ago in at most five probes at stable daily volume',
    async (day) => {
      const timeline = createRateTimeline(stable, day);
      const progress: DateHistoryProgress[] = [];
      const history = new DateHistorySession({
        ...timeline,
        requestDelayMs: 0,
        onProgress: (info) => progress.push(info),
      });
      await history.loadMore(new AbortController().signal, 1);
      expect(progress.find((info) => info.phase === 'loading')?.page).toBe(
        timeline.boundary - 1,
      );
      expect(
        progress.filter((info) => info.phase === 'locating').length,
      ).toBeLessThanOrEqual(5);
    },
  );

  it.each([
    [
      'weekly variation',
      Array.from(
        { length: 730 },
        (_, day) => 288 + Math.round(60 * Math.sin((day * 2 * Math.PI) / 7)),
      ),
    ],
    [
      'historically busier',
      Array.from({ length: 730 }, (_, day) => (day < 10 ? 40 : 800)),
    ],
    [
      'recent spike and a large empty overshoot',
      Array.from({ length: 730 }, (_, day) => (day < 2 ? 4000 : 120)),
    ],
    [
      'near-empty recent days',
      Array.from({ length: 730 }, (_, day) => (day < 2 ? 1 : 1000)),
    ],
  ] as const)('still verifies the exact boundary with %s', async (_name, rates) => {
    const timeline = createRateTimeline([...rates], 300);
    const progress: DateHistoryProgress[] = [];
    const history = new DateHistorySession({
      ...timeline,
      requestDelayMs: 0,
      onProgress: (info) => progress.push(info),
    });
    await history.loadMore(new AbortController().signal, 1);
    expect(progress.find((info) => info.phase === 'loading')?.page).toBe(
      timeline.boundary - 1,
    );
    const probes = progress.filter((info) => info.phase === 'locating');
    expect(probes.length).toBeLessThanOrEqual(64);
    expect(new Set(probes.map((info) => info.page)).size).toBe(probes.length);
  });

  it('bisects a long timestamp plateau rather than guessing one page at a time', async () => {
    const boundary = 1_000_000;
    const end = new Date('2026-12-12T00:00:00').getTime() / 1000;
    const progress: DateHistoryProgress[] = [];
    const history = new DateHistorySession({
      dateFrom: '2026-12-11',
      dateTo: '2026-12-11',
      requestDelayMs: 0,
      fetchPage: async (page) => [
        { pid: 2_000_000 - page, timestamp: page < boundary ? end : end - 1 },
      ],
      onProgress: (info) => progress.push(info),
    });
    await history.loadMore(new AbortController().signal, 1);
    expect(progress.find((info) => info.phase === 'loading')?.page).toBe(boundary - 1);
    expect(progress.filter((info) => info.phase === 'locating').length).toBeLessThan(
      45,
    );
  });

  it('does not interpolate using a pinned timestamp or skip a matching boundary post', async () => {
    const timeline = createRateTimeline(stable, 365);
    const progress: DateHistoryProgress[] = [];
    const history = new DateHistorySession({
      ...timeline,
      requestDelayMs: 0,
      fetchPage: async (page, _signal) => [
        { pid: 99_000_000, timestamp: 1, isTop: true },
        ...(await timeline.fetchPage(page)),
      ],
      onProgress: (info) => progress.push(info),
    });
    const result = await history.loadMore(new AbortController().signal, 2);
    expect(progress.find((info) => info.phase === 'loading')?.page).toBe(
      timeline.boundary - 1,
    );
    const expected = await timeline.fetchPage(timeline.boundary);
    expect(result.posts.map((post) => post.pid)).toEqual(
      expect.arrayContaining(expected.map((post) => post.pid)),
    );
    expect(
      progress.filter((info) => info.phase === 'locating').length,
    ).toBeLessThanOrEqual(5);
  });
});
