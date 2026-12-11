import { probeDatePages } from '../src/core/date-page-probe.ts';

const TREEHOLE_MODULE = '/ch/web/assets/index-13c46736.js';

function createPageRequest(page, pageSize) {
  if (!Number.isInteger(page) || page < 1) throw new Error('无效页码');
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 10) {
    throw new Error('原型每页条数必须在 1 到 10 之间');
  }

  const source = `async () => {
    const module = await import(${JSON.stringify(TREEHOLE_MODULE)});
    const response = await module.A(module.E.postComments, {
      page: ${page},
      limit: ${pageSize},
      comment_limit: 1,
    });
    if (!Array.isArray(response.list)) {
      throw new Error(response.message || '列表接口未返回 list');
    }
    return response.list.map((post) => ({
      pid: Number(post.pid),
      timestamp: Number(post.timestamp),
      isTop: String(post.is_top) === '1',
    }));
  }`;

  // Browser Agent 当前不透传 evaluate 参数，因此只序列化已校验的字面页码。
  const request = () => {
    throw new Error('页面请求只能在 Browser Agent 中执行');
  };
  request.toString = () => source;
  return request;
}

export async function runBrowserDatePageProbe(tab, options) {
  if (!tab?.playwright?.locator)
    throw new Error('需要已认领的树洞 Browser Agent 标签页');

  const pageSize = options.pageSize ?? 10;
  const result = await probeDatePages({
    dateFrom: options.dateFrom,
    dateTo: options.dateTo,
    maxRequests: options.maxRequests ?? 32,
    requestDelayMs: options.requestDelayMs ?? 400,
    requestTimeoutMs: options.requestTimeoutMs ?? 10_000,
    adjacentPages: options.adjacentPages ?? 1,
    fetchPage: async (page) => {
      const request = createPageRequest(page, pageSize);
      return tab.playwright.locator('body').evaluate(request);
    },
  });
  return { ...result, pageSize };
}
