/**
 * 浏览器探测驱动：在已登录的树洞页面内发起只读查询。
 *
 * - 只调用 GET /chapi/api/v3/hole/list，不写站点数据。
 * - 凭据只在页面上下文内使用，函数只返回洞号与时间戳，不返回正文、评论、
 *   Cookie、token 或请求头。
 * - 请求严格串行：同一次页面往返内相邻请求间隔 >= gapMs，往返之间也保持间隔。
 * - 限流与登录失效被标记为 fatal，由上层停止构建并保存进度。
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const TREEHOLE_MODULE = '/ch/web/assets/index-13c46736.js';
export const DEFAULT_GAP_MS = 550;

/** 页面内单个洞号的请求与响应分类，供批量探测与整日搜索共用。 */
const SINGLE_PID_PROBE = `
      try {
        const data = await module.A(module.E.postsList, { page: 1, limit: 10, pid });
        const code = data && typeof data.code === 'number' ? data.code : null;
        if (code !== null && code !== 20000) {
          results.push({
            pid,
            ok: false,
            kind: code === 42901 ? 'rate-limit' : 'server',
            message: '接口返回异常状态 ' + code + ' ' + String(data && data.message ? data.message : ''),
            fatal: code === 42901,
          });
        } else if (!data || !Array.isArray(data.list)) {
          results.push({ pid, ok: false, kind: 'structure', message: '列表接口未返回 list' });
        } else if (data.list.length > 1 || (data.list.length === 1 && Number(data.list[0].pid) !== pid)) {
          results.push({ pid, ok: false, kind: 'structure', message: '洞号定位接口返回了意料之外的帖子' });
        } else if (data.list.length === 0) {
          results.push({ pid, ok: true, post: null });
        } else {
          const post = data.list[0];
          const timestamp = Number(post.timestamp);
          if (!Number.isFinite(timestamp) || timestamp <= 0) {
            results.push({ pid, ok: false, kind: 'structure', message: '帖子时间戳异常' });
          } else {
            results.push({ pid, ok: true, post: { pid: Number(post.pid), timestamp } });
          }
        }
      } catch (error) {
        const message = String(error && error.message ? error.message : error);
        const rateLimited = /频繁|429|too many|limit/i.test(message);
        const authError = /登录|未登录|token|401|403|认证|授权/i.test(message);
        results.push({
          pid,
          ok: false,
          kind: rateLimited ? 'rate-limit' : authError ? 'auth' : 'request',
          message,
          fatal: rateLimited || authError,
        });
      }
      await wait(gap);`;

let coreSourceCache = null;
/**
 * 读取核心算法源码并去掉导出前缀，注入页面执行。
 * core.mjs 不依赖任何 Node API，页面内运行的与离线测试的是同一份算法。
 */
function loadCoreSource() {
  if (coreSourceCache) return coreSourceCache;
  const file = fileURLToPath(new URL('./core.mjs', import.meta.url));
  coreSourceCache = fs
    .readFileSync(file, 'utf8')
    .replace(/^export\s+(?=(?:async\s+)?function\s|class\s|const\s|let\s)/gm, '');
  return coreSourceCache;
}

/**
 * 把整个日期的边界搜索放进页面一次执行：
 * 浏览器命令信道的单次往返可能高达数十秒，逐轮 evaluate 会严重拖慢构建。
 * 页面内仍然严格串行、每个请求间隔 gapMs，请求总数与本地执行完全一致。
 */
export function buildResolveDateSource({
  samples,
  empties,
  target,
  maxProbes,
  gapMs = DEFAULT_GAP_MS,
  probeWindow = 1,
}) {
  return `async () => {
${loadCoreSource()}
  const module = await import(${JSON.stringify(TREEHOLE_MODULE)});
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const gap = ${Number(gapMs)};
  const probe = async (pids) => {
    const results = [];
    for (const pid of pids) {
${SINGLE_PID_PROBE}
    }
    return results;
  };
  const store = new SampleStore(${JSON.stringify(samples)}, ${JSON.stringify(empties)});
  return await resolveBoundary({
    store,
    probe,
    target: ${Number(target)},
    maxProbes: ${Number(maxProbes)},
    probeWindow: ${Number(probeWindow)},
  });
}`;
}

