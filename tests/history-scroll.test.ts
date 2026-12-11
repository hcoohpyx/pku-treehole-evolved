import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoryScrollLoader } from '../src/ui/history-scroll';

let loader: HistoryScrollLoader | undefined;
let feed: HTMLElement;
let sentinel: HTMLElement;
let onMore: ReturnType<typeof vi.fn<() => void>>;
let bottom = 400;
beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML =
    '<div id="feed" style="overflow-y:auto"><section><div id="end"></div></section></div><div id="detail"></div>';
  feed = document.getElementById('feed')!;
  sentinel = document.getElementById('end')!;
  bottom = 400;
  vi.spyOn(sentinel, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  vi.spyOn(sentinel, 'getBoundingClientRect').mockImplementation(
    () => ({ top: bottom, bottom: bottom + 40 }) as DOMRect,
  );
  vi.spyOn(feed, 'getBoundingClientRect').mockReturnValue({
    top: 10,
    bottom: 500,
  } as DOMRect);
  onMore = vi.fn();
  loader = new HistoryScrollLoader(sentinel, onMore);
  loader.connect();
});
afterEach(() => {
  loader?.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('history infinite scroll', () => {
  it('fills a short first screen and latches until the batch finishes', async () => {
    loader!.update(true);
    for (let i = 0; i < 10; i++) feed.dispatchEvent(new Event('scroll'));
    await vi.runAllTimersAsync();
    expect(onMore).toHaveBeenCalledTimes(1);
    feed.dispatchEvent(new Event('scroll'));
    await vi.runAllTimersAsync();
    expect(onMore).toHaveBeenCalledTimes(1);
    loader!.update(true);
    await vi.runAllTimersAsync();
    expect(onMore).toHaveBeenCalledTimes(2);
  });

  it('only loads near the feed bottom, not while scrolling the detail or reply strip', async () => {
    bottom = 1000;
    loader!.update(true);
    await vi.runAllTimersAsync();
    expect(onMore).not.toHaveBeenCalled();
    bottom = 400;
    document.getElementById('detail')!.dispatchEvent(new Event('scroll'));
    await vi.runAllTimersAsync();
    expect(onMore).not.toHaveBeenCalled();
    feed.dispatchEvent(new Event('scroll'));
    await vi.runAllTimersAsync();
    expect(onMore).toHaveBeenCalledTimes(1);
  });

  it('does not fetch behind an open native sidebar and resumes after closing it', async () => {
    const detail = document.getElementById('detail')!;
    detail.className = 'sidebar-container sidebar-on';
    vi.spyOn(detail, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    loader!.update(true);
    await vi.runAllTimersAsync();
    expect(onMore).not.toHaveBeenCalled();
    detail.classList.remove('sidebar-on');
    document.dispatchEvent(new Event('click'));
    await vi.runAllTimersAsync();
    expect(onMore).toHaveBeenCalledTimes(1);
  });

  it('stays stopped on pending timers and disconnects all observers on destroy', async () => {
    const disconnect = vi.fn();
    const observe = vi.fn();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe = observe;
        disconnect = disconnect;
      },
    );
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = observe;
        disconnect = disconnect;
      },
    );
    loader!.connect();
    loader!.update(true);
    loader!.update(false);
    await vi.runAllTimersAsync();
    expect(onMore).not.toHaveBeenCalled();
    loader!.update(true);
    loader!.destroy();
    loader = undefined;
    feed.dispatchEvent(new Event('scroll'));
    await vi.runAllTimersAsync();
    expect(disconnect).toHaveBeenCalledTimes(2);
    expect(onMore).not.toHaveBeenCalled();
  });
});
