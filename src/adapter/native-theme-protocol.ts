import type { ThemeMode } from '../core/model';

/** Only the three native theme choices cross the isolated/main-world boundary. */
export const NATIVE_THEME_ORIGIN = 'https://treehole.pku.edu.cn';
export const NATIVE_THEME_CHANNEL = 'pte:native-theme:v1';
export const NATIVE_THEME_TIMEOUT = 5_000;

export type NativeThemeRequest =
  | {
      channel: typeof NATIVE_THEME_CHANNEL;
      type: 'get';
      requestId: string;
      expiresAt: number;
    }
  | {
      channel: typeof NATIVE_THEME_CHANNEL;
      type: 'set';
      requestId: string;
      expiresAt: number;
      mode: ThemeMode;
    };

export type NativeThemeState = {
  channel: typeof NATIVE_THEME_CHANNEL;
  type: 'state';
  requestId: string | null;
  mode: ThemeMode;
  effectiveMode: 'light' | 'dark';
};

export type NativeThemeResponse =
  | NativeThemeState
  | {
      channel: typeof NATIVE_THEME_CHANNEL;
      type: 'error';
      requestId: string;
      code: 'unavailable';
    };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function envelope(value: unknown): value is Record<string, unknown> {
  return (
    record(value) &&
    value.channel === NATIVE_THEME_CHANNEL &&
    (value.requestId === null ||
      (typeof value.requestId === 'string' && /^[a-f0-9]{32}$/.test(value.requestId)))
  );
}

function themeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function isNativeThemeRequest(value: unknown): value is NativeThemeRequest {
  if (!envelope(value) || typeof value.requestId !== 'string') return false;
  const validExpiry =
    typeof value.expiresAt === 'number' && Number.isSafeInteger(value.expiresAt);
  return (
    validExpiry &&
    ((value.type === 'get' && Object.keys(value).length === 4) ||
      (value.type === 'set' &&
        Object.keys(value).length === 5 &&
        themeMode(value.mode)))
  );
}

export function isNativeThemeResponse(value: unknown): value is NativeThemeResponse {
  if (!envelope(value)) return false;
  return (
    (value.type === 'state' &&
      Object.keys(value).length === 5 &&
      themeMode(value.mode) &&
      (value.effectiveMode === 'light' || value.effectiveMode === 'dark')) ||
    (value.type === 'error' &&
      typeof value.requestId === 'string' &&
      Object.keys(value).length === 4 &&
      value.code === 'unavailable')
  );
}

export function isNativeThemeMessage(event: MessageEvent, win: Window): boolean {
  return (
    win.location.origin === NATIVE_THEME_ORIGIN &&
    win.top === win &&
    event.source === win &&
    event.origin === NATIVE_THEME_ORIGIN &&
    event.ports.length === 0
  );
}
