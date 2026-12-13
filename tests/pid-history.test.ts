import { describe, expect, it, vi } from 'vitest';
import { PidHistorySession } from '../src/core/pid-history';

const midnight = new Date('2020-01-01T00:00:00').getTime() / 1000;
const signal = () => new AbortController().signal;
const post = (pid: number) => ({
  pid,
  timestamp: midnight + (pid - 100) * 3600,
  full: false,
});
function setup(missing = new Set<number>(), extra = {}) {
  const fetchByPid = vi.fn(async (pid: number, _signal: AbortSignal, probe: boolean) =>
    missing.has(pid) ? null : { ...post(pid), full: !probe },
  );
  const onPosts = vi.fn();
  const session = new PidHistorySession({
    dateFrom: '2020-01-01',
    dateTo: '2020-01-01',
    fetchLatest: async () => [post(1000)],
    fetchByPid,
    onPosts,
    requestDelayMs: 0,
    ...extra,
  });
  return { session, fetchByPid, onPosts };
}
describe('indexed PID history', () => {
  it('locates a multi-million-ID timeline without any deep-page fetch', async () => {
    const { session, fetchByPid, onPosts } = setup(new Set(), {
      fetchLatest: async () => [post(8800000)],
    });
    const result = await session.loadMore(signal());
    expect(result.posts.map((p) => p.pid)).toEqual(
      Array.from({ length: 10 }, (_, i) => 123 - i),
    );
    expect(fetchByPid.mock.calls.filter((c) => c[2]).length).toBeLessThan(30);
    expect(onPosts.mock.calls.flatMap((c) => c[0]).every((p) => p.full)).toBe(true);
  });
  it('includes both date boundaries and continues across missing IDs', async () => {
    const missing = new Set([124, 123, 122, 121, 116, 115, 107]);
    const { session } = setup(missing);
    const results = [];
    let complete = false;
    for (let i = 0; i < 10 && !complete; i++) {
      const result = await session.loadMore(signal());
      results.push(...result.posts);
      complete = result.complete;
    }
    expect(complete).toBe(true);
    expect(results.map((p) => p.pid)).toEqual(
      Array.from({ length: 24 }, (_, i) => 123 - i).filter((id) => !missing.has(id)),
    );
  });
  it('applies minute-precise bounds to indexed PID history', async () => {
    const { session } = setup(new Set(), {
      dateFrom: '2020-01-01T02:00',
      dateTo: '2020-01-01T03:59',
    });
    const result = await session.loadMore(signal());
    expect(result.posts.map((p) => p.pid)).toEqual([103, 102]);
  });
  it('resumes bounded location without treating empty probes as history end', async () => {
    const { session } = setup(new Set(Array.from({ length: 30 }, (_, i) => 110 + i)), {
      maxLocateRequests: 3,
    });
    let result;
    for (let i = 0; i < 50; i++) {
      try {
        result = await session.loadMore(signal());
        break;
      } catch (error) {
        expect(String(error)).toContain('本批上限');
      }
    }
    expect(result?.posts[0]?.pid).toBe(109);
  });
  it('retains delivered posts and retries the failed cursor', async () => {
    const { session, fetchByPid } = setup();
    const impl = fetchByPid.getMockImplementation()!;
    let fail = true;
    fetchByPid.mockImplementation(async (...args) => {
      if (!args[2] && args[0] === 120 && fail) {
        fail = false;
        throw new Error('network');
      }
      return impl(...args);
    });
    await expect(session.loadMore(signal())).rejects.toThrow('network');
    const result = await session.loadMore(signal());
    expect(result.posts.map((p) => p.pid)).toEqual(
      Array.from({ length: 13 }, (_, i) => 123 - i),
    );
  });
  it('allows cancellation and resumption before any request', async () => {
    const { session, fetchByPid } = setup();
    const abort = new AbortController();
    abort.abort();
    await expect(session.loadMore(abort.signal)).rejects.toThrow();
    expect(fetchByPid).not.toHaveBeenCalled();
    expect((await session.loadMore(signal())).posts[0]?.pid).toBe(123);
  });
  it('times out even when transport ignores abort, then allows retry', async () => {
    const { session, fetchByPid } = setup(new Set(), { requestTimeoutMs: 5 });
    fetchByPid.mockImplementationOnce(() => new Promise(() => {}));
    await expect(session.loadMore(signal())).rejects.toThrow('超时');
    expect((await session.loadMore(signal())).posts[0]?.pid).toBe(123);
  });
  it('returns empty complete for dates older than accessible history', async () => {
    const { session } = setup(new Set(), {
      dateFrom: '2010-01-01',
      dateTo: '2010-01-01',
    });
    expect(await session.loadMore(signal())).toMatchObject({
      posts: [],
      complete: true,
    });
  });
  it('starts at latest when the upper date is absent', async () => {
    const { session } = setup(new Set(), { dateTo: '' });
    expect((await session.loadMore(signal())).posts[0]?.pid).toBe(1000);
  });
  it('rejects a response for a different PID', async () => {
    const { session } = setup(new Set(), { fetchByPid: async () => post(99) });
    await expect(session.loadMore(signal())).rejects.toThrow('数据异常');
  });
  it('rejects inverted timestamps rather than silently skipping posts', async () => {
    const { session } = setup(new Set(), {
      fetchByPid: async (pid: number) => ({
        ...post(pid),
        timestamp: post(2000).timestamp,
      }),
    });
    await expect(session.loadMore(signal())).rejects.toThrow('顺序不一致');
  });
  it.each([
    { dateTo: '2020-02-30' },
    { dateFrom: '2020-01-01T12:01', dateTo: '2020-01-01T12:00' },
    { dateTo: '2020-01-01T24:00' },
    { dateFrom: '2020-02-01' },
    { maxLocateRequests: 0 },
    { requestDelayMs: -1 },
  ])('validates options %j', (extra) => {
    expect(() => setup(new Set(), extra)).toThrow();
  });
});

it('matches exhaustive results for uneven timelines, time plateaus and deleted gaps', async () => {
  for (let seed = 1; seed <= 8; seed++) {
    let random = seed;
    const next = () => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return random;
    };
    let timestamp = midnight - 86400 * 2;
    const timeline = new Map<number, { pid: number; timestamp: number }>();
    for (let pid = 1; pid <= 1000; pid++) {
      timestamp += next() % 5 === 0 ? 0 : 60 + (next() % 2400);
      if (next() % 5 !== 0) timeline.set(pid, { pid, timestamp });
    }
    const expected = [...timeline.values()]
      .filter((p) => p.timestamp >= midnight && p.timestamp < midnight + 86400)
      .reverse();
    const session = new PidHistorySession({
      dateFrom: '2020-01-01',
      dateTo: '2020-01-01',
      requestDelayMs: 0,
      fetchLatest: async () => [[...timeline.values()].at(-1)!],
      fetchByPid: async (pid) => timeline.get(pid) ?? null,
    });
    const actual = [];
    let done = false;
    for (let i = 0; i < 30 && !done; i++) {
      const result = await session.loadMore(signal());
      actual.push(...result.posts);
      done = result.complete;
    }
    expect(done).toBe(true);
    expect(actual).toEqual(expected);
  }
});
