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
import { createApp, h, nextTick, reactive } from 'vue';
import { installNativeDetailBridge } from '../src/adapter/native-detail-main';
import {
  NATIVE_DETAIL_CHANNEL,
  NATIVE_DETAIL_OPEN_TIMEOUT,
  NATIVE_DETAIL_ORIGIN,
  NATIVE_DETAIL_READY_TIMEOUT,
  NATIVE_DETAIL_TIMEOUT,
  type NativeDetailRequest,
} from '../src/adapter/native-detail-protocol';

function makeStore() {
  return {
    $id: 'pc',
    alert: false,
    alertType: 'write',
    holeData: undefined as { pid: number } | undefined,
    changeHoleData: vi.fn(function (this: Store, data: { pid: number }) {
      this.holeData = data;
    }),
    changeAlertType: vi.fn(function (this: Store, type: string) {
      this.alertType = type;
    }),
    changeAlert: vi.fn(function (this: Store, open: boolean) {
      this.alert = open;
    }),
  };
}
type Store = ReturnType<typeof makeStore>;

let store: Store;
let route: { path: string };
let dispose: () => void;
let post: MockInstance<typeof window.postMessage>;

function mountContext() {
  document.body.innerHTML = '<div id="app"><div class="pc_index"></div></div>';
  Object.assign(document.getElementById('app')!, {
    __vue_app__: {
      config: {
        globalProperties: {
          $route: route,
          $pinia: { _s: new Map([['pc', store]]) },
        },
      },
    },
  });
}

function request(pid = '123', requestId = 'a'.repeat(32)): NativeDetailRequest {
  return {
    channel: NATIVE_DETAIL_CHANNEL,
    type: 'open',
    pid,
    requestId,
    expiresAt: Date.now() + NATIVE_DETAIL_TIMEOUT,
  };
}

function send(data: unknown, overrides: MessageEventInit = {}) {
  window.dispatchEvent(
    new MessageEvent('message', {
      data,
      origin: NATIVE_DETAIL_ORIGIN,
      source: window,
      ...overrides,
    }),
  );
}

function showDetail(pid: string) {
  const sidebar = document.createElement('div');
  sidebar.className = 'sidebar-container sidebar-on';
  sidebar.innerHTML = `<div class="sidebar sidebar2"><div class="flow-item-row sidebar-flow-item"><div class="box-top"><div class="box box-post"><span class="box-id"></span></div></div></div></div>`;
  sidebar.querySelector('.box-id')!.textContent = `#${pid}`;
  document.getElementById('app')!.append(sidebar);
  return sidebar;
}

function expectReply(code?: string, pid = '123') {
  expect(post).toHaveBeenLastCalledWith(
    expect.objectContaining(
      code
        ? { type: 'result', ok: false, code, pid }
        : { type: 'result', ok: true, pid },
    ),
    NATIVE_DETAIL_ORIGIN,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  route = { path: '/pc/index' };
  store = makeStore();
  document.documentElement.className = 'pc';
  mountContext();
  post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  dispose = installNativeDetailBridge();
});

