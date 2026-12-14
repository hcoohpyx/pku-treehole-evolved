import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import type { HistoryPost } from '../src/adapter/treehole-api';
import { DEFAULT_SETTINGS, DEFAULT_USER_DATA } from '../src/core/defaults';
import type { Settings } from '../src/core/model';
const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  addListener: vi.fn(),
  removeListener: vi.fn(),
  fetchPage: vi.fn(),
  fetchPid: vi.fn(),
  fetchHot: vi.fn(),
  start: vi.fn(),
  publish: vi.fn(),
  destroy: vi.fn(),
  themeStart: vi.fn(),
  themeSetMode: vi.fn(),
  themeDestroy: vi.fn(),
  themeListener: undefined as
    | ((state: {
        mode: Settings['theme']['mode'];
        effectiveMode: 'light' | 'dark';
      }) => void)
    | undefined,
  more: undefined as (() => void) | undefined,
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
  fetchDailyHotPosts: mocks.fetchHot,
}));
vi.mock('../src/adapter/native-history', () => ({
  NativeHistoryFeed: class {
    constructor(more: () => void) {
      mocks.more = more;
    }
    start = mocks.start;
    publish = mocks.publish;
    destroy = mocks.destroy;
    wake = vi.fn();
  },
}));
vi.mock('../src/adapter/native-theme', () => ({
  NativeThemeClient: class {
    start(listener: NonNullable<typeof mocks.themeListener>) {
      mocks.themeListener = listener;
      mocks.themeStart(listener);
    }
    setMode = mocks.themeSetMode;
    destroy = mocks.themeDestroy;
  },
}));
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
  window.history.replaceState({}, '', '/ch/web/');
  document.body.innerHTML =
    '<div id="eagleMapContainer"><div id="table_list"></div></div>';
  settings = structuredClone(DEFAULT_SETTINGS);
  settings.filters.dateFrom = settings.filters.dateTo = '2026-12-01';
  mocks.get.mockImplementation(async (key: string) =>
    key === 'settings'
      ? { settings }
      : { userData: structuredClone(DEFAULT_USER_DATA) },
  );
  mocks.set.mockResolvedValue(undefined);
  mocks.fetchHot.mockResolvedValue({ byLikes: [], byReplies: [], byFavorites: [] });
  mocks.start.mockResolvedValue(undefined);
  mocks.themeListener = undefined;
  mocks.themeSetMode.mockImplementation(async (mode: Settings['theme']['mode']) => {
    const state = { mode, effectiveMode: mode === 'dark' ? 'dark' : 'light' } as const;
    mocks.themeListener?.(state);
    return state;
  });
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
  text = '历史正文',
  replies: string[] = [],
  date = '2026-12-01T12:00:00',
): HistoryPost {
  const timestamp = new Date(date).getTime() / 1000;
  return {
    pid,
    timestamp,
    content: text,
    replies,
    replyCount: replies.length,
    native: {
      pid,
      timestamp,
      text,
      comment_list: replies.map((text) => ({ text })),
      media_ids: '12',
      tag: 'tag',
    },
  };
}
async function init() {
  controller = new Controller();
  await controller.init();
}
function change(next: Settings) {
  mocks.addListener.mock.calls[0]![0]({ settings: { newValue: next } }, 'local');
}
async function click(label: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === label && !b.hidden,
  );
  expect(button).toBeDefined();
  button!.click();
  await nextTick();
}
const published = (): HistoryPost[] => mocks.publish.mock.lastCall?.[0] ?? [];

