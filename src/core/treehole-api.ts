import type { DateProbePost } from './date-page-probe';
import { normalizeContent, toLocalDateKey } from './text';

/** 树洞网页版列表接口；路径与请求头取自原站前端 index-13c46736.js。 */
export const TREEHOLE_LIST_ENDPOINT = '/chapi/api/v3/hole/list_comments';
export const TREEHOLE_PAGE_SIZE = 10;
const REPLY_LIMIT = 10;
const FALLBACK_UUID = '94B7DB0A74D347E7A6B29AE9569079AC';
const SUCCESS_CODE = 20000;

export interface RemoteTreeholePost extends DateProbePost {
  id: string;
  isTop: boolean;
  content: string;
  publishedAt: string;
  replyTexts: string[];
  replyCount: number;
}

export class TreeholeApiError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = 'TreeholeApiError';
  }
}

export interface TreeholeApiEnvironment {
  fetch: typeof fetch;
  origin: string;
  getItem: (key: string) => string | null;
  getCookie: () => string;
}

export function browserApiEnvironment(): TreeholeApiEnvironment {
  return {
    fetch: (input, init) => window.fetch(input, init),
    origin: window.location.origin,
    getItem: (key) => window.localStorage.getItem(key),
    getCookie: () => document.cookie,
  };
}

function readCookie(cookie: string, name: string): string | null {
  for (const part of cookie.split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return decodeURIComponent(value.join('='));
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function formatTimestamp(timestamp: number): string {
  const date = new Date(timestamp * 1000);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${toLocalDateKey(date)} ${hours}:${minutes}`;
}

export function parseRemotePost(raw: unknown): RemoteTreeholePost | null {
  if (!isRecord(raw)) return null;
  const pid = Number(raw.pid);
  const timestamp = Number(raw.timestamp);
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isFinite(timestamp)) {
    return null;
  }

  const comments = Array.isArray(raw.comment_list) ? raw.comment_list : [];
  const replyTexts = comments.filter(isRecord).map((comment) => {
    const text = normalizeContent(typeof comment.text === 'string' ? comment.text : '');
    const name = typeof comment.name_tag === 'string' ? comment.name_tag.trim() : '';
    return name ? `[${name}] ${text}` : text;
  });
  const replyCount = Number(raw.reply);

  return {
    pid,
    id: String(pid),
    timestamp,
    isTop: String(raw.is_top) === '1',
    content: normalizeContent(typeof raw.text === 'string' ? raw.text : ''),
    publishedAt: formatTimestamp(timestamp),
    replyTexts,
    replyCount: Number.isFinite(replyCount) ? replyCount : replyTexts.length,
  };
}

function apiErrorFor(body: Record<string, unknown>): TreeholeApiError {
  const code = Number(body.code);
  const message = typeof body.message === 'string' ? body.message : '';
  if (code === 42901)
    return new TreeholeApiError('树洞提示请求过于频繁，请稍后重试', code);
  if (code === 40002) {
    return new TreeholeApiError('树洞要求身份验证，请先在原页面完成验证', code);
  }
  return new TreeholeApiError(message || `树洞接口返回错误（${code}）`, code);
}

export function createTreeholeApi(env: TreeholeApiEnvironment) {
  return {
    async fetchPostPage(
      page: number,
      signal?: AbortSignal,
    ): Promise<RemoteTreeholePost[]> {
      if (!Number.isSafeInteger(page) || page < 1) throw new Error(`无效页码：${page}`);
      const token = env.getItem('token') ?? readCookie(env.getCookie(), 'pku_token');
      if (!token) throw new TreeholeApiError('未检测到树洞登录状态，请先登录');

      const url = new URL(TREEHOLE_LIST_ENDPOINT, env.origin);
      url.search = new URLSearchParams({
        page: String(page),
        limit: String(TREEHOLE_PAGE_SIZE),
        comment_limit: String(REPLY_LIMIT),
        comment_stream: '1',
      }).toString();

      const response = await env.fetch(url.toString(), {
        method: 'GET',
        credentials: 'include',
        signal,
        headers: {
          Accept: 'application/json, text/plain, */*',
          Authorization: `Bearer ${token}`,
          uuid: env.getItem('pku-uuid') || FALLBACK_UUID,
          userAgent: 'pku_web',
        },
      });
      if (response.status === 401) {
        throw new TreeholeApiError('树洞登录已过期，请刷新页面重新登录', 401);
      }
      if (!response.ok) {
        throw new TreeholeApiError(`树洞接口请求失败（HTTP ${response.status}）`);
      }

      const body: unknown = await response.json();
      if (!isRecord(body)) throw new TreeholeApiError('树洞接口返回了无法识别的数据');
      if (Number(body.code) !== SUCCESS_CODE) throw apiErrorFor(body);
      const list = isRecord(body.data) ? body.data.list : undefined;
      if (!Array.isArray(list)) throw new TreeholeApiError('树洞接口未返回帖子列表');
      return list
        .map(parseRemotePost)
        .filter((post): post is RemoteTreeholePost => post !== null);
    },
  };
}

export type TreeholeApi = ReturnType<typeof createTreeholeApi>;
