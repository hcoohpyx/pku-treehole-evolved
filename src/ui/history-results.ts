import { historyPostUrl, type HistoryPost } from '../adapter/treehole-api';
import type { TreeholePost } from '../core/model';
import { toLocalDateKey } from '../core/text';
import { HistoryScrollLoader } from './history-scroll';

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

export class HistoryResultsView {
  readonly root = element('section', 'pte-history');
  private readonly list = element('div', 'pte-history-list');
  private readonly status = element('p', 'pte-history-status');
  private readonly progress = element('div', 'pte-history-progress');
  private readonly progressTrack = element('div', 'pte-progress-track');
  private readonly progressFill = element('div', 'pte-progress-fill');
  private readonly footer = element('div', 'pte-history-footer');
  private readonly footerStatus = element('span', 'pte-history-footer-status');
  private readonly retry = element('button', 'pte-button secondary', '恢复自动加载');
  private readonly stop = element('button', 'pte-button secondary', '停止加载');
  private readonly scroll: HistoryScrollLoader;
  private nativeFeed: HTMLElement | null = null;

  constructor(
    onAction: (action: 'more' | 'resume' | 'stop' | 'reset') => void,
    private readonly onOpenPost: (pid: number) => void = () => {},
  ) {
    this.scroll = new HistoryScrollLoader(this.footer, () => onAction('more'));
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
    const heading = element('div', 'pte-history-heading');
    for (const [button, action] of [
      [this.stop, 'stop'],
      [reset, 'reset'],
    ] as const) {
      button.type = 'button';
      button.addEventListener('click', () => onAction(action));
      controls.append(button);
    }
    toolbar.append(this.status, this.progress, controls);
    heading.append(
      element('h2', '', '日期筛选结果'),
      element('p', 'pte-help', '按时间倒序 · 点击帖子查看详情 · 滚动到底部自动加载'),
    );
    this.retry.type = 'button';
    this.retry.hidden = true;
    this.retry.addEventListener('click', () => onAction('resume'));
    this.footer.setAttribute('role', 'status');
    this.footer.append(this.footerStatus, this.retry);
    this.root.append(heading, toolbar, this.list, this.footer);
  }

  mount(nativeRow?: HTMLElement): void {
    // Stay OUTSIDE the site's virtualized chunks: hiding rows inside one leaves
    // its cached height behind, so the real page bottom can be far below us.
    const nativeFeed =
      nativeRow?.closest<HTMLElement>('#table_list, .flow-container') ??
      document.querySelector<HTMLElement>(
        '#eagleMapContainer > #table_list, #eagleMapContainer > .flow-container',
      );
    if (this.nativeFeed !== nativeFeed) {
      this.nativeFeed?.classList.remove('pte-history-native-feed');
      this.nativeFeed = nativeFeed;
      this.nativeFeed?.classList.add('pte-history-native-feed');
    }
    const container =
      nativeFeed?.parentElement ??
      nativeRow?.parentElement ??
      document.querySelector<HTMLElement>(
        '#eagleMapContainer, .left-container, .content',
      );
    this.root.classList.toggle('pte-history-floating', !container);
    if (this.root.parentElement === (container ?? document.body)) return;
    if (container) container.prepend(this.root);
    else document.body.append(this.root);
    this.scroll.connect();
  }

