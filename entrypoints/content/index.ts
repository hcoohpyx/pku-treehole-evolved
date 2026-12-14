import { createApp, reactive } from 'vue';
import { browser } from 'wxt/browser';
import { TreeholeAdapter } from '../../src/adapter/treehole-adapter';
import { fetchFullPostText } from '../../src/adapter/full-post';
import { NativeHistoryFeed } from '../../src/adapter/native-history';
import { NativeThemeClient } from '../../src/adapter/native-theme';
import type { NativeThemeState } from '../../src/adapter/native-theme-protocol';
import {
  fetchDailyHotPosts,
  fetchHistoryByPid,
  fetchHistoryPage,
  fetchHistoryProbePage,
  type HistoryPost,
} from '../../src/adapter/treehole-api';
import { openNativeDetail } from '../../src/adapter/native-detail';
import {
  DateHistorySession,
  parseDate,
  type DateHistoryProgress,
} from '../../src/core/date-history';
import { PidHistorySession } from '../../src/core/pid-history';
import {
  DEFAULT_FOLDER_ID,
  DEFAULT_SETTINGS,
  DEFAULT_USER_DATA,
} from '../../src/core/defaults';
import { matchesFilters } from '../../src/core/filter';
import { getSiteCapabilities } from '../../src/core/site-capabilities';
import type {
  PanelCommand,
  PanelState,
  Settings,
  TreeholePost,
  UserData,
} from '../../src/core/model';
import {
  getSettings,
  getUserData,
  normalizeSettings,
  normalizeUserData,
  saveSettings,
  saveUserData,
  SETTINGS_KEY,
  USER_DATA_KEY,
} from '../../src/core/storage';
import ContentPanel from '../../src/ui/ContentPanel.vue';
import { syncPostActions } from '../../src/ui/post-actions';
import { PostReadingEnhancer } from '../../src/ui/post-reading';
import { HistoryResultsView } from '../../src/ui/history-results';
import '../../src/styles/content.css';
import '../../src/styles/panel.css';

const LIGHT_COLORS = {
  backgroundColor: '#f5f6f8',
  textColor: '#24292f',
  cardColor: '#ffffff',
  replyColor: '#f0f2f5',
};
const DARK_COLORS = {
  backgroundColor: '#121212',
  textColor: '#e6e1e5',
  cardColor: '#1d1b20',
  replyColor: '#2b2930',
};

function isHistoryDateError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message.startsWith('无效日期：') ||
      error.message === '开始日期不能晚于结束日期')
  );
}

export class TreeholeController {
  private capabilities = getSiteCapabilities();
  private settings = structuredClone(DEFAULT_SETTINGS);
  private data = structuredClone(DEFAULT_USER_DATA);
  // The same PID can be mounted in both the feed and the native detail drawer.
  private readonly posts = new Map<HTMLElement, TreeholePost>();
  private readonly adapter = new TreeholeAdapter(document);
  private readonly host = document.createElement('div');
  private readonly panelState = reactive<PanelState>({
    capabilities: this.capabilities,
    settings: this.settings,
    data: this.data,
    activeFolderId: DEFAULT_FOLDER_ID,
    totalPosts: 0,
    visiblePosts: 0,
    autoLoading: false,
    autoLoadMessage: '',
    historyActive: false,
    historyComplete: false,
    historyProgress: null,
    hotStatus: 'loading',
    hotPosts: { byLikes: [], byReplies: [], byFavorites: [] },
  });
  private readonly panelApp = createApp(ContentPanel, {
    state: this.panelState,
    onCommand: (command: PanelCommand) => void this.handlePanelCommand(command),
  });
  private toastTimer: number | null = null;
  private toastElement: HTMLElement | null = null;
  private autoLoadTimer: number | null = null;
  private autoLoadSentinel: HTMLElement | null = null;
  private autoLoadScrollContainer: HTMLElement | null = null;
  private autoLoadSignature = '';
  private autoLoadCancelled = false;
  private autoLoadAttempts = 0;
  private autoLoadIdleRounds = 0;
  private historySignature = '';
  private historySession:
    DateHistorySession<HistoryPost> | PidHistorySession<HistoryPost> | null = null;
  private historyAbort: AbortController | null = null;
  private hotAbort: AbortController | null = null;
  private historyView: HistoryResultsView | null = null;
  private readonly reading = new PostReadingEnhancer();
  private readonly historyPosts = new Map<string, HistoryPost>();
  private historyFeed: NativeHistoryFeed | null = null;
  private historyReady: Promise<void> | null = null;
  private historyHasResultMessage = false;
  private historyScrolled = false;
  private historyEmptyBatches = 0;
  private readonly nativeTheme = new NativeThemeClient();
  private nativeEffectiveTheme: 'light' | 'dark' = 'light';
  private destroyed = false;
  private fullCopyAbort: AbortController | null = null;
  private panelMounted = false;
  private routeUrl = new URL(location.href);

