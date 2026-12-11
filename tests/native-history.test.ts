import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  installNativeHistoryBridge,
  nativeHistoryRequest,
} from '../src/adapter/native-history-main';
import {
  HISTORY_CHANNEL,
  HISTORY_ORIGIN,
  NativeHistoryFeed,
} from '../src/adapter/native-history';

let dispose: (() => void) | undefined;
const refresh = vi.fn();
function message(type: string, payload = {}, session = 'test-session') {
  window.dispatchEvent(
    new MessageEvent('message', {
      origin: HISTORY_ORIGIN,
      source: window,
      data: { channel: HISTORY_CHANNEL, session, type, ...payload },
    }),
  );
}
function start() {
  message('start');
}
function xhr(page = 1, limit = 10, legacy = false) {
  const request = new XMLHttpRequest();
  request.open(
    'GET',
    `${HISTORY_ORIGIN}${legacy ? '/api/pku_hole' : '/chapi/api/v3/hole/list_comments'}?page=${page}&limit=${limit}`,
  );
  request.send();
  return request;
}
const records = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    pid: 100 - i,
    timestamp: 1796083200,
    text: `Post ${i}`,
    media_ids: '12',
    attention_info: { bookmark_id: 1 },
    comment_list: [
      { cid: i, text: 'Reply', name_tag: 'Alice', quote: { text: 'quote' } },
    ],
  }));

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockReset();
  document.body.innerHTML = '<div id="app"></div>';
  Object.assign(document.getElementById('app')!, {
    __vue_app__: {
      config: {
        globalProperties: {
          $route: { path: '/pc/index' },
          $pinia: { _s: new Map([['pc', { changeSubmit: refresh }]]) },
        },
      },
    },
  });
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('native homepage response bridge', () => {
  it('only intercepts read-only homepage pagination, not detail, PID, mutation or foreign requests', () => {
    expect(
      nativeHistoryRequest(
        'GET',
        '/chapi/api/v3/hole/list_comments?page=2&limit=10',
        HISTORY_ORIGIN,
      ),
    ).toEqual({ page: 2, limit: 10, legacy: false });
    for (const [method, path] of [
      ['POST', '/chapi/api/v3/hole/list_comments?page=1&limit=10'],
      ['GET', '/chapi/api/v3/hole/list_comments?page=1&limit=10&pid=123'],
      ['GET', '/chapi/api/v3/hole/one?pid=123'],
      ['GET', 'https://example.org/chapi/api/v3/hole/list_comments?page=1&limit=10'],
      ['GET', '/api/pku_hole?page=-1&limit=25'],
    ])
      expect(nativeHistoryRequest(method!, path!, HISTORY_ORIGIN)).toBeNull();
  });
  it('passes through normal traffic and restores the original transport on teardown', () => {
    const send = vi
      .spyOn(XMLHttpRequest.prototype, 'send')
      .mockImplementation(() => {});
    dispose = installNativeHistoryBridge();
    xhr();
    expect(send).toHaveBeenCalledTimes(1);
    dispose();
    dispose = undefined;
    expect(XMLHttpRequest.prototype.send).toBe(send);
  });
  it('keeps incomplete pages pending and returns complete original records to the native consumer', async () => {
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    dispose = installNativeHistoryBridge();
    start();
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledWith(true);
    const request = xhr();
    const done = vi.fn();
    request.onloadend = done;
    message('publish', { posts: records(4), complete: false });
    expect(done).not.toHaveBeenCalled();
    expect(post.mock.calls.some(([value]) => value.type === 'more')).toBe(true);
    message('publish', { posts: records(12), complete: false });
    expect(done).toHaveBeenCalledTimes(1);
    expect(JSON.parse(request.responseText).data.list).toEqual(
      records(12).slice(0, 10),
    );
    const last = xhr(2);
    message('publish', { posts: records(12), complete: true });
    expect(JSON.parse(last.responseText).data.list).toHaveLength(2);
    expect(document.querySelector('.flow-item-row')).toBeNull();
  });
  it('restores XHR properties when the site reuses a completed request', () => {
    const send = vi
      .spyOn(XMLHttpRequest.prototype, 'send')
      .mockImplementation(() => {});
    dispose = installNativeHistoryBridge();
    start();
    const request = xhr();
    message('publish', { posts: records(1), complete: true });
    expect(request.status).toBe(200);
    request.open('GET', '/unrelated');
    request.send();
    expect(request.readyState).toBe(1);
    expect(request.status).toBe(0);
    expect(Object.hasOwn(request, 'getAllResponseHeaders')).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('uses the legacy response envelope and native refresh action on /web/', async () => {
    delete (document.getElementById('app') as HTMLElement & { __vue_app__?: unknown })
      .__vue_app__;
    Object.assign(document.getElementById('app')!, {
      __vue__: { $route: { path: '/' }, $store: { commit: refresh } },
    });
    dispose = installNativeHistoryBridge();
    start();
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledWith('CHANGE_SUBMIT', true);
    const request = xhr(1, 25, true);
    message('publish', { posts: records(3), complete: true });
    expect(JSON.parse(request.responseText)).toMatchObject({
      success: true,
      data: { data: records(3), total: 3, last_page: 1 },
    });
  });
  it('cancels previous pages, ignores stale publications and restores the current homepage on exit', async () => {
    dispose = installNativeHistoryBridge();
    start();
    await vi.advanceTimersByTimeAsync(0);
    const old = xhr();
    const abort = vi.fn();
    old.onabort = abort;
    message('start', {}, 'second');
    expect(abort).toHaveBeenCalledTimes(1);
    const current = xhr();
    message('publish', { posts: records(1), complete: true });
    expect(current.readyState).toBe(1);
    message('publish', { posts: records(2), complete: true }, 'second');
    expect(JSON.parse(current.responseText).data.list).toHaveLength(2);
    message('stop', {}, 'second');
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(2);
  });
  it('ignores cross-origin messages and reports unsupported native pages', () => {
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    document.body.replaceChildren();
    dispose = installNativeHistoryBridge();
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://example.org',
        source: window,
        data: { channel: HISTORY_CHANNEL, session: 'a', type: 'start' },
      }),
    );
    expect(post).not.toHaveBeenCalled();
    start();
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'ready', ok: false }),
      HISTORY_ORIGIN,
    );
  });
});

