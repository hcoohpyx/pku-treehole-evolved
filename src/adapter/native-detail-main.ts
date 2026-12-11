import {
  isNativeDetailMessage,
  isNativeDetailRequest,
  NATIVE_DETAIL_CHANNEL,
  NATIVE_DETAIL_OPEN_TIMEOUT,
  NATIVE_DETAIL_ORIGIN,
  NATIVE_DETAIL_READY_TIMEOUT,
  NATIVE_DETAIL_TIMEOUT,
  normalizeNativeDetailPid,
  type NativeDetailErrorCode,
  type NativeDetailRequest,
  type NativeDetailResponse,
} from './native-detail-protocol';

/**
 * Public bundle inspection, 2026-12-11:
 *
 * - .wxt/site-inspect.js: Pinia defines store "pc" with changeHoleData,
 *   changeAlertType, changeAlert. Vue mounts __vue_app__ on its container and
 *   Pinia installs config.globalProperties.$pinia with a store registry _s.
 * - Public /ch/web/assets/index-5ce84644.js (fetched with curl): the desktop
 *   .flow-item-row click handler calls changeHoleData({pid, colorH}), then
 *   changeAlertType("content"), then changeAlert(true).
 * - .wxt/pc-popup.js: PcPopup renders the native .sidebar-container.sidebar-on;
 *   alertType === "content" selects .sidebar.sidebar2 and .sidebar-flow-item.
 * - Public usePostDetail-462086d2.js: desktop detail watches holeData.pid,
 *   reloads via the site's own API, and handles native history/replies/images.
 *   App.vue's desktop mention handler uses {pid} alone, so colorH is optional.
 *
 * There is no evidenced public detail event bus. Invoke only those three native
 * actions through the mounted app's existing "pc" store. Do not scrape function
 * source, walk arbitrary component state, import hashed modules, click synthetic
 * links (the mobile handler navigates), or expose method/path/code messaging.
 * Hashes above are provenance only, never runtime dependencies.
 *
 * Coordinated live verification by the main agent on 2026-12-11 (CDP MAIN):
 * #app.__vue_app__, $route.path === "/pc/index", $pinia._s.get("pc"), and all
 * three actions exist. Production rows lack __vueParentComponent; an isolated
 * browser helper also cannot see the native root expando. Use MAIN explicitly.
 * A real historical card also opened the matching native detail in the same
 * desktop route; no routing or new-tab fallback is used.
 * Messages are same-page coordination, NOT authentication against page scripts.
 * No tokens, page contents, extension APIs, or caller-selected operations cross
 * the bridge. Native networking remains owned by the site, including failures
 * and requests that finish after a timeout; those requests cannot be cancelled.
 */

type NativeRecord = Record<string, unknown>;
type NativeStore = NativeRecord & {
  changeHoleData: (data: { pid: number }) => unknown;
  changeAlertType: (type: 'content') => unknown;
  changeAlert: (open: true) => unknown;
};

function asRecord(value: unknown): NativeRecord | undefined {
  return value !== null && typeof value === 'object'
    ? (value as NativeRecord)
    : undefined;
}

function nativeContext(doc: Document): {
  store?: NativeStore;
  route?: string;
} {
  const root = doc.getElementById('app');
  if (!root || root.closest('[data-pte-ui]')) return {};
  const app = asRecord((root as HTMLElement & { __vue_app__?: unknown }).__vue_app__);
  const globals = asRecord(asRecord(app?.config)?.globalProperties);
  const path = asRecord(globals?.$route)?.path;
  const stores = asRecord(globals?.$pinia)?._s;
  const store = stores instanceof Map ? asRecord(stores.get('pc')) : undefined;
  return {
    route: typeof path === 'string' ? path : undefined,
    store:
      store?.$id === 'pc' &&
      typeof store.changeHoleData === 'function' &&
      typeof store.changeAlertType === 'function' &&
      typeof store.changeAlert === 'function'
        ? (store as NativeStore)
        : undefined,
  };
}

function isOpen(doc: Document, store: NativeStore, pid: string): boolean {
  if (
    store.alert !== true ||
    store.alertType !== 'content' ||
    normalizeNativeDetailPid(asRecord(store.holeData)?.pid) !== pid
  )
    return false;
  const ids = doc.querySelectorAll(
    '#app .sidebar-container.sidebar-on .sidebar2 .sidebar-flow-item > .box-top .box-post .box-id',
  );
  return Array.from(ids).some((element) => {
    if (element.closest('[data-pte-ui]')) return false;
    if (element.textContent?.trim() !== `#${pid}`) return false;
    for (let node: Element | null = element; node; node = node.parentElement) {
      const style = doc.defaultView?.getComputedStyle(node);
      if (
        node.hasAttribute('hidden') ||
        style?.display === 'none' ||
        style?.visibility === 'hidden' ||
        style?.visibility === 'collapse'
      )
        return false;
    }
    return true;
  });
}

