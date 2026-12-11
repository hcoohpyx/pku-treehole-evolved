import { probeDatePages } from './date-page-probe';
import type { DateProbePost } from './date-page-probe';
import { toLocalDateKey } from './text';

export interface DateRangeSearchOptions<T extends DateProbePost> {
  dateFrom: string;
  dateTo: string;
  fetchPage: (page: number) => Promise<T[]>;
  /** 定位阶段的请求上限；树洞约数十万页，倍增加二分约需 40 次。 */
  maxLocateRequests?: number;
  requestDelayMs?: number;
  requestTimeoutMs?: number;
  now?: Date;
}

export type DateRangeSearchStatus = 'found' | 'not-found' | 'request-limit';

const EARLIEST_DATE = '1970-01-01';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 补全缺省的日期边界：未填开始日期视为不限，未填结束日期视为今天。 */
export function resolveDateRange(
  dateFrom: string,
  dateTo: string,
  now = new Date(),
): { dateFrom: string; dateTo: string } {
  return {
    dateFrom: dateFrom || EARLIEST_DATE,
    dateTo: dateTo || toLocalDateKey(now),
  };
}

export class DateRangeCursor<T extends DateProbePost> {
  private readonly byPid = new Map<number, T>();

  constructor(
    readonly status: DateRangeSearchStatus,
    readonly fromTimestamp: number,
    readonly endExclusive: number,
    private nextPageNumber: number,
    private done: boolean,
    public requestCount: number,
    private readonly fetchPage: (page: number) => Promise<T[]>,
    private readonly requestDelayMs: number,
    initial: T[],
  ) {
    this.addPosts(initial);
  }

  get matches(): T[] {
    return [...this.byPid.values()].sort(
      (left, right) => right.timestamp - left.timestamp || right.pid - left.pid,
    );
  }

  get exhausted(): boolean {
    return this.done;
  }

  get nextPage(): number {
    return this.nextPageNumber;
  }

  private addPosts(posts: T[]): number {
    let added = 0;
    for (const post of posts) {
      if (post.isTop) continue;
      if (post.timestamp < this.fromTimestamp || post.timestamp >= this.endExclusive) {
        continue;
      }
      if (!this.byPid.has(post.pid)) added += 1;
      this.byPid.set(post.pid, post);
    }
    return added;
  }

  /** 继续向更早的页读取，直到读够 pageCount 页或越过开始日期。 */
  async loadMore(pageCount = 5): Promise<number> {
    let added = 0;
    for (let index = 0; index < pageCount && !this.done; index += 1) {
      if (index > 0 && this.requestDelayMs > 0) await sleep(this.requestDelayMs);
      const page = this.nextPageNumber;
      const posts = await this.fetchPage(page);
      this.requestCount += 1;
      this.nextPageNumber = page + 1;
      added += this.addPosts(posts);
      const timeline = posts.filter((post) => !post.isTop);
      if (
        timeline.length === 0 ||
        Math.min(...timeline.map((post) => post.timestamp)) < this.fromTimestamp
      ) {
        this.done = true;
      }
    }
    return added;
  }
}

export async function searchDateRange<T extends DateProbePost>(
  options: DateRangeSearchOptions<T>,
): Promise<DateRangeCursor<T>> {
  const range = resolveDateRange(options.dateFrom, options.dateTo, options.now);
  const requestDelayMs = options.requestDelayMs ?? 300;
  const fetched = new Map<number, T[]>();
  const fetchPage = async (page: number) => {
    const posts = await options.fetchPage(page);
    fetched.set(page, posts);
    return posts;
  };

  const result = await probeDatePages({
    ...range,
    fetchPage,
    maxRequests: options.maxLocateRequests ?? 60,
    requestDelayMs,
    requestTimeoutMs: options.requestTimeoutMs ?? 15_000,
    adjacentPages: 1,
  });

  const status: DateRangeSearchStatus =
    result.reason === 'match'
      ? 'found'
      : result.reason === 'no-matches'
        ? 'not-found'
        : 'request-limit';
  // 倍增阶段可能已读过远处的页；只从命中页开始的连续已读区间之后继续，避免跳页。
  const readPages = new Set(result.pages.map((page) => page.page));
  let lastPage = result.matchedPage ?? 0;
  if (lastPage > 0) {
    while (readPages.has(lastPage + 1)) lastPage += 1;
  }
  const last = result.pages.find((page) => page.page === lastPage);
  const done =
    status !== 'found' ||
    !last ||
    last.relation === 'empty' ||
    last.relation === 'older' ||
    (last.oldest !== null && last.oldest < result.fromTimestamp);

  return new DateRangeCursor(
    status,
    result.fromTimestamp,
    result.endExclusive,
    lastPage + 1,
    done,
    result.requestCount,
    options.fetchPage,
    requestDelayMs,
    result.matches.map((match) => match.post),
  );
}