  async init(): Promise<void> {
    [this.settings, this.data] = await Promise.all([getSettings(), getUserData()]);
    if (this.destroyed) return;
    this.syncPanelState();
    try {
      const stored = await browser.storage.local.get('launcherPosition');
      const position = stored?.launcherPosition as
        { x?: unknown; y?: unknown } | undefined;
      if (
        typeof position?.x === 'number' &&
        typeof position.y === 'number' &&
        Number.isFinite(position.x) &&
        Number.isFinite(position.y)
      ) {
        this.panelState.launcherPosition = {
          x: Math.max(0, Math.min(1, position.x)),
          y: Math.max(0, Math.min(1, position.y)),
        };
      }
    } catch {
      /* Position is optional; never block the extension on a read failure. */
    }
    if (this.destroyed) return;
    this.host.dataset.pteUi = 'panel';
    document.body.append(this.host);
    this.panelApp.mount(this.host);
    this.panelMounted = true;
    this.nativeEffectiveTheme = document.documentElement.classList.contains(
      'root-dark-mode',
    )
      ? 'dark'
      : 'light';
    document.addEventListener('click', this.handlePostAction, true);
    browser.storage.onChanged.addListener(this.handleStorageChange);
    if (this.capabilities.nativeTheme) this.nativeTheme.start(this.acceptNativeTheme);
    this.applyAppearance();
    this.adapter.start((posts) => this.addPosts(posts));
    void this.loadDailyHot();
    this.refreshPosts();
  }

  destroy(): void {
    this.destroyed = true;
    this.reading.destroy();
    this.nativeTheme.destroy();
    this.fullCopyAbort?.abort();
    this.historyAbort?.abort();
    this.historyAbort = null;
    this.hotAbort?.abort();
    this.hotAbort = null;
    this.historyView?.destroy();
    this.historyFeed?.destroy();
    this.posts.forEach((post) =>
      post.row.classList.remove('pte-native-during-history'),
    );
    this.adapter.stop();
    this.stopAutoLoad();
    if (this.panelMounted) this.panelApp.unmount();
    this.panelMounted = false;
    this.host.remove();
    this.toastElement?.remove();
    document.removeEventListener('click', this.handlePostAction, true);
    browser.storage.onChanged.removeListener(this.handleStorageChange);
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
  }

  private syncPanelState(): void {
    this.panelState.settings = this.settings;
    this.panelState.data = this.data;
  }

  private async loadDailyHot(): Promise<void> {
    if (this.hotAbort || this.destroyed) return;
    const controller = new AbortController();
    this.hotAbort = controller;
    this.panelState.hotStatus = 'loading';
    this.panelState.hotError = '';
    this.panelState.hotPosts = { byLikes: [], byReplies: [], byFavorites: [] };
    try {
      const hotPosts = await fetchDailyHotPosts(controller.signal);
      if (controller.signal.aborted || this.destroyed) return;
      this.panelState.hotPosts = hotPosts;
      this.panelState.hotStatus = 'ready';
    } catch (error) {
      if (!controller.signal.aborted && !this.destroyed) {
        this.panelState.hotError =
          error instanceof Error ? error.message : '加载失败，请稍后重试。';
        this.panelState.hotStatus = 'error';
      }
    } finally {
      if (this.hotAbort === controller) this.hotAbort = null;
    }
  }

  onLocationChange(url = new URL(location.href)): void {
    // WXT's Navigation API event may arrive before window.location is committed.
    this.routeUrl = url;
    const couldSyncTheme = this.capabilities.nativeTheme;
    this.capabilities = getSiteCapabilities(url.pathname);
    this.panelState.capabilities = this.capabilities;
    if (!couldSyncTheme && this.capabilities.nativeTheme) {
      this.nativeTheme.start(this.acceptNativeTheme);
    }
    if (this.host.isConnected) this.refreshPosts();
  }

