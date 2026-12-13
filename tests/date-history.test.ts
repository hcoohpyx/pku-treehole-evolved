import { afterEach, describe, expect, it, vi } from 'vitest';
import { DateHistorySession } from '../src/core/date-history';
import type { DateHistoryOptions, DateHistoryProgress } from '../src/core/date-history';
import type { DateProbePost } from '../src/core/date-page-probe';

const signal = () => new AbortController().signal;
const timestamp = (date: string) => new Date(date).getTime() / 1000;
const start = timestamp('2026-12-11T00:00:00');
const end = timestamp('2026-12-12T00:00:00');
const post = (pid: number, time = start + pid): DateProbePost => ({
  pid,
  timestamp: time,
});

function session<T extends DateProbePost>(
  fetchPage: DateHistoryOptions<T>['fetchPage'],
  options: Partial<DateHistoryOptions<T>> = {},
) {
  return new DateHistorySession({
    dateFrom: '2026-12-11',
    dateTo: '2026-12-11',
    requestDelayMs: 0,
    ...options,
    fetchPage,
  });
}

function pages(posts: DateProbePost[], size = 2) {
  return vi.fn(async (page: number, _signal: AbortSignal) =>
    posts.slice((page - 1) * size, page * size),
  );
}

afterEach(() => vi.useRealTimers());

