import { afterEach, describe, expect, it, vi } from 'vitest';
import { HistoryResultsView } from '../src/ui/history-results';
afterEach(() => document.body.replaceChildren());
describe('date controls around the native list', () => {
  it('leaves native cards and virtualization intact and removes only extension controls', () => {
    document.body.innerHTML =
      '<div id="eagleMapContainer"><div id="table_list"><div class="flow-chunk" style="height:10000px"><article class="flow-item-row">Native card</article></div></div></div>';
    const feed = document.getElementById('table_list')!;
    const original = feed.innerHTML;
    const view = new HistoryResultsView(() => {});
    view.mount(document.querySelector<HTMLElement>('.flow-item-row')!);
    expect(feed.previousElementSibling?.className).toBe('pte-history-skeletons');
    expect(feed.previousElementSibling?.previousElementSibling).toBe(view.root);
    expect(feed.nextElementSibling?.className).toBe('pte-history-footer');
    expect(feed.innerHTML).toBe(original);
    expect(feed.className).toBe('');
    view.destroy();
    expect(document.getElementById('eagleMapContainer')?.children).toHaveLength(1);
    expect(feed.innerHTML).toBe(original);
  });
  it('only offers explicit retry after a stop or failure, never a regular load-more button', () => {
    const action = vi.fn();
    document.body.innerHTML = '<div><div id=table_list></div></div>';
    const view = new HistoryResultsView(action);
    view.mount();
    view.update('滚动加载', false, false, 100);
    expect(view.root.textContent).not.toContain('继续加载历史帖');
    expect(
      document.querySelector<HTMLButtonElement>(
        '.pte-history-toolbar button:nth-child(2)',
      )!.hidden,
    ).toBe(true);
    view.update('网络错误', false, false, null, 'error');
    const retry = document.querySelector<HTMLButtonElement>(
      '.pte-history-toolbar button:nth-child(2)',
    )!;
    expect(retry.hidden).toBe(false);
    expect(retry.textContent).toBe('重试加载');
    retry.click();
    expect(action).toHaveBeenCalledWith('resume');
    view.destroy();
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
    view.update('完成', false, true, 100);
    expect(view.root.querySelector<HTMLElement>('.pte-history-progress')!.hidden).toBe(
      true,
    );
  });

  it('shows three skeletons only while loading without native cards', () => {
    document.body.innerHTML = '<div><div id="table_list"></div></div>';
    const view = new HistoryResultsView(() => {});
    view.mount();
    view.update('正在定位日期', true, false);
    const skeletons = document.querySelector<HTMLElement>('.pte-history-skeletons')!;
    expect(skeletons.hidden).toBe(false);
    expect(skeletons.children).toHaveLength(3);
    document.getElementById('table_list')!.innerHTML =
      '<div class="flow-item-row"></div>';
    view.mount();
    expect(skeletons.hidden).toBe(true);
    document.getElementById('table_list')!.replaceChildren();
    view.update('已停止', false, false, 60, 'stopped');
    expect(skeletons.hidden).toBe(true);
    expect(view.root.querySelector<HTMLElement>('.pte-history-progress')!.hidden).toBe(
      true,
    );
    view.destroy();
    expect(document.querySelector('.pte-history-skeletons')).toBeNull();
  });
});
