import type { DateProbePost } from './date-page-probe';

export interface DateHistoryProgress {
  phase: 'locating' | 'loading';
  page: number;
  requestCount: number;
  /** Completed portion of this batch (0–100 in steps of 10), not the entire date range.
   * Null while locating: the number of required probes is not known yet. */
  batchProgress: number | null;
}

export interface DateHistoryOptions<T extends DateProbePost> {
  dateFrom: string;
  dateTo: string;
  fetchPage: (page: number, signal: AbortSignal) => Promise<T[]>;
  /** Lightweight timeline with identical pagination, used only for locating. */
  fetchProbePage?: (page: number, signal: AbortSignal) => Promise<T[]>;
  /** Limit extrapolation from a short recent sample, not verified brackets. */
  maxExtrapolationPages?: number;
  requestDelayMs?: number;
  requestTimeoutMs?: number;
  maxLocateRequests?: number;
  onProgress?: (info: DateHistoryProgress) => void;
  /** Incremental validated previews. Final results still include these posts;
   * consumers should upsert/deduplicate by PID. Never called for unvalidated pages. */
  onPosts?: (posts: T[]) => void;
}

export interface DateHistoryResult<T extends DateProbePost> {
  posts: T[];
  complete: boolean;
  requestCount: number;
}

interface PageRecord<T> {
  page: number;
  posts: T[];
  newest: number | null;
  oldest: number | null;
  reliable: boolean;
  normalTimes: Map<number, number>;
}

// Stay within signed 32-bit page parameters and browser timer limits.
const MAX_PAGE = 2_147_483_647;
const MAX_TIMER_MS = 2_147_483_647;
const SECONDS_PER_DAY = 86_400;
const MAX_CALIBRATION_DISTANCE = 512;