  private isPostDetail(): boolean {
    return (
      /(?:^|\/)postDetail(?:[/?#]|$)/i.test(
        `${this.routeUrl.pathname}${this.routeUrl.hash}`,
      ) || this.routeUrl.searchParams.has('pid')
    );
  }

  private addPosts(posts: TreeholePost[]): void {
    posts.forEach((post) => {
      this.posts.set(post.row, post);
      post.row.dataset.ptePostId = post.id;
    });
    this.refreshPosts();
  }

  private refreshPosts(): void {
    if (this.destroyed) return;
    this.reading.prune();
    this.posts.forEach((post, id) => {
      if (!post.row.isConnected) this.posts.delete(id);
    });
    this.syncHistorySession();
    const detail = this.isPostDetail();
    const hiddenPostIds = new Set(this.data.hiddenPostIds);
    let visiblePosts = 0;

    const refresh = (post: TreeholePost): boolean => {
      syncPostActions(post, this.settings, this.data, this.panelState.activeFolderId);
      this.reading.sync(
        post,
        this.historyPosts.get(post.id)?.replyCount,
        this.settings.theme.commentPosition,
      );
      const matches =
        detail ||
        post.isDetail ||
        this.panelState.historyActive ||
        !this.settings.features.search ||
        matchesFilters(post, this.settings.filters);
      const isHidden =
        !detail &&
        !post.isDetail &&
        this.settings.features.hidden &&
        hiddenPostIds.has(post.id);
      const visible = matches && !isHidden;
      post.row.classList.toggle('pte-filtered', !visible);
      return visible;
    };
    this.posts.forEach((post) => {
      if (refresh(post) && !this.panelState.historyActive && (!post.isDetail || detail))
        visiblePosts += 1;
    });
    if (this.panelState.historyActive) {
      const visible = [...this.historyPosts.values()].filter(
        (post) =>
          matchesFilters(
            {
              id: String(post.pid),
              content: post.content,
              searchText: [post.content, ...post.replies].join('\n'),
              date: new Date(post.timestamp * 1000),
            },
            this.settings.filters,
          ) && !(this.settings.features.hidden && hiddenPostIds.has(String(post.pid))),
      );
      visible.sort((a, b) => b.timestamp - a.timestamp || b.pid - a.pid);
      visiblePosts = visible.length;
      this.historyFeed?.publish(visible, this.panelState.historyComplete);
    }

    this.panelState.totalPosts = this.panelState.historyActive
      ? this.historyPosts.size
      : [...this.posts.values()].filter((post) => !post.isDetail || detail).length;
    this.panelState.visiblePosts = visiblePosts;
    if (this.panelState.historyActive && this.historyHasResultMessage) {
      this.setHistoryMessage(this.historyResultMessage());
    }
    if (detail)
      this.stopAutoLoad(
        this.settings.filters.dateFrom || this.settings.filters.dateTo
          ? '原帖详情不应用日期筛选，返回列表后生效'
          : '',
      );
    else if (!this.panelState.historyActive) this.syncAutoLoad();
  }

  private syncHistorySession(): void {
    const { dateFrom, dateTo } = this.settings.filters;
    const active =
      this.capabilities.nativeHistory &&
      !this.isPostDetail() &&
      this.settings.features.search &&
      Boolean(dateFrom || dateTo);
    const signature = JSON.stringify({ active, dateFrom, dateTo });
    if (signature !== this.historySignature) {
      this.historySignature = signature;
      this.historyAbort?.abort();
      this.historyAbort = null;
      this.historySession = null;
      this.historyView?.destroy();
      this.historyView = null;
      this.historyFeed?.destroy();
      this.historyFeed = null;
      this.historyReady = null;
      this.historyPosts.clear();
      this.historyHasResultMessage = false;
      this.historyScrolled = false;
      this.historyEmptyBatches = 0;
      this.panelState.historyPauseReason = null;
      this.stopAutoLoad('');
      this.panelState.historyActive = active;
      this.panelState.historyComplete = false;
      this.panelState.historyProgress = null;
      if (active) {
        this.historyView = new HistoryResultsView((action) => {
          if (action === 'resume') void this.resumeHistory();
          else if (action === 'stop') this.stopHistory();
          else {
            const settings = structuredClone(this.settings);
            settings.filters.dateFrom = '';
            settings.filters.dateTo = '';
            void this.updateSettings(settings);
          }
        });
        this.startHistoryFeed();
        void this.loadHistory();
      }
    }
    this.historyView?.mount(
      [...this.posts.values()].find((post) => !post.isDetail)?.row,
    );
  }

  private startHistoryFeed(): void {
    if (this.historyFeed) return;
    this.historyFeed = new NativeHistoryFeed(() => void this.loadHistory());
    this.historyReady = this.historyFeed.start();
  }

  private setHistoryMessage(message: string): void {
    this.panelState.autoLoadMessage = message;
    this.historyView?.update(
      message,
      this.panelState.autoLoading,
      this.panelState.historyComplete,
      this.panelState.historyProgress,
      this.panelState.historyPauseReason,
    );
  }

  private historyResultMessage(): string {
    return this.panelState.historyComplete
      ? `日期范围已加载完毕，当前显示 ${this.panelState.visiblePosts} / ${this.historyPosts.size} 条`
      : `已加载 ${this.historyPosts.size} 条历史帖子，当前显示 ${this.panelState.visiblePosts} 条；滚动到底部自动加载`;
  }

  private showHistoryPosts(posts: HistoryPost[]): void {
    for (const post of posts) {
      const id = String(post.pid);
      if (!this.historyPosts.has(id) && this.historyView) {
        this.historyPosts.set(id, post);
      }
    }
    this.refreshPosts();
    // Scroll only for the first visible result, never again as more pages arrive.
    if (!this.historyScrolled && this.panelState.visiblePosts > 0) {
      this.historyScrolled = true;
      this.historyView?.root.scrollIntoView({ block: 'start' });
    }
  }

  private async loadHistory(): Promise<void> {
    if (
      !this.panelState.historyActive ||
      this.historyAbort ||
      this.panelState.historyPauseReason ||
      this.panelState.historyComplete ||
      this.destroyed
    )
      return;
    const controller = new AbortController();
    const visibleBefore = this.panelState.visiblePosts;
    this.historyAbort = controller;
    this.historyHasResultMessage = false;
    this.panelState.autoLoading = true;
    const locating = !this.historySession?.isLocated;
    this.panelState.historyProgress = locating ? null : 0;
    this.setHistoryMessage(locating ? '正在定位日期…' : '正在加载本批历史帖子…');
    try {
      this.startHistoryFeed();
      const feed = this.historyFeed;
      try {
        await this.historyReady;
      } catch (error) {
        if (this.historyFeed === feed) {
          this.historyFeed?.destroy();
          this.historyFeed = null;
          this.historyReady = null;
        }
        throw error;
      }
      if (controller.signal.aborted || this.destroyed) return;
      if (!this.historySession) {
        const end = parseDate(this.settings.filters.dateTo);
        const usePid = Boolean(end && Date.now() - end.getTime() > 180 * 86400000);
        const callbacks = {
          dateFrom: this.settings.filters.dateFrom,
          dateTo: this.settings.filters.dateTo,
          onPosts: (posts: HistoryPost[]) => {
            if (
              this.historySession !== session ||
              !this.historyAbort ||
              this.historyAbort.signal.aborted ||
              this.destroyed
            )
              return;
            this.showHistoryPosts(posts);
          },
          onProgress: ({ phase, batchProgress }: DateHistoryProgress) => {
            if (this.historySession !== session || !this.historyAbort || this.destroyed)
              return;
            this.panelState.historyProgress = batchProgress;
            this.setHistoryMessage(
              phase === 'locating'
                ? usePid
                  ? '正在按洞号定位日期…'
                  : '正在定位日期…'
                : '正在加载本批历史帖子…',
            );
          },
        };
        const session = usePid
          ? new PidHistorySession<HistoryPost>({
              ...callbacks,
              fetchLatest: (signal) => fetchHistoryProbePage(1, signal),
              fetchByPid: fetchHistoryByPid,
            })
          : new DateHistorySession<HistoryPost>({
              ...callbacks,
              fetchPage: fetchHistoryPage,
              fetchProbePage: fetchHistoryProbePage,
              maxExtrapolationPages: 32768,
              requestTimeoutMs: 30000,
            });
        this.historySession = session;
      }
      const result = await this.historySession.loadMore(controller.signal);
      if (this.historyAbort !== controller || this.destroyed) return;
      this.panelState.historyComplete = result.complete;
      this.panelState.historyProgress = 100;
      this.showHistoryPosts(result.posts);
      this.historyHasResultMessage = true;
      this.setHistoryMessage(this.historyResultMessage());
      this.historyEmptyBatches =
        this.panelState.visiblePosts > visibleBefore ? 0 : this.historyEmptyBatches + 1;
      if (!result.complete && this.historyEmptyBatches >= 5) {
        this.historyHasResultMessage = false;
        this.panelState.historyPauseReason = 'filtered';
        this.setHistoryMessage(
          '连续多批没有符合条件的新帖子，已暂停自动加载；可调整筛选条件或恢复加载',
        );
      }
    } catch (error) {
      if (this.historyAbort !== controller || this.destroyed) return;
      this.panelState.historyProgress = null;
      const invalidDate = isHistoryDateError(error);
      this.panelState.historyPauseReason = invalidDate ? 'invalid' : 'error';
      const message =
        error instanceof Error ? error.message : '历史加载失败，请稍后重试';
      this.setHistoryMessage(invalidDate ? `${message}，请修改日期范围` : message);
    } finally {
      if (this.historyAbort === controller) {
        this.historyAbort = null;
        this.panelState.autoLoading = false;
        this.setHistoryMessage(this.panelState.autoLoadMessage);
        this.refreshPosts();
        this.historyFeed?.wake();
      }
    }
  }

  private stopHistory(): void {
    this.historyHasResultMessage = false;
    this.historyAbort?.abort();
    this.historyAbort = null;
    this.panelState.autoLoading = false;
    this.panelState.historyProgress = null;
    this.panelState.historyPauseReason = 'stopped';
    this.setHistoryMessage('已暂停自动加载');
  }

  private async resumeHistory(): Promise<void> {
    this.panelState.historyPauseReason = null;
    this.historyEmptyBatches = 0;
    await this.loadHistory();
  }

  private syncAutoLoad(): void {
    const { filters } = this.settings;
    const enabled = this.settings.features.search;
    const hasFilters =
      filters.excludeKeywords.length > 0 ||
      Boolean(filters.dateFrom || filters.dateTo) ||
      filters.minLength !== null ||
      filters.maxLength !== null;
    const signature = JSON.stringify({ enabled, filters });

    if (signature !== this.autoLoadSignature) {
      this.stopAutoLoad();
      this.autoLoadSignature = signature;
      this.autoLoadCancelled = false;
      this.panelState.autoLoadMessage = '';
      if (
        enabled &&
        (filters.dateFrom || filters.dateTo) &&
        this.panelState.visiblePosts > 0
      ) {
        this.scrollToFirstVisiblePost();
      }
    }
    if (!enabled || !hasFilters || this.posts.size === 0) {
      this.stopAutoLoad();
      this.panelState.autoLoadMessage = '';
      return;
    }
    if (this.panelState.visiblePosts > 0) {
      if (this.panelState.autoLoading) {
        this.autoLoadCancelled = true;
        this.stopAutoLoad('已找到符合条件的帖子，自动加载停止');
        this.scrollToFirstVisiblePost();
      }
      return;
    }
    if (this.autoLoadCancelled || this.panelState.autoLoading) return;
    this.startAutoLoad();
  }

  private scrollToFirstVisiblePost(): void {
    const firstVisible = [...this.posts.values()].find(
      (post) => !post.row.classList.contains('pte-filtered'),
    );
    firstVisible?.row.scrollIntoView({ block: 'center' });
  }

  private findAutoLoadScrollContainer(): HTMLElement | null {
    const row = this.posts.values().next().value?.row;
    const knownContainer = row?.closest<HTMLElement>(
      '#eagleMapContainer, .left-container, .content',
    );
    if (knownContainer) return knownContainer;

    let container = row?.parentElement ?? null;
    while (container && container !== document.body) {
      const overflowY = window.getComputedStyle(container).overflowY;
      if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
        return container;
      }
      container = container.parentElement;
    }
    return null;
  }

