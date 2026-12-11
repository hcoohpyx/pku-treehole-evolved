import type { HistoryPost } from './treehole-api';

export const HISTORY_CHANNEL = 'pte:native-history:v1';
export const HISTORY_ORIGIN = 'https://treehole.pku.edu.cn';

/** Same-page coordination only; never transmits credentials or executable code. */
export class NativeHistoryFeed {
  private readonly session = crypto.randomUUID();
  private disposed = false;
  private ready = false;
  private ids: number[] = [];
  private published: HistoryPost[] = [];
  private complete = false;
  private wantsMore = false;
  private demandTimer: ReturnType<typeof setTimeout> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private resolve?: () => void;
  private reject?: (reason: Error) => void;

  constructor(private readonly onMore: () => void) {
    window.addEventListener('message', this.receive);
    document.addEventListener('click', this.checkDemand, true);
    document.addEventListener('keyup', this.checkDemand);
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
      this.timer = setTimeout(() => {
        this.send('stop');
        reject(new Error('原生列表未响应，请重新加载扩展并刷新树洞页面'));
      }, 5000);
      this.send('start');
    });
  }

  publish(posts: HistoryPost[], complete: boolean, reset = false): void {
    if (!this.ready || this.disposed) return;
    if (posts.some((post) => !post.native))
      throw new Error('缺少原始帖子数据，无法交给原生列表显示');
    if (
      !reset &&
      complete === this.complete &&
      posts.length === this.published.length &&
      posts.every((post, index) => post === this.published[index])
    )
      return;
    reset ||= this.ids.some((id, index) => posts[index]?.pid !== id);
    // A completed native list stops requesting pages, even if a relaxed filter
    // later reveals extra records at the end of the same date range.
    reset ||= this.complete && posts.length !== this.published.length;
    this.ids = posts.map((post) => post.pid);
    this.published = posts;
    this.complete = complete;
    this.send('publish', { posts: posts.map((post) => post.native), complete, reset });
  }

  wake(): void {
    if (this.ready && !this.disposed) this.send('continue');
  }

  private send(type: string, payload: Record<string, unknown> = {}): void {
    window.postMessage(
      { channel: HISTORY_CHANNEL, session: this.session, type, ...payload },
      HISTORY_ORIGIN,
    );
  }

  private readonly receive = (event: MessageEvent): void => {
    if (event.source !== window || event.origin !== HISTORY_ORIGIN) return;
    const message = event.data;
    if (message?.channel !== HISTORY_CHANNEL || message.session !== this.session)
      return;
    if (message.type === 'ready') {
      clearTimeout(this.timer);
      this.ready = message.ok === true;
      if (this.ready) this.resolve?.();
      else this.reject?.(new Error('当前页面无法接入原生首页列表，请回到首页后重试'));
    } else if (message.type === 'more' && this.ready && !this.disposed) {
      this.wantsMore = true;
      this.checkDemand();
    }
  };

  private readonly checkDemand = (): void => {
    if (!this.wantsMore || this.disposed || this.demandTimer !== undefined) return;
    this.demandTimer = setTimeout(() => {
      this.demandTimer = undefined;
      if (document.querySelector('.sidebar-container.sidebar-on')) return;
      this.wantsMore = false;
      this.onMore();
    }, 150);
  };

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.timer);
    clearTimeout(this.demandTimer);
    this.reject?.(new Error('日期筛选已取消'));
    this.send('stop');
    window.removeEventListener('message', this.receive);
    document.removeEventListener('click', this.checkDemand, true);
    document.removeEventListener('keyup', this.checkDemand);
  }
}
