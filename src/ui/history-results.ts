function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const LOADING_MESSAGES = [
  '正在探索更多神洞...',
  '加载可能较慢，请du耐心等待...',
] as const;

export class HistoryResultsView {
  readonly root = element('section', 'pte-history');
  private readonly status = element('p', 'pte-history-status');
  private readonly progress = element('div', 'pte-history-progress');
  private readonly progressTrack = element('div', 'pte-progress-track');
  private readonly progressFill = element('div', 'pte-progress-fill');
  private readonly footer = element('div', 'pte-history-footer');
  private readonly footerStatus = element('span', 'pte-history-footer-status');
  private readonly retry = element('button', 'pte-button secondary', '恢复自动加载');
  private readonly stop = element('button', 'pte-button secondary', '停止加载');
  private readonly skeletons = element('div', 'pte-history-skeletons');
  private nativeFeed: HTMLElement | null = null;
  private nativeLoader: HTMLElement | null = null;
  private nativeLoaderHidden = false;
  private readonly observer = new MutationObserver(() => this.syncFooter());
  private messageTimer: ReturnType<typeof setInterval> | undefined;
  private messageIndex: 0 | 1 = 0;
  private loading = false;

  constructor(onAction: (action: 'resume' | 'stop' | 'reset') => void) {
    this.root.dataset.pteUi = 'history';
    this.root.setAttribute('aria-label', '日期筛选结果');
    this.status.setAttribute('role', 'status');
    this.progress.hidden = true;
    this.progressTrack.setAttribute('role', 'progressbar');
    this.progressTrack.setAttribute('aria-valuemin', '0');
    this.progressTrack.setAttribute('aria-valuemax', '100');
    this.progressTrack.append(this.progressFill);
    this.progress.append(this.progressTrack);
    const reset = element('button', 'pte-button secondary', '返回当前列表');
    const controls = element('div', 'pte-button-row');
    const toolbar = element('div', 'pte-history-toolbar');
    for (const [button, action] of [
      [this.stop, 'stop'],
      [this.retry, 'resume'],
      [reset, 'reset'],
    ] as const) {
      button.type = 'button';
      button.addEventListener('click', () => onAction(action));
      controls.append(button);
    }
    toolbar.append(this.status, controls, this.progress);
    this.retry.hidden = true;
    this.footer.setAttribute('role', 'status');
    this.footer.append(this.footerStatus);
    this.root.append(toolbar);
    this.footer.dataset.pteUi = 'history-status';
    this.skeletons.dataset.pteUi = 'history-skeletons';
    this.skeletons.setAttribute('aria-hidden', 'true');
    this.skeletons.hidden = true;
    for (let i = 0; i < 3; i++) {
      const card = element('div', 'pte-skeleton-card');
      for (let j = 0; j < 4; j++) card.append(element('div', 'pte-skeleton-line'));
      this.skeletons.append(card);
    }
  }

  mount(nativeRow?: HTMLElement): void {
    const nativeFeed =
      nativeRow?.closest<HTMLElement>('#table_list, .flow-container') ??
      document.querySelector<HTMLElement>(
        '#table_list, #eagleMapContainer > .flow-container',
      );
    const container = nativeFeed?.parentElement;
    if (!container) return;
    this.nativeFeed = nativeFeed;
    if (this.root.parentElement !== container)
      container.insertBefore(this.root, nativeFeed);
    if (this.skeletons.parentElement !== container)
      container.insertBefore(this.skeletons, nativeFeed);
    this.observer.disconnect();
    this.observer.observe(container, { childList: true, subtree: true });
    this.syncFooter();
    this.syncSkeletons();
  }

