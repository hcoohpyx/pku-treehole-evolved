import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, reactive } from 'vue';
import {
  DEFAULT_FOLDER_ID,
  DEFAULT_SETTINGS,
  DEFAULT_USER_DATA,
} from '../src/core/defaults';
import type { PanelCommand, PanelState, TreeholePost } from '../src/core/model';
import ContentPanel from '../src/ui/ContentPanel.vue';
import { syncPostActions } from '../src/ui/post-actions';

function createPanel(state: PanelState, onCommand: (command: PanelCommand) => void) {
  return createApp(ContentPanel, { state, onCommand });
}

function createPost(id: string): TreeholePost {
  const row = document.createElement('div');
  row.className = 'flow-item-row';
  const root = document.createElement('div');
  root.className = 'flow-item';
  root.innerHTML = `
    <div class="box">
      <div class="box-header"><span class="box-id">#${id}</span> 12-10 12:00</div>
      <div class="box-content"><div class="content-fold-body">主帖正文</div></div>
    </div>
  `;
  row.append(root);
  document.body.append(row);
  return {
    id,
    row,
    root,
    content: '主帖正文',
    searchText: '主帖正文',
    publishedAt: '12-10 12:00',
    date: null,
    replyElements: [],
    replyTexts: [],
  };
}

describe('post actions', () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  it('starts collapsed and preserves each post expansion across updates', () => {
    const post = createPost('123');
    const other = createPost('124');
    const settings = structuredClone(DEFAULT_SETTINGS);
    const data = structuredClone(DEFAULT_USER_DATA);
    for (const item of [post, other])
      syncPostActions(item, settings, data, DEFAULT_FOLDER_ID);
    const details = post.row.querySelector('details')!;
    const summary = details.querySelector('summary')!;
    expect(details.open).toBe(false);
    expect(summary.getAttribute('aria-label')).toContain('展开');
    expect(summary.textContent).toBe('更多功能');
    expect(
      details.querySelector('[data-pte-action="copy-full"]')?.textContent,
    ).toContain('正文＋洞号＋全部回复');
    expect(summary.getAttribute('aria-label')).toContain('更多功能');
    summary.click();
    expect(details.open).toBe(true);
    syncPostActions(post, settings, data, DEFAULT_FOLDER_ID);
    expect(post.row.querySelector('details')).toBe(details);
    expect(details.open).toBe(true);
    expect(other.row.querySelector('details')!.open).toBe(false);
    expect(details.querySelector('[data-pte-action="copy-content"]')).not.toBeNull();
    summary.click();
    expect(details.open).toBe(false);
  });

  it('places primary controls outside the clickable post content', () => {
    const post = createPost('123');
    const legacyActions = document.createElement('div');
    legacyActions.className = 'pte-post-actions';
    post.root.querySelector('.box')!.append(legacyActions);

    syncPostActions(
      post,
      structuredClone(DEFAULT_SETTINGS),
      structuredClone(DEFAULT_USER_DATA),
      DEFAULT_FOLDER_ID,
    );

    const actions = post.row.querySelector(':scope > .pte-post-actions');
    expect(actions).not.toBeNull();
    expect(actions?.parentElement).toBe(post.row);
    expect(actions?.closest('.flow-item')).toBeNull();
    expect(post.root.querySelector('.pte-post-actions')).toBeNull();
    expect(actions?.textContent).toContain('仅正文');
    expect(actions?.textContent).toContain('收藏');
    expect(actions?.querySelector('[data-pte-action="toggle-read"]')).toBeNull();
    expect(actions?.textContent).toContain('不感兴趣');
  });

  it('preserves copy submenu and selected favorite folder through refreshes', () => {
    const post = createPost('123');
    const settings = structuredClone(DEFAULT_SETTINGS);
    const data = structuredClone(DEFAULT_USER_DATA);
    data.folders.push({ id: 'second', name: '第二个收藏夹', createdAt: 0, posts: [] });
    syncPostActions(post, settings, data, DEFAULT_FOLDER_ID);
    const copy = post.row.querySelector<HTMLDetailsElement>('[data-menu="copy"]')!;
    const select = post.row.querySelector('select')!;
    copy.open = true;
    select.value = 'second';
    select.dispatchEvent(new Event('change'));
    syncPostActions(post, settings, data, DEFAULT_FOLDER_ID);
    expect(post.row.querySelector('[data-menu="copy"]')).toBe(copy);
    expect(copy.open).toBe(true);
    expect(post.row.querySelector('select')?.value).toBe('second');
    expect(
      post.row.querySelector('.pte-action-danger [data-pte-action="hide"]'),
    ).not.toBeNull();
    expect(post.row.querySelector('[data-menu="favorite"] select')).toBe(select);
    data.folders[1]!.name = '改名';
    syncPostActions(post, settings, data, DEFAULT_FOLDER_ID);
    expect(post.row.querySelector<HTMLDetailsElement>('[data-menu="copy"]')!.open).toBe(
      true,
    );
    expect(post.row.querySelector('select')?.value).toBe('second');
  });
});