describe('DateHistorySession', () => {
  it('uses metadata only for probing and fetches full content before displaying', async () => {
    const dataset = [
      post(5, end + 30),
      post(4, end + 20),
      post(3, start + 30),
      post(2, start + 20),
      post(1, start - 1),
    ];
    const probe = vi.fn(async (page: number) =>
      dataset.slice((page - 1) * 2, page * 2).map((p) => ({ ...p, content: 'probe' })),
    );
    const full = vi.fn(async (page: number) =>
      dataset.slice((page - 1) * 2, page * 2).map((p) => ({ ...p, content: 'full' })),
    );
    const previews: string[] = [];
    const history = session(full, {
      fetchProbePage: probe,
      onPosts: (ps) => previews.push(...ps.map((p) => p.content)),
    });
    const result = await history.loadMore(signal(), 5);
    expect(probe).toHaveBeenCalled();
    expect(result.posts.map((p) => p.pid)).toEqual([3, 2]);
    expect(result.posts.every((p) => p.content === 'full')).toBe(true);
    expect(previews.every((p) => p === 'full')).toBe(true);
  });

  it('caps extrapolation from a recent sample for distant history', async () => {
    const probes: number[] = [];
    const fetch = async (page: number) => {
      probes.push(page);
      return [
        post(1000000 - page * 2, end + (100000 - page) * 60),
        post(999999 - page * 2, end + (100000 - page) * 60 - 30),
      ];
    };
    const history = session(fetch, { maxExtrapolationPages: 32768 });
    await history.loadMore(signal(), 1);
    expect(probes[2]! - probes[1]!).toBeLessThanOrEqual(32768);
    expect(probes.length).toBeLessThan(30);
    expect(history.isLocated).toBe(true);
  });
  it('streams only after overlap validation, deduplicates previews, and preserves final results', async () => {
    const seen: number[] = [];
    let calls = 0;
    const history = session(
      async (page) => {
        calls += 1;
        if (calls === 2) expect(seen).toEqual([9]);
        if (calls === 3) {
          expect(seen).toEqual([9]); // Page 2 awaits overlap validation.
          return [post(9)];
        }
        return [post(10 - page)];
      },
      { dateTo: '', onPosts: (posts) => seen.push(...posts.map((p) => p.pid)) },
    );
    const result = await history.loadMore(signal(), 2);
    expect(seen).toEqual([9, 8]);
    expect(result.posts.map((p) => p.pid)).toEqual([9, 8]);
    await history.loadMore(signal(), 1);
    expect(seen).toEqual([9, 8, 7]);
  });

  it('does not stream invalid pages or a next page whose overlap fails', async () => {
    const seen: number[] = [];
    let calls = 0;
    const history = session(
      async (page) => {
        calls += 1;
        if (calls === 3) throw new Error('overlap failed');
        return [post(10 - page)];
      },
      { dateTo: '', onPosts: (posts) => seen.push(...posts.map((p) => p.pid)) },
    );
    await expect(history.loadMore(signal(), 2)).rejects.toThrow('overlap failed');
    expect(seen).toEqual([9]);
    const retry = await history.loadMore(signal(), 1);
    expect(seen).toEqual([9, 8]);
    expect(retry.posts.map((p) => p.pid)).toEqual([9, 8]);
    const callback = vi.fn();
    await expect(
      session(async () => [post(1), post(2)], {
        dateTo: '',
        onPosts: callback,
      }).loadMore(signal()),
    ).rejects.toThrow('乱序');
    expect(callback).not.toHaveBeenCalled();
  });

  it('locates the newest boundary near the millionth page logarithmically', async () => {
    const boundary = 1_000_000;
    const progress: DateHistoryProgress[] = [];
    const fetchPage = vi.fn(async (page: number) => {
      if (page > boundary + 2) return [];
      return [post(page, end - 1 + (boundary - page) * 60)];
    });
    const history = session(fetchPage, { onProgress: (info) => progress.push(info) });
    const first = await history.loadMore(signal(), 1);

    expect(first.complete).toBe(false);
    expect(first.requestCount).toBeLessThan(50);
    expect(
      progress.filter((info) => info.phase === 'loading').map((info) => info.page),
    ).toEqual([boundary - 1]);
    const locating = progress.filter((info) => info.phase === 'locating');
    expect(new Set(locating.map((info) => info.page)).size).toBe(locating.length);
    expect(locating.every((info) => info.batchProgress === null)).toBe(true);
    const second = await history.loadMore(signal());
    expect(second.complete).toBe(true);
    expect(
      [...first.posts, ...second.posts].map((item) => item.pid).sort((a, b) => a - b),
    ).toEqual([boundary, boundary + 1, boundary + 2]);
    expect(second.requestCount).toBe(fetchPage.mock.calls.length);
    expect(progress.map((info) => info.requestCount)).toEqual(
      progress.map((_, index) => index + 1),
    );
  });

  it('includes local midnight and the entire last day, excluding adjacent days', async () => {
    const fetchPage = pages([
      post(6, end),
      post(5, end - 0.001),
      post(4, start + 10),
      post(3, start),
      post(2, start - 0.001),
      post(1, start - 1),
    ]);
    const result = await session(fetchPage).loadMore(signal());
    expect(result.posts.map((item) => item.pid)).toEqual([5, 4, 3]);
    expect(result.complete).toBe(true);
    expect(fetchPage.mock.calls.slice(-2).map(([page]) => page)).toEqual([3, 2]);
  });

  it('uses the same locating and loading flow with minute-precise bounds', async () => {
    const minute = timestamp('2026-12-11T09:30:00');
    const fetchPage = pages([
      post(6, minute + 60),
      post(5, minute + 59.999),
      post(4, minute + 30),
      post(3, minute),
      post(2, minute - 0.001),
    ]);
    const result = await session(fetchPage, {
      dateFrom: '2026-12-11T09:30',
      dateTo: '2026-12-11T09:30',
    }).loadMore(signal());
    expect(result.posts.map((item) => item.pid)).toEqual([5, 4, 3]);
    expect(result.complete).toBe(true);
  });

  it('reports committed batch progress without counting overlap reads and resets on continuation', async () => {
    const progress: DateHistoryProgress[] = [];
    const history = session(
      pages(Array.from({ length: 40 }, (_, i) => post(100 - i))),
      {
        dateTo: '',
        onProgress: (info) => progress.push(info),
      },
    );
    await history.loadMore(signal());
    expect(progress.map((info) => info.batchProgress)).toEqual([
      0, 20, 20, 40, 40, 60, 60, 80, 80,
    ]);
    progress.length = 0;
    await history.loadMore(signal(), 2);
    expect(progress.map((info) => info.batchProgress)).toEqual([0, 0, 0, 50, 50]);
    progress.length = 0;
    await history.loadMore(signal(), 3);
    expect(progress.map((info) => info.batchProgress)).toEqual([
      0, 0, 0, 30, 30, 60, 60,
    ]);
  });

  it('continues through the whole range, deduplicates, and does not complete at a match', async () => {
    const input = Array.from({ length: 19 }, (_, index) => post(20 - index));
    const fetchPage = pages([...input.slice(0, 4), ...input.slice(3)]);
    const history = session(fetchPage, { dateTo: '' });
    const first = await history.loadMore(signal());
    expect(first.complete).toBe(false);
    expect(fetchPage.mock.calls.map(([page]) => page)).toEqual([
      1, 2, 1, 3, 2, 4, 3, 5, 4,
    ]);
    const collected = [...first.posts];
    let complete = false;
    for (let iteration = 0; iteration < 10 && !complete; iteration += 1) {
      const result = await history.loadMore(signal(), 1);
      collected.push(...result.posts);
      complete = result.complete;
    }
    expect(complete).toBe(true);
    expect(collected).toEqual(input);
    const count = fetchPage.mock.calls.length;
    expect(await history.loadMore(signal())).toEqual({
      posts: [],
      complete: true,
      requestCount: count,
    });
    expect(fetchPage).toHaveBeenCalledTimes(count);
  });

  it('preserves generic fields and applies no keyword or other client filters', async () => {
    const input = [
      { ...post(3), text: 'unrelated', hidden: true, replyCount: 0 },
      { ...post(2), text: '', hidden: false, replyCount: 99 },
    ];
    const fetchPage = async (page: number) => (page === 1 ? input : []);
    const result = await session(fetchPage).loadMore(signal());
    expect(result.posts).toEqual(input);
    expect(result.posts[0]?.text).toBe('unrelated');
    expect(result.posts[0]).toBe(input[0]);
  });

  it('ignores pinned time bounds but includes in-range pins from skipped probe pages', async () => {
    const pin = { ...post(100), isTop: true };
    const oldPin = { ...post(101, start - 1), isTop: true };
    const futurePin = { ...post(102, end), isTop: true };
    const fetchPage = vi.fn(async (page: number) => {
      if (page > 6) return [];
      return [
        oldPin,
        pin,
        futurePin,
        post(page, page < 5 ? end + 10 - page : end - page),
      ];
    });
    const result = await session(fetchPage).loadMore(signal());
    expect(result.posts.map((item) => item.pid)).toEqual([5, 6, 100]);
    expect(result.complete).toBe(true);
  });

  it.each(['pinned', 'invalid', 'mixed-invalid', 'unordered'])(
    'rejects a nonempty %s page during locating and retains matches for retry',
    async (kind) => {
      const first = {
        pinned: [{ ...post(9), isTop: true }],
        invalid: [post(9, NaN), post(8, Infinity)],
        'mixed-invalid': [post(9, start - 1), post(8, NaN)],
        unordered: [post(9, start - 1), post(8)],
      }[kind]!;
      const input = [first, [post(6)], []];
      const history = session(async (page) => input[page - 1] ?? []);
      await expect(history.loadMore(signal(), 1)).rejects.toThrow('普通帖时间');
      input[0] = [post(7)];
      const rest = await history.loadMore(signal());
      expect(rest.complete).toBe(true);
      expect(rest.posts.some((item) => item.pid === 6)).toBe(true);
      if (kind === 'pinned')
        expect(rest.posts.some((item) => item.pid === 9)).toBe(true);
      if (kind === 'unordered')
        expect(rest.posts.some((item) => item.pid === 8)).toBe(true);
      expect(rest.posts.every((item) => Number.isFinite(item.timestamp))).toBe(true);
    },
  );

  it('recognizes contradictory ordering between sampled pages', async () => {
    const input = [[post(9, end + 1)], [post(8, end + 2)], [post(7)], []];
    const history = session(async (page) => input[page - 1] ?? []);
    await expect(history.loadMore(signal())).rejects.toThrow('普通帖时间顺序异常');
    input[1] = [post(8, end)];
    const result = await history.loadMore(signal());
    expect(result.posts).toEqual([post(7)]);
    expect(result.complete).toBe(true);
  });

  it('rejects fresh disorder without rescanning from page one, then permits retry', async () => {
    let loading = false;
    let disorder = true;
    const requests: number[] = [];
    const history = session(
      async (page) => {
        if (loading) {
          requests.push(page);
          if (page === 1) return [post(90)];
          if (page === 2) return [post(89, start - 1)];
          if (page === 3)
            return disorder ? [post(88), post(87, end + 1)] : [post(87, end + 1)];
          if (page === 4) return [post(86)];
          return [];
        }
        return page < 4 ? [post(page, end + 10 - page)] : [post(86)];
      },
      {
        onProgress: (info) => {
          loading = info.phase === 'loading';
        },
      },
    );
    await expect(history.loadMore(signal(), 10)).rejects.toThrow('普通帖时间');
    expect(requests).toEqual([3]);
    disorder = false;
    const result = await history.loadMore(signal(), 10);
    expect(requests).toEqual([3, 3, 4, 3, 5, 4]);
    expect(result.posts.map((item) => item.pid)).toEqual([88, 86]);
    expect(result.complete).toBe(true);
  });

  it('ignores shared PIDs in both probe and sequential cross-page order checks', async () => {
    const input = [
      [post(11, end + 3), post(10, end + 2), post(9, end + 1)],
      [post(10, end + 2), post(9, end + 1), post(8, end)],
      [post(8, end), post(7), post(6)],
      [post(7), post(6), post(5)],
      [],
    ];
    const progress: DateHistoryProgress[] = [];
    const history = session(async (page) => input[page - 1] ?? [], {
      onProgress: (info) => progress.push(info),
    });
    const result = await history.loadMore(signal());
    expect(result.posts).toEqual([post(7), post(6), post(5)]);
    expect(result.complete).toBe(true);
    expect(
      progress.filter((info) => info.phase === 'loading').map((info) => info.page),
    ).toEqual([2, 3, 2, 4, 3, 5, 4]);
  });

  it('refreshes the boundary instead of treating probe cache as a stable snapshot', async () => {
    const original = [
      post(8, end + 2),
      post(7, end + 1),
      post(6, end),
      post(5),
      post(4),
    ];
    let current = original;
    const history = session(async (page) => current.slice(page - 1, page), {
      onProgress: (info) => {
        if (info.phase === 'loading') current = original.slice(1);
      },
    });
    const result = await history.loadMore(signal());
    expect(result.posts.map((item) => item.pid)).toEqual([5, 4]);
    expect(result.complete).toBe(true);
  });

  it.each(['delete', 'insert'])(
    'overlaps continuation pages after a small %s drift',
    async (change) => {
      let current = [post(6), post(5), post(4), post(3), post(2)];
      const fetchPage = vi.fn(async (page: number) =>
        current.slice((page - 1) * 2, page * 2),
      );
      const history = session(fetchPage, { dateTo: '' });
      const first = await history.loadMore(signal(), 1);
      current = change === 'delete' ? current.slice(1) : [post(7), ...current];
      const rest = await history.loadMore(signal());
      expect(fetchPage.mock.calls.slice(0, 3).map(([page]) => page)).toEqual([1, 1, 2]);
      expect(
        [...first.posts, ...rest.posts].map((item) => item.pid).sort((a, b) => b - a),
      ).toEqual(change === 'delete' ? [6, 5, 4, 3, 2] : [7, 6, 5, 4, 3, 2]);
      expect(rest.complete).toBe(true);
    },
  );

  it.each(['empty end', 'date boundary'])(
    'recovers a post shifted left inside a batch before completing at %s',
    async (ending) => {
      const input = [
        post(10),
        post(9),
        post(8),
        post(7, ending === 'date boundary' ? start - 1 : start + 7),
        post(6, ending === 'date boundary' ? start - 2 : start + 6),
      ];
      let current = input;
      let deleted = false;
      const fetchPage = vi.fn(async (page: number) => {
        if (page === 2 && !deleted) {
          deleted = true;
          current = current.slice(1);
        }
        return current.slice((page - 1) * 2, page * 2);
      });
      const result = await session(fetchPage, { dateTo: '' }).loadMore(signal());
      expect(result.complete).toBe(true);
      expect(result.posts.map((item) => item.pid)).toEqual(
        ending === 'date boundary' ? [10, 9, 8] : [10, 9, 8, 7, 6],
      );
      expect(fetchPage.mock.calls.map(([page]) => page)).toEqual(
        ending === 'date boundary' ? [1, 2, 1] : [1, 2, 1, 3, 2],
      );
    },
  );

  it.each(['error', 'cancel'])(
    'retains next-page matches and the uncommitted cursor after overlap %s',
    async (failure) => {
      const controller = new AbortController();
      let current = [post(10), post(9), post(8), post(7), post(6)];
      let firstPageReads = 0;
      const fetchPage = vi.fn(async (page: number) => {
        if (page === 1 && ++firstPageReads === 2) {
          if (failure === 'error') throw new Error('复读失败');
          controller.abort();
        }
        return current.slice((page - 1) * 2, page * 2);
      });
      const history = session(fetchPage, { dateTo: '' });
      await expect(history.loadMore(controller.signal)).rejects.toMatchObject({
        name: failure === 'error' ? 'Error' : 'AbortError',
      });
      expect(fetchPage.mock.calls.map(([page]) => page)).toEqual([1, 2, 1]);
      current = current.filter((item) => item.pid !== 8);
      const result = await history.loadMore(signal());
      expect(result.posts.map((item) => item.pid)).toEqual([10, 9, 8, 7, 6]);
      expect(result.complete).toBe(true);
      expect(fetchPage.mock.calls.slice(3, 6).map(([page]) => page)).toEqual([1, 2, 1]);
      expect(result.requestCount).toBe(fetchPage.mock.calls.length);
    },
  );

  it('continues past all-pinned loading pages without using their dates as bounds', async () => {
    const pin = { ...post(88), isTop: true };
    const input = [
      [post(10)],
      [{ ...post(90, start - 1), isTop: true }, { ...post(89, NaN), isTop: true }, pin],
      [post(9)],
      [post(8, start - 1)],
    ];
    const history = session(async (page) => input[page - 1] ?? [], { dateTo: '' });
    const first = await history.loadMore(signal(), 2);
    expect(first.complete).toBe(false);
    expect(first.posts).toEqual([pin, post(10)]);
    const second = await history.loadMore(signal());
    expect(second.posts).toEqual([post(9)]);
    expect(second.complete).toBe(true);
  });

  it('bounds loading requests even when every page is entirely pinned', async () => {
    const fetchPage = vi.fn(async () => [{ ...post(1, start - 1), isTop: true }]);
    const history = session(fetchPage, { dateTo: '' });
    expect(await history.loadMore(signal(), 3)).toEqual({
      posts: [],
      complete: false,
      requestCount: 5,
    });
    expect(await history.loadMore(signal(), 1)).toEqual({
      posts: [],
      complete: false,
      requestCount: 8,
    });
  });

  it('uses calibrated interpolation to halve initial requests without dropping overlap reads', async () => {
    const boundary = 400;
    const progress: DateHistoryProgress[] = [];
    const history = session(
      async (page) => [post(page, end - 1 + (boundary - page) * 60)],
      {
        onProgress: (info) => progress.push(info),
      },
    );
    const result = await history.loadMore(signal());
    expect(result.complete).toBe(false);
    expect(result.requestCount).toBeLessThanOrEqual(14);
    expect(
      progress.filter((info) => info.phase === 'locating').length,
    ).toBeLessThanOrEqual(5);
    expect(
      progress.filter((info) => info.phase === 'loading').map((info) => info.page),
    ).toEqual([399, 400, 399, 401, 400, 402, 401, 403, 402]);
  });

  it('retains partial batches across fetch errors without automatic retries', async () => {
    const error = new Error('429 Too Many Requests');
    let fail = true;
    let current = [post(6), post(5), post(4), post(3)];
    const fetchPage = vi.fn(async (page: number) => {
      if (page === 2 && fail) throw error;
      return current.slice((page - 1) * 2, page * 2);
    });
    const history = session(fetchPage, { dateTo: '' });
    await expect(history.loadMore(signal())).rejects.toBe(error);
    expect(fetchPage.mock.calls.map(([page]) => page)).toEqual([1, 2]);
    fail = false;
    current = current.slice(1); // The buffered post has disappeared from the server.
    const result = await history.loadMore(signal());
    expect(result.posts.map((item) => item.pid)).toEqual([6, 5, 4, 3]);
    expect(result.complete).toBe(true);
    expect(result.requestCount).toBe(fetchPage.mock.calls.length);
  });

  it('keeps probe matches and successful cached pages when locating fails', async () => {
    let fail = true;
    const pin = { ...post(5), isTop: true };
    const fetchPage = vi.fn(async (page: number) => {
      if (page === 1) return [post(10, end + 1), ...(fail ? [pin] : [])];
      if (page === 2 && fail) throw new Error('offline');
      return page === 2 ? [post(4)] : [];
    });
    const history = session(fetchPage);
    await expect(history.loadMore(signal())).rejects.toThrow('offline');
    fail = false;
    const result = await history.loadMore(signal());
    expect(result.posts).toEqual([pin, post(4)]);
    expect(fetchPage.mock.calls.map(([page]) => page)).toEqual([
      1, 2, 2, 1, 2, 1, 3, 2,
    ]);
  });

  it('aborts promptly during default delay and returns buffered posts on resumption', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fetchPage = pages([post(3)], 1);
    const history = session(fetchPage, { dateTo: '', requestDelayMs: undefined });
    const pending = history.loadMore(controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(499);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    controller.abort();
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
    const resumed = history.loadMore(signal());
    await vi.runAllTimersAsync();
    expect((await resumed).posts).toEqual([post(3)]);
  });

  it('honors the default delay between completed requests', async () => {
    vi.useFakeTimers();
    const fetchPage = pages([post(3)], 1);
    const pending = session(fetchPage, {
      dateTo: '',
      requestDelayMs: undefined,
    }).loadMore(signal());
    await vi.advanceTimersByTimeAsync(499);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchPage).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(499);
    expect(fetchPage).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).complete).toBe(true);
    expect(fetchPage).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels an uncooperative fetch, ignores late results, and preserves earlier posts', async () => {
    const controller = new AbortController();
    let finishStale!: (posts: DateProbePost[]) => void;
    let stalledSignal!: AbortSignal;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let stall = true;
    const history = session(
      async (page, requestSignal) => {
        if (page === 1) return [post(3)];
        if (page === 2 && stall) {
          stalledSignal = requestSignal;
          entered();
          return new Promise<DateProbePost[]>((resolve) => {
            finishStale = resolve;
          });
        }
        return page === 2 ? [post(2)] : [];
      },
      { dateTo: '' },
    );
    const pending = history.loadMore(controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await started;
    expect(stalledSignal).not.toBe(controller.signal);
    controller.abort();
    await rejected;
    expect(stalledSignal.aborted).toBe(true);
    stall = false;
    finishStale([post(999)]);
    const result = await history.loadMore(signal());
    expect(result.posts).toEqual([post(3), post(2)]);
    expect(result.requestCount).toBe(7);
    expect(result.complete).toBe(true);
  });

  it('times out after the default 12000ms, aborts the fetch, and permits a later load', async () => {
    vi.useFakeTimers();
    let stalledSignal!: AbortSignal;
    let stall = true;
    const fetchPage = vi.fn(async (_page: number, requestSignal: AbortSignal) => {
      stalledSignal = requestSignal;
      if (stall) return new Promise<DateProbePost[]>(() => {});
      return [];
    });
    const history = session(fetchPage, { dateTo: '' });
    const pending = history.loadMore(signal());
    const rejected = expect(pending).rejects.toMatchObject({
      name: 'TimeoutError',
      message: '第 1 页等待超过 12000ms，请稍后重试',
    });
    await vi.advanceTimersByTimeAsync(11_999);
    expect(stalledSignal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
    expect(stalledSignal.aborted).toBe(true);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    stall = false;
    expect(await history.loadMore(signal())).toEqual({
      posts: [],
      complete: true,
      requestCount: 2,
    });
  });

  it('rejects an already aborted signal without making requests', async () => {
    const controller = new AbortController();
    const reason = new Error('user cancelled');
    controller.abort(reason);
    const fetchPage = pages([]);
    await expect(session(fetchPage).loadMore(controller.signal)).rejects.toBe(reason);
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it('fails concurrent loads and releases the lock afterwards', async () => {
    let finish!: (posts: DateProbePost[]) => void;
    const history = session(
      () =>
        new Promise<DateProbePost[]>((resolve) => {
          finish = resolve;
        }),
      { dateTo: '' },
    );
    const first = history.loadMore(signal());
    await expect(history.loadMore(signal())).rejects.toThrow('正在加载');
    finish([]);
    expect((await first).complete).toBe(true);
    expect((await history.loadMore(signal())).complete).toBe(true);
  });

  it('resets the locate budget per load and retains successful cached probes', async () => {
    const pin = { ...post(99), isTop: true };
    const fetchPage = vi.fn(async (page: number) =>
      page < 8 ? [post(page, end), ...(page === 1 ? [pin] : [])] : [],
    );
    const history = session(fetchPage, { maxLocateRequests: 3 });
    await expect(history.loadMore(signal())).rejects.toThrow('本次请求上限');
    expect(fetchPage.mock.calls.map(([page]) => page)).toEqual([1, 2, 4]);
    const result = await history.loadMore(signal());
    expect(fetchPage.mock.calls.map(([page]) => page)).toEqual([
      1, 2, 4, 8, 6, 7, 7, 8, 7,
    ]);
    expect(result).toEqual({ posts: [pin], complete: true, requestCount: 9 });
  });

  it('enforces a safe page cap even if the timeline never reaches the requested date', async () => {
    const fetchPage = vi.fn(async (page: number) => [post(page, end)]);
    await expect(session(fetchPage).loadMore(signal())).rejects.toThrow('安全页码上限');
    expect(fetchPage).toHaveBeenCalledTimes(32);
    expect(fetchPage.mock.calls.at(-1)?.[0]).toBe(2_147_483_647);
  });

  it.each([
    ['', '', [3, 2, 1]],
    ['', '2026-12-11', [2, 1]],
    ['2026-12-11', '', [3, 2]],
    [' ', ' ', [3, 2, 1]],
  ])('supports optional bounds %j to %j', async (dateFrom, dateTo, expected) => {
    const fetchPage = pages([post(3, end + 1), post(2, start), post(1, -1)], 1);
    const result = await session(fetchPage, { dateFrom, dateTo }).loadMore(
      signal(),
      10,
    );
    expect(result.posts.map((item) => item.pid)).toEqual(expected);
    expect(result.complete).toBe(true);
  });

  it('captures dates and network options at construction', async () => {
    const options = {
      dateFrom: '2026-12-11',
      dateTo: '2026-12-11',
      requestDelayMs: 0,
      fetchPage: pages([post(2), post(1, start - 1)]),
    };
    const history = new DateHistorySession(options);
    options.dateFrom = '2027-01-01';
    options.dateTo = '2027-01-01';
    options.fetchPage = pages([]);
    options.requestDelayMs = 500_000;
    expect((await history.loadMore(signal())).posts).toEqual([post(2)]);
    expect(options.fetchPage).not.toHaveBeenCalled();
  });

  it.each(['2024-02-29', '2000-02-29', '0001-01-01', '0099-12-31', '2026-12-11T23:59'])(
    'accepts real calendar date %s',
    (date) => {
      expect(() => session(pages([]), { dateFrom: date, dateTo: date })).not.toThrow();
    },
  );

  it.each([
    '2023-02-29',
    '1900-02-29',
    '2026-04-31',
    '2026-13-01',
    '2026-00-01',
    '2026-01-00',
    '2026-1-01',
    '0000-01-01',
    'not-a-date',
    '2026-12-11T24:00',
    '2026-12-11T12:60',
    '2026-12-11T00:00:00',
  ])('rejects invalid calendar date %s at either bound', (date) => {
    expect(() => session(pages([]), { dateFrom: date })).toThrow('无效日期');
    expect(() => session(pages([]), { dateTo: date })).toThrow('无效日期');
  });

  it('rejects reversed intervals', () => {
    expect(() => session(pages([]), { dateFrom: '2026-12-12' })).toThrow(
      '开始日期不能晚于结束日期',
    );
    expect(() =>
      session(pages([]), {
        dateFrom: '2026-12-11T12:01',
        dateTo: '2026-12-11T12:00',
      }),
    ).toThrow('开始日期不能晚于结束日期');
  });

  it.each([
    { requestDelayMs: -1 },
    { requestDelayMs: NaN },
    { requestDelayMs: Infinity },
    { requestTimeoutMs: 0 },
    { requestTimeoutMs: 1.5 },
    { requestTimeoutMs: 2 ** 31 },
    { maxLocateRequests: 0 },
    { maxLocateRequests: Infinity },
    { maxLocateRequests: 1.1 },
  ])('rejects invalid numeric options %j', (options) => {
    expect(() => session(pages([]), options)).toThrow(RangeError);
  });

  it.each([0, -1, 1.5, NaN, Infinity])(
    'rejects invalid maxPages %s',
    async (maxPages) => {
      const fetchPage = pages([]);
      await expect(session(fetchPage).loadMore(signal(), maxPages)).rejects.toThrow(
        'maxPages',
      );
      expect(fetchPage).not.toHaveBeenCalled();
    },
  );
});
