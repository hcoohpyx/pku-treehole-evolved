import type { ThemeMode } from '../core/model';
import {
  NATIVE_THEME_CHANNEL,
  NATIVE_THEME_ORIGIN,
  isNativeThemeMessage,
  isNativeThemeRequest,
  type NativeThemeRequest,
  type NativeThemeState,
} from './native-theme-protocol';

type NativeMode = 'light' | 'dark' | 'default';
interface NativeThemeStore {
  theme?: unknown;
  themeType?: unknown;
  themeBgcColor?: unknown;
  themeFontColor?: unknown;
  changeTheme?: (mode: NativeMode) => unknown;
  $subscribe?: (callback: () => void) => () => void;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : undefined;
}

function nativeStore(win: Window): NativeThemeStore | undefined {
  const root = asRecord(win.document.getElementById('app'));
  const app = asRecord(root?.__vue_app__);
  const globals = asRecord(asRecord(app?.config)?.globalProperties);
  const stores = asRecord(globals?.$pinia)?._s;
  const store = stores instanceof Map ? stores.get('pc') : undefined;
  return asRecord(store) as NativeThemeStore | undefined;
}

function nativeMode(value: unknown): NativeMode {
  return value === 'dark' || value === 'default' ? value : 'light';
}

function state(
  win: Window,
  store: NativeThemeStore,
  requestId: string | null,
): NativeThemeState {
  let saved: string | null = null;
  try {
    saved = win.localStorage.getItem('pku-theme');
  } catch {
    saved = null;
  }
  const selected = nativeMode(saved ?? store.theme);
  const mode: ThemeMode = selected === 'default' ? 'system' : selected;
  return {
    channel: NATIVE_THEME_CHANNEL,
    type: 'state',
    requestId,
    mode,
    effectiveMode: store.themeType === 'dark' ? 'dark' : 'light',
  };
}

/** Mirrors only the site's own theme controls; no page code or credentials are accepted. */
export function installNativeThemeBridge(
  win: Window & typeof globalThis = window,
): () => void {
  const timers = new Map<string, number>();
  let unsubscribe: (() => void) | undefined;
  let subscribedStore: NativeThemeStore | undefined;
  let lastBroadcast = '';
  let disposed = false;

  const send = (message: NativeThemeState | Record<string, unknown>) => {
    if (!disposed) win.postMessage(message, NATIVE_THEME_ORIGIN);
  };
  const sendState = (
    store: NativeThemeStore,
    requestId: string | null,
    force = true,
  ) => {
    const message = state(win, store, requestId);
    const signature = `${message.mode}:${message.effectiveMode}`;
    if (!force && signature === lastBroadcast) return;
    lastBroadcast = signature;
    send(message);
  };
  const subscribe = (store: NativeThemeStore) => {
    if (subscribedStore === store) return;
    unsubscribe?.();
    subscribedStore = store;
    unsubscribe = store.$subscribe?.(() => sendState(store, null, false));
  };
  const fail = (requestId: string) => {
    timers.delete(requestId);
    send({
      channel: NATIVE_THEME_CHANNEL,
      type: 'error',
      requestId,
      code: 'unavailable',
    });
  };
  const run = (request: NativeThemeRequest) => {
    if (disposed) return;
    const store = nativeStore(win);
    if (!store?.changeTheme) {
      if (Date.now() >= request.expiresAt) {
        fail(request.requestId);
        return;
      }
      timers.set(
        request.requestId,
        win.setTimeout(() => run(request), 50),
      );
      return;
    }
    timers.delete(request.requestId);
    subscribe(store);
    try {
      if (request.type === 'set') {
        const mode = request.mode === 'system' ? 'default' : request.mode;
        win.localStorage.setItem('pku-theme', mode);
        store.changeTheme(mode);
        if (typeof store.themeBgcColor === 'string')
          win.document.body.style.setProperty('--theme_bgc_color', store.themeBgcColor);
        if (typeof store.themeFontColor === 'string')
          win.document.body.style.setProperty(
            '--theme_font_color',
            store.themeFontColor,
          );
      }
      sendState(store, request.requestId);
    } catch {
      fail(request.requestId);
    }
  };
  const receive = (event: MessageEvent) => {
    if (!isNativeThemeMessage(event, win) || !isNativeThemeRequest(event.data)) return;
    if (timers.has(event.data.requestId)) return;
    if (Date.now() > event.data.expiresAt) {
      fail(event.data.requestId);
      return;
    }
    timers.set(event.data.requestId, 0);
    run(event.data);
  };
  win.addEventListener('message', receive);
  return () => {
    disposed = true;
    win.removeEventListener('message', receive);
    timers.forEach((timer) => win.clearTimeout(timer));
    timers.clear();
    unsubscribe?.();
  };
}
