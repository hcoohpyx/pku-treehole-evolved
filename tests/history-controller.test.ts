import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import type { HistoryPost } from '../src/adapter/treehole-api';
import { DEFAULT_SETTINGS, DEFAULT_USER_DATA } from '../src/core/defaults';
import type { Settings } from '../src/core/model';
import { toLocalDateKey } from '../src/core/text';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  addListener: vi.fn(),
  removeListener: vi.fn(),
  fetchPage: vi.fn(),
  fetchPid: vi.fn(),
  openDetail: vi.fn(),
}));
vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: { get: mocks.get, set: mocks.set },
      onChanged: {
        addListener: mocks.addListener,
        removeListener: mocks.removeListener,
      },
    },
  },
}));
vi.mock('../src/adapter/treehole-api', async (original) => ({
  ...(await original<typeof import('../src/adapter/treehole-api')>()),
  fetchHistoryPage: mocks.fetchPage,
  fetchHistoryProbePage: mocks.fetchPage,
  fetchHistoryByPid: mocks.fetchPid,
}));

vi.mock('../src/adapter/native-detail', () => ({ openNativeDetail: mocks.openDetail }));

type Content = typeof import('../entrypoints/content/index');
let Controller: Content['TreeholeController'];
let controller: InstanceType<Content['TreeholeController']> | undefined;
let settings: Settings;

beforeAll(async () => {
  vi.stubGlobal('defineContentScript', (value: unknown) => value);
  Controller = (await import('../entrypoints/content/index')).TreeholeController;
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  document.body.replaceChildren();
  settings = structuredClone(DEFAULT_SETTINGS);
  settings.filters.dateFrom = '2026-12-01';
  settings.filters.dateTo = '2026-12-01';
  mocks.get.mockImplementation(async (key: string) =>
    key === 'settings'
      ? { settings }
      : { userData: structuredClone(DEFAULT_USER_DATA) },
  );
  mocks.set.mockResolvedValue(undefined);
  mocks.openDetail.mockResolvedValue(undefined);
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});
afterEach(() => {
  controller?.destroy();
  controller = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function post(
  pid: number,
  date = '2026-12-01T12:00:00',
  content = '历史正文',
  replies: string[] = [],
): HistoryPost {
  return {
    pid,
    timestamp: new Date(date).getTime() / 1000,
    content,
    replies,
    replyCount: replies.length,
  };
}
async function init() {
  controller = new Controller();
  await controller.init();
}
async function clickButton(text: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) =>
      (button.textContent?.trim() === text ||
        (text === '树洞增强' &&
          button.getAttribute('aria-label') === '打开树洞增强面板')) &&
      !button.hidden,
  );
  expect(button, `button: ${text}`).toBeDefined();
  button!.click();
  await nextTick();
}
async function reachBottom() {
  const sentinel = document.querySelector<HTMLElement>('.pte-history-footer')!;
  const rects = vi
    .spyOn(sentinel, 'getClientRects')
    .mockReturnValue([{}] as unknown as DOMRectList);
  const rect = vi
    .spyOn(sentinel, 'getBoundingClientRect')
    .mockReturnValue({ top: 200, bottom: 250 } as DOMRect);
  document.dispatchEvent(new Event('scroll'));
  await vi.advanceTimersByTimeAsync(120);
  rects.mockRestore();
  rect.mockRestore();
}
function changeSettings(next: Settings) {
  const listener = mocks.addListener.mock.calls[0]![0];
  listener({ settings: { newValue: next } }, 'local');
}

