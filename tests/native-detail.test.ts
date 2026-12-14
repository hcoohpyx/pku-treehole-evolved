// @vitest-environment-options {"url":"https://treehole.pku.edu.cn/ch/web/"}
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { NativeDetailError, openNativeDetail } from '../src/adapter/native-detail';
import {
  NATIVE_DETAIL_CHANNEL,
  NATIVE_DETAIL_ORIGIN,
  NATIVE_DETAIL_TIMEOUT,
  type NativeDetailRequest,
} from '../src/adapter/native-detail-protocol';

let post: MockInstance<typeof window.postMessage>;

function lastRequest(): NativeDetailRequest {
  return post.mock.calls.at(-1)![0] as NativeDetailRequest;
}

function respond(
  request: NativeDetailRequest,
  changes: Record<string, unknown> = {},
  init: MessageEventInit = {},
) {
  window.dispatchEvent(
    new MessageEvent('message', {
      source: window,
      origin: NATIVE_DETAIL_ORIGIN,
      data: {
        channel: NATIVE_DETAIL_CHANNEL,
        type: 'result',
        requestId: request.requestId,
        pid: request.pid,
        ok: true,
        ...changes,
      },
      ...init,
    }),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('isolated-world openNativeDetail', () => {
  it('posts a canonical numeric PID with a bounded deadline and awaits acknowledgement', async () => {
    const task = openNativeDetail(123);
    const request = lastRequest();
    expect(request).toEqual({
      channel: NATIVE_DETAIL_CHANNEL,
      type: 'open',
      pid: '123',
      requestId: expect.stringMatching(/^[a-f0-9]{32}$/),
      expiresAt: Date.now() + NATIVE_DETAIL_TIMEOUT,
    });
    expect(post).toHaveBeenCalledExactlyOnceWith(request, NATIVE_DETAIL_ORIGIN);
    respond(request);
    await expect(task).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('coalesces repeated clicks on one PID and permits a new call after completion', async () => {
    const first = openNativeDetail(123);
    const second = openNativeDetail('123');
    expect(post).toHaveBeenCalledOnce();
    const request = lastRequest();
    respond(request);
    await Promise.all([first, second]);
    const third = openNativeDetail(123);
    expect(post).toHaveBeenCalledTimes(2);
    expect(lastRequest().requestId).not.toBe(request.requestId);
    respond(lastRequest());
    await third;
  });

  it('ignores wrong origins, sources, correlation IDs, PIDs, and unrecognized fields', async () => {
    const task = openNativeDetail(123);
    let settled = false;
    void task.then(() => {
      settled = true;
    });
    const request = lastRequest();
    respond(request, {}, { origin: 'https://example.com' });
    respond(request, {}, { source: null });
    respond(request, { requestId: 'b'.repeat(32) });
    respond(request, { pid: '456' });
    respond(request, { code: 'NATIVE_FAILED' });
    respond(request, { ok: false, code: '__proto__' });
    await Promise.resolve();
    expect(settled).toBe(false);
    respond(request);
    await task;
  });

  it('correlates simultaneous different PIDs independently', async () => {
    const first = openNativeDetail(123);
    const a = lastRequest();
    const second = openNativeDetail(456);
    const b = lastRequest();
    respond(b, { ok: false, code: 'BUSY' });
    await expect(second).rejects.toMatchObject({ code: 'BUSY' });
    respond(a);
    await expect(first).resolves.toBeUndefined();
  });

  it('turns fixed main-world failures into typed, user-readable errors', async () => {
    const task = openNativeDetail(123);
    respond(lastRequest(), { ok: false, code: 'NATIVE_UNAVAILABLE' });
    await expect(task).rejects.toBeInstanceOf(NativeDetailError);
    await expect(task).rejects.toMatchObject({
      code: 'NATIVE_UNAVAILABLE',
      message: expect.stringContaining('刷新'),
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects a missing bridge at the deadline and removes event listeners', async () => {
    const remove = vi.spyOn(window, 'removeEventListener');
    const task = openNativeDetail(123);
    const assertion = expect(task).rejects.toMatchObject({ code: 'BRIDGE_TIMEOUT' });
    vi.advanceTimersByTime(NATIVE_DETAIL_TIMEOUT);
    await assertion;
    expect(remove).toHaveBeenCalledWith('message', expect.any(Function));
    expect(remove).toHaveBeenCalledWith('pagehide', expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
    const retry = openNativeDetail(123);
    respond(lastRequest());
    await retry;
  });

  it('cancels on pagehide instead of waiting on a detached page', async () => {
    const task = openNativeDetail(123);
    window.dispatchEvent(new Event('pagehide'));
    await expect(task).rejects.toMatchObject({ code: 'DISPOSED' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cleans up if postMessage throws', async () => {
    post.mockImplementation(() => {
      throw new Error('transport unavailable');
    });
    await expect(openNativeDetail(123)).rejects.toMatchObject({
      code: 'NATIVE_FAILED',
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '01', '1e3', '123/path'])(
    'rejects invalid PID %s before messaging',
    async (pid) => {
      await expect(openNativeDetail(pid)).rejects.toMatchObject({
        code: 'INVALID_PID',
      });
      expect(post).not.toHaveBeenCalled();
    },
  );

  it('rejects legacy pages immediately instead of waiting for a missing bridge', async () => {
    window.history.replaceState({}, '', '/web/');
    try {
      await expect(openNativeDetail(123)).rejects.toMatchObject({
        code: 'UNSUPPORTED_PAGE',
      });
      expect(post).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      window.history.replaceState({}, '', '/ch/web/');
    }
  });

  it('rejects a non-site window before messaging', async () => {
    vi.stubGlobal('window', { location: { origin: 'https://example.com' } });
    try {
      await expect(openNativeDetail(123)).rejects.toMatchObject({
        code: 'UNSUPPORTED_PAGE',
      });
      expect(post).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