  private startAutoLoad(): void {
    this.autoLoadAttempts = 0;
    this.autoLoadIdleRounds = 0;
    this.panelState.autoLoading = true;
    this.panelState.autoLoadMessage = '正在自动加载更多帖子，找到匹配结果后停止';
    this.autoLoadScrollContainer = this.findAutoLoadScrollContainer();
    const sentinel = document.createElement('div');
    sentinel.className = 'pte-auto-load-sentinel';
    sentinel.dataset.pteUi = 'auto-load';
    sentinel.textContent = '树洞增强：正在自动加载更多帖子…';
    this.autoLoadSentinel = sentinel;
    (this.autoLoadScrollContainer ?? document.body).append(sentinel);
    this.pumpAutoLoad();
  }

  private pumpAutoLoad(): void {
    if (!this.panelState.autoLoading) return;
    if (this.autoLoadAttempts >= 200) {
      this.autoLoadCancelled = true;
      this.stopAutoLoad('已达到自动加载保护上限，可调整条件后重试');
      return;
    }

    this.autoLoadAttempts += 1;
    const previousTotal = this.posts.size;
    if (this.autoLoadScrollContainer) {
      this.autoLoadScrollContainer.scrollTo({
        top: this.autoLoadScrollContainer.scrollHeight,
        behavior: 'auto',
      });
      this.autoLoadScrollContainer.dispatchEvent(new Event('scroll'));
    } else {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' });
      window.dispatchEvent(new Event('scroll'));
    }
    this.autoLoadTimer = window.setTimeout(() => {
      this.autoLoadTimer = null;
      if (!this.panelState.autoLoading) return;
      if (this.posts.size === previousTotal) this.autoLoadIdleRounds += 1;
      else this.autoLoadIdleRounds = 0;
      if (this.autoLoadIdleRounds >= 12) {
        this.autoLoadCancelled = true;
        this.stopAutoLoad('连续多次未发现新帖子，自动加载已停止');
        return;
      }
      this.pumpAutoLoad();
    }, 1000);
  }

