import {
  NATIVE_THEME_CHANNEL,
  NATIVE_THEME_ORIGIN,
  NATIVE_THEME_TIMEOUT,
  isNativeThemeMessage,
  isNativeThemeResponse,
  type NativeThemeState,
} from './native-theme-protocol';
import type { ThemeMode } from '../core/model';
import { getSiteCapabilities } from '../core/site-capabilities';

interface Pending {
  resolve: (state: NativeThemeState) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class NativeThemeClient {
  private readonly pending = new Map<string, Pending>();
  private listener: ((state: NativeThemeState) => void) | null = null;
  private disposed = false;

  start(listener: (state: NativeThemeState) => void): void {
    if (this.disposed || this.listener) return;
    this.listener = listener;
    window.addEventListener('message', this.receive);
    void this.request('get').catch(() => undefined);
  }

  setMode(mode: ThemeMode): Promise<NativeThemeState> {
    return this.request('set', mode);
  }

  private request(type: 'get' | 'set', mode?: ThemeMode): Promise<NativeThemeState> {
    return new Promise((resolve, reject) => {
      if (this.disposed) {
        reject(new Error('原站主题桥接已关闭'));
        return;
      }
      if (!getSiteCapabilities().nativeTheme) {
        reject(new Error('当前旧版页面不支持原站主题同步，请在新版页面修改主题'));
        return;
      }
      const requestId = crypto.randomUUID().replaceAll('-', '');
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('原站主题接口未响应，请刷新页面后重试'));
      }, NATIVE_THEME_TIMEOUT + 500);
      this.pending.set(requestId, { resolve, reject, timer });
      window.postMessage(
        {
          channel: NATIVE_THEME_CHANNEL,
          type,
          requestId,
          expiresAt: Date.now() + NATIVE_THEME_TIMEOUT,
          ...(type === 'set' ? { mode } : {}),
        },
        NATIVE_THEME_ORIGIN,
      );
    });
  }

  private readonly receive = (event: MessageEvent): void => {
    if (!isNativeThemeMessage(event, window) || !isNativeThemeResponse(event.data))
      return;
    const message = event.data;
    if (message.requestId === null) {
      if (message.type === 'state') this.listener?.(message);
      return;
    }
    const pending = this.pending.get(message.requestId);
    if (!pending) return;
    this.pending.delete(message.requestId);
    clearTimeout(pending.timer);
    if (message.type === 'error') {
      pending.reject(new Error('原站主题接口暂不可用，请刷新页面后重试'));
      return;
    }
    this.listener?.(message);
    pending.resolve(message);
  };

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener('message', this.receive);
    this.pending.forEach(({ reject, timer }) => {
      clearTimeout(timer);
      reject(new Error('原站主题桥接已关闭'));
    });
    this.pending.clear();
    this.listener = null;
  }
}
