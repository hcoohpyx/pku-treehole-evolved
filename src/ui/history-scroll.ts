/** Only observes the history feed, never scrolls it or watches the detail drawer. */
export class HistoryScrollLoader {
  private scrollRoot: HTMLElement | null = null;
  private intersection: IntersectionObserver | null = null;
  private resize: ResizeObserver | null = null;
  private timer: number | null = null;
  private enabled = false;
  private destroyed = false;

  constructor(
    private readonly sentinel: HTMLElement,
    private readonly onMore: () => void,
  ) {
    document.addEventListener('scroll', this.onScroll, {
      capture: true,
      passive: true,
    });
    document.addEventListener('visibilitychange', this.schedule);
    // Recheck after a drawer closes, including when the feed is too short to scroll.
    document.addEventListener('click', this.schedule, true);
    document.addEventListener('keyup', this.schedule);
    window.addEventListener('resize', this.schedule);
  }

  connect(): void {
    let root = this.sentinel.parentElement;
    while (root && root !== document.body && root !== document.documentElement) {
      if (/^(auto|scroll|overlay)$/.test(getComputedStyle(root).overflowY)) break;
      root = root.parentElement;
    }
    if (root === document.body || root === document.documentElement) root = null;
    if (this.scrollRoot !== root || !this.intersection) {
      this.scrollRoot = root;
      this.intersection?.disconnect();
      this.resize?.disconnect();
      if (typeof IntersectionObserver !== 'undefined') {
        this.intersection = new IntersectionObserver(this.schedule, {
          root,
          rootMargin: '0px 0px 160px 0px',
        });
        this.intersection.observe(this.sentinel);
      }
      if (typeof ResizeObserver !== 'undefined') {
        this.resize = new ResizeObserver(this.schedule);
        if (this.sentinel.parentElement)
          this.resize.observe(this.sentinel.parentElement);
        this.resize.observe(root ?? document.documentElement);
      }
    }
    this.schedule();
  }

  update(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) this.schedule();
  }

  private readonly onScroll = (event: Event): void => {
    const target = event.target;
    if (
      target === document ||
      (target instanceof Element && target.contains(this.sentinel))
    )
      this.schedule();
  };

  private readonly schedule = (): void => {
    if (this.destroyed || !this.enabled || this.timer !== null) return;
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.check();
    }, 120);
  };

  private check(): void {
    if (
      !this.enabled ||
      this.destroyed ||
      document.hidden ||
      !this.sentinel.isConnected ||
      !this.sentinel.getClientRects().length
    )
      return;
    // Native details are independent of the feed. Reading/scrolling them must
    // not fetch more history behind the drawer.
    if (
      [...document.querySelectorAll('.sidebar-container.sidebar-on')].some(
        (drawer) => drawer.getClientRects().length > 0,
      )
    )
      return;
    const end = this.sentinel.getBoundingClientRect();
    const bounds = this.scrollRoot?.getBoundingClientRect();
    const top = Math.max(0, bounds?.top ?? 0);
    const bottom = Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight);
    if (bottom <= top || end.top > bottom + 160 || end.bottom < top) return;
    // Latch before invoking the controller; update() re-arms after the batch.
    this.enabled = false;
    this.onMore();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.intersection?.disconnect();
    this.resize?.disconnect();
    document.removeEventListener('scroll', this.onScroll, true);
    document.removeEventListener('visibilitychange', this.schedule);
    document.removeEventListener('click', this.schedule, true);
    document.removeEventListener('keyup', this.schedule);
    window.removeEventListener('resize', this.schedule);
  }
}
