import { HISTORY_CHANNEL, HISTORY_ORIGIN } from './native-history';

type RawPost = Record<string, unknown>;
interface NativeStore {
  changeSubmit?: (value: boolean) => void;
  commit?: (type: string, value: boolean) => void;
}
interface NativeApp {
  config?: {
    globalProperties?: {
      $pinia?: { _s?: Map<string, NativeStore> };
      $route?: { path?: string };
    };
  };
  $store?: NativeStore;
  $route?: { path?: string };
}
type AppElement = HTMLElement & { __vue_app__?: NativeApp; __vue__?: NativeApp };

/** Use only the evidenced native refresh action, not component internals or copied templates. */
function refresher(doc: Document): (() => void) | undefined {
  const root = doc.getElementById('app') as AppElement | null;
  const globals = root?.__vue_app__?.config?.globalProperties;
  const store = globals?.$pinia?._s?.get('pc');
  if (globals?.$route?.path === '/pc/index' && store?.changeSubmit)
    return () => store.changeSubmit!(true);
  const legacy = root?.__vue__;
  if (legacy?.$route?.path === '/' && legacy.$store?.commit)
    return () => legacy.$store!.commit!('CHANGE_SUBMIT', true);
  return undefined;
}

interface PageRequest {
  page: number;
  limit: number;
  legacy: boolean;
}
export function nativeHistoryRequest(
  method: string,
  input: string,
  base: string,
): PageRequest | null {
  if (method.toUpperCase() !== 'GET') return null;
  const url = new URL(input, base);
  if (url.origin !== HISTORY_ORIGIN || url.searchParams.has('pid')) return null;
  const legacy = url.pathname === '/api/pku_hole';
  if (!legacy && url.pathname !== '/chapi/api/v3/hole/list_comments') return null;
  const page = Number(url.searchParams.get('page'));
  const limit = Number(url.searchParams.get('limit'));
  return Number.isSafeInteger(page) &&
    page > 0 &&
    Number.isSafeInteger(limit) &&
    limit > 0 &&
    limit <= 100
    ? { page, limit, legacy }
    : null;
}

interface Pending extends PageRequest {
  finish: (body: unknown) => void;
  cancel: () => void;
}
interface Session {
  id: string;
  posts: RawPost[];
  complete: boolean;
  pending: Set<Pending>;
  refresh: () => void;
  path: string;
  readMarker: string | null;
}

/**
 * The site's Axios/XHR list consumer retains all normalization, Vue rendering,
 * images, reply handling and virtualization. Only its read-only homepage page
 * responses are supplied by the date session. Detail/mutation requests pass through.
 * Installed in MAIN before application startup to track and cancel stale list reads.
 */