  private stopAutoLoad(message?: string): void {
    if (this.autoLoadTimer !== null) window.clearTimeout(this.autoLoadTimer);
    this.autoLoadTimer = null;
    this.autoLoadSentinel?.remove();
    this.autoLoadSentinel = null;
    this.autoLoadScrollContainer = null;
    this.panelState.autoLoading = false;
    if (message !== undefined) this.panelState.autoLoadMessage = message;
  }

  private readonly acceptNativeTheme = (state: NativeThemeState): void => {
    if (this.destroyed) return;
    this.nativeEffectiveTheme = state.effectiveMode;
    if (this.settings.theme.mode !== state.mode) {
      this.settings = {
        ...this.settings,
        theme: { ...this.settings.theme, mode: state.mode },
      };
      this.syncPanelState();
      void saveSettings(this.settings).catch(() => {
        if (!this.destroyed) this.toast('原站主题已同步，但扩展设置保存失败');
      });
    }
    this.applyAppearance();
  };

  private applyAppearance(): void {
    const root = document.documentElement;
    const enabled = this.settings.features.appearance;
    const dark = this.nativeEffectiveTheme === 'dark';
    root.classList.toggle('pte-theme-enabled', enabled);
    root.classList.toggle('pte-theme-dark', enabled && dark);
    root.classList.toggle('pte-theme-light', enabled && !dark);
    root.classList.toggle('pte-compact', enabled && this.settings.theme.compact);
    root.classList.toggle(
      'pte-replies-below',
      this.settings.theme.commentPosition === 'below',
    );

    const colors = dark ? DARK_COLORS : LIGHT_COLORS;
    root.style.setProperty('--pte-bg', colors.backgroundColor);
    root.style.setProperty('--pte-text', colors.textColor);
    root.style.setProperty('--pte-card', colors.cardColor);
    root.style.setProperty('--pte-reply', colors.replyColor);
  }

