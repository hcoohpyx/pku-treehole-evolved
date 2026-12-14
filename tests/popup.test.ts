import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App as VueApp } from 'vue';
import { DEFAULT_SETTINGS, DEFAULT_USER_DATA } from '../src/core/defaults';
import type { Settings } from '../src/core/model';
import PopupApp from '../entrypoints/popup/App.vue';

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  getUserData: vi.fn(),
  saveSettings: vi.fn(),
}));

vi.mock('../src/core/storage', () => ({
  getSettings: mocks.getSettings,
  getUserData: mocks.getUserData,
  saveSettings: mocks.saveSettings,
  normalizeSettings: (settings: Settings) => settings,
}));

let app: VueApp | undefined;
let host: HTMLDivElement;

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
  await nextTick();
}

async function mountPopup(): Promise<void> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(PopupApp);
  app.mount(host);
  await flush();
}

beforeEach(() => {
  document.body.replaceChildren();
  mocks.getSettings.mockResolvedValue(structuredClone(DEFAULT_SETTINGS));
  mocks.getUserData.mockResolvedValue(structuredClone(DEFAULT_USER_DATA));
  mocks.saveSettings.mockResolvedValue(undefined);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('extension popup settings', () => {
  it('persists a plain snapshot when a real popup switch changes', async () => {
    await mountPopup();
    const search = host.querySelector<HTMLInputElement>('input[role="switch"]')!;
    expect(search.checked).toBe(true);

    search.click();
    await flush();

    expect(search.checked).toBe(false);
    expect(mocks.saveSettings).toHaveBeenCalledOnce();
    const saved = mocks.saveSettings.mock.calls[0]![0] as Settings;
    expect(saved.features.search).toBe(false);
    expect(() => structuredClone(saved)).not.toThrow();
    expect(host.querySelector('footer')?.textContent).toContain('设置已保存');
  });

  it('leaves the saving state and reports storage failures', async () => {
    mocks.saveSettings.mockRejectedValue(new Error('storage unavailable'));
    await mountPopup();
    const search = host.querySelector<HTMLInputElement>('input[role="switch"]')!;

    search.click();
    await flush();

    expect(host.querySelector('footer')?.textContent).not.toContain('正在保存');
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      '设置保存失败，请重试。',
    );

    mocks.saveSettings.mockResolvedValue(undefined);
    search.click();
    await flush();
    expect(host.querySelector('footer')?.textContent).toContain('设置已保存');
  });
});
