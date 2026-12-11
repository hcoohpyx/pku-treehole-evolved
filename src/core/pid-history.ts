import {
  parseDate,
  type DateHistoryProgress,
  type DateHistoryResult,
} from './date-history';
import type { DateProbePost } from './date-page-probe';

interface Options<T extends DateProbePost> {
  dateFrom: string;
  dateTo: string;
  fetchLatest: (signal: AbortSignal) => Promise<T[]>;
  fetchByPid: (
    pid: number,
    signal: AbortSignal,
    probeOnly: boolean,
  ) => Promise<T | null>;
  onPosts?: (posts: T[]) => void;
  onProgress?: (progress: DateHistoryProgress) => void;
  requestDelayMs?: number;
  requestTimeoutMs?: number;
  maxLocateRequests?: number;
}

/** ID lookup avoids OFFSET pagination entirely. Missing IDs are only skipped
 * after an explicit successful empty lookup; time boundaries use real posts. */
export class PidHistorySession<T extends DateProbePost> {
  private readonly from: number;
  private readonly end: number;
  private lower = 0;
  private upper: number | undefined;
  private next: number | undefined;
  private readonly samples = new Map<number, T | null>();
  private readonly pending = new Map<number, T>();
  private lastLoaded: T | undefined;
  private requests = 0;
  private lastFinished = 0;
  private busy = false;
  private complete = false;
  private progress = 0;
  private slow = 0;

  constructor(private readonly options: Options<T>) {
    for (const value of [
      options.requestDelayMs ?? 500,
      options.requestTimeoutMs ?? 12000,
    ]) {
      if (!Number.isFinite(value) || value < 0) throw new Error('无效请求时间配置');
    }
    if (
      !Number.isSafeInteger(options.maxLocateRequests ?? 48) ||
      (options.maxLocateRequests ?? 48) < 1
    )
      throw new Error('无效定位请求上限');
    const from = parseDate(options.dateFrom);
    const end = parseDate(options.dateTo);
    if (from && end && from > end) throw new Error('开始日期不能晚于结束日期');
    if (end) end.setDate(end.getDate() + 1);
    this.from = from ? from.getTime() / 1000 : -Infinity;
    this.end = end ? end.getTime() / 1000 : Infinity;
  }

  get isLocated(): boolean {
    return this.next !== undefined;
  }