export function parseDate(value: string): Date | undefined {
  if (!value.trim()) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(value);
  if (!match) throw new RangeError(`无效日期：${value}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(hour, minute, 0, 0);
  if (
    year < 1 ||
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    throw new RangeError(`无效日期：${value}`);
  }
  return date;
}

export function parseDateEnd(value: string): Date | undefined {
  const end = parseDate(value);
  if (!end) return undefined;
  if (value.includes('T')) end.setMinutes(end.getMinutes() + 1);
  else end.setDate(end.getDate() + 1);
  return end;
}

function requireInteger(name: string, value: number, min: number, max: number) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`${name}必须是 ${min} 至 ${max} 之间的整数`);
  }
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('日期历史加载已取消', 'AbortError');
}

function checkAbort(signal: AbortSignal): void {
  if (signal.aborted) throw abortReason(signal);
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  checkAbort(signal);
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Reads a descending, unfiltered timeline using local calendar dates, optional
 * minute-precise times and Unix timestamps in seconds. Blank bounds are
 * unbounded; a date-only end includes that day and a timed end includes that
 * minute. Ambiguous/unordered ordinary timestamps reject rather than silently
 * scanning the entire history. During loading, all-pinned pages continue without
 * a time bound; during locating they are ambiguous. Shared PIDs are excluded
 * from cross-page order checks.
 */
export class DateHistorySession<T extends DateProbePost> {
  private readonly fromTimestamp: number;
  private readonly endExclusive: number;
  private readonly fetchPage: DateHistoryOptions<T>['fetchPage'];
  private readonly fetchProbePage: DateHistoryOptions<T>['fetchProbePage'];
  private readonly maxExtrapolationPages: number;
  private readonly onProgress: DateHistoryOptions<T>['onProgress'];
  private readonly onPosts: DateHistoryOptions<T>['onPosts'];
  private readonly previewed = new Set<number>();
  private readonly requestDelayMs: number;
  private readonly requestTimeoutMs: number;
  private readonly maxLocateRequests: number;
  private readonly locateCache = new Map<number, PageRecord<T>>();
  private readonly pending = new Map<number, T>();
  private readonly delivered = new Set<number>();
  private requestCount = 0;
  private locateRequests = 0;
  private batchProgress = 0;
  private lastRequestFinished: number | undefined;
  private nextPage: number | undefined;
  private lastPage: PageRecord<T> | undefined;
  private complete = false;
  private busy = false;

  constructor(options: DateHistoryOptions<T>) {
    const from = parseDate(options.dateFrom);
    const to = parseDateEnd(options.dateTo);
    if (from && to && from.getTime() >= to.getTime()) {
      throw new RangeError('开始日期不能晚于结束日期');
    }
    this.fromTimestamp = from ? from.getTime() / 1000 : -Infinity;
    this.endExclusive = to ? to.getTime() / 1000 : Infinity;
    this.fetchPage = options.fetchPage;
    this.fetchProbePage = options.fetchProbePage;
    this.maxExtrapolationPages = options.maxExtrapolationPages ?? MAX_PAGE;
    requireInteger('外推步长', this.maxExtrapolationPages, 1, MAX_PAGE);
    this.onProgress = options.onProgress;
    this.onPosts = options.onPosts;
    this.requestDelayMs = options.requestDelayMs ?? 500;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 12_000;
    this.maxLocateRequests = options.maxLocateRequests ?? 64;
    requireInteger('请求间隔（requestDelayMs）', this.requestDelayMs, 0, MAX_TIMER_MS);
    requireInteger(
      '请求超时（requestTimeoutMs）',
      this.requestTimeoutMs,
      1,
      MAX_TIMER_MS,
    );
    requireInteger(
      '定位请求上限（maxLocateRequests）',
      this.maxLocateRequests,
      1,
      Number.MAX_SAFE_INTEGER,
    );
  }

  get isLocated(): boolean {
    return this.nextPage !== undefined;
  }

  /**
   * Returns only undelivered matches (including matches buffered while locating).
   * Advances at most maxPages fresh pages. After each next-page fetch, rereads the
   * previous page before committing the cursor, covering adjacent left drift.
   * Also overlaps once on continuation: at most 2 * maxPages + 1 loading requests.
   * Counts include failed requests and are cumulative. Rejections retain buffered
   * posts and the cursor. The locate budget resets per call; cached probes survive
   * request failures. Concurrent calls reject; limits never imply completion.
   */
  async loadMore(signal: AbortSignal, maxPages = 5): Promise<DateHistoryResult<T>> {
    if (this.busy) throw new Error('日期历史正在加载，请等待当前请求完成');
    requireInteger('每批页数（maxPages）', maxPages, 1, MAX_PAGE);
    checkAbort(signal);
    this.busy = true;
    this.locateRequests = 0;
    this.batchProgress = 0;
    try {
      if (this.nextPage === undefined) await this.locate(signal);
      if (!this.complete && this.lastPage) {
        const overlap = await this.readPage(this.lastPage.page, 'loading', signal);
        this.consume(overlap);
        this.preview(overlap.posts, signal);
      }
      for (let index = 0; index < maxPages && !this.complete; index += 1) {
        const record = await this.readPage(this.nextPage!, 'loading', signal);
        const previous = this.lastPage
          ? await this.readPage(this.lastPage.page, 'loading', signal)
          : undefined;
        // Both reads buffer matches before validation. If the overlap fails or
        // is cancelled, the uncommitted next page and its matches survive retry.
        if (previous) this.assertReliable(previous, true);
        this.consume(record, previous);
        this.preview([...record.posts, ...(previous?.posts ?? [])], signal);
        // Overlap reads do not advance progress; count only committed fresh pages.
        // Report in 10% steps, rounding down so pending work is never shown as done.
        this.batchProgress = Math.floor(((index + 1) * 10) / maxPages) * 10;
      }
      checkAbort(signal);
      const posts = [...this.pending.values()].sort(
        (left, right) => right.timestamp - left.timestamp || right.pid - left.pid,
      );
      for (const post of posts) this.delivered.add(post.pid);
      this.pending.clear();
      return { posts, complete: this.complete, requestCount: this.requestCount };
    } finally {
      this.busy = false;
    }
  }

  private remember(posts: T[]): void {
    for (const post of posts) {
      if (
        Number.isFinite(post.timestamp) &&
        post.timestamp >= this.fromTimestamp &&
        post.timestamp < this.endExclusive &&
        !this.delivered.has(post.pid)
      ) {
        this.pending.set(post.pid, post);
      }
    }
  }

  private preview(posts: T[], signal: AbortSignal): void {
    checkAbort(signal);
    if (!this.onPosts) return;
    const matches = [...new Map(posts.map((post) => [post.pid, post])).values()]
      .filter((post) => this.pending.has(post.pid) && !this.previewed.has(post.pid))
      .sort((left, right) => right.timestamp - left.timestamp || right.pid - left.pid);
    if (!matches.length) return;
    this.onPosts(matches);
    for (const post of matches) this.previewed.add(post.pid);
  }

  private summarize(page: number, posts: T[]): PageRecord<T> {
    let newest: number | null = null;
    let oldest: number | null = null;
    let previous: number | null = null;
    let reliable = true;
    const normalTimes = new Map<number, number>();
    for (const post of posts) {
      if (post.isTop) continue;
      if (!Number.isFinite(post.timestamp)) {
        reliable = false;
        continue;
      }
      if (normalTimes.has(post.pid)) continue;
      normalTimes.set(post.pid, post.timestamp);
      if (previous !== null && post.timestamp > previous) reliable = false;
      newest = newest === null ? post.timestamp : Math.max(newest, post.timestamp);
      oldest = oldest === null ? post.timestamp : Math.min(oldest, post.timestamp);
      previous = post.timestamp;
    }
    return {
      page,
      posts,
      newest,
      oldest,
      reliable: posts.length === 0 || (reliable && newest !== null),
      normalTimes,
    };
  }

  private async readPage(
    page: number,
    phase: DateHistoryProgress['phase'],
    signal: AbortSignal,
  ): Promise<PageRecord<T>> {
    checkAbort(signal);
    requireInteger('页码', page, 1, MAX_PAGE);
    if (phase === 'locating') {
      const cached = this.locateCache.get(page);
      if (cached) return cached;
      if (this.locateRequests >= this.maxLocateRequests) {
        throw new RangeError(
          `日期定位已达到本次请求上限（${this.maxLocateRequests} 次），请重试加载`,
        );
      }
    }
    if (this.lastRequestFinished !== undefined) {
      await delay(
        this.requestDelayMs - (Date.now() - this.lastRequestFinished),
        signal,
      );
    }
    checkAbort(signal);
    const controller = new AbortController();
    let interrupt!: (reason: unknown) => void;
    const interrupted = new Promise<never>((_, reject) => {
      interrupt = reject;
    });
    const onAbort = () => {
      const reason = abortReason(signal);
      interrupt(reason);
      controller.abort(reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      const error = new DOMException(
        `第 ${page} 页等待超过 ${this.requestTimeoutMs}ms，请稍后重试`,
        'TimeoutError',
      );
      interrupt(error);
      controller.abort(error);
    }, this.requestTimeoutMs);
    this.requestCount += 1;
    if (phase === 'locating') this.locateRequests += 1;
    try {
      const fetching = Promise.resolve().then(() => {
        this.onProgress?.({
          phase,
          page,
          requestCount: this.requestCount,
          batchProgress: phase === 'loading' ? this.batchProgress : null,
        });
        checkAbort(controller.signal);
        return (
          phase === 'locating' && this.fetchProbePage
            ? this.fetchProbePage
            : this.fetchPage
        )(page, controller.signal);
      });
      const posts = await Promise.race([fetching, interrupted]);
      checkAbort(signal);
      // Lightweight probes must never replace complete posts or be displayed.
      if (phase !== 'locating' || !this.fetchProbePage) this.remember(posts);
      const record = this.summarize(page, posts);
      if (phase === 'locating') this.locateCache.set(page, record);
      return record;
    } catch (error) {
      controller.abort(error);
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      this.lastRequestFinished = Date.now();
    }
  }

  private async locate(signal: AbortSignal): Promise<void> {
    let boundary = 1;
    if (this.endExclusive !== Infinity && (await this.isNewer(1, signal))) {
      let lower = this.locateCache.get(1)!;
      let upper: PageRecord<T> | undefined;
      let candidate = this.calibrationPage(lower);
      let extrapolations = 0;

      while (!upper) {
        const newer = await this.isNewer(candidate, signal);
        const record = this.locateCache.get(candidate)!;
        if (!newer) {
          upper = record;
          break;
        }
        const previous = lower;
        lower = record;
        if (lower.page === MAX_PAGE) {
          throw new RangeError('已达到安全页码上限，无法继续读取历史记录');
        }
        // Two measured pages give pages/day without assuming a particular posting
        // rate. Allow a couple of secant jumps, then double to guarantee progress
        // even when the recent rate says little about older history.
        const estimate = this.estimateBoundary(previous, lower);
        candidate =
          extrapolations < 2 && estimate !== null
            ? Math.min(
                MAX_PAGE,
                lower.page + this.maxExtrapolationPages,
                Math.max(lower.page + 1, estimate),
              )
            : Math.min(lower.page * 2, MAX_PAGE);
        extrapolations += 1;
      }

      let slowInterpolations = 0;
      let bisectOnly = false;
      while (upper.page - lower.page > 1) {
        const width = upper.page - lower.page;
        const estimate = this.estimateBoundary(lower, upper);
        const interpolate = estimate !== null && !bisectOnly;
        candidate = interpolate
          ? Math.max(lower.page + 1, Math.min(upper.page - 1, estimate))
          : lower.page + Math.floor(width / 2);
        if (await this.isNewer(candidate, signal))
          lower = this.locateCache.get(candidate)!;
        else upper = this.locateCache.get(candidate)!;
        // Unrestricted interpolation is fast near either endpoint. If two guesses
        // fail to halve the interval, keep bisecting the remaining bracket: no
        // repeated bad guesses across gaps, plateaus, or nonuniform posting rates.
        slowInterpolations =
          interpolate && upper.page - lower.page > width / 2
            ? slowInterpolations + 1
            : 0;
        if (slowInterpolations >= 2) bisectOnly = true;
      }
      boundary = upper.page;
    }
    this.nextPage = Math.max(1, boundary - 1);
    // Probes are snapshots. Always refresh sequential pages, including the boundary.
    this.locateCache.clear();
  }

  private calibrationPage(first: PageRecord<T>): number {
    const count = first.normalTimes.size;
    const span = (first.newest ?? 0) - (first.oldest ?? 0);
    if (count < 2 || span <= 0) return 2;
    // Within-page spacing only selects a calibration page; it is not trusted as
    // a long-term rate. Sample up to a day apart to reduce minute-by-minute noise,
    // or jump straight toward the target when it is closer than a day.
    const secondsPerPage = (span * count) / (count - 1);
    const targetDistance =
      Math.floor((first.oldest! - this.endExclusive) / secondsPerPage) + 1;
    const dayDistance = Math.ceil(SECONDS_PER_DAY / secondsPerPage);
    const distance = Math.min(targetDistance, dayDistance, MAX_CALIBRATION_DISTANCE);
    return Number.isFinite(distance) ? 1 + Math.max(1, distance) : 2;
  }

  private estimateBoundary(
    earlier: PageRecord<T>,
    later: PageRecord<T>,
  ): number | null {
    if (earlier.oldest === null || later.oldest === null) return null;
    const elapsed = earlier.oldest - later.oldest;
    if (elapsed <= 0) return null;
    const secondsPerPage = elapsed / (later.page - earlier.page);
    const estimate =
      earlier.page + (earlier.oldest - this.endExclusive) / secondsPerPage;
    // We seek the FIRST page with oldest < endExclusive (not <=).
    return Number.isFinite(estimate) ? Math.floor(estimate) + 1 : null;
  }

  private async isNewer(page: number, signal: AbortSignal): Promise<boolean> {
    const record = await this.readPage(page, 'locating', signal);
    try {
      this.assertReliable(record);
      for (const other of this.locateCache.values()) {
        if (other.page === page) continue;
        const [earlier, later] = other.page < page ? [other, record] : [record, other];
        this.assertOrder(earlier, later);
      }
    } catch (error) {
      // Contradictory snapshots cannot be reused on a manual retry. Buffered
      // matches are independent of these bounds and remain available.
      this.locateCache.clear();
      throw error;
    }
    return record.oldest !== null && record.oldest >= this.endExclusive;
  }

  private assertReliable(record: PageRecord<T>, allowPinned = false): void {
    if (
      !record.reliable &&
      !(allowPinned && record.posts.every((post) => post.isTop))
    ) {
      throw new Error(
        `第 ${record.page} 页的普通帖时间缺失、无效或乱序，无法安全读取日期历史，请稍后重试`,
      );
    }
  }

  private assertOrder(earlier: PageRecord<T>, later: PageRecord<T>): void {
    let oldestEarlier = Infinity;
    let newestLater = -Infinity;
    for (const [pid, time] of earlier.normalTimes) {
      if (!later.normalTimes.has(pid)) oldestEarlier = Math.min(oldestEarlier, time);
    }
    for (const [pid, time] of later.normalTimes) {
      if (!earlier.normalTimes.has(pid)) newestLater = Math.max(newestLater, time);
    }
    if (
      (earlier.posts.length === 0 && later.posts.length > 0) ||
      oldestEarlier < newestLater
    ) {
      throw new Error(
        `第 ${earlier.page} 页与第 ${later.page} 页的普通帖时间顺序异常，无法安全读取日期历史，请稍后重试`,
      );
    }
  }

  private consume(record: PageRecord<T>, previous?: PageRecord<T>): void {
    this.assertReliable(record, true);
    if (previous) this.assertOrder(previous, record);
    this.complete =
      record.posts.length === 0 ||
      (record.oldest !== null && record.oldest < this.fromTimestamp);
    this.lastPage = record;
    this.nextPage = record.page + 1;
  }
}
