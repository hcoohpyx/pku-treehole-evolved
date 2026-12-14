/** Only PID requests and fixed status codes cross the isolated/main-world boundary. */
export const NATIVE_DETAIL_ORIGIN = 'https://treehole.pku.edu.cn';
export const NATIVE_DETAIL_CHANNEL = 'pte:native-detail:v1';
export const NATIVE_DETAIL_TIMEOUT = 10_000;
export const NATIVE_DETAIL_OPEN_TIMEOUT = 8_000;
export const NATIVE_DETAIL_READY_TIMEOUT = 2_000;

export const NATIVE_DETAIL_ERRORS = {
  INVALID_PID: '无效洞号',
  UNSUPPORTED_PAGE: '当前页面不支持原站详情侧栏，请使用新版树洞页面',
  NATIVE_UNAVAILABLE: '未找到原站详情接口，请刷新页面后重试',
  NATIVE_FAILED: '原站详情打开失败，请刷新页面后重试',
  OPEN_TIMEOUT: '等待原站详情超时，请检查登录状态或稍后重试',
  BRIDGE_TIMEOUT: '详情桥接未响应，请重新加载扩展并刷新页面',
  BUSY: '正在打开另一条树洞，请稍后重试',
  DISPOSED: '页面已离开或详情桥接已关闭',
} as const;

export type NativeDetailErrorCode = keyof typeof NATIVE_DETAIL_ERRORS;

export interface NativeDetailRequest {
  channel: typeof NATIVE_DETAIL_CHANNEL;
  type: 'open';
  requestId: string;
  pid: string;
  expiresAt: number;
}

export type NativeDetailResponse = {
  channel: typeof NATIVE_DETAIL_CHANNEL;
  type: 'result';
  requestId: string;
  pid: string;
} & ({ ok: true } | { ok: false; code: NativeDetailErrorCode });

export function normalizeNativeDetailPid(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const pid = String(value);
  return /^[1-9]\d{0,15}$/.test(pid) && Number.isSafeInteger(Number(pid)) ? pid : null;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function envelope(value: unknown): value is Record<string, unknown> {
  return (
    record(value) &&
    value.channel === NATIVE_DETAIL_CHANNEL &&
    typeof value.requestId === 'string' &&
    /^[a-f0-9]{32}$/.test(value.requestId) &&
    typeof value.pid === 'string' &&
    normalizeNativeDetailPid(value.pid) === value.pid
  );
}

export function isNativeDetailRequest(value: unknown): value is NativeDetailRequest {
  return (
    envelope(value) &&
    Object.keys(value).length === 5 &&
    value.type === 'open' &&
    typeof value.expiresAt === 'number' &&
    Number.isSafeInteger(value.expiresAt)
  );
}

export function isNativeDetailResponse(value: unknown): value is NativeDetailResponse {
  return (
    envelope(value) &&
    value.type === 'result' &&
    ((value.ok === true && Object.keys(value).length === 5) ||
      (value.ok === false &&
        Object.keys(value).length === 6 &&
        typeof value.code === 'string' &&
        Object.hasOwn(NATIVE_DETAIL_ERRORS, value.code)))
  );
}

export function isNativeDetailMessage(event: MessageEvent, win: Window): boolean {
  return (
    win.location.origin === NATIVE_DETAIL_ORIGIN &&
    win.top === win &&
    event.source === win &&
    event.origin === NATIVE_DETAIL_ORIGIN &&
    event.ports.length === 0
  );
}
