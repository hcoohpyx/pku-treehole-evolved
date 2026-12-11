import { describe, expect, it } from 'vitest';
import {
  isNativeDetailRequest,
  isNativeDetailResponse,
  NATIVE_DETAIL_CHANNEL,
  normalizeNativeDetailPid,
} from '../src/adapter/native-detail-protocol';

const envelope = {
  channel: NATIVE_DETAIL_CHANNEL,
  requestId: 'a'.repeat(32),
  pid: '123',
};

describe('native detail wire protocol', () => {
  it.each([1, '123', Number.MAX_SAFE_INTEGER])('accepts valid PID %s', (pid) => {
    expect(normalizeNativeDetailPid(pid)).toBe(String(pid));
  });

  it.each([
    0,
    -1,
    1.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    '',
    '0',
    '01',
    ' 1',
    '1 ',
    '+1',
    '1.0',
    '1e3',
    '#1',
    '1/../../settings',
    '<script>',
    null,
    undefined,
    {},
    true,
  ])('rejects malformed PID %s without coercing objects', (pid) => {
    expect(normalizeNativeDetailPid(pid)).toBeNull();
  });

  it('accepts only the fixed request fields', () => {
    const request = { ...envelope, type: 'open', expiresAt: Date.now() + 1000 };
    expect(isNativeDetailRequest(request)).toBe(true);
    for (const extra of [
      { path: '/pc/index' },
      { code: 'alert(1)' },
      { method: 'push' },
    ])
      expect(isNativeDetailRequest({ ...request, ...extra })).toBe(false);
    expect(isNativeDetailRequest({ ...request, pid: 123 })).toBe(false);
    expect(isNativeDetailRequest({ ...request, expiresAt: Infinity })).toBe(false);
    expect(isNativeDetailRequest({ ...request, requestId: '__proto__' })).toBe(false);
    expect(isNativeDetailRequest({ ...request, channel: 'other' })).toBe(false);
  });

  it('accepts only success or an allowlisted failure code', () => {
    const success = { ...envelope, type: 'result', ok: true };
    const failure = { ...envelope, type: 'result', ok: false, code: 'OPEN_TIMEOUT' };
    expect(isNativeDetailResponse(success)).toBe(true);
    expect(isNativeDetailResponse(failure)).toBe(true);
    expect(isNativeDetailResponse({ ...success, code: 'OPEN_TIMEOUT' })).toBe(false);
    expect(isNativeDetailResponse({ ...success, ok: 'true' })).toBe(false);
    expect(isNativeDetailResponse({ ...failure, code: '__proto__' })).toBe(false);
    expect(isNativeDetailResponse({ ...failure, message: 'untrusted text' })).toBe(
      false,
    );
  });
});
