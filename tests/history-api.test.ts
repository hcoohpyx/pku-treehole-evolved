import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchHistoryPage,
  fetchHistoryByPid,
  parseHistoryResponse,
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