describe('date session with native list rendering', () => {
  it('publishes original records and never creates extension-owned post cards', async () => {
    const item = post(123);
    mocks.fetchPage.mockImplementation(async (page: number) =>
      page === 1 ? [item] : [],
    );
    await init();
    await vi.runAllTimersAsync();
    expect(published()).toEqual([item]);
    expect(published()[0]!.native).toBe(item.native);
    expect(mocks.publish.mock.lastCall![1]).toBe(true);
    expect(document.querySelector('.pte-history-post')).toBeNull();
    expect(document.querySelector('.pte-history-status')?.textContent).toContain(
      '1 / 1',
    );
  });
  it('streams validated data before a batch finishes and keeps it on stop', async () => {
    mocks.fetchPage.mockImplementation(async (page: number) => [post(1000 - page)]);
    await init();
    await vi.advanceTimersByTimeAsync(1100);
    expect(published().length).toBeGreaterThan(0);
    await click('停止加载');
    const snapshot = published();
    const count = mocks.fetchPage.mock.calls.length;
    mocks.more?.();
    await vi.runAllTimersAsync();
    expect(mocks.fetchPage).toHaveBeenCalledTimes(count);
    expect(published()).toEqual(snapshot);
  });
  it('filters complete body and reply data before it reaches the native virtualized list', async () => {
    mocks.fetchPage.mockImplementation(async (page: number) =>
      page === 1 ? [post(3, '正常'), post(2, '正常', ['广告']), post(1, '广告')] : [],
    );
    settings.filters.excludeKeywords = ['广告'];
    await init();
    await vi.runAllTimersAsync();
    expect(published().map((p) => p.pid)).toEqual([3]);
    const next = structuredClone(settings);
    next.filters.excludeKeywords = [];
    change(next);
    expect(published().map((p) => p.pid)).toEqual([3, 2, 1]);
  });
  it('loads more only on native pagination demand and bounds fully excluded batches', async () => {
    settings.filters.excludeKeywords = ['广告'];
    mocks.fetchPage.mockImplementation(async (page: number) => [
      post(10000 - page, '广告'),
    ]);
    await init();
    await vi.runAllTimersAsync();
    for (let i = 0; i < 6; i++) {
      mocks.more?.();
      await vi.runAllTimersAsync();
    }
    expect(document.querySelector('.pte-history-status')?.textContent).toContain(
      '连续多批',
    );
    const count = mocks.fetchPage.mock.calls.length;
    mocks.more?.();
    await vi.runAllTimersAsync();
    expect(mocks.fetchPage).toHaveBeenCalledTimes(count);
  });
  it('keeps errors visible and retries only on explicit resume', async () => {
    mocks.fetchPage.mockRejectedValue(new Error('test network error'));
    await init();
    await vi.runAllTimersAsync();
    const count = mocks.fetchPage.mock.calls.length;
    mocks.more?.();
    await vi.runAllTimersAsync();
    expect(mocks.fetchPage).toHaveBeenCalledTimes(count);
    expect(document.querySelector('.pte-history-status')?.textContent).toContain(
      'test network error',
    );
    mocks.fetchPage.mockResolvedValue([]);
    await click('重试加载');
    await vi.runAllTimersAsync();
    expect(mocks.publish.mock.lastCall![1]).toBe(true);
  });
  it('does not request dates if the native bridge is unavailable', async () => {
    mocks.start.mockRejectedValue(new Error('原生列表不可用'));
    await init();
    await vi.runAllTimersAsync();
    expect(mocks.fetchPage).not.toHaveBeenCalled();
    expect(document.querySelector('.pte-history-status')?.textContent).toContain(
      '原生列表不可用',
    );
  });
  it('recreates a failed native bridge when retrying history', async () => {
    mocks.start
      .mockRejectedValueOnce(new Error('原生列表不可用'))
      .mockResolvedValue(undefined);
    mocks.fetchPage.mockResolvedValue([]);
    await init();
    await vi.runAllTimersAsync();
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(mocks.fetchPage).not.toHaveBeenCalled();

    await click('重试加载');
    await vi.runAllTimersAsync();

    expect(mocks.start).toHaveBeenCalledTimes(2);
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
    expect(mocks.fetchPage).toHaveBeenCalled();
    expect(mocks.publish.mock.lastCall![1]).toBe(true);
  });
  it('requires a date correction instead of offering an invalid retry', async () => {
    settings.filters.dateFrom = '2026-12-02';
    settings.filters.dateTo = '2026-12-01';
    await init();
    await vi.runAllTimersAsync();

    expect(document.querySelector('.pte-history-status')?.textContent).toContain(
      '开始日期不能晚于结束日期，请修改日期范围',
    );
    expect(
      [...document.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === '重试加载',
      ),
    ).toBeUndefined();
    expect(mocks.fetchPage).not.toHaveBeenCalled();
  });
  it('aborts the old range and discards late results on a date change', async () => {
    let resolve!: (posts: HistoryPost[]) => void;
    let oldSignal!: AbortSignal;
    mocks.fetchPage
      .mockImplementationOnce((_page: number, signal: AbortSignal) => {
        oldSignal = signal;
        return new Promise<HistoryPost[]>((r) => {
          resolve = r;
        });
      })
      .mockResolvedValue([]);
    await init();
    await vi.advanceTimersByTimeAsync(0);
    const next = structuredClone(settings);
    next.filters.dateFrom = next.filters.dateTo = '2026-12-02';
    change(next);
    expect(oldSignal.aborted).toBe(true);
    resolve([post(123)]);
    await vi.runAllTimersAsync();
    expect(published()).toEqual([]);
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });
  it('clears the native date override and removes date controls when dates are cleared', async () => {
    mocks.fetchPage.mockResolvedValue([]);
    await init();
    await vi.runAllTimersAsync();
    const next = structuredClone(settings);
    next.filters.dateFrom = next.filters.dateTo = '';
    change(next);
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.pte-history')).toBeNull();
    expect(document.querySelector('.pte-history-footer')).toBeNull();
    expect(document.getElementById('table_list')).not.toBeNull();
  });
  it('does not activate date rendering on standalone details, and cancels it on navigation', async () => {
    mocks.fetchPage.mockResolvedValue([]);
    await init();
    await vi.runAllTimersAsync();
    controller!.onLocationChange(
      new URL('https://treehole.pku.edu.cn/ch/web/postDetail?pid=1'),
    );
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.pte-history')).toBeNull();
  });
  it('uses PID history for old dates and preserves original records', async () => {
    settings.filters.dateFrom = settings.filters.dateTo = '2020-01-01';
    mocks.fetchPage.mockResolvedValue([post(100, 'latest', [], '2026-12-01T12:00:00')]);
    mocks.fetchPid.mockImplementation(async (pid: number) =>
      post(pid, 'old', [], pid <= 50 ? '2020-01-01T12:00:00' : '2021-01-01T12:00:00'),
    );
    await init();
    await vi.runAllTimersAsync();
    expect(mocks.fetchPid).toHaveBeenCalled();
    expect(published().length).toBeGreaterThan(0);
    expect(published().every((p) => p.native?.text === 'old')).toBe(true);
  });
});