afterEach(() => {
  dispose();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('main-world native detail bridge', () => {
  it('uses bound native actions in order, acknowledging actual detail DOM only', () => {
    const url = location.href;
    const open = vi.spyOn(window, 'open');
    const push = vi.spyOn(history, 'pushState');
    const replace = vi.spyOn(history, 'replaceState');
    send(request());
    expect(store.changeHoleData).toHaveBeenCalledExactlyOnceWith({ pid: 123 });
    expect(store.changeAlertType).toHaveBeenCalledExactlyOnceWith('content');
    expect(store.changeAlert).toHaveBeenCalledExactlyOnceWith(true);
    expect(store.changeHoleData.mock.invocationCallOrder[0]).toBeLessThan(
      store.changeAlertType.mock.invocationCallOrder[0]!,
    );
    expect(store.changeAlertType.mock.invocationCallOrder[0]).toBeLessThan(
      store.changeAlert.mock.invocationCallOrder[0]!,
    );
    expect(post).not.toHaveBeenCalled();
    showDetail('123');
    vi.advanceTimersByTime(100);
    expectReply();
    expect(vi.getTimerCount()).toBe(0);
    expect(location.href).toBe(url);
    expect(open).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it('does not reinvoke actions when the requested detail is already open', () => {
    Object.assign(store, { alert: true, alertType: 'content', holeData: { pid: 123 } });
    showDetail('123');
    send(request());
    expectReply();
    expect(store.changeHoleData).not.toHaveBeenCalled();
  });

  it.each(['wrong-pid', 'extension', 'hidden', 'inactive', 'wrong-store-pid'])(
    'does not acknowledge %s detail',
    (kind) => {
      send(request());
      const sidebar = showDetail(kind === 'wrong-pid' ? '124' : '123');
      if (kind === 'extension') sidebar.dataset.pteUi = 'history';
      if (kind === 'hidden') sidebar.style.display = 'none';
      if (kind === 'inactive') sidebar.classList.remove('sidebar-on');
      if (kind === 'wrong-store-pid') store.holeData = { pid: 124 };
      vi.advanceTimersByTime(NATIVE_DETAIL_OPEN_TIMEOUT);
      expectReply('OPEN_TIMEOUT');
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('waits for late Vue/Pinia mounting before calling actions', () => {
    document.body.replaceChildren();
    send(request());
    vi.advanceTimersByTime(500);
    expect(post).not.toHaveBeenCalled();
    mountContext();
    vi.advanceTimersByTime(100);
    expect(store.changeHoleData).toHaveBeenCalledOnce();
    showDetail('123');
    vi.advanceTimersByTime(100);
    expectReply();
  });

  it('fails closed if the supported store shape is unavailable', () => {
    Object.assign(store, { changeAlertType: undefined });
    send(request());
    vi.advanceTimersByTime(NATIVE_DETAIL_READY_TIMEOUT);
    expectReply('NATIVE_UNAVAILABLE');
    expect(store.changeHoleData).not.toHaveBeenCalled();
  });

  it.each(['mobile-route', 'mobile-dom'])(
    'rejects %s without invoking native actions',
    (kind) => {
      if (kind === 'mobile-route') route.path = '/home';
      else document.documentElement.className = 'h5';
      send(request());
      expectReply('UNSUPPORTED_PAGE');
      expect(store.changeHoleData).not.toHaveBeenCalled();
    },
  );

  it('fails if the user leaves desktop while waiting for detail', () => {
    send(request());
    route.path = '/login';
    vi.advanceTimersByTime(100);
    expectReply('UNSUPPORTED_PAGE');
  });

  it('fails if the app/store is replaced while waiting', () => {
    send(request());
    store = makeStore();
    mountContext();
    vi.advanceTimersByTime(100);
    expectReply('NATIVE_UNAVAILABLE');
    expect(store.changeHoleData).not.toHaveBeenCalled();
  });

  it('reports a native action exception using a fixed error, without leaking text', () => {
    store.changeHoleData.mockImplementation(() => {
      throw new Error('private site data');
    });
    send(request());
    expectReply('NATIVE_FAILED');
    expect(JSON.stringify(post.mock.calls)).not.toContain('private site data');
    expect(store.changeAlert).not.toHaveBeenCalled();
  });

  it('deduplicates requests in flight and replays completed acknowledgements', () => {
    const value = request();
    send(value);
    send(value);
    expect(store.changeHoleData).toHaveBeenCalledOnce();
    showDetail('123');
    vi.advanceTimersByTime(100);
    send(value);
    expect(post).toHaveBeenCalledTimes(2);
    expectReply();
    send({ ...value, pid: '999' });
    expect(post).toHaveBeenCalledTimes(2);
    expect(store.changeHoleData).toHaveBeenCalledOnce();
  });

  it('rejects a competing PID without overlapping the native requests', () => {
    send(request());
    send(request('456', 'b'.repeat(32)));
    expectReply('BUSY', '456');
    expect(store.changeHoleData).toHaveBeenCalledOnce();
    showDetail('123');
    vi.advanceTimersByTime(100);
    expectReply();
    send(request('456', 'c'.repeat(32)));
    expect(store.changeHoleData).toHaveBeenCalledTimes(2);
  });

  it('ignores wrong origins, frames, malformed messages, and expired/future requests', () => {
    const value = request();
    send(value, { origin: 'https://example.com' });
    send(value, { source: null });
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    send(value, { source: iframe.contentWindow });
    send({ ...value, method: 'changeTheme' });
    send({ ...value, pid: '1e2' });
    send({ ...value, type: 'eval' });
    send({ ...value, expiresAt: Date.now() });
    send({ ...value, expiresAt: Date.now() + NATIVE_DETAIL_TIMEOUT + 1 });
    expect(store.changeHoleData).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it('installs once and disposes pending timers/listeners idempotently', () => {
    expect(installNativeDetailBridge()).toBe(dispose);
    send(request());
    dispose();
    expectReply('DISPOSED');
    const count = post.mock.calls.length;
    dispose();
    send(request('456', 'b'.repeat(32)));
    vi.advanceTimersByTime(NATIVE_DETAIL_TIMEOUT);
    expect(post).toHaveBeenCalledTimes(count);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels pending work on pagehide and remains usable after bfcache restoration', () => {
    send(request());
    window.dispatchEvent(new Event('pagehide'));
    expectReply('DISPOSED');
    showDetail('123');
    send(request('123', 'b'.repeat(32)));
    expectReply();
  });

  it('works with a real mounted production-style Vue app without component expandos', async () => {
    dispose();
    document.body.innerHTML = '<div id="app"></div>';
    const native = reactive(makeStore());
    const app = createApp({
      render: () =>
        native.alert && native.alertType === 'content'
          ? h('div', { class: 'sidebar-container sidebar-on' }, [
              h('div', { class: 'sidebar sidebar2' }, [
                h('div', { class: 'sidebar-flow-item' }, [
                  h('div', { class: 'box-top' }, [
                    h('div', { class: 'box-post' }, [
                      h('code', { class: 'box-id' }, `#${native.holeData?.pid}`),
                    ]),
                  ]),
                ]),
              ]),
            ])
          : h('div', { class: 'pc_index' }),
    });
    app.config.globalProperties.$route = route;
    app.config.globalProperties.$pinia = { _s: new Map([['pc', native]]) };
    app.mount('#app');
    try {
      dispose = installNativeDetailBridge();
      send(request());
      expect(post).not.toHaveBeenCalled();
      await nextTick();
      vi.advanceTimersByTime(100);
      expectReply();
      expect(native.holeData).toEqual({ pid: 123 });
    } finally {
      app.unmount();
    }
  });
});
