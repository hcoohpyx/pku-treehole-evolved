// @vitest-environment-options {"url":"https://treehole.pku.edu.cn/ch/web/"}
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
  type MockInstance,
} from 'vitest';
import { NativeThemeClient } from '../src/adapter/native-theme';
import {
  NATIVE_THEME_CHANNEL,
  NATIVE_THEME_ORIGIN,
  type NativeThemeState,
} from '../src/adapter/native-theme-protocol';

let client: NativeThemeClient;
let post: MockInstance<typeof window.postMessage>;
let listener: Mock<(state: NativeThemeState) => void>;
let requestId: string;

beforeEach(() => {
  vi.useFakeTimers();
  post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  client = new NativeThemeClient();
  listener = vi.fn();
  client.start((state) => listener(state));
  const request = post.mock.calls[0]![0] as Record<string, unknown>;
  requestId = request.requestId as string;
});

afterEach(() => {
  client.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function response(mode: 'light' | 'dark' | 'system', id: string | null = requestId) {
  return {
    channel: NATIVE_THEME_CHANNEL,
    type: 'state',
    requestId: id,
    mode,
    effectiveMode: mode === 'dark' ? 'dark' : 'light',
  } as NativeThemeState;
}

function send(data: unknown, origin = NATIVE_THEME_ORIGIN) {
  window.dispatchEvent(new MessageEvent('message', { data, origin, source: window }));
}

describe('isolated native theme client', () => {
  it('requests the initial state and resolves a native selection', async () => {
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'get', requestId }),
      NATIVE_THEME_ORIGIN,
    );
    send(response('system'));
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ mode: 'system' }));

    const pending = client.setMode('dark');
    const setRequest = post.mock.calls[1]![0] as Record<string, unknown>;
    expect(setRequest).toMatchObject({ type: 'set', mode: 'dark' });
    send(response('dark', setRequest.requestId as string));
    await expect(pending).resolves.toMatchObject({ mode: 'dark' });
  });

  it('accepts unsolicited native changes and rejects foreign messages', async () => {
    send(response('dark'), 'https://example.com');
    send({ ...response('dark'), extra: true });
    expect(listener).not.toHaveBeenCalled();
    send(response('dark', null));
    expect(listener).toHaveBeenCalledOnce();
  });

  it('rejects legacy pages immediately without creating a timeout', async () => {
    window.history.replaceState({}, '', '/web/');
    try {
      const calls = post.mock.calls.length;
      await expect(client.setMode('dark')).rejects.toThrow('旧版页面不支持');
      expect(post).toHaveBeenCalledTimes(calls);
      expect(vi.getTimerCount()).toBe(1);
    } finally {
      window.history.replaceState({}, '', '/ch/web/');
    }
  });

  it('rejects native errors and clears pending timers', async () => {
    const pending = client.setMode('light');
    const setRequest = post.mock.calls[1]![0] as Record<string, unknown>;
    send({
      channel: NATIVE_THEME_CHANNEL,
      type: 'error',
      requestId: setRequest.requestId,
      code: 'unavailable',
    });
    await expect(pending).rejects.toThrow('暂不可用');
    expect(vi.getTimerCount()).toBe(1);
  });
});