  update(
    message: string,
    loading: boolean,
    complete: boolean,
    progress: number | null = null,
    pauseReason: 'stopped' | 'error' | 'filtered' | 'invalid' | null = null,
  ): void {
    const wasLoading = this.loading;
    this.status.textContent = message;
    this.loading = loading && !complete;
    this.syncSkeletons();
    this.retry.hidden =
      loading || complete || !pauseReason || pauseReason === 'invalid';
    this.retry.textContent = pauseReason === 'error' ? '重试加载' : '恢复自动加载';
    this.stop.hidden = !loading;
    this.footer.dataset.state = loading
      ? 'loading'
      : complete
        ? 'complete'
        : pauseReason
          ? 'paused'
          : 'ready';
    if (this.loading) {
      if (!wasLoading) this.startLoadingMessages();
    } else {
      this.stopLoadingMessages();
      this.footerStatus.textContent = complete
        ? '已到达所选日期范围末尾'
        : pauseReason
          ? message
          : '滚动到底部自动加载';
    }
    this.syncFooter();
    this.root.setAttribute('aria-busy', String(loading));
    this.progress.hidden = !loading || complete;
    this.progress.classList.toggle('is-indeterminate', progress === null);
    if (progress === null) delete this.progress.dataset.progress;
    else this.progress.dataset.progress = String(progress);
    this.progressTrack.setAttribute(
      'aria-label',
      progress === null ? '日期定位进度' : '本批加载进度',
    );
    if (progress === null) this.progressTrack.removeAttribute('aria-valuenow');
    else this.progressTrack.setAttribute('aria-valuenow', String(progress));
    this.progressFill.style.setProperty(
      '--pte-progress',
      String((progress ?? 0) / 100),
    );
  }

  private startLoadingMessages(): void {
    this.stopLoadingMessages();
    this.messageIndex = 0;
    this.footerStatus.textContent = LOADING_MESSAGES[this.messageIndex];
    this.messageTimer = setInterval(() => {
      this.messageIndex = this.messageIndex === 0 ? 1 : 0;
      this.footerStatus.textContent = LOADING_MESSAGES[this.messageIndex];
    }, 3000);
  }

  private stopLoadingMessages(): void {
    if (this.messageTimer !== undefined) clearInterval(this.messageTimer);
    this.messageTimer = undefined;
  }

  private syncFooter(): void {
    const nativeFeed = this.nativeFeed;
    const container = nativeFeed?.parentElement;
    if (!nativeFeed || !container) return;
    const nativeLoader = [
      ...nativeFeed.querySelectorAll<HTMLElement>('.flow-chunk > div, :scope > div'),
    ].find(
      (node) => node.children.length === 0 && node.textContent?.trim() === '加载中...',
    );
    if (nativeLoader !== this.nativeLoader) {
      this.restoreNativeLoader();
      this.nativeLoader = nativeLoader ?? null;
      this.nativeLoaderHidden = nativeLoader?.hidden ?? false;
    }
    if (nativeLoader) {
      nativeLoader.hidden = true;
      this.observer.observe(nativeLoader, {
        attributes: true,
        attributeFilter: ['style'],
      });
    }
    if (this.loading && nativeLoader) {
      if (this.footer.style.cssText !== nativeLoader.style.cssText)
        this.footer.style.cssText = nativeLoader.style.cssText;
      if (this.footer.nextElementSibling !== nativeLoader)
        nativeLoader.before(this.footer);
    } else {
      this.footer.removeAttribute('style');
      if (this.footer.parentElement !== container) container.append(this.footer);
    }
  }

  private restoreNativeLoader(): void {
    if (this.nativeLoader) this.nativeLoader.hidden = this.nativeLoaderHidden;
    this.nativeLoader = null;
  }

  private syncSkeletons(): void {
    this.skeletons.hidden =
      !this.loading ||
      Boolean(
        this.nativeFeed?.querySelector(
          '.flow-item-row:not(.sidebar-flow-item):not(.pte-filtered)',
        ),
      );
  }

  destroy(): void {
    this.stopLoadingMessages();
    this.observer.disconnect();
    this.restoreNativeLoader();
    this.root.remove();
    this.footer.remove();
    this.skeletons.remove();
  }
}