function sanitizeMessage(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .slice(0, 200);
}

/** 生成一批洞号的探测脚本（洞号以字面量写入，便于在页面内串行执行）。 */
export function buildProbeSource(pids, gapMs = DEFAULT_GAP_MS) {
  return `async () => {
  const module = await import(${JSON.stringify(TREEHOLE_MODULE)});
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const gap = ${Number(gapMs)};
  const results = [];
  for (const pid of ${JSON.stringify(pids)}) {
${SINGLE_PID_PROBE}
  }
  return results;
}`;
}

/** 取首页最新帖子（不含正文、评论）。 */
export function buildLatestSource() {
  return `async () => {
  const module = await import(${JSON.stringify(TREEHOLE_MODULE)});
  const data = await module.A(module.E.postsList, { page: 1, limit: 10 });
  if (!data || !Array.isArray(data.list)) throw new Error('首页列表接口未返回 list');
  return data.list.map((post) => ({ pid: Number(post.pid), timestamp: Number(post.timestamp) }));
}`;
}

/**
 * 创建探测函数。
 * probe(pids) -> Promise<Array<{ pid, ok, post, kind, message, fatal }>>
 */
export function createBrowserProbe({ tab, gapMs = DEFAULT_GAP_MS, onRequest } = {}) {
  if (!tab?.playwright?.locator) throw new Error('需要已认领的树洞标签页');
  let lastFinished = 0;
  let requestCount = 0;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const evaluate = async (source) => {
    const fn = () => {
      throw new Error('页面请求只能在 Browser Agent 中执行');
    };
    fn.toString = () => source;
    return tab.playwright.locator('body').evaluate(fn);
  };

  const probe = async (pids) => {
    const list = [...pids];
    if (!list.length) return [];
    const wait = Math.max(0, gapMs - (Date.now() - lastFinished));
    if (wait) await sleep(wait);
    const started = Date.now();
    let results;
    try {
      results = await evaluate(buildProbeSource(list, gapMs));
      lastFinished = Date.now();
    } catch (error) {
      lastFinished = Date.now();
      const message = sanitizeMessage(error?.message ?? error);
      return list.map((pid) => ({
        pid,
        ok: false,
        kind: 'driver',
        message,
        fatal: /COMMAND_DRAINING|超时|timeout/i.test(message),
      }));
    }
    requestCount += list.length;
    onRequest?.({
      count: list.length,
      elapsedMs: Date.now() - started,
      total: requestCount,
    });
    if (!Array.isArray(results)) {
      return list.map((pid) => ({
        pid,
        ok: false,
        kind: 'driver',
        message: '页面未返回探测结果',
        fatal: false,
      }));
    }
    return results;
  };

  probe.latest = async () => {
    const wait = Math.max(0, gapMs - (Date.now() - lastFinished));
    if (wait) await sleep(wait);
    try {
      const posts = await evaluate(buildLatestSource());
      lastFinished = Date.now();
      requestCount += 1;
      return posts;
    } catch (error) {
      lastFinished = Date.now();
      throw new Error(`读取最新帖子失败：${sanitizeMessage(error?.message ?? error)}`);
    }
  };

  probe.stats = () => ({ requestCount });

  /**
   * 在页面内一次完成整个日期的边界解析，避免逐轮往返的信道延迟。
   * 返回与本地 resolveBoundary 相同的结果结构。
   */
  probe.resolveDate = async ({
    samples = [],
    empties = [],
    target,
    maxProbes = 60,
    probeWindow = 1,
  }) => {
    const wait = Math.max(0, gapMs - (Date.now() - lastFinished));
    if (wait) await sleep(wait);
    try {
      const result = await evaluate(
        buildResolveDateSource({
          samples,
          empties,
          target,
          maxProbes,
          gapMs,
          probeWindow,
        }),
      );
      lastFinished = Date.now();
      requestCount += result?.requestCount ?? 0;
      return result;
    } catch (error) {
      lastFinished = Date.now();
      return {
        status: 'error',
        before: null,
        after: null,
        requestCount: 0,
        errors: [],
        fatal: {
          kind: 'driver',
          message: sanitizeMessage(error?.message ?? error),
          fatal: true,
        },
        unresolved: null,
        probed: [],
      };
    }
  };
  return probe;
}
