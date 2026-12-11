import { afterEach, describe, expect, it, vi } from 'vitest';
import { HistoryResultsView } from '../src/ui/history-results';
import type { HistoryPost } from '../src/adapter/treehole-api';
import { syncPostActions } from '../src/ui/post-actions';
import {
  DEFAULT_SETTINGS,
  DEFAULT_USER_DATA,
  DEFAULT_FOLDER_ID,
} from '../src/core/defaults';

const fixture: HistoryPost = {
  pid: 123,
  timestamp: 1796904000,
  content: '<img src=x onerror=alert(1)>\n正文',
  replies: ['回复 <script>alert(1)</script>'],
  replyCount: 5,
};

afterEach(() => document.body.replaceChildren());

describe('native-style history results', () => {
  it('mounts outside virtualized chunks, hides spacer heights, and restores the native feed', () => {
    document.body.innerHTML =
      '<div id="eagleMapContainer"><div id="table_list" class="flow-container"><div class="flow-chunk" style="height:10000px"><div><div class="flow-item-row"></div></div></div></div></div>';
    const view = new HistoryResultsView(() => {});
    view.mount(document.querySelector<HTMLElement>('.flow-item-row')!);
    expect(view.root.parentElement?.id).toBe('eagleMapContainer');
    expect(
      document
        .getElementById('table_list')
        ?.classList.contains('pte-history-native-feed'),
    ).toBe(true);
    view.destroy();
    expect(
      document
        .getElementById('table_list')
        ?.classList.contains('pte-history-native-feed'),
    ).toBe(false);
    expect(document.querySelector('.flow-chunk')?.getAttribute('style')).toBe(
      'height:10000px',
    );
  });

  it('uses native card and reply hierarchy without treating post text as HTML', () => {
    const view = new HistoryResultsView(() => {});
    const post = view.add(fixture);
    expect(post.root.querySelector(':scope > .box-top > .box.box-post')).not.toBeNull();
    expect(post.row.querySelector('code.box-id')?.textContent).toBe('#123');
    expect(post.row.querySelector('time')?.dateTime).toBe(
      new Date(fixture.timestamp * 1000).toISOString(),
    );
    expect(post.root.querySelector('.content-fold-body')?.textContent).toBe(
      fixture.content,
    );
    expect(
      post.replyElements[0]?.querySelector('.box > .box-content > .content-fold-body')
        ?.textContent,
    ).toBe(fixture.replies[0]);
    expect(post.row.querySelector('script, img')).toBeNull();
    expect(post.row.querySelector('.pte-history-reply-note')?.textContent).toContain(
      '1 / 5',
    );
    expect(post.row.querySelector('a')).toBeNull();
    expect(post.root.getAttribute('role')).toBe('button');
    expect(post.root.tabIndex).toBe(0);
    expect(post.searchText).toBe([fixture.content, ...fixture.replies].join('\n'));
  });

  it('opens the card or reply preview without a link and supports keyboard activation', () => {
    const open = vi.fn();
    const view = new HistoryResultsView(() => {}, open);
    const post = view.add(fixture);
    document.body.append(view.root);
    post.root.querySelector<HTMLElement>('.box-content')!.click();
    post.replyElements[0]!.click();
    post.root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    post.root.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
    expect(open).toHaveBeenCalledTimes(4);
    expect(open).toHaveBeenLastCalledWith(123);
    post.root.dispatchEvent(new MouseEvent('click', { ctrlKey: true }));
    post.root.dispatchEvent(new MouseEvent('click', { button: 1 }));
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => 'selected',
    } as Selection);
    post.root.click();
    expect(open).toHaveBeenCalledTimes(4);
    vi.restoreAllMocks();
    view.destroy();
  });

  it('only offers explicit retry after a stop or failure, never a regular load-more button', () => {
    const action = vi.fn();
    const view = new HistoryResultsView(action);
    view.update('滚动加载', false, false, 100);
    expect(view.root.textContent).not.toContain('继续加载历史帖');
    expect(
      view.root.querySelector<HTMLButtonElement>('.pte-history-footer button')!.hidden,
    ).toBe(true);
    view.update('网络错误', false, false, null, 'error');
    const retry = view.root.querySelector<HTMLButtonElement>(
      '.pte-history-footer button',
    )!;
    expect(retry.hidden).toBe(false);
    expect(retry.textContent).toBe('重试加载');
    retry.click();
    expect(action).toHaveBeenCalledWith('resume');
    view.destroy();
  });

  it('keeps actions outside the main card and reply copy controls outside reply content', () => {
    const open = vi.fn();
    const view = new HistoryResultsView(() => {}, open);
    const post = view.add(fixture);
    syncPostActions(
      post,
      structuredClone(DEFAULT_SETTINGS),
      structuredClone(DEFAULT_USER_DATA),
      DEFAULT_FOLDER_ID,
    );
    expect(post.row.querySelector(':scope > .pte-post-actions')).not.toBeNull();
    expect(post.root.querySelector('button')).toBeNull();
    expect(
      post.replyElements[0]?.querySelector(':scope > .pte-reply-copy'),
    ).not.toBeNull();
    expect(post.replyElements[0]?.querySelector('.box-content')?.textContent).toBe(
      fixture.replies[0],
    );
    post.row.querySelector<HTMLElement>('summary')!.click();
    post.replyElements[0]!.querySelector<HTMLButtonElement>('.pte-reply-copy')!.click();
    expect(open).not.toHaveBeenCalled();
    view.destroy();
  });

  it('leaves the reply strip empty when there are no replies', () => {
    const view = new HistoryResultsView(() => {});
    const post = view.add({ ...fixture, replies: [], replyCount: 0 });
    expect(post.row.querySelector('.flow-reply-row')?.childElementCount).toBe(0);
  });

  it('keeps progress accessible, hides indeterminate values and resets batch state', () => {
    const view = new HistoryResultsView(() => {});
    view.update('加载中', true, false, 70);
    expect(
      view.root.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow'),
    ).toBe('70');
    expect(
      view.root
        .querySelector<HTMLElement>('.pte-progress-fill')
        ?.style.getPropertyValue('--pte-progress'),
    ).toBe('0.7');
    view.update('新批次', true, false, 0);
    expect(
      view.root.querySelector<HTMLElement>('.pte-history-progress')?.dataset.progress,
    ).toBe('0');
    view.update('定位中', true, false);
    expect(
      view.root.querySelector('[role=progressbar]')?.hasAttribute('aria-valuenow'),
    ).toBe(false);
    expect(
      view.root.querySelector<HTMLElement>('.pte-history-progress')?.dataset.progress,
    ).toBeUndefined();
  });
});
