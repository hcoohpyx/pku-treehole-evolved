import { describe, expect, it } from 'vitest';
import { getSiteCapabilities } from '../src/core/site-capabilities';

describe('site capabilities', () => {
  it('enables all native bridges on the current desktop site', () => {
    expect(getSiteCapabilities('/ch/web/')).toEqual({
      nativeHistory: true,
      nativeDetail: true,
      nativeTheme: true,
      commentLayout: true,
    });
  });

  it('disables unsupported native detail and theme bridges on legacy pages', () => {
    expect(getSiteCapabilities('/web/')).toEqual({
      nativeHistory: true,
      nativeDetail: false,
      nativeTheme: false,
      commentLayout: true,
    });
    expect(getSiteCapabilities('/web/postDetail').nativeDetail).toBe(false);
  });
});