  private readonly handlePostAction = (event: MouseEvent): void => {
    const target = event.target as HTMLElement;
    const controls = target.closest('.pte-post-actions, .pte-reply-copy');
    if (!controls) return;
    event.stopPropagation();
    const button = target.closest<HTMLButtonElement>('button[data-pte-action]');
    if (!button) return;
    event.preventDefault();
    const row = button.closest<HTMLElement>('.flow-item-row, .postDetialC');
    const post = row ? this.posts.get(row) : undefined;
    if (!post) return;

    switch (button.dataset.pteAction) {
      case 'copy-content':
        void this.copyText(post.content, '已复制主帖正文');
        break;
      case 'copy-id':
        void this.copyText(post.id, '已复制帖子编号');
        break;
      case 'copy-all':
        void this.copyText(`#${post.id}\n${post.content}`, '已复制编号和正文');
        break;
      case 'copy-full':
        void this.copyFullPost(post.id);
        break;
      case 'copy-reply': {
        const reply = post.replyTexts[Number(button.dataset.replyIndex)];
        if (reply !== undefined) void this.copyText(reply, '已复制回复');
        break;
      }
      case 'favorite': {
        const folderId =
          button.parentElement?.querySelector<HTMLSelectElement>('select')?.value ??
          DEFAULT_FOLDER_ID;
        void this.toggleFavorite(post, folderId);
        break;
      }
      case 'hide':
        void this.hidePost(post.id);
        break;
    }
  };

