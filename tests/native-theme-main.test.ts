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
import { installNativeThemeBridge } from '../src/adapter/native-theme-main';
import {
  NATIVE_THEME_CHANNEL,
  NATIVE_THEME_ORIGIN,
  NATIVE_THEME_TIMEOUT,
  type NativeThemeRequest,
} from '../src/adapter/native-theme-protocol';

function makeStore() {
  return {
    $id: 'pc',
    theme: 'default',
    themeType: 'dark',
    themeBgcColor: 'rgba(31,31,31,.8)',
    themeFontColor: '#ededed',
    changeTheme: vi.fn(function (this: Store, mode: 'light' | 'dark' | 'default') {
      this.theme = mode;
      this.themeType = mode === 'light' ? 'light' : 'dark';
      this.themeBgcColor = mode === 'light' ? 'white' : 'rgba(31,31,31,.8)';
      this.themeFontColor = mode === 'light' ? '#000' : '#ededed';
    }),
    $subscribe: vi.fn((callback: () => void) => {
      subscriber = callback;
      return unsubscribe;
    }),
  };
}
type Store = ReturnType<typeof makeStore>;
let store: Store;
let subscriber: (() => void) | undefined;
let dispose: () => void;
let post: MockInstance<typeof window.postMessage>;
const unsubscribe = vi.fn();

function mountContext() {
  document.body.innerHTML = '<div id="app"></div>';
  Object.assign(document.getElementById('app')!, {
    __vue_app__: {
      config: { globalProperties: { $pinia: { _s: new Map([['pc', store]]) } } },
    },
  });
}

function request(type: 'get' | 'set' = 'get', mode?: 'light' | 'dark' | 'system') {
  return {
    channel: NATIVE_THEME_CHANNEL,
    type,
    requestId: 'b'.repeat(32),
    expiresAt: Date.now() + NATIVE_THEME_TIMEOUT,
    ...(type === 'set' ? { mode } : {}),
  } as NativeThemeRequest;
}

function send(data: unknown, overrides: MessageEventInit = {}) {
  window.dispatchEvent(
    new MessageEvent('message', {
      data,
      origin: NATIVE_THEME_ORIGIN,
      source: window,
      ...overrides,
    }),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  localStorage.setItem('pku-theme', 'default');
  store = makeStore();
  subscriber = undefined;
  unsubscribe.mockClear();
  mountContext();
  post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  dispose = installNativeThemeBridge();
});

afterEach(() => {
  dispose();
  document.body.replaceChildren();
  document.documentElement.className = '';
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('main-world native theme bridge', () => {
  it('maps the native default choice to system and reports the effective theme', () => {
    send(request());
    expect(store.changeTheme).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith(
      {
        channel: NATIVE_THEME_CHANNEL,
        type: 'state',
        requestId: 'b'.repeat(32),
        mode: 'system',
        effectiveMode: 'dark',
      },
      NATIVE_THEME_ORIGIN,
    );
    expect(store.$subscribe).toHaveBeenCalledOnce();
  });

  it.each([
    ['light', 'light', 'light'],
    ['dark', 'dark', 'dark'],
    ['system', 'default', 'dark'],
  ] as const)('applies %s through the native action', (mode, native, effective) => {
    send(request('set', mode));
    expect(localStorage.getItem('pku-theme')).toBe(native);
    expect(store.changeTheme).toHaveBeenCalledExactlyOnceWith(native);
    expect(document.body.style.getPropertyValue('--theme_bgc_color')).toBe(
      store.themeBgcColor,
    );
    expect(document.body.style.getPropertyValue('--theme_font_color')).toBe(
      store.themeFontColor,
    );
    expect(post).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode, effectiveMode: effective }),
      NATIVE_THEME_ORIGIN,
    );
  });

  it('publishes native setting changes and deduplicates unrelated store mutations', () => {
    send(request());
    post.mockClear();
    subscriber?.();
    expect(post).not.toHaveBeenCalled();
    store.theme = 'light';
    store.themeType = 'light';
    localStorage.setItem('pku-theme', 'light');
    subscriber?.();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: null,
        mode: 'light',
        effectiveMode: 'light',
      }),
      NATIVE_THEME_ORIGIN,
    );
    subscriber?.();
    expect(post).toHaveBeenCalledOnce();
  });

  it('waits for late Vue mounting and reports expiry without page actions', () => {
    document.body.replaceChildren();
    send(request());
    vi.advanceTimersByTime(200);
    expect(post).not.toHaveBeenCalled();
    mountContext();
    vi.advanceTimersByTime(50);
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'state', mode: 'system' }),
      NATIVE_THEME_ORIGIN,
    );

    document.body.replaceChildren();
    post.mockClear();
    send({ ...request(), requestId: 'c'.repeat(32) });
    vi.advanceTimersByTime(NATIVE_THEME_TIMEOUT);
    expect(post).toHaveBeenCalledWith(
      {
        channel: NATIVE_THEME_CHANNEL,
        type: 'error',
        requestId: 'c'.repeat(32),
        code: 'unavailable',
      },
      NATIVE_THEME_ORIGIN,
    );
  });

  it('rejects foreign, malformed and duplicate requests', () => {
    send(request(), { origin: 'https://example.com' });
    send(request(), { source: null });
    send({ ...request(), extra: true });
    send({ ...request(), mode: 'dark' });
    expect(store.changeTheme).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();

    document.body.replaceChildren();
    send(request());
    send(request());
    vi.advanceTimersByTime(NATIVE_THEME_TIMEOUT);
    expect(post).toHaveBeenCalledOnce();
  });

  it('unsubscribes and ignores requests after disposal', () => {
    send(request());
    dispose();
    expect(unsubscribe).toHaveBeenCalledOnce();
    post.mockClear();
    send(request('set', 'dark'));
    expect(store.changeTheme).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
});