  private async request<R>(
    pid: number,
    phase: DateHistoryProgress['phase'],
    signal: AbortSignal,
    fn: (signal: AbortSignal) => Promise<R>,
  ): Promise<R> {
    signal.throwIfAborted();
    const wait = Math.max(
      0,
      (this.options.requestDelayMs ?? 500) - (Date.now() - this.lastFinished),
    );
    if (wait)
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer);
          reject(signal.reason);
        };
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', abort);
          resolve();
        }, wait);
        signal.addEventListener('abort', abort, { once: true });
      });
    signal.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(
      () => controller.abort(new Error(`洞号 ${pid || '首页'} 读取超时，请重试加载`)),
      this.options.requestTimeoutMs ?? 12000,
    );
    this.requests++;
    let rejectAbort: (() => void) | undefined;
    try {
      this.options.onProgress?.({
        phase,
        page: pid,
        requestCount: this.requests,
        batchProgress: phase === 'loading' ? this.progress : null,
      });
      const cancelled = new Promise<never>((_, reject) => {
        rejectAbort = () => reject(controller.signal.reason);
        controller.signal.addEventListener('abort', rejectAbort, { once: true });
      });
      controller.signal.throwIfAborted();
      const result = await Promise.race([fn(controller.signal), cancelled]);
      signal.throwIfAborted();
      return result;
    } finally {
      clearTimeout(timer);
      if (rejectAbort) controller.signal.removeEventListener('abort', rejectAbort);
      signal.removeEventListener('abort', abort);
      this.lastFinished = Date.now();
    }
  }

  private validate(post: T, pid = post.pid): void {
    if (
      !Number.isSafeInteger(post.pid) ||
      post.pid < 1 ||
      post.pid !== pid ||
      !Number.isFinite(post.timestamp) ||
      post.timestamp <= 0
    )
      throw new Error('洞号或时间数据异常，已停止历史加载');
    if (
      this.lastLoaded &&
      this.lastLoaded.pid > pid &&
      this.lastLoaded.timestamp < post.timestamp
    )
      throw new Error('洞号与时间顺序不一致，无法安全读取该日期');
    for (const [otherId, other] of this.samples) {
      if (
        other &&
        ((otherId < pid && other.timestamp > post.timestamp) ||
          (otherId > pid && other.timestamp < post.timestamp))
      )
        throw new Error('洞号与时间顺序不一致，无法安全定位该日期');
    }
  }

  private async locate(signal: AbortSignal): Promise<void> {
    const start = this.requests;
    if (this.upper === undefined) {
      const latest = await this.request(
        0,
        'locating',
        signal,
        this.options.fetchLatest,
      );
      if (!latest.length) throw new Error('原站未返回首页帖子，无法定位历史日期');
      const newest = [...latest].sort((a, b) => b.pid - a.pid)[0]!;
      this.validate(newest);
      this.samples.set(newest.pid, newest);
      if (newest.timestamp < this.end) {
        this.next = newest.pid;
        return;
      }
      this.upper = newest.pid;
    }
    while (this.upper! - this.lower > 1) {
      signal.throwIfAborted();
      if (this.requests - start >= (this.options.maxLocateRequests ?? 48))
        throw new Error(
          '洞号定位已达本批上限（可能存在连续缺号），点击重试加载可接着定位',
        );
      const width: number = this.upper! - this.lower;
      const a = this.samples.get(this.lower),
        b = this.samples.get(this.upper!);
      const previousError = Math.min(
        a ? Math.abs(this.end - a.timestamp) : Infinity,
        b ? Math.abs(b.timestamp - this.end) : Infinity,
      );
      let candidate: number = this.lower + Math.floor(width / 2);
      // Use the two nearest observed times, even if both lie on the same
      // side. A local secant avoids repeatedly interpolating against a remote
      // endpoint when historical posting rates differ by years.
      const nearest = [...this.samples.values()]
        .filter((post): post is T => post !== null)
        .sort(
          (x, y) => Math.abs(x.timestamp - this.end) - Math.abs(y.timestamp - this.end),
        );
      const x = nearest[0];
      const y = nearest.find((post) => x && post.timestamp !== x.timestamp);
      if (x && y && this.slow < 2) {
        const estimate = Math.floor(
          x.pid +
            ((this.end - x.timestamp) / (y.timestamp - x.timestamp)) * (y.pid - x.pid),
        );
        // Reject rather than clamp an extrapolation outside the known bracket.
        if (estimate > this.lower && estimate < this.upper!) candidate = estimate;
      }
      // A missing PID has no timestamp; never use it to move a time boundary.
      // Find the nearest untested ID, retaining all missing results on resume.
      let distance = 0;
      while (this.samples.has(candidate)) {
        distance++;
        const left = candidate - distance,
          right = candidate + distance;
        if (left > this.lower && !this.samples.has(left)) {
          candidate = left;
          break;
        }
        if (right < this.upper! && !this.samples.has(right)) {
          candidate = right;
          break;
        }
        if (left <= this.lower && right >= this.upper!) {
          this.next = this.lower;
          return;
        }
      }
      const post = await this.request(candidate, 'locating', signal, (s) =>
        this.options.fetchByPid(candidate, s, true),
      );
      if (post) this.validate(post, candidate);
      this.samples.set(candidate, post);
      if (!post) continue;
      if (post.timestamp < this.end) this.lower = candidate;
      else this.upper = candidate;
      // Interpolation can converge rapidly in time while barely shrinking the
      // PID bracket. Only force bisection if neither measure improves enough.
      const improvesTime = Math.abs(post.timestamp - this.end) < previousError / 2;
      this.slow =
        this.upper! - this.lower > width / 2 && !improvesTime ? this.slow + 1 : 0;
    }
    this.next = this.lower;
  }

  async loadMore(signal: AbortSignal, maxIds = 10): Promise<DateHistoryResult<T>> {
    if (this.busy) throw new Error('历史帖子正在加载，请稍候');
    if (!Number.isSafeInteger(maxIds) || maxIds < 1 || maxIds > 100)
      throw new Error('无效批次大小');
    this.busy = true;
    this.progress = 0;
    try {
      signal.throwIfAborted();
      if (this.next === undefined) await this.locate(signal);
      for (let i = 0; i < maxIds && !this.complete; i++) {
        const pid = this.next!;
        if (pid < 1) {
          this.complete = true;
          break;
        }
        const post = await this.request(pid, 'loading', signal, (s) =>
          this.options.fetchByPid(pid, s, false),
        );
        if (post) {
          this.validate(post, pid);
          this.lastLoaded = post;
          if (post.timestamp < this.from) this.complete = true;
          else if (post.timestamp < this.end) {
            this.pending.set(pid, post);
            this.options.onPosts?.([post]);
          }
        }
        this.next = pid - 1;
        this.progress = Math.floor(((i + 1) / maxIds) * 10) * 10;
      }
      if (this.next === 0) this.complete = true;
      signal.throwIfAborted();
      const posts = [...this.pending.values()].sort((a, b) => b.pid - a.pid);
      this.pending.clear();
      return { posts, complete: this.complete, requestCount: this.requests };
    } finally {
      this.busy = false;
    }
  }
}
