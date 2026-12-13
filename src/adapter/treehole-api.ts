import type { DateProbePost } from '../core/date-page-probe';
import type { HotPost } from '../core/model';

export interface HistoryPost extends DateProbePost {
  /** Original API record for the site's own list normalization and renderer. */
  native?: Record<string, unknown>;
  content: string;
  replies: string[];
  replyCount: number;
}

export const HISTORY_PAGE_SIZE = 10;
const ORIGIN = 'https://treehole.pku.edu.cn';
const LIST_PATH = '/chapi/api/v3/hole/list_comments';

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

// The site's list endpoint returns { code: 20000, data: { list: [...] } }.
// Treat changed schemas and application errors as errors, never as an empty page.
export function parseHistoryResponse(value: unknown): HistoryPost[] {
  const response = record(value);
  if (response?.code !== 20000) {
    if (response?.code === 42901) {
      throw new Error('请求过于频繁，已停止加载，请稍后重试');
    }
    throw new Error(
      typeof response?.message === 'string'
        ? response.message
        : '原站列表接口返回异常，请刷新树洞页面后重试',
    );
  }
  const list = record(response.data)?.list;
  if (!Array.isArray(list)) throw new Error('原站列表数据格式已变化，无法定位日期');
  return list.map((item: unknown) => {
    const post = record(item);
    const pid = Number(post?.pid);
    const timestamp = Number(post?.timestamp);
    if (
      !Number.isSafeInteger(pid) ||
      pid <= 0 ||
      !Number.isFinite(timestamp) ||
      timestamp <= 0 ||
      !Number.isFinite(new Date(timestamp * 1000).getTime()) ||
      typeof post?.text !== 'string'
    )
      throw new Error('原站帖子数据格式已变化，无法定位日期');
    if (post.comment_list != null && !Array.isArray(post.comment_list)) {
      throw new Error('原站回复数据格式已变化');
    }
    const replies = ((post.comment_list ?? []) as unknown[]).map((item) => {
      const reply = record(item);
      if (typeof reply?.text !== 'string') throw new Error('原站回复数据格式已变化');
      return reply.text;
    });
    return {
      native: post!,
      pid,
      timestamp,
      isTop: post.is_top === true || String(post.is_top) === '1',
      content: post.text,
      replies,
      replyCount: Math.max(replies.length, Number(post.reply) || 0),
    };
  });
}

export function historyPostUrl(pid: number): string {
  return `${ORIGIN}/ch/web/postDetail?pid=${pid}`;
}

export async function fetchHistoryPage(
  page: number,
  signal: AbortSignal,
  probeOnly = false,
  pid?: number,
): Promise<HistoryPost[]> {
  if (!Number.isSafeInteger(page) || page < 1) throw new Error('无效页码');
  if (pid !== undefined && (!Number.isSafeInteger(pid) || pid < 1))
    throw new Error('无效洞号');
  if (location.origin !== ORIGIN) throw new Error('请在北大树洞原站使用日期定位');
  signal.throwIfAborted();
  // Use the current site's login in memory only. Never copy it to extension storage
  // or send it through page messages. Content-script fetch uses the page's origin.
  const token = localStorage.getItem('token');
  if (!token) throw new Error('请先登录北大树洞，再重试日期定位');
  const url = new URL(probeOnly ? '/chapi/api/v3/hole/list' : LIST_PATH, ORIGIN);
  url.search = new URLSearchParams({
    page: String(page),
    limit: String(HISTORY_PAGE_SIZE),
    comment_limit: '10',
    comment_stream: '1',
  }).toString();
  if (probeOnly) {
    url.searchParams.delete('comment_limit');
    url.searchParams.delete('comment_stream');
  }
  if (pid !== undefined) url.searchParams.set('pid', String(pid));
  const response = await fetch(url, {
    signal,
    credentials: 'include',
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${token}`,
      uuid: localStorage.getItem('pku-uuid') || '94B7DB0A74D347E7A6B29AE9569079AC',
      userAgent: localStorage.getItem('isApp') === '1' ? 'pku_web_inapp' : 'pku_web',
      Accept: 'application/json',
    },
  });
  if (response.status === 401 || response.status === 403) {
    throw new Error('登录已过期或访问受限，请在原站完成登录或验证后重试');
  }
  if (response.status === 429) throw new Error('请求过于频繁，已停止加载，请稍后重试');
  if (!response.ok) throw new Error(`原站请求失败（${response.status}），请稍后重试`);
  const posts = parseHistoryResponse(await response.json());
  if (pid !== undefined && (posts.length > 1 || posts.some((post) => post.pid !== pid)))
    throw new Error('原站洞号定位接口发生变化，已停止加载');
  return posts;
}

export async function fetchHistoryByPid(
  pid: number,
  signal: AbortSignal,
  probeOnly = false,
): Promise<HistoryPost | null> {
  return (await fetchHistoryPage(1, signal, probeOnly, pid))[0] ?? null;
}

export function fetchHistoryProbePage(
  page: number,
  signal: AbortSignal,
): Promise<HistoryPost[]> {
  return fetchHistoryPage(page, signal, true);
}

export interface DailyHotPosts {
  byLikes: HotPost[];
  byReplies: HotPost[];
  byFavorites: HotPost[];
}

export async function fetchDailyHotPosts(
  signal: AbortSignal,
  now = new Date(),
  fetchPage: typeof fetchHistoryProbePage = fetchHistoryProbePage,
): Promise<DailyHotPosts> {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const fromTimestamp = start.getTime() / 1000;
  const endTimestamp = end.getTime() / 1000;
  const today = new Map<
    number,
    {
      pid: number;
      content: string;
      timestamp: number;
      likeCount: number;
      replyCount: number;
      favoriteCount: number;
    }
  >();

  for (let page = 1; ; page += 1) {
    const batch = await fetchPage(page, signal);
    signal.throwIfAborted();
    if (!batch.length) break;
    let reachedPreviousDay = false;
    for (const post of batch) {
      if (!post.isTop && post.timestamp < fromTimestamp) reachedPreviousDay = true;
      if (post.timestamp < fromTimestamp || post.timestamp >= endTimestamp) continue;
      const likeCount = Number(post.native?.praise_num);
      if (!Number.isSafeInteger(likeCount) || likeCount < 0) {
        throw new Error('原站点赞数据格式已变化，无法生成今日热帖');
      }
      const favoriteCount = Number(post.native?.likenum);
      if (!Number.isSafeInteger(favoriteCount) || favoriteCount < 0) {
        throw new Error('原站收藏数据格式已变化，无法生成今日热帖');
      }
      today.set(post.pid, {
        pid: post.pid,
        content: post.content,
        timestamp: post.timestamp,
        likeCount,
        replyCount: post.replyCount,
        favoriteCount,
      });
    }
    if (reachedPreviousDay) break;
  }

  const posts = [...today.values()];
  const rankedPosts = (
    metric: 'likeCount' | 'replyCount' | 'favoriteCount',
  ): HotPost[] =>
    [...posts]
      .sort(
        (left, right) =>
          right[metric] - left[metric] ||
          right.timestamp - left.timestamp ||
          right.pid - left.pid,
      )
      .slice(0, 10)
      .map(({ pid, content }) => ({ pid, content }));
  return {
    byLikes: rankedPosts('likeCount'),
    byReplies: rankedPosts('replyCount'),
    byFavorites: rankedPosts('favoriteCount'),
  };
}