  update(
    message: string,
    loading: boolean,
    complete: boolean,
    progress: number | null = null,
    pauseReason: 'stopped' | 'error' | 'filtered' | null = null,
  ): void {
    this.status.textContent = message;
    this.retry.hidden = loading || complete || !pauseReason;
    this.retry.textContent = pauseReason === 'error' ? '重试加载' : '恢复自动加载';
    this.stop.hidden = !loading;
    this.footer.dataset.state = loading
      ? 'loading'
      : complete
        ? 'complete'
        : pauseReason
          ? 'paused'
          : 'ready';
    this.footerStatus.textContent = loading
      ? '正在加载历史帖子…'
      : complete
        ? '已到达所选日期范围末尾'
        : pauseReason
          ? message
          : '滚动到底部自动加载';
    this.scroll.update(!loading && !complete && !pauseReason);
    this.root.setAttribute('aria-busy', String(loading));
    this.progress.hidden = !loading && progress === null;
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

  add(post: HistoryPost): TreeholePost {
    const id = String(post.pid);
    const date = new Date(post.timestamp * 1000);
    const publishedAt = `${toLocalDateKey(date)} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    const row = element('article', 'flow-item-row pte-history-post');
    row.dataset.ptePostId = id;
    row.dataset.timestamp = String(post.timestamp);
    const root = element('div', 'flow-item');
    const surface = element('div', 'box-top');
    const box = element('div', 'box box-post');
    const header = element('div', 'box-header');
    const time = element('time', 'pte-history-time', publishedAt);
    time.dateTime = date.toISOString();
    header.append(
      element('code', 'box-id', `#${id}`),
      time,
      element('span', 'pte-history-reply-count', `${post.replyCount} 条回复`),
    );
    const content = element('div', 'box-content');
    content.append(element('div', 'content-fold-body', post.content));
    box.append(header, content);
    surface.append(box);
    root.append(surface);
    const replyArea = element('div', 'flow-reply-row');
    replyArea.setAttribute('aria-label', `帖子 ${id} 的回复预览`);
    // Reproduce the native card hierarchy without copying Vue's build-specific
    // scope attributes, author identities, event handlers, or untrusted HTML.
    const replyElements = post.replies.map((reply) => {
      const item = element('div', 'flow-reply reply-flow-box dialog-hole-reply');
      const replyBox = element('div', 'box box-transparent');
      const replyContent = element('div', 'box-content');
      replyContent.append(element('div', 'content-fold-body', reply));
      replyBox.append(replyContent);
      item.append(replyBox);
      return item;
    });
    replyArea.append(...replyElements);
    if (post.replyCount > post.replies.length) {
      replyArea.append(
        element(
          'p',
          'pte-help pte-history-reply-note',
          `已显示 ${post.replies.length} / ${post.replyCount} 条回复，点击帖子查看完整内容`,
        ),
      );
    }
    row.append(root, replyArea);
    const open = (event: MouseEvent | KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      )
        return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          'button, a, input, select, textarea, summary, .pte-post-actions, .pte-reply-copy',
        )
      )
        return;
      if (window.getSelection()?.toString()) return;
      if (event instanceof MouseEvent && event.button !== 0) return;
      if (event instanceof KeyboardEvent) {
        if (
          event.target !== root ||
          !['Enter', ' '].includes(event.key) ||
          event.repeat
        )
          return;
        event.preventDefault();
      }
      this.onOpenPost(post.pid);
    };
    root.tabIndex = 0;
    root.setAttribute('role', 'button');
    root.setAttribute('aria-label', `查看帖子 #${id} 的详情`);
    root.addEventListener('click', open);
    root.addEventListener('keydown', open);
    replyArea.addEventListener('click', open);
    const next = Array.from(this.list.children).find((child) => {
      const other = child as HTMLElement;
      return (
        Number(other.dataset.timestamp) < post.timestamp ||
        (Number(other.dataset.timestamp) === post.timestamp &&
          Number(other.dataset.ptePostId) < post.pid)
      );
    });
    this.list.insertBefore(row, next ?? null);
    return {
      id,
      row,
      root,
      date,
      publishedAt,
      content: post.content,
      replyTexts: [...post.replies],
      replyElements,
      searchText: [post.content, ...post.replies].join('\n'),
      sourceUrl: historyPostUrl(post.pid),
    };
  }

  destroy(): void {
    this.scroll.destroy();
    this.nativeFeed?.classList.remove('pte-history-native-feed');
    this.root.remove();
  }
}
