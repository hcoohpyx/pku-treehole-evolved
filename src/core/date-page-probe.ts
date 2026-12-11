export interface DateProbePost {
  pid: number;
  timestamp: number;
  isTop?: boolean;
}

export interface DateProbeMatch<T extends DateProbePost = DateProbePost> {
  pid: number;
  timestamp: number;
  page: number;
  post: T;
}

export interface DateProbePageSummary {
  page: number;
  relation: 'newer' | 'overlap' | 'older' | 'empty';
  postCount: number;
  newest: number | null;
  oldest: number | null;
}

export interface DatePageProbeOptions<T extends DateProbePost = DateProbePost> {
  dateFrom: string;
  dateTo: string;
  fetchPage: (page: number) => Promise<T[]>;
  maxRequests?: number;
  requestDelayMs?: number;
  requestTimeoutMs?: number;
  adjacentPages?: number;
}

export interface DatePageProbeResult<T extends DateProbePost = DateProbePost> {
  dateFrom: string;
  dateTo: string;
  fromTimestamp: number;
  endExclusive: number;
  reason: 'match' | 'no-matches' | 'request-limit';
  complete: boolean;
  matchedPage: number | null;
  matches: DateProbeMatch<T>[];
  requestCount: number;
  pages: DateProbePageSummary[];
}

interface PageRecord<T extends DateProbePost> extends DateProbePageSummary {
  posts: T[];
}

class RequestLimit extends Error {}

function parseLocalDate(value: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error(`无效日期：${value}`);

  const [, year, month, day] = match;
  const date = new Date(0);
  date.setFullYear(Number(year), Number(month) - 1, Number(day));
  date.setHours(0, 0, 0, 0);
  if (
    date.getFullYear() !== Number(year) ||
    date.getMonth() !== Number(month) - 1 ||
    date.getDate() !== Number(day)
  ) {
    throw new Error(`无效日期：${value}`);
  }
  return date;
}

function toSeconds(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}

export async function probeDatePages<T extends DateProbePost>(
  options: DatePageProbeOptions<T>,
): Promise<DatePageProbeResult<T>> {
  const fromDate = parseLocalDate(options.dateFrom);
  const toDate = parseLocalDate(options.dateTo);
  const fromTimestamp = toSeconds(fromDate);
  const endDate = new Date(toDate);
  endDate.setDate(endDate.getDate() + 1);
  const endExclusive = toSeconds(endDate);
  if (endExclusive <= fromTimestamp) throw new Error('开始日期不能晚于结束日期');

  const maxRequests = options.maxRequests ?? 32;
  const requestDelayMs = options.requestDelayMs ?? 0;
  const requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
  const adjacentPages = options.adjacentPages ?? 1;
  if (!Number.isInteger(maxRequests) || maxRequests < 1) {
    throw new Error('maxRequests 必须是正整数');
  }
  if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 1) {
    throw new Error('requestTimeoutMs 必须是正整数');
  }
  if (!Number.isInteger(adjacentPages) || adjacentPages < 0) {
    throw new Error('adjacentPages 必须是非负整数');
  }

  const cache = new Map<number, PageRecord<T>>();
  const pages: DateProbePageSummary[] = [];
  let requestCount = 0;

  function relationFor(posts: T[]): DateProbePageSummary['relation'] {
    if (posts.length === 0) return 'empty';
    const timeline = posts.filter(
      (post) => !post.isTop && Number.isFinite(post.timestamp),
    );
    if (timeline.length === 0) return 'overlap';

    const timestamps = timeline.map((post) => post.timestamp);
    if (Math.min(...timestamps) >= endExclusive) return 'newer';
    if (Math.max(...timestamps) < fromTimestamp) return 'older';
    return 'overlap';
  }

  async function readPage(page: number): Promise<PageRecord<T>> {
    const cached = cache.get(page);
    if (cached) return cached;
    if (requestCount >= maxRequests) throw new RequestLimit();
    if (requestCount > 0 && requestDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, requestDelayMs));
    }

    requestCount += 1;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const posts = await Promise.race([
      options.fetchPage(page),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error(`第 ${page} 页等待超过 ${requestTimeoutMs}ms`)),
          requestTimeoutMs,
        );
      }),
    ]).finally(() => clearTimeout(timeout));
    const timeline = posts.filter(
      (post) => !post.isTop && Number.isFinite(post.timestamp),
    );
    const timestamps = timeline.map((post) => post.timestamp);
    const record: PageRecord<T> = {
      page,
      posts,
      relation: relationFor(posts),
      postCount: posts.length,
      newest: timestamps.length > 0 ? Math.max(...timestamps) : null,
      oldest: timestamps.length > 0 ? Math.min(...timestamps) : null,
    };
    cache.set(page, record);
    pages.push({
      page: record.page,
      relation: record.relation,
      postCount: record.postCount,
      newest: record.newest,
      oldest: record.oldest,
    });
    return record;
  }

  function collectMatches(): DateProbeMatch<T>[] {
    const matches = new Map<number, DateProbeMatch<T>>();
    for (const record of cache.values()) {
      for (const post of record.posts) {
        // 置顶帖固定出现在第 1 页，不代表时间线位置，不能作为日期命中。
        if (post.isTop) continue;
        if (post.timestamp >= fromTimestamp && post.timestamp < endExclusive) {
          matches.set(post.pid, {
            pid: post.pid,
            timestamp: post.timestamp,
            page: record.page,
            post,
          });
        }
      }
    }
    return [...matches.values()].sort(
      (left, right) => right.timestamp - left.timestamp || right.pid - left.pid,
    );
  }

  function finish(reason: DatePageProbeResult['reason']): DatePageProbeResult<T> {
    const matches = collectMatches();
    const matchedPage =
      matches.length > 0 ? Math.min(...matches.map((match) => match.page)) : null;
    return {
      dateFrom: options.dateFrom,
      dateTo: options.dateTo,
      fromTimestamp,
      endExclusive,
      reason: matches.length > 0 ? 'match' : reason,
      complete: matches.length > 0 || reason === 'no-matches',
      matchedPage,
      matches,
      requestCount,
      pages,
    };
  }

  try {
    let newerPage = 0;
    let candidatePage = 1;
    while ((await readPage(candidatePage)).relation === 'newer') {
      newerPage = candidatePage;
      candidatePage *= 2;
    }

    while (candidatePage - newerPage > 1) {
      const middle = Math.floor((newerPage + candidatePage) / 2);
      if ((await readPage(middle)).relation === 'newer') newerPage = middle;
      else candidatePage = middle;
    }

    let currentPage = candidatePage;
    while (currentPage >= 1) {
      const record = await readPage(currentPage);
      if (collectMatches().length > 0) {
        const firstNeighbor = Math.max(1, currentPage - adjacentPages);
        const lastNeighbor = currentPage + adjacentPages;
        for (let page = firstNeighbor; page <= lastNeighbor; page += 1) {
          await readPage(page);
        }
        return finish('match');
      }
      if (record.relation === 'older' || record.relation === 'empty') {
        return finish('no-matches');
      }
      currentPage += 1;
    }
    return finish('no-matches');
  } catch (error) {
    if (error instanceof RequestLimit) return finish('request-limit');
    throw error;
  }
}