describe('ContentPanel filtering', () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('applies date shortcuts once, keeps other filters, and persists system theme', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 11, 12));
    const state = reactive<PanelState>({
      settings: structuredClone(DEFAULT_SETTINGS),
      data: structuredClone(DEFAULT_USER_DATA),
      activeFolderId: DEFAULT_FOLDER_ID,
      totalPosts: 0,
      visiblePosts: 0,
      autoLoading: false,
      autoLoadMessage: '',
      historyActive: false,
      historyComplete: false,
      historyProgress: null,
    });
    state.settings.filters.excludeKeywords = ['广告'];
    state.settings.filters.minLength = 20;
    const commands: PanelCommand[] = [];
    const host = document.createElement('div');
    document.body.append(host);
    const app = createPanel(state, (command) => {
      commands.push(command);
      if (command.type === 'update-settings') state.settings = command.settings;
    });
    app.mount(host);
    const click = async (text: string) => {
      [...host.querySelectorAll('button')]
        .find(
          (button) =>
            button.textContent?.trim() === text ||
            (text === '树洞增强' &&
              button.getAttribute('aria-label') === '打开树洞增强面板'),
        )!
        .click();
      await nextTick();
    };
    try {
      await click('树洞增强');
      await click('昨天');
      expect(state.settings.filters).toMatchObject({
        dateFrom: '2026-12-10',
        dateTo: '2026-12-10',
        excludeKeywords: ['广告'],
        minLength: 20,
      });
      await click('上一天');
      expect(state.settings.filters.dateFrom).toBe('2026-12-09');
      await click('下一天');
      expect(state.settings.filters.dateTo).toBe('2026-12-10');
      await click('最近七天');
      expect(state.settings.filters).toMatchObject({
        dateFrom: '2026-12-05',
        dateTo: '2026-12-11',
      });
      await click('今天');
      expect(state.settings.filters.dateFrom).toBe('2026-12-11');
      await vi.runAllTimersAsync();
      expect(commands).toHaveLength(5);
      await click('外观');
      const select = host.querySelector('select')!;
      select.value = 'system';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await nextTick();
      expect(state.settings.theme.mode).toBe('system');
    } finally {
      app.unmount();
    }
  });

  it('applies typed filters automatically without rewriting separators', async () => {
    vi.useFakeTimers();
    const state = reactive<PanelState>({
      settings: structuredClone(DEFAULT_SETTINGS),
      data: structuredClone(DEFAULT_USER_DATA),
      activeFolderId: DEFAULT_FOLDER_ID,
      totalPosts: 0,
      visiblePosts: 0,
      autoLoading: false,
      autoLoadMessage: '',
      historyActive: false,
      historyComplete: false,
      historyProgress: null,
    });
    const commands: PanelCommand[] = [];
    const host = document.createElement('div');
    document.body.append(host);
    const app = createPanel(state, (command) => commands.push(command));
    app.mount(host);

    host
      .querySelector<HTMLButtonElement>('.pte-launcher')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    const input = host.querySelector<HTMLInputElement>(
      '.pte-panel input[type="search"]',
    )!;
    input.value = '课程 ';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    expect(commands).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(180);
    expect(commands).toHaveLength(1);
    const command = commands[0];
    if (command?.type !== 'update-settings') {
      throw new Error('Expected an update-settings command');
    }
    expect(command.settings.filters.excludeKeywords).toEqual(['课程']);

    state.settings = command.settings;
    await nextTick();
    expect(input.value).toBe('课程 ');
    app.unmount();
  });
});
