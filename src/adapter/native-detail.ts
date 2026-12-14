import { getSiteCapabilities } from '../core/site-capabilities';
import {
  isNativeDetailMessage,
  isNativeDetailResponse,
  NATIVE_DETAIL_CHANNEL,
  NATIVE_DETAIL_ERRORS,
  NATIVE_DETAIL_ORIGIN,
  NATIVE_DETAIL_TIMEOUT,
  normalizeNativeDetailPid,
  type NativeDetailErrorCode,
  type NativeDetailRequest,
} from './native-detail-protocol';

export class NativeDetailError extends Error {
  constructor(readonly code: NativeDetailErrorCode) {
    super(NATIVE_DETAIL_ERRORS[code]);
    this.name = 'NativeDetailError';
  }
}

const pending = new Map<string, Promise<void>>();

/**
 * Open a PID in the site's desktop sidebar. Call from the isolated content script
 * after preventing the card/link's default navigation. Rejects with a stable
 * NativeDetailError.code; show its message in the existing toast/error UI.
 *
 * Resolves only after the main-world bridge observes the requested native detail
 * DOM, not merely after posting a message. This does not certify that every reply
 * or image has loaded. Never falls back to routing, window.open, or an API fetch.
 * The matching native-detail-main.content.ts entrypoint must be installed.
 */
export async function openNativeDetail(pid: string | number): Promise<void> {
  const id = normalizeNativeDetailPid(pid);
  if (id === null) throw new NativeDetailError('INVALID_PID');
  if (
    typeof window === 'undefined' ||
    window.location.origin !== NATIVE_DETAIL_ORIGIN ||
    window.top !== window ||
    !getSiteCapabilities(window.location.pathname).nativeDetail
  ) {
    throw new NativeDetailError('UNSUPPORTED_PAGE');
  }
  const existing = pending.get(id);
  if (existing) return existing;

  const win = window;
  const requestId = Array.from(win.crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  const request: NativeDetailRequest = {
    channel: NATIVE_DETAIL_CHANNEL,
    type: 'open',
    requestId,
    pid: id,
    expiresAt: Date.now() + NATIVE_DETAIL_TIMEOUT,
  };
  const task = new Promise<void>((resolve, reject) => {
    const finish = (code?: NativeDetailErrorCode) => {
      win.clearTimeout(timer);
      win.removeEventListener('message', onMessage);
      win.removeEventListener('pagehide', onPageHide);
      if (code) reject(new NativeDetailError(code));
      else resolve();
    };
    const onMessage = (event: MessageEvent) => {
      if (!isNativeDetailMessage(event, win) || !isNativeDetailResponse(event.data))
        return;
      const response = event.data;
      if (response.requestId !== requestId || response.pid !== id) return;
      finish(response.ok ? undefined : response.code);
    };
    const onPageHide = () => finish('DISPOSED');
    const timer = win.setTimeout(() => finish('BRIDGE_TIMEOUT'), NATIVE_DETAIL_TIMEOUT);
    win.addEventListener('message', onMessage);
    win.addEventListener('pagehide', onPageHide);
    try {
      win.postMessage(request, NATIVE_DETAIL_ORIGIN);
    } catch {
      finish('NATIVE_FAILED');
    }
  });
  pending.set(id, task);
  try {
    await task;
  } finally {
    if (pending.get(id) === task) pending.delete(id);
  }
}
