import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { DEFAULT_SETTINGS, DEFAULT_USER_DATA } from '../src/core/defaults';
import type { Settings } from '../src/core/model';

const browserMock = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  addListener: vi.fn(),
  removeListener: vi.fn(),
}));

vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: {
        get: browserMock.get,
        set: browserMock.set,
      },
      onChanged: {
        addListener: browserMock.addListener,
        removeListener: browserMock.removeListener,
      },
    },
  },
}));

type ContentModule = typeof import('../entrypoints/content/index');
type Controller = InstanceType<ContentModule['TreeholeController']>;

let ControllerClass: ContentModule['TreeholeController'];
let controller: Controller | null = null;
let settings: Settings;

function createRow(id: string, content: string, date = '12-10 12:00'): HTMLElement {
  const row = document.createElement('div');
  row.className = 'flow-item-row';
  const post = document.createElement('div');
  post.className = 'flow-item';
  post.innerHTML = `
    <div class="box">
      <div class="box-header"><span class="box-id">#${id}</span> ${date}</div>
      <div class="box-content"><div class="content-fold-body"></div></div>
    </div>
  `;
  post.querySelector('.content-fold-body')!.textContent = content;
  row.append(post);
  return row;
}

beforeAll(async () => {
  vi.stubGlobal('defineContentScript', (definition: unknown) => definition);
  ControllerClass = (await import('../entrypoints/content/index')).TreeholeController;
});

beforeEach(() => {
  document.body.replaceChildren();
  settings = structuredClone(DEFAULT_SETTINGS);
  browserMock.get.mockImplementation(async (key: string) =>
    key === 'settings'
      ? { settings }
      : { userData: structuredClone(DEFAULT_USER_DATA) },
  );
  browserMock.set.mockResolvedValue(undefined);
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  controller?.destroy();
  controller = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('filter-driven auto loading', () => {
  it('loads more rows after filtering to zero and stops on the first match', async () => {
    document.body.append(createRow('1', '普通内容'));
    settings.filters.excludeKeywords = ['普通内容'];
    let appended = false;
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {
      if (appended) return;
      appended = true;
      setTimeout(() => {
        document.body.append(createRow('2', '历史内容', '12-01 08:00'));
      }, 0);
    });

    controller = new ControllerClass();
    await controller.init();

    expect(document.querySelector('.pte-auto-load-sentinel')).not.toBeNull();
    expect(scrollTo).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>('[data-pte-post-id="2"]');
      expect(row?.classList.contains('pte-filtered')).toBe(false);
    });
    expect(document.querySelector('.pte-auto-load-sentinel')).toBeNull();
    const callCount = scrollTo.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(scrollTo).toHaveBeenCalledTimes(callCount);
  });

  it('loads matching content inside the Treehole scroll container', async () => {
    const scrollContainer = document.createElement('div');
    scrollContainer.id = 'eagleMapContainer';
    const list = document.createElement('div');
    list.id = 'table_list';
    scrollContainer.append(list);
    document.body.append(scrollContainer);
    list.append(createRow('6', '普通内容'));
    settings.filters.excludeKeywords = ['普通内容'];
    let appended = false;
    const containerScrollTo = vi.fn().mockImplementation(() => {
      if (appended) return;
      appended = true;
      setTimeout(() => {
        list.append(createRow('7', '历史内容', '12-01 08:00'));
      }, 0);
    });
    Object.defineProperty(scrollContainer, 'scrollHeight', {
      configurable: true,
      value: 1600,
    });
    Object.defineProperty(scrollContainer, 'scrollTo', {
      configurable: true,
      value: containerScrollTo,
    });
    const windowScrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});

    controller = new ControllerClass();
    await controller.init();

    expect(scrollContainer.querySelector('.pte-auto-load-sentinel')).not.toBeNull();
    expect(containerScrollTo).toHaveBeenCalledWith({ top: 1600, behavior: 'auto' });
    expect(windowScrollTo).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>('[data-pte-post-id="7"]');
      expect(row?.classList.contains('pte-filtered')).toBe(false);
    });
    expect(scrollContainer.querySelector('.pte-auto-load-sentinel')).toBeNull();
  });

  it('does not auto load when an existing row already matches', async () => {
    document.body.append(createRow('3', '历史内容', '12-01 08:00'));
    settings.filters.excludeKeywords = ['普通内容'];
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});

    controller = new ControllerClass();
    await controller.init();

    expect(document.querySelector('.pte-auto-load-sentinel')).toBeNull();
    expect(scrollTo).not.toHaveBeenCalled();
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });

  it('supports manually stopping an empty auto-load session', async () => {
    document.body.append(createRow('4', '普通内容'));
    settings.filters.excludeKeywords = ['普通内容'];
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});

    controller = new ControllerClass();
    await controller.init();
    document.querySelector<HTMLButtonElement>('.pte-launcher')!.click();
    await nextTick();
    const stopButton = document.querySelector<HTMLButtonElement>(
      '.pte-auto-load-status button',
    );
    expect(stopButton).not.toBeNull();
    stopButton!.click();
    await nextTick();

    expect(document.querySelector('.pte-auto-load-sentinel')).toBeNull();
    expect(document.querySelector('.pte-panel')?.textContent).toContain(
      '已手动停止自动加载',
    );
  });

  it('stops after repeated scroll attempts produce no new rows', async () => {
    vi.useFakeTimers();
    document.body.append(createRow('5', '普通内容'));
    settings.filters.excludeKeywords = ['普通内容'];
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});

    controller = new ControllerClass();
    await controller.init();
    expect(document.querySelector('.pte-auto-load-sentinel')).not.toBeNull();

    await vi.advanceTimersByTimeAsync(12_000);

    expect(document.querySelector('.pte-auto-load-sentinel')).toBeNull();
    expect(scrollTo).toHaveBeenCalledTimes(12);
    document.querySelector<HTMLButtonElement>('.pte-launcher')!.click();
    await nextTick();
    expect(document.querySelector('.pte-panel')?.textContent).toContain(
      '连续多次未发现新帖子',
    );
  });

  it('applies minimum and maximum lengths from the panel to loaded rows', async () => {
    document.body.append(createRow('8', '短'), createRow('9', '这一段正文足够长'));
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    controller = new ControllerClass();
    await controller.init();
    document.querySelector<HTMLButtonElement>('.pte-launcher')!.click();
    await nextTick();
    const inputs = document.querySelectorAll<HTMLInputElement>(
      '.pte-panel input[type="number"]',
    );
    expect(inputs).toHaveLength(2);

    inputs[0]!.value = '3';
    inputs[0]!.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => {
      expect(
        document
          .querySelector('[data-pte-post-id="8"]')
          ?.classList.contains('pte-filtered'),
      ).toBe(true);
    });
    expect(
      document
        .querySelector('[data-pte-post-id="9"]')
        ?.classList.contains('pte-filtered'),
    ).toBe(false);

    inputs[0]!.value = '';
    inputs[0]!.dispatchEvent(new Event('input', { bubbles: true }));
    inputs[1]!.value = '3';
    inputs[1]!.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => {
      expect(
        document
          .querySelector('[data-pte-post-id="9"]')
          ?.classList.contains('pte-filtered'),
      ).toBe(true);
    });
    expect(
      document
        .querySelector('[data-pte-post-id="8"]')
        ?.classList.contains('pte-filtered'),
    ).toBe(false);
  });
});