it('mirrors native theme changes, forwards selections, and cleans up the bridge', async () => {
  const media = vi.fn();
  vi.stubGlobal('matchMedia', media);
  settings.theme.mode = 'system';
  settings.filters.dateFrom = settings.filters.dateTo = '';
  await init();
  expect(mocks.themeStart).toHaveBeenCalledOnce();
  expect(media).not.toHaveBeenCalled();

  mocks.themeListener!({ mode: 'dark', effectiveMode: 'dark' });
  expect(document.documentElement.classList.contains('pte-theme-dark')).toBe(true);
  expect(document.documentElement.style.getPropertyValue('--pte-bg')).toBe('#121212');

  const manual = structuredClone(settings);
  manual.theme.mode = 'light';
  change(manual);
  await Promise.resolve();
  expect(mocks.themeSetMode).toHaveBeenCalledWith('light');
  expect(document.documentElement.classList.contains('pte-theme-light')).toBe(true);

  mocks.themeListener!({ mode: 'system', effectiveMode: 'dark' });
  expect(document.documentElement.classList.contains('pte-theme-dark')).toBe(true);
  const disabled = structuredClone(settings);
  disabled.theme.mode = 'system';
  disabled.features.appearance = false;
  change(disabled);
  expect(document.documentElement.classList.contains('pte-theme-enabled')).toBe(false);
  expect(document.documentElement.classList.contains('pte-theme-dark')).toBe(false);
  expect(mocks.fetchPage).not.toHaveBeenCalled();
  controller!.destroy();
  controller = undefined;
  expect(mocks.themeDestroy).toHaveBeenCalledOnce();
});

it('disables unsupported native theme and detail controls on legacy pages', async () => {
  window.history.replaceState({}, '', '/web/');
  settings.filters.dateFrom = settings.filters.dateTo = '';
  await init();
  expect(mocks.themeStart).not.toHaveBeenCalled();

  const manual = structuredClone(settings);
  manual.theme.mode = 'dark';
  change(manual);
  await Promise.resolve();
  expect(mocks.themeSetMode).not.toHaveBeenCalled();

  document.querySelector<HTMLButtonElement>('.pte-launcher')!.click();
  await nextTick();
  await click('热帖');
  expect(document.querySelector('.pte-panel-body')?.textContent).toContain(
    '旧版页面可查看榜单，但不能在原站侧栏打开详情',
  );
  await click('外观');
  const theme = document.querySelector<HTMLSelectElement>('.pte-panel-body select');
  expect(theme?.disabled).toBe(true);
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
  change(next);
  expect(detail.classList.contains('pte-filtered')).toBe(false);
  expect(document.querySelectorAll('.pte-post-actions')).toHaveLength(2);
});