export function installNativeHistoryBridge(
  win: Window & typeof globalThis = window,
): () => void {
  const proto = win.XMLHttpRequest.prototype;
  const originalOpen = proto.open;
  const originalSend = proto.send;
  const originals = new WeakMap<XMLHttpRequest, PageRequest>();
  const restore = new WeakMap<XMLHttpRequest, () => void>();
  const live = new Set<XMLHttpRequest>();
  let active: Session | undefined;
  let revision = 0;
  const post = (session: string, type: string, payload = {}) =>
    win.postMessage(
      { channel: HISTORY_CHANNEL, session, type, ...payload },
      HISTORY_ORIGIN,
    );

  const flush = (session: Session) => {
    for (const request of [...session.pending]) {
      const offset = (request.page - 1) * request.limit;
      if (!session.complete && session.posts.length < offset + request.limit) {
        post(session.id, 'more');
        continue;
      }
      // Clone per response: native normalization mutates records and reply objects.
      const list = JSON.parse(
        JSON.stringify(session.posts.slice(offset, offset + request.limit)),
      );
      session.pending.delete(request);
      request.finish(
        request.legacy
          ? {
              success: true,
              code: 200,
              data: {
                data: list,
                total: session.complete ? session.posts.length : 2147483647,
                last_page: session.complete
                  ? Math.max(1, Math.ceil(session.posts.length / request.limit))
                  : 2147483647,
              },
            }
          : { code: 20000, data: { list } },
      );
    }
  };
  const cancel = () => {
    for (const xhr of [...live]) xhr.abort();
    live.clear();
    if (active) {
      for (const request of [...active.pending]) request.cancel();
      active.pending.clear();
    }
  };
  const refresh = (session: Session) => {
    const current = ++revision;
    cancel();
    // Let native abort handlers settle before resetting its loading flags.
    win.setTimeout(() => {
      if (
        current === revision &&
        active === session &&
        win.location.pathname === session.path
      )
        session.refresh();
    }, 0);
  };
  const stop = () => {
    const session = active;
    if (!session) return;
    cancel();
    active = undefined;
    const current = ++revision;
    if (session.readMarker === null) win.localStorage.removeItem('pku_no_read');
    else win.localStorage.setItem('pku_no_read', session.readMarker);
    win.setTimeout(() => {
      if (current === revision && !active && win.location.pathname === session.path)
        session.refresh();
    }, 0);
  };

  const open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    async = true,
    username?: string | null,
    password?: string | null,
  ) {
    restore.get(this)?.();
    originals.delete(this);
    const request = nativeHistoryRequest(method, String(url), win.location.href);
    if (request && async) originals.set(this, request);
    return originalOpen.call(this, method, url, async, username, password);
  };
  const send: typeof proto.send = function (this: XMLHttpRequest, body) {
    const page = originals.get(this);
    if (!page) return originalSend.call(this, body);
    const session = active;
    if (!session || win.location.pathname !== session.path) {
      live.add(this);
      this.addEventListener('loadend', () => live.delete(this), { once: true });
      return originalSend.call(this, body);
    }
    // Event callbacks below must retain the originating XHR instance.
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const xhr = this;
    let finished = false;
    const properties = [
      'readyState',
      'status',
      'statusText',
      'responseText',
      'response',
      'getAllResponseHeaders',
      'getResponseHeader',
      'abort',
    ];
    const descriptors = properties.map((key) =>
      Object.getOwnPropertyDescriptor(xhr, key),
    );
    const abort = xhr.abort;
    const finish = (response: unknown, aborted = false) => {
      if (finished) return;
      finished = true;
      session.pending.delete(request);
      const text = response === undefined ? '' : JSON.stringify(response);
      Object.defineProperties(xhr, {
        readyState: { configurable: true, value: aborted ? 0 : 4 },
        status: { configurable: true, value: aborted ? 0 : 200 },
        statusText: { configurable: true, value: aborted ? '' : 'OK' },
        responseText: { configurable: true, value: text },
        response: {
          configurable: true,
          value: xhr.responseType === 'json' ? response : text,
        },
      });
      xhr.getAllResponseHeaders = () => 'content-type: application/json\r\n';
      xhr.getResponseHeader = (name) =>
        name.toLowerCase() === 'content-type' ? 'application/json' : null;
      xhr.abort = abort;
      xhr.dispatchEvent(new win.Event('readystatechange'));
      xhr.dispatchEvent(new win.ProgressEvent(aborted ? 'abort' : 'load'));
      xhr.dispatchEvent(new win.ProgressEvent('loadend'));
    };
    const request: Pending = { ...page, finish, cancel: () => finish(undefined, true) };
    restore.set(xhr, () => {
      request.cancel();
      properties.forEach((key, index) => {
        const descriptor = descriptors[index];
        if (descriptor) Object.defineProperty(xhr, key, descriptor);
        else Reflect.deleteProperty(xhr, key);
      });
      restore.delete(xhr);
    });
    xhr.abort = request.cancel;
    session.pending.add(request);
    // Keep the request pending during locate/pause instead of pretending it is an empty page.
    queueMicrotask(() => {
      if (active === session) flush(session);
    });
  };
  proto.open = open;
  proto.send = send;

  const receive = (event: MessageEvent) => {
    if (event.source !== win || event.origin !== HISTORY_ORIGIN) return;
    const message = event.data;
    if (message?.channel !== HISTORY_CHANNEL || typeof message.session !== 'string')
      return;
    if (message.type === 'start') {
      const nativeRefresh = refresher(win.document);
      if (!nativeRefresh) {
        post(message.session, 'ready', { ok: false });
        return;
      }
      const marker = active
        ? active.readMarker
        : win.localStorage.getItem('pku_no_read');
      cancel();
      active = {
        id: message.session,
        posts: [],
        complete: false,
        pending: new Set(),
        refresh: nativeRefresh,
        path: win.location.pathname,
        readMarker: marker,
      };
      refresh(active);
      post(message.session, 'ready', { ok: true });
    } else if (active && message.session === active.id) {
      if (message.type === 'stop') stop();
      else if (message.type === 'continue') flush(active);
      else if (
        message.type === 'publish' &&
        Array.isArray(message.posts) &&
        typeof message.complete === 'boolean' &&
        message.posts.every(
          (item: RawPost) =>
            item &&
            Number.isSafeInteger(Number(item.pid)) &&
            Number(item.pid) > 0 &&
            typeof item.text === 'string',
        )
      ) {
        active.posts = message.posts;
        active.complete = message.complete;
        if (message.reset === true) refresh(active);
        else flush(active);
      }
    }
  };
  win.addEventListener('message', receive);
  return () => {
    stop();
    win.removeEventListener('message', receive);
    if (proto.open === open) proto.open = originalOpen;
    if (proto.send === send) proto.send = originalSend;
  };
}
