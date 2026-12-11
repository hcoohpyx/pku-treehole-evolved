import { expect, it } from 'vitest';
import { DateHistorySession } from '../src/core/date-history';
import { createRateTimeline } from './fixtures/history-rate-timeline';

// Reference for the previous locator. Count unique page reads, not CPU time;
// exclude sequential result loading from both sides of the comparison.
async function locateByDoubling(timeline: ReturnType<typeof createRateTimeline>) {
  const cache = new Map<number, boolean>();
  const isNewer = async (page: number) => {
    if (cache.has(page)) return cache.get(page)!;
    const posts = await timeline.fetchPage(page);
    const newer =
      posts.length > 0 && posts[posts.length - 1]!.timestamp >= timeline.endExclusive;
    cache.set(page, newer);
    return newer;
  };
  if (!(await isNewer(1))) return { boundary: 1, requests: cache.size };
  let lower = 1;
  let upper = 2;
  while (await isNewer(upper)) {
    lower = upper;
    upper *= 2;
  }
  while (upper - lower > 1) {
    const middle = lower + Math.floor((upper - lower) / 2);
    if (await isNewer(middle)) lower = middle;
    else upper = middle;
  }
  return { boundary: upper, requests: cache.size };
}

it('compares locating requests with the previous exponential/binary search', async () => {
  const stable = Array<number>(4000).fill(288);
  const cases = [
    ...[1, 10, 365, 3000].map((day) => ({
      name: `stable: ${day} days ago`,
      rates: stable,
      day,
    })),
    {
      name: 'weekly variation',
      day: 300,
      rates: Array.from(
        { length: 730 },
        (_, day) => 288 + Math.round(60 * Math.sin((day * 2 * Math.PI) / 7)),
      ),
    },
    {
      name: 'historically busier',
      day: 300,
      rates: Array.from({ length: 730 }, (_, day) => (day < 10 ? 40 : 800)),
    },
    {
      name: 'recent spike / empty overshoot',
      day: 300,
      rates: Array.from({ length: 730 }, (_, day) => (day < 2 ? 4000 : 120)),
    },
    {
      name: 'near-empty recent days',
      day: 300,
      rates: Array.from({ length: 730 }, (_, day) => (day < 2 ? 1 : 1000)),
    },
  ];
  const rows = [];
  for (const scenario of cases) {
    const timeline = createRateTimeline(scenario.rates, scenario.day);
    const previous = await locateByDoubling(timeline);
    let requests = 0;
    let firstLoadingPage: number | undefined;
    const history = new DateHistorySession({
      ...timeline,
      requestDelayMs: 0,
      onProgress: (info) => {
        if (info.phase === 'locating') requests += 1;
        else firstLoadingPage ??= info.page;
      },
    });
    await history.loadMore(new AbortController().signal, 1);
    expect(previous.boundary).toBe(timeline.boundary);
    expect(firstLoadingPage).toBe(Math.max(1, timeline.boundary - 1));
    expect(requests).toBeLessThanOrEqual(64);
    if (scenario.rates === stable) {
      expect(requests).toBeLessThanOrEqual(5);
      expect(requests).toBeLessThan(previous.requests);
    }
    rows.push({
      scenario: scenario.name,
      previous: previous.requests,
      calibrated: requests,
    });
  }
  console.table(rows);
});