  private async copyText(text: string, successMessage: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.toast(successMessage);
    } catch {
      this.toast('复制失败，请检查浏览器剪贴板权限');
    }
  }

  private async copyFullPost(id: string): Promise<void> {
    if (this.fullCopyAbort) {
      this.toast('正在获取全文，请勿重复点击');
      return;
    }
    const controller = new AbortController();
    this.fullCopyAbort = controller;
    const timeout = setTimeout(() => controller.abort(), 30000);
    this.toast('正在获取正文和全部评论，请稍候…');
    try {
      const text = await fetchFullPostText(id, controller.signal);
      if (!this.destroyed) await this.copyText(text, '已复制全文（正文及全部评论）');
    } catch (error) {
      if (!this.destroyed)
        this.toast(
          controller.signal.aborted
            ? '获取全文超时，未复制，请稍后重试'
            : error instanceof Error
              ? error.message
              : '获取全文失败，未复制',
        );
    } finally {
      clearTimeout(timeout);
      this.fullCopyAbort = null;
    }
  }

  private async toggleFavorite(post: TreeholePost, folderId: string): Promise<void> {
    const data = structuredClone(this.data);
    const folder = data.folders.find((item) => item.id === folderId);
    if (!folder) return;
    const index = folder.posts.findIndex((favorite) => favorite.id === post.id);
    if (index >= 0) {
      folder.posts.splice(index, 1);
      this.toast('已取消收藏');
    } else {
      folder.posts.push({
        id: post.id,
        content: post.content,
        replies: [...post.replyTexts],
        publishedAt: post.publishedAt,
        sourceUrl: post.sourceUrl ?? location.href,
        savedAt: Date.now(),
      });
      this.toast(`已收藏到「${folder.name}」`);
    }
    await this.updateData(data);
  }

  private async hidePost(postId: string): Promise<void> {
    if (this.data.hiddenPostIds.includes(postId)) return;
    const data = structuredClone(this.data);
    data.hiddenPostIds.push(postId);
    await this.updateData(data);
    this.toast('已隐藏，可在侧边栏「管理」中恢复');
  }

  private async updateSettings(settings: Settings): Promise<void> {
    const next = normalizeSettings(settings);
    if (this.capabilities.nativeTheme && next.theme.mode !== this.settings.theme.mode) {
      try {
        await this.nativeTheme.setMode(next.theme.mode);
      } catch (error) {
        this.settings = {
          ...this.settings,
          theme: { ...this.settings.theme },
        };
        this.syncPanelState();
        this.toast(error instanceof Error ? error.message : '原站主题切换失败');
        return;
      }
    }
    this.settings = next;
    this.syncPanelState();
    this.applyAppearance();
    this.refreshPosts();
    await saveSettings(next);
  }

  private async updateData(data: UserData): Promise<void> {
    this.data = data;
    this.syncPanelState();
    this.refreshPosts();
    await saveUserData(data);
  }

  private async handlePanelCommand(command: PanelCommand): Promise<void> {
    switch (command.type) {
      case 'move-launcher':
        this.panelState.launcherPosition = command.position;
        try {
          await browser.storage.local.set({ launcherPosition: command.position });
        } catch {
          this.toast('入口位置已移动，但本地保存失败');
        }
        break;
      case 'update-settings':
        await this.updateSettings(command.settings);
        break;
      case 'create-folder': {
        if (this.data.folders.some((folder) => folder.name === command.name)) {
          this.toast('收藏夹名称已存在');
          return;
        }
        const data = structuredClone(this.data);
        data.folders.push({
          id: crypto.randomUUID(),
          name: command.name,
          createdAt: Date.now(),
          posts: [],
        });
        await this.updateData(data);
        break;
      }
      case 'delete-folder': {
        if (command.folderId === DEFAULT_FOLDER_ID) return;
        const folder = this.data.folders.find((item) => item.id === command.folderId);
        if (
          folder?.posts.length &&
          !window.confirm(`删除「${folder.name}」及其中的收藏记录？`)
        ) {
          return;
        }
        const data = structuredClone(this.data);
        data.folders = data.folders.filter((item) => item.id !== command.folderId);
        if (this.panelState.activeFolderId === command.folderId) {
          this.panelState.activeFolderId = DEFAULT_FOLDER_ID;
        }
        await this.updateData(data);
        break;
      }
      case 'set-active-folder':
        this.panelState.activeFolderId = command.folderId;
        this.refreshPosts();
        break;
      case 'remove-favorite': {
        const data = structuredClone(this.data);
        const folder = data.folders.find((item) => item.id === command.folderId);
        if (folder) {
          folder.posts = folder.posts.filter((post) => post.id !== command.postId);
        }
        await this.updateData(data);
        break;
      }
      case 'move-favorite': {
        if (command.fromFolderId === command.toFolderId) return;
        const data = structuredClone(this.data);
        const source = data.folders.find(
          (folder) => folder.id === command.fromFolderId,
        );
        const destination = data.folders.find(
          (folder) => folder.id === command.toFolderId,
        );
        const index =
          source?.posts.findIndex((post) => post.id === command.postId) ?? -1;
        if (!source || !destination || index < 0) return;
        const post = source.posts[index];
        if (!post) return;
        source.posts.splice(index, 1);
        if (!destination.posts.some((item) => item.id === post.id)) {
          destination.posts.push(post);
        }
        await this.updateData(data);
        this.toast(`已移动到「${destination.name}」`);
        break;
      }
      case 'restore-hidden': {
        const data = structuredClone(this.data);
        data.hiddenPostIds = data.hiddenPostIds.filter((id) => id !== command.postId);
        await this.updateData(data);
        break;
      }
      case 'stop-auto-load':
        if (this.panelState.historyActive) {
          this.stopHistory();
          break;
        }
        this.autoLoadCancelled = true;
        this.stopAutoLoad('已手动停止自动加载');
        break;
      case 'load-history':
        await this.resumeHistory();
        break;
      case 'retry-hot':
        await this.loadDailyHot();
        break;
      case 'open-hot':
        try {
          await openNativeDetail(command.pid);
        } catch (error) {
          if (!this.destroyed) {
            this.toast(
              error instanceof Error ? error.message : '打开帖子失败，请稍后重试',
            );
          }
        }
        break;
      case 'locate': {
        const post = [...this.posts.values()].find(
          (post) => post.id === command.postId,
        );
        if (!post) {
          this.toast('该帖子未加载或已删除，仍可查看本地收藏快照');
          return;
        }
        if (post.row.classList.contains('pte-filtered')) {
          this.toast('帖子已加载，但被当前筛选或隐藏规则隐藏');
          return;
        }
        post.row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        break;
      }
    }
  }

  private readonly handleStorageChange = (
    changes: Record<string, Browser.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (areaName !== 'local') return;
    if (changes[SETTINGS_KEY]?.newValue) {
      const previousMode = this.settings.theme.mode;
      const next = normalizeSettings(
        changes[SETTINGS_KEY].newValue as Partial<Settings>,
      );
      this.settings = next;
      this.syncPanelState();
      this.applyAppearance();
      this.refreshPosts();
      if (this.capabilities.nativeTheme && next.theme.mode !== previousMode) {
        const requestedMode = next.theme.mode;
        void this.nativeTheme.setMode(requestedMode).catch((error: unknown) => {
          if (this.destroyed) return;
          if (this.settings.theme.mode === requestedMode) {
            this.settings = {
              ...this.settings,
              theme: { ...this.settings.theme, mode: previousMode },
            };
            this.syncPanelState();
            this.applyAppearance();
            void saveSettings(this.settings);
          }
          this.toast(error instanceof Error ? error.message : '原站主题切换失败');
        });
      }
    }
    if (changes[USER_DATA_KEY]?.newValue) {
      this.data = normalizeUserData(
        changes[USER_DATA_KEY].newValue as Partial<UserData>,
      );
      this.syncPanelState();
      this.refreshPosts();
    }
  };

  private toast(message: string): void {
    this.toastElement?.remove();
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastElement = document.createElement('div');
    this.toastElement.className = 'pte-toast';
    this.toastElement.textContent = message;
    document.body.append(this.toastElement);
    this.toastTimer = window.setTimeout(() => {
      this.toastElement?.remove();
      this.toastElement = null;
    }, 2600);
  }
}

export default defineContentScript({
  matches: ['https://treehole.pku.edu.cn/*'],
  main(ctx) {
    const controller = new TreeholeController();
    void controller.init();
    ctx.addEventListener(window, 'wxt:locationchange', (event) =>
      controller.onLocationChange(event.newUrl),
    );
    ctx.onInvalidated(() => controller.destroy());
  },
});