const installed = new WeakMap<Window, () => void>();

/** Install in MAIN only. Returns an idempotent teardown for an embedding caller. */
export function installNativeDetailBridge(win: Window = window): () => void {
  const existing = installed.get(win);
  if (existing) return existing;
  if (win.location.origin !== NATIVE_DETAIL_ORIGIN || win.top !== win) return () => {};

  const doc = win.document;
  // Bounded replay cache: retrying a completed request never opens another post.
  const completed = new Map<
    string,
    { expiresAt: number; response: NativeDetailResponse }
  >();
  let active:
    | { request: NativeDetailRequest; finish: (code?: NativeDetailErrorCode) => void }
    | undefined;
  let disposed = false;

  const reply = (request: NativeDetailRequest, code?: NativeDetailErrorCode) => {
    const base = {
      channel: NATIVE_DETAIL_CHANNEL,
      type: 'result' as const,
      requestId: request.requestId,
      pid: request.pid,
    } as const;
    const response: NativeDetailResponse = code
      ? { ...base, ok: false, code }
      : { ...base, ok: true };
    completed.set(request.requestId, { expiresAt: request.expiresAt, response });
    while (completed.size > 64) completed.delete(completed.keys().next().value!);
    win.postMessage(response, NATIVE_DETAIL_ORIGIN);
  };

  const onMessage = (event: MessageEvent) => {
    if (
      disposed ||
      !isNativeDetailMessage(event, win) ||
      !isNativeDetailRequest(event.data)
    )
      return;
    const request = event.data;
    const now = Date.now();
    // Late delivery must not open a post after its caller has already timed out.
    if (request.expiresAt <= now || request.expiresAt > now + NATIVE_DETAIL_TIMEOUT)
      return;
    for (const [key, entry] of completed) {
      if (entry.expiresAt <= now) completed.delete(key);
    }
    const previous = completed.get(request.requestId);
    if (previous) {
      if (previous.response.pid === request.pid)
        win.postMessage(previous.response, NATIVE_DETAIL_ORIGIN);
      return;
    }
    if (active) {
      if (active.request.requestId !== request.requestId) reply(request, 'BUSY');
      return;
    }

    const deadline = Math.min(request.expiresAt, now + NATIVE_DETAIL_OPEN_TIMEOUT);
    const readyDeadline = Math.min(deadline, now + NATIVE_DETAIL_READY_TIMEOUT);
    let invoked = false;
    let store: NativeStore | undefined;
    let timer: number | undefined;
    let finished = false;

    const finish = (code?: NativeDetailErrorCode) => {
      if (finished) return;
      finished = true;
      win.clearTimeout(timer);
      active = undefined;
      reply(request, code);
    };
    active = { request, finish };
    const check = () => {
      if (finished) return;
      try {
        const context = nativeContext(doc);
        if (
          (context.route !== undefined && !context.route.startsWith('/pc/')) ||
          doc.documentElement.classList.contains('h5')
        ) {
          finish('UNSUPPORTED_PAGE');
          return;
        }
        if (Date.now() >= deadline) {
          finish('OPEN_TIMEOUT');
          return;
        }
        if (!invoked) {
          if (!context.store || !context.route?.startsWith('/pc/')) {
            if (Date.now() >= readyDeadline) finish('NATIVE_UNAVAILABLE');
          } else {
            store = context.store;
            invoked = true;
            if (isOpen(doc, store, request.pid)) {
              finish();
              return;
            }
            // Fixed native action order; no routing and no generic method lookup.
            store.changeHoleData({ pid: Number(request.pid) });
            store.changeAlertType('content');
            store.changeAlert(true);
          }
        }
        if (invoked && (context.store !== store || !context.route)) {
          finish('NATIVE_UNAVAILABLE');
          return;
        }
        if (store && isOpen(doc, store, request.pid)) finish();
      } catch {
        finish('NATIVE_FAILED');
      }
      if (!finished)
        timer = win.setTimeout(check, Math.min(100, deadline - Date.now()));
    };
    check();
  };

  // Keep the listener installed across bfcache restores, but release the pending call.
  const onPageHide = () => active?.finish('DISPOSED');
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    active?.finish('DISPOSED');
    win.removeEventListener('message', onMessage);
    win.removeEventListener('pagehide', onPageHide);
    completed.clear();
    installed.delete(win);
  };
  win.addEventListener('message', onMessage);
  win.addEventListener('pagehide', onPageHide);
  installed.set(win, dispose);
  return dispose;
}
