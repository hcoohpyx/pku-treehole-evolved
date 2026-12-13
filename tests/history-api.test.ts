import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchDailyHotPosts,
  fetchHistoryPage,
  fetchHistoryByPid,
  parseHistoryResponse,
  type HistoryPost,
} from '../src/adapter/treehole-api';

const sample = {
  pid: '123',
  timestamp: '1700000000',
  text: '正文',
  is_top: '0',
  reply: 2,
  comment_list: [{ text: '回复', cid: '999' }],
};
const wrap = (list: unknown[]) => ({ code: 20000, data: { list } });

beforeEach(() => {
  vi.stubGlobal('location', new URL('https://treehole.pku.edu.cn/ch/web/'));
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('history API', () => {
  it('normalizes real list fields without mixing reply IDs into content', () => {
    expect(parseHistoryResponse(wrap([sample]))).toEqual([
      {
        native: sample,
        pid: 123,
        timestamp: 1700000000,
        content: '正文',
        isTop: false,
        replies: ['回复'],
        replyCount: 2,
      },
    ]);
    expect(parseHistoryResponse(wrap([]))).toEqual([]);
  });
  it.each([
    { code: 42901, message: 'rate limited' },
    { code: 40002, message: '请完成验证' },
    { code: 20000, data: {} },
    wrap([{ ...sample, timestamp: 'invalid' }]),
    wrap([{ ...sample, text: null }]),
    wrap([{ ...sample, comment_list: [{ cid: 1 }] }]),
  ])('does not turn errors or malformed pages into empty results: %j', (response) => {
    expect(() => parseHistoryResponse(response)).toThrow();
  });
  it('requests the native list with the current login and fixed page size', async () => {
    localStorage.setItem('token', 'test-only-token');
    localStorage.setItem('pku-uuid', 'test-only-uuid');
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => wrap([sample]) });
    vi.stubGlobal('fetch', fetchMock);
    const abort = new AbortController();
    await fetchHistoryPage(65536, abort.signal);
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(
      'https://treehole.pku.edu.cn/chapi/api/v3/hole/list_comments?page=65536&limit=10&comment_limit=10&comment_stream=1',
    );
    expect(options).toMatchObject({
      signal: abort.signal,
      credentials: 'include',
      redirect: 'error',
      headers: { Authorization: 'Bearer test-only-token', uuid: 'test-only-uuid' },
    });
  });
  it('does not issue requests without login or outside the original site', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchHistoryPage(1, new AbortController().signal)).rejects.toThrow(
      '登录',
    );
    localStorage.setItem('token', 'test-only-token');
    vi.stubGlobal('location', new URL('https://example.org'));
    await expect(fetchHistoryPage(1, new AbortController().signal)).rejects.toThrow(
      '原站',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([401, 403, 429, 500])('stops on HTTP %s without retries', async (status) => {
    localStorage.setItem('token', 'test-only-token');
    const fetchMock = vi.fn().mockResolvedValue({ status, ok: false });
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchHistoryPage(1, new AbortController().signal)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('PID history endpoint', () => {
  it('requests exact IDs on page one, including full reply previews', async () => {
    localStorage.setItem('token', 'test-only-token');
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => wrap([sample]) });
    vi.stubGlobal('fetch', fetchMock);
    expect(
      (await fetchHistoryByPid(123, new AbortController().signal))?.replies,
    ).toEqual(['回复']);
    const url = fetchMock.mock.calls[0]![0] as URL;
    expect(url.pathname).toBe('/chapi/api/v3/hole/list_comments');
    expect(url.searchParams.get('pid')).toBe('123');
    expect(url.searchParams.get('page')).toBe('1');
    expect(url.searchParams.get('comment_limit')).toBe('10');
    await fetchHistoryByPid(123, new AbortController().signal, true);
    expect((fetchMock.mock.calls[1]![0] as URL).pathname).toBe(
      '/chapi/api/v3/hole/list',
    );
  });
  it('rejects ignored PID filtering instead of using unrelated latest results', async () => {
    localStorage.setItem('token', 'test-only-token');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => wrap([sample]) }),
    );
    await expect(fetchHistoryByPid(456, new AbortController().signal)).rejects.toThrow(
      '洞号定位接口',
    );
  });
  it('treats only a successful empty result as a missing ID', async () => {
    localStorage.setItem('token', 'test-only-token');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => wrap([]) }),
    );
    expect(await fetchHistoryByPid(456, new AbortController().signal)).toBeNull();
  });
});