describe('isolated date data publisher', () => {
  it('restarts a completed empty list when relaxing a filter reveals posts', async () => {
    const sent = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    const feed = new NativeHistoryFeed(vi.fn());
    const ready = feed.start();
    const session = sent.mock.calls[0]![0].session;
    message('ready', { ok: true }, session);
    await ready;
    feed.publish([], true);
    const native = records(1)[0]!;
    feed.publish(
      [
        {
          native,
          pid: native.pid,
          timestamp: native.timestamp,
          content: native.text,
          replies: [],
          replyCount: 0,
        },
      ],
      true,
    );
    expect(sent.mock.lastCall![0]).toMatchObject({ type: 'publish', reset: true });
    feed.destroy();
  });

  it('defers native pagination demand while a detail drawer is open', async () => {
    const sent = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    const more = vi.fn();
    const feed = new NativeHistoryFeed(more);
    const ready = feed.start();
    const session = sent.mock.calls[0]![0].session;
    message('ready', { ok: true }, session);
    await ready;
    const drawer = document.createElement('div');
    drawer.className = 'sidebar-container sidebar-on';
    document.body.append(drawer);
    message('more', {}, session);
    await vi.advanceTimersByTimeAsync(200);
    expect(more).not.toHaveBeenCalled();
    drawer.remove();
    document.dispatchEvent(new Event('click'));
    await vi.advanceTimersByTimeAsync(200);
    expect(more).toHaveBeenCalledTimes(1);
    feed.destroy();
  });

  it('restarts native pagination when filtering removes or reorders already published records', async () => {
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    const feed = new NativeHistoryFeed(vi.fn());
    const ready = feed.start();
    const session = post.mock.calls[0]![0].session;
    message('ready', { ok: true }, session);
    await ready;
    const posts = records(2).map((native) => ({
      native,
      pid: native.pid,
      timestamp: native.timestamp,
      content: native.text,
      replies: [],
      replyCount: 0,
    }));
    feed.publish(posts, false);
    feed.publish(posts.slice(1), true);
    expect(post.mock.lastCall![0]).toMatchObject({
      type: 'publish',
      reset: true,
      posts: [posts[1]!.native],
    });
    feed.destroy();
  });
});
