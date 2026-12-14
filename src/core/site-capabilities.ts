export interface SiteCapabilities {
  nativeHistory: boolean;
  nativeDetail: boolean;
  nativeTheme: boolean;
  commentLayout: boolean;
}

export function getSiteCapabilities(pathname = location.pathname): SiteCapabilities {
  const legacy = /^\/web(?:\/|$)/.test(pathname);
  return {
    nativeHistory: true,
    nativeDetail: !legacy,
    nativeTheme: !legacy,
    commentLayout: true,
  };
}