describe('date history integration', () => {
  it('opens historical cards in native detail without resetting the session or navigation', async () => {
    mocks.fetchPage.mockImplementation(async (page: number) =>
      page === 1 ? [post(123)] : [],
    );
    await init();
    await vi.runAllTimersAsync();
    const url = location.href;
    const requests = mocks.fetchPage.mock.calls.length;
    const card = document.querySelector<HTMLElement>('.pte-history-post > .flow-item')!;
    card.click();
    card.click();
    await Promise.resolve();
    expect(mocks.openDetail).toHaveBeenCalledTimes(1);
    expect(mocks.openDetail).toHaveBeenCalledWith(123);
    expect(mocks.fetchPage).toHaveBeenCalledTimes(requests);
    expect(location.href).toBe(url);
    expect(document.querySelector('.pte-history-post > .flow-item')).toBe(card);
    mocks.openDetail.mockRejectedValueOnce(new Error('native unavailable'));
    card.click();
    await Promise.resolve();
    expect(document.querySelector('.pte-toast')?.textContent).toContain('暂时无法打开');
    expect(location.href).toBe(url);
  });

  it('bounds automatic backfill when all results are filtered and preserves explicit stop', async () => {
    settings.filters.excludeKeywords = ['广告'];
    mocks.fetchPage.mockImplementation(async (page: number) => [
      post(10000 - page, undefined, '广告'),
    ]);
    await init();
    const sentinel = document.querySelector<HTMLElement>('.pte-history-footer')!;
    vi.spyOn(sentinel, 'getClientRects').mockReturnValue([
      {},
    ] as unknown as DOMRectList);
    vi.spyOn(sentinel, 'getBoundingClientRect').mockReturnValue({
      top: 200,
      bottom: 250,
    } as DOMRect);
    await vi.runAllTimersAsync();
    expect(document.querySelector('.pte-history-status')?.textContent).toContain(
      '连续多批',
    );
    const requests = mocks.fetchPage.mock.calls.length;
    expect(requests).toBeLessThan(60);
    document.dispatchEvent(new Event('scroll'));
    await vi.runAllTimersAsync();
    expect(mocks.fetchPage).toHaveBeenCalledTimes(requests);
    await clickButton('恢复自动加载');
    await vi.advanceTimersByTimeAsync(1000);
    await clickButton('停止加载');
    await vi.runAllTimersAsync();
    const stoppedRequests = mocks.fetchPage.mock.calls.length;
    document.dispatchEvent(new Event('scroll'));
    await vi.runAllTimersAsync();
    expect(mocks.fetchPage).toHaveBeenCalledTimes(stoppedRequests);
  });

  it('does not auto-retry failed requests even when the bottom remains visible', async () => {
    mocks.fetchPage.mockRejectedValue(new Error('网络错误'));
    await init();
    await vi.runAllTimersAsync();
    const requests = mocks.fetchPage.mock.calls.length;
    await reachBottom();
    await vi.runAllTimersAsync();
    expect(mocks.fetchPage).toHaveBeenCalledTimes(requests);
    expect(document.querySelector('.pte-history-footer')?.textContent).toContain(
      '重试加载',
    );
  });

  it('follows live system appearance only in system mode and cleans up listeners', async () => {
    const media = Object.assign(new EventTarget(), { matches: true });
    const add = vi.spyOn(media, 'addEventListener');
    const remove = vi.spyOn(media, 'removeEventListener');
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => media),
    );
    settings.theme.mode = 'system';
    settings.filters.dateFrom = settings.filters.dateTo = '';
    await init();
    expect(add).toHaveBeenCalledWith('change', expect.any(Function));
    expect(document.documentElement.classList.contains('pte-theme-dark')).toBe(true);
    expect(document.documentElement.style.getPropertyValue('--pte-bg')).toBe('#121212');
    media.matches = false;
    media.dispatchEvent(new Event('change'));
    expect(document.documentElement.classList.contains('pte-theme-light')).toBe(true);
    expect(document.documentElement.style.getPropertyValue('--pte-bg')).toBe('#f5f6f8');
    const manual = structuredClone(settings);
    manual.theme.mode = 'dark';
    changeSettings(manual);
    media.dispatchEvent(new Event('change'));
    expect(document.documentElement.classList.contains('pte-theme-dark')).toBe(true);
    manual.theme.mode = 'system';
    manual.features.appearance = false;
    changeSettings(manual);
    media.matches = true;
    media.dispatchEvent(new Event('change'));
    expect(document.documentElement.classList.contains('pte-theme-enabled')).toBe(
      false,
    );
    expect(document.documentElement.classList.contains('pte-theme-dark')).toBe(false);
    expect(mocks.fetchPage).not.toHaveBeenCalled();
    controller!.destroy();
    controller = undefined;
    expect(remove).toHaveBeenCalledWith('change', add.mock.calls[0]![1]);
  });

  it('shows validated results before the batch finishes and keeps them on stop/resume', async () => {
    const values = Array.from({ length: 30 }, (_, i) => post(100 - i));
    mocks.fetchPage.mockImplementation(async (page: number) =>
      values.slice((page - 1) * 2, page * 2),
    );
    await init();
    await vi.advanceTimersByTimeAsync(500);
    expect(document.querySelector('.pte-history')?.getAttribute('aria-busy')).toBe(
      'true',
    );
    expect(document.querySelectorAll('.pte-history-post')).toHaveLength(2);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
    await clickButton('停止加载');
    await vi.runAllTimersAsync();
    expect(document.querySelectorAll('.pte-history-post')).toHaveLength(2);
    await clickButton('恢复自动加载');
    await vi.runAllTimersAsync();
    const ids = [...document.querySelectorAll<HTMLElement>('.pte-history-post')].map(
      (row) => row.dataset.ptePostId,
    );
    expect(ids.length).toBeGreaterThan(2);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('applies exclusions to streamed results immediately and clears them when dates change', async () => {
    settings.filters.excludeKeywords = ['广告'];
    mocks.fetchPage.mockImplementation(async (page: number) => [
      post(100 - page, undefined, '广告'),
    ]);
    await init();
    await vi.advanceTimersByTimeAsync(500);
    expect(document.querySelectorAll('.pte-history-post')).toHaveLength(1);
    expect(
      document.querySelectorAll('.pte-history-post:not(.pte-filtered)'),
    ).toHaveLength(0);
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
    const next = structuredClone(settings);
    next.filters.dateFrom = next.filters.dateTo = '';
    changeSettings(next);
    await vi.runAllTimersAsync();
    expect(document.querySelector('.pte-history')).toBeNull();
  });

  it('keeps already displayed results when a later streamed page fails', async () => {
    let calls = 0;
    mocks.fetchPage.mockImplementation(async (page: number) => {
      calls += 1;
      if (calls === 3) throw new Error('后续页面加载失败');
      return [post(100 - page)];
    });
    await init();
    await vi.runAllTimersAsync();
    expect(document.querySelectorAll('.pte-history-post')).toHaveLength(1);
    expect(document.querySelector('.pte-history-status')?.textContent).toBe(
      '后续页面加载失败',
    );
    expect(document.querySelector('.pte-history')?.getAttribute('aria-busy')).toBe(
      'false',
    );
    await clickButton('重试加载');
    await vi.runAllTimersAsync();
    expect(document.querySelectorAll('[data-pte-post-id="99"]')).toHaveLength(1);
    expect(document.querySelectorAll('.pte-history-post').length).toBeGreaterThan(1);
  });

  it('shows indeterminate location and real per-batch progress in both views', async () => {
    let resolveFirst!: (posts: HistoryPost[]) => void;
    mocks.fetchPage
      .mockImplementationOnce(
        () =>
          new Promise<HistoryPost[]>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementation(async (page: number) => [post(100 - page)]);
    await init();
    await clickButton('树洞增强');
    const bars = () => [...document.querySelectorAll('[role="progressbar"]')];
    expect(bars()).toHaveLength(2);
    for (const bar of bars()) {
      expect(bar.getAttribute('aria-label')).toBe('日期定位进度');
      expect(bar.hasAttribute('aria-valuenow')).toBe(false);
    }
    expect(document.body.textContent).not.toMatch(/已请求\s*\d+\s*页/);
    resolveFirst([post(99)]);
    await vi.advanceTimersByTimeAsync(1000);
    for (const bar of bars()) {
      expect(bar.getAttribute('aria-label')).toBe('本批加载进度');
      expect(bar.getAttribute('aria-valuenow')).toBe('20');
    }
    const progressText = () =>
      [...document.querySelectorAll('.pte-history-progress')].map((bar) =>
        bar.textContent?.trim(),
      );
    expect(progressText()).toEqual(['', '']);
    await vi.runAllTimersAsync();
    expect(bars().map((bar) => bar.getAttribute('aria-valuenow'))).toEqual([
      '100',
      '100',
    ]);
    expect(progressText()).toEqual(['', '']);
    expect(document.querySelector('.pte-history-status')?.textContent).not.toContain(
      '加载完毕',
    );
    await reachBottom();
    await vi.advanceTimersByTimeAsync(0);
    expect(bars().map((bar) => bar.getAttribute('aria-valuenow'))).toEqual(['0', '0']);
    await vi.runAllTimersAsync();
    expect(bars().map((bar) => bar.getAttribute('aria-valuenow'))).toEqual([
      '100',
      '100',
    ]);
    await clickButton('返回当前列表');
    expect(document.querySelector('[role="progressbar"]')).toBeNull();
  });

  it('hides progress on failure instead of reporting completion and supports retry', async () => {
    mocks.fetchPage
      .mockResolvedValueOnce([post(99)])
      .mockRejectedValueOnce(new Error('模拟网络错误'))
      .mockImplementation(async (page: number) => (page === 1 ? [post(99)] : []));
    await init();
    await vi.runAllTimersAsync();
    expect(document.querySelector('.pte-history-status')?.textContent).toBe(
      '模拟网络错误',
    );
    expect(document.querySelector<HTMLElement>('.pte-history-progress')?.hidden).toBe(
      true,
    );
    expect(
      document.querySelector('[role="progressbar"]')?.hasAttribute('aria-valuenow'),
    ).toBe(false);
    await clickButton('重试加载');
    await vi.runAllTimersAsync();
    expect(
      document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow'),
    ).toBe('100');
    expect(document.querySelector('.pte-history-status')?.textContent).toContain(
      '加载完毕',
    );
  });

  it('leaves original post details readable with saved date filters', async () => {
    vi.stubGlobal(
      'location',
      new URL('https://treehole.pku.edu.cn/ch/web/postDetail?pid=123'),
    );
    const row = document.createElement('div');
    row.className = 'flow-item-row';
    row.innerHTML =
      '<div class="flow-item"><div class="box-header"><span class="box-id">#123</span> 2026-12-11 12:00</div><div class="box-content"><div class="content-fold-body">原帖正文</div></div></div>';
    document.body.append(row);
    await init();
    await vi.runAllTimersAsync();
    expect(mocks.fetchPage).not.toHaveBeenCalled();
    expect(document.querySelector('.pte-history')).toBeNull();
    expect(row.classList.contains('pte-filtered')).toBe(false);
    expect(row.classList.contains('pte-native-during-history')).toBe(false);
  });

  it('cancels history when navigating to post details in the same tab', async () => {
    let signal!: AbortSignal;
    mocks.fetchPage.mockImplementation((_page: number, value: AbortSignal) => {
      signal = value;
      return new Promise(() => {});
    });
    await init();
    await Promise.resolve();
    // Navigation events may carry the destination before location.href changes.
    controller!.onLocationChange(
      new URL('https://treehole.pku.edu.cn/ch/web/postDetail?pid=123'),
    );
    expect(signal.aborted).toBe(true);
    expect(document.querySelector('.pte-history')).toBeNull();
    await vi.runAllTimersAsync();
  });

  it('does not mount or request when destroyed before settings finish loading', async () => {
    let resolveSettings!: (data: unknown) => void;
    mocks.get.mockImplementation((key: string) =>
      key === 'settings'
        ? new Promise((resolve) => {
            resolveSettings = resolve;
          })
        : Promise.resolve({ userData: structuredClone(DEFAULT_USER_DATA) }),
    );
    controller = new Controller();
    const pending = controller.init();
    controller.destroy();
    controller = undefined;
    resolveSettings({ settings });
    await pending;
    expect(document.querySelector('.pte-launcher')).toBeNull();
    expect(mocks.addListener).not.toHaveBeenCalled();
    expect(mocks.fetchPage).not.toHaveBeenCalled();
  });

  it('jumps to an old date without scrolling or requiring a native DOM post', async () => {
    const start = new Date('2026-12-11T12:00:00').getTime() / 1000;
    const posts = Array.from({ length: 2500 }, (_, index) => ({
      ...post(10000 - index),
      timestamp: start - index * 600,
    }));
    mocks.fetchPage.mockImplementation(async (page: number) =>
      posts.slice((page - 1) * 10, page * 10),
    );
    await init();
    await vi.runAllTimersAsync();
    expect(window.scrollTo).not.toHaveBeenCalled();
    expect(mocks.fetchPage.mock.calls.length).toBeLessThan(30);
    expect(document.querySelector('.pte-history-post')).not.toBeNull();
    expect(document.querySelector('.pte-history-status')?.textContent).not.toContain(
      '加载完毕',
    );
    for (
      let i = 0;
      i < 10 &&
      !document.querySelector('.pte-history-status')?.textContent?.includes('加载完毕');
      i += 1
    ) {
      await reachBottom();
      await vi.runAllTimersAsync();
    }
    const expected = posts
      .filter(
        (item) => toLocalDateKey(new Date(item.timestamp * 1000)) === '2026-12-01',
      )
      .map((item) => String(item.pid));
    const actual = [...document.querySelectorAll<HTMLElement>('.pte-history-post')].map(
      (row) => row.dataset.ptePostId,
    );
    expect(actual).toEqual(expected);
    expect(document.querySelector('.pte-history-status')?.textContent).toContain(
      '加载完毕',
    );
  });

  it('applies reply exclusions, saves favorites and copies raw text safely', async () => {
    mocks.fetchPage.mockImplementation(async (page: number) =>
      page === 1
        ? [
            post(8, undefined, '<img src=x onerror=alert(1)>'),
            post(7, undefined, '普通主帖', ['广告']),
          ]
        : [],
    );
    settings.filters.excludeKeywords = ['广告'];
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    await init();
    await vi.runAllTimersAsync();
    expect(
      document
        .querySelector('[data-pte-post-id="7"]')
        ?.classList.contains('pte-filtered'),
    ).toBe(true);
    expect(document.querySelector('.pte-history img')).toBeNull();
    document
      .querySelector<HTMLButtonElement>(
        '[data-pte-post-id="8"] [data-pte-action="copy-content"]',
      )!
      .click();
    expect(writeText).toHaveBeenCalledWith('<img src=x onerror=alert(1)>');
    document
      .querySelector<HTMLButtonElement>(
        '[data-pte-post-id="8"] [data-pte-action="favorite"]',
      )!
      .click();
    await nextTick();
    expect(mocks.set).toHaveBeenCalledWith(
      expect.objectContaining({
        userData: expect.objectContaining({
          folders: expect.arrayContaining([
            expect.objectContaining({
              posts: expect.arrayContaining([
                expect.objectContaining({
                  id: '8',
                  sourceUrl: 'https://treehole.pku.edu.cn/ch/web/postDetail?pid=8',
                }),
              ]),
            }),
          ]),
        }),
      }),
    );
    document
      .querySelector<HTMLButtonElement>(
        '[data-pte-post-id="8"] [data-pte-action="hide"]',
      )!
      .click();
    await nextTick();
    expect(
      document
        .querySelector('[data-pte-post-id="8"]')
        ?.classList.contains('pte-filtered'),
    ).toBe(true);
    expect(document.querySelector('.pte-history-status')?.textContent).toContain(
      '0 / 2',
    );
  });

  it('continues automatically when every post in a batch is excluded', async () => {
    const posts = Array.from({ length: 80 }, (_, index) =>
      post(100 - index, undefined, index < 60 ? '广告' : '正常'),
    );
    mocks.fetchPage.mockImplementation(async (page: number) =>
      posts.slice((page - 1) * 10, page * 10),
    );
    settings.filters.excludeKeywords = ['广告'];
    await init();
    await vi.runAllTimersAsync();
    expect(
      document.querySelectorAll('.pte-history-post:not(.pte-filtered)'),
    ).toHaveLength(0);
    await reachBottom();
    await vi.runAllTimersAsync();
    expect(
      document.querySelectorAll('.pte-history-post:not(.pte-filtered)').length,
    ).toBeGreaterThan(0);
  });

  it('aborts old requests on a changed range and discards late responses', async () => {
    let resolveOld!: (posts: HistoryPost[]) => void;
    let oldSignal!: AbortSignal;
    mocks.fetchPage
      .mockImplementationOnce((_page: number, signal: AbortSignal) => {
        oldSignal = signal;
        return new Promise<HistoryPost[]>((resolve) => {
          resolveOld = resolve;
        });
      })
      .mockImplementation(async (page: number) =>
        page === 1 ? [post(22, '2026-11-30T12:00:00')] : [],
      );
    await init();
    await Promise.resolve();
    const next = structuredClone(settings);
    next.filters.dateFrom = next.filters.dateTo = '2026-11-30';
    changeSettings(next);
    expect(oldSignal.aborted).toBe(true);
    resolveOld([post(99)]);
    await vi.runAllTimersAsync();
    expect(document.querySelector('[data-pte-post-id="99"]')).toBeNull();
    expect(document.querySelector('[data-pte-post-id="22"]')).not.toBeNull();
  });

  it('stops on demand, resumes, and restores the native list when dates are cleared', async () => {
    const native = document.createElement('div');
    native.innerHTML =
      '<div class="flow-item-row"><div class="flow-item"><div class="box-header"><span class="box-id">#2</span> 2026-12-11 12:00</div><div class="box-content"><div class="content-fold-body">当前帖</div></div></div></div>';
    document.body.append(native);
    let signal!: AbortSignal;
    mocks.fetchPage
      .mockImplementationOnce((_page: number, value: AbortSignal) => {
        signal = value;
        return new Promise(() => {});
      })
      .mockImplementation(async (page: number) => (page === 1 ? [post(1)] : []));
    await init();
    await Promise.resolve();
    expect(
      document
        .querySelector('[data-pte-post-id="2"]')
        ?.classList.contains('pte-native-during-history'),
    ).toBe(true);
    await clickButton('停止加载');
    expect(signal.aborted).toBe(true);
    expect(document.querySelector<HTMLElement>('.pte-history-progress')?.hidden).toBe(
      true,
    );
    await vi.runAllTimersAsync();
    await clickButton('恢复自动加载');
    await vi.runAllTimersAsync();
    expect(document.querySelector('[data-pte-post-id="1"]')).not.toBeNull();
    await clickButton('返回当前列表');
    expect(document.querySelector('.pte-history')).toBeNull();
    expect(
      document
        .querySelector('[data-pte-post-id="2"]')
        ?.classList.contains('pte-native-during-history'),
    ).toBe(false);
  });

  it('aborts requests and removes the result view on destroy', async () => {
    let signal!: AbortSignal;
    mocks.fetchPage.mockImplementation((_page: number, value: AbortSignal) => {
      signal = value;
      return new Promise(() => {});
    });
    await init();
    await Promise.resolve();
    controller!.destroy();
    controller = undefined;
    expect(signal.aborted).toBe(true);
    await vi.runAllTimersAsync();
    expect(document.querySelector('.pte-history')).toBeNull();
  });
});

it('routes old dates through PID lookups and streams native-style full results', async () => {
  settings.filters.dateFrom = settings.filters.dateTo = '2020-01-01';
  const start = new Date('2020-01-01T00:00:00').getTime() / 1000;
  const oldPost = (pid: number, full = false) => ({
    ...post(pid),
    timestamp: start + (pid - 100) * 3600,
    replies: full ? ['完整预览'] : [],
  });
  mocks.fetchPage.mockResolvedValue([oldPost(1000)]);
  mocks.fetchPid.mockImplementation(
    async (pid: number, _signal: AbortSignal, probe: boolean) => oldPost(pid, !probe),
  );
  await init();
  await vi.runAllTimersAsync();
  expect(mocks.fetchPage).toHaveBeenCalledTimes(1);
  expect(mocks.fetchPage.mock.calls[0]![0]).toBe(1);
  expect(document.querySelectorAll('.pte-history-post')).toHaveLength(10);
  expect(document.querySelector('.pte-history')?.textContent).toContain('完整预览');
  expect(document.querySelector('[data-pte-post-id="123"]')).not.toBeNull();
});

it('keeps both feed and detail controls and copies from the clicked context', async () => {
  settings.filters.dateFrom = settings.filters.dateTo = '';
  document.body.innerHTML = `<div class="flow-item-row"><div class="flow-item"><div class="box"><div class="box-header"><span class="box-id">#123</span> 2026-12-11 12:00</div><div class="box-content"><div class="content-fold-body">首页摘要</div></div></div></div></div>
  <div class="sidebar"><div class="flow-item-row sidebar-flow-item"><div class="box-top"><div class="box-post"><div class="box-header"><span class="box-id">#123</span> 2026-12-11 12:00</div><div class="box-content-detail">详情全文</div></div></div><div class="comment-box">Alice：详情回复</div></div></div>`;
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  await init();
  expect(document.querySelectorAll('.pte-post-actions')).toHaveLength(2);
  const detail = document.querySelector('.sidebar-flow-item')!;
  const summary = detail.querySelector('summary')!;
  summary.click();
  expect(detail.querySelector('details')?.open).toBe(true);
  expect(detail.querySelector('.box-top')?.nextElementSibling?.className).toBe(
    'pte-post-actions',
  );
  (
    detail.querySelector('[data-pte-action="copy-content"]') as HTMLButtonElement
  ).click();
  await Promise.resolve();
  expect(writeText).toHaveBeenLastCalledWith('详情全文');
  (
    document.querySelector('[data-pte-action="copy-content"]') as HTMLButtonElement
  ).click();
  await Promise.resolve();
  expect(writeText).toHaveBeenLastCalledWith('首页摘要');
  const next = structuredClone(settings);
  next.filters.excludeKeywords = ['全文'];
  changeSettings(next);
  expect(detail.classList.contains('pte-filtered')).toBe(false);
  expect(document.querySelectorAll('.pte-post-actions')).toHaveLength(2);
});