describe('daily hot posts', () => {
  const now = new Date(2026, 11, 12, 18);
  const time = (day: number, hour: number) =>
    new Date(2026, 11, day, hour).getTime() / 1000;
  const post = (
    pid: number,
    praiseNum: number,
    replyCount: number,
    timestamp: number,
    isTop = false,
    favoriteNum = 0,
    content = `帖子 ${pid} 正文`,
  ): HistoryPost => ({
    pid,
    timestamp,
    isTop,
    content,
    replies: [`评论 ${pid}`],
    replyCount,
    native: { praise_num: praiseNum, likenum: favoriteNum },
  });
  const entry = (pid: number) => ({ pid, content: `帖子 ${pid} 正文` });

  it('loads today across pages and ranks posts by likes, replies, or favorites', async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce([
        post(101, 3, 20, time(12, 10), false, 5),
        post(90, 100, 100, time(11, 23), true),
        post(102, 9, 2, time(12, 11), false, 8),
      ])
      .mockResolvedValueOnce([
        post(103, 9, 5, time(12, 12), false, 6),
        post(91, 50, 50, time(11, 22)),
      ]);

    await expect(
      fetchDailyHotPosts(new AbortController().signal, now, fetchPage),
    ).resolves.toEqual({
      byLikes: [entry(103), entry(102), entry(101)],
      byReplies: [entry(101), entry(103), entry(102)],
      byFavorites: [entry(102), entry(103), entry(101)],
    });
    expect(fetchPage.mock.calls.map((call) => call[0])).toEqual([1, 2]);
  });

  it('deduplicates IDs when timeline drift repeats a post on a later page', async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce([
        post(101, 1, 2, time(12, 10)),
        post(102, 5, 3, time(12, 11)),
      ])
      .mockResolvedValueOnce([
        post(101, 8, 2, time(12, 10)),
        post(91, 50, 50, time(11, 22)),
      ]);

    await expect(
      fetchDailyHotPosts(new AbortController().signal, now, fetchPage),
    ).resolves.toEqual({
      byLikes: [entry(101), entry(102)],
      byReplies: [entry(102), entry(101)],
      byFavorites: [entry(102), entry(101)],
    });
  });

  it('keeps only the top ten posts in each ranking', async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce([
        ...Array.from({ length: 12 }, (_, index) =>
          post(200 + index, index, 12 - index, time(12, 12) - index, false, 12 - index),
        ),
        post(99, 100, 100, time(11, 23)),
      ]);

    const result = await fetchDailyHotPosts(
      new AbortController().signal,
      now,
      fetchPage,
    );
    expect(result.byLikes).toEqual(
      Array.from({ length: 10 }, (_, index) => entry(211 - index)),
    );
    expect(result.byReplies).toEqual(
      Array.from({ length: 10 }, (_, index) => entry(200 + index)),
    );
    expect(result.byFavorites).toEqual(
      Array.from({ length: 10 }, (_, index) => entry(200 + index)),
    );
  });

  it('fails instead of inventing likes when the API schema changes', async () => {
    const item = { ...post(101, 1, 2, time(12, 10)), native: {} };
    await expect(
      fetchDailyHotPosts(new AbortController().signal, now, async () => [item]),
    ).rejects.toThrow('点赞数据格式');
  });

  it('fails instead of inventing favorites when the API schema changes', async () => {
    const item = {
      ...post(101, 1, 2, time(12, 10)),
      native: { praise_num: 1 },
    };
    await expect(
      fetchDailyHotPosts(new AbortController().signal, now, async () => [item]),
    ).rejects.toThrow('收藏数据格式');
  });
});
