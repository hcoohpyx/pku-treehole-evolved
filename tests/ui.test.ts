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

  it('follows the sidebar folder until the user explicitly chooses a post folder', () => {
    const post = createPost('123');
    const settings = structuredClone(DEFAULT_SETTINGS);
    const data = structuredClone(DEFAULT_USER_DATA);
    data.folders.push({ id: 'second', name: '学习资料', createdAt: 0, posts: [] });

    syncPostActions(post, settings, data, DEFAULT_FOLDER_ID);
    expect(post.row.querySelector('select')?.value).toBe(DEFAULT_FOLDER_ID);

    syncPostActions(post, settings, data, 'second');
    expect(post.row.querySelector('select')?.value).toBe('second');
    expect(
      post.row.querySelector<HTMLButtonElement>('[data-pte-action="favorite"]')
        ?.textContent,
    ).toBe('收藏到「学习资料」');

    syncPostActions(post, settings, data, DEFAULT_FOLDER_ID);
    expect(post.row.querySelector('select')?.value).toBe(DEFAULT_FOLDER_ID);

    const select = post.row.querySelector<HTMLSelectElement>('select')!;
    select.value = 'second';
    select.dispatchEvent(new Event('change'));
    syncPostActions(post, settings, data, DEFAULT_FOLDER_ID);
    expect(post.row.querySelector('select')?.value).toBe('second');
    expect(
      post.row.querySelector<HTMLButtonElement>('[data-pte-action="favorite"]')
        ?.textContent,
    ).toBe('收藏到「学习资料」');
  });

  it('reuses reply copy buttons and only removes them when copying is disabled', () => {
    const post = createPost('123');
    const settings = structuredClone(DEFAULT_SETTINGS);
    const data = structuredClone(DEFAULT_USER_DATA);
    const reply = document.createElement('div');
    post.root.append(reply);
    post.replyElements.push(reply);
    post.replyTexts.push('回复');

    syncPostActions(post, settings, data, DEFAULT_FOLDER_ID);
    const button = reply.querySelector<HTMLButtonElement>('.pte-reply-copy')!;
    syncPostActions(post, settings, data, DEFAULT_FOLDER_ID);
    expect(reply.querySelector('.pte-reply-copy')).toBe(button);

    post.replyElements.unshift(document.createElement('div'));
    post.replyTexts.unshift('新回复');
    syncPostActions(post, settings, data, DEFAULT_FOLDER_ID);
    expect(button.dataset.replyIndex).toBe('1');

    settings.features.copy = false;
    syncPostActions(post, settings, data, DEFAULT_FOLDER_ID);
    expect(reply.querySelector('.pte-reply-copy')).toBeNull();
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
      hotStatus: 'loading',
      hotPosts: { byLikes: [], byReplies: [], byFavorites: [] },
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
      expect(host.querySelectorAll("input[type='datetime-local']")).toHaveLength(2);
      await click('昨天');
      expect(state.settings.filters).toMatchObject({
        dateFrom: '2026-12-10T00:00',
        dateTo: '2026-12-10T23:59',
        excludeKeywords: ['广告'],
        minLength: 20,
      });
      await click('上一天');
      expect(state.settings.filters.dateFrom).toBe('2026-12-09T00:00');
      await click('下一天');
      expect(state.settings.filters.dateTo).toBe('2026-12-10T23:59');
      await click('最近七天');
      expect(state.settings.filters).toMatchObject({
        dateFrom: '2026-12-05T00:00',
        dateTo: '2026-12-11T23:59',
      });
      await click('今天');
      expect(state.settings.filters.dateFrom).toBe('2026-12-11T00:00');
      await vi.runAllTimersAsync();
      expect(commands).toHaveLength(5);
      await click('外观');
      const selects = host.querySelectorAll<HTMLSelectElement>('select');
      expect([...selects[0]!.options].map((option) => option.value)).toEqual([
        'system',
        'light',
        'dark',
      ]);
      selects[0]!.value = 'system';
      selects[0]!.dispatchEvent(new Event('change', { bubbles: true }));
      await nextTick();
      expect(state.settings.theme.mode).toBe('system');
      selects[1]!.value = 'native';
      selects[1]!.dispatchEvent(new Event('change', { bubbles: true }));
      await nextTick();
      expect(state.settings.theme.commentPosition).toBe('native');
    } finally {
      app.unmount();
    }
  });

  it('accepts minute-precise bounds and displays legacy dates as full days', async () => {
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
      hotStatus: 'loading',
      hotPosts: { byLikes: [], byReplies: [], byFavorites: [] },
    });
    state.settings.filters.dateFrom = '2026-12-10';
    state.settings.filters.dateTo = '2026-12-10';
    const host = document.createElement('div');
    document.body.append(host);
    const app = createPanel(state, (command) => {
      if (command.type === 'update-settings') state.settings = command.settings;
    });
    app.mount(host);
    try {
      host.querySelector<HTMLButtonElement>('.pte-launcher')!.click();
      await nextTick();
      const inputs = host.querySelectorAll<HTMLInputElement>(
        "input[type='datetime-local']",
      );
      expect([...inputs].map((input) => input.value)).toEqual([
        '2026-12-10T00:00',
        '2026-12-10T23:59',
      ]);
      inputs[0]!.value = '2026-12-10T09:30';
      inputs[0]!.dispatchEvent(new Event('input', { bubbles: true }));
      inputs[0]!.dispatchEvent(new Event('change', { bubbles: true }));
      await nextTick();
      expect(state.settings.filters.dateFrom).toBe('2026-12-10T09:30');
      inputs[1]!.value = '2026-12-10T10:45';
      inputs[1]!.dispatchEvent(new Event('input', { bubbles: true }));
      inputs[1]!.dispatchEvent(new Event('change', { bubbles: true }));
      await nextTick();
      expect(state.settings.filters.dateTo).toBe('2026-12-10T10:45');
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
      hotStatus: 'loading',
      hotPosts: { byLikes: [], byReplies: [], byFavorites: [] },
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

  it('edits and saves an existing rule without creating a duplicate', async () => {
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
      hotStatus: 'loading',
      hotPosts: { byLikes: [], byReplies: [], byFavorites: [] },
    });
    state.settings.savedRules = [
      {
        id: 'rule-1',
        name: '原规则',
        filters: {
          ...structuredClone(DEFAULT_SETTINGS.filters),
          excludeKeywords: ['广告'],
          minLength: 20,
        },
      },
    ];
    const commands: PanelCommand[] = [];
    const host = document.createElement('div');
    document.body.append(host);
    const app = createPanel(state, (command) => {
      commands.push(command);
      if (command.type === 'update-settings') state.settings = command.settings;
    });
    app.mount(host);
    const click = async (text: string) => {
      const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
        (item) => item.textContent?.trim() === text,
      );
      expect(button).toBeDefined();
      button!.click();
      await nextTick();
    };

    try {
      host.querySelector<HTMLButtonElement>('.pte-launcher')!.click();
      await nextTick();
      await click('编辑');

      const nameInput = host.querySelector<HTMLInputElement>(
        'input[placeholder="规则名称"]',
      )!;
      const excludeInput = host.querySelector<HTMLInputElement>(
        '.pte-panel input[type="search"]',
      )!;
      expect(nameInput.value).toBe('原规则');
      expect(excludeInput.value).toBe('广告');
      expect(host.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe(
        '20',
      );

      nameInput.value = '更新后的规则';
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
      excludeInput.value = '课程, 拼车';
      excludeInput.dispatchEvent(new Event('input', { bubbles: true }));
      await nextTick();
      expect(commands).toHaveLength(0);
      expect(state.settings.filters.excludeKeywords).toEqual([]);
      await click('保存修改');

      expect(state.settings.savedRules).toEqual([
        {
          id: 'rule-1',
          name: '更新后的规则',
          filters: {
            ...DEFAULT_SETTINGS.filters,
            excludeKeywords: ['课程', '拼车'],
            minLength: 20,
          },
        },
      ]);
      expect(state.settings.filters.excludeKeywords).toEqual([]);
      expect(excludeInput.value).toBe('');
      expect(commands).toHaveLength(1);
      expect(commands[0]).toMatchObject({ type: 'update-settings' });
      expect(nameInput.value).toBe('');
      expect(host.querySelector('.pte-list-item.active')).toBeNull();
    } finally {
      app.unmount();
    }
  });

  it('restores active filters when rule editing is cancelled', async () => {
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
      hotStatus: 'loading',
      hotPosts: { byLikes: [], byReplies: [], byFavorites: [] },
    });
    state.settings.filters.excludeKeywords = ['当前条件'];
    state.settings.savedRules = [
      {
        id: 'rule-1',
        name: '规则 A',
        filters: {
          ...structuredClone(DEFAULT_SETTINGS.filters),
          excludeKeywords: ['ruleA'],
        },
      },
    ];
    const commands: PanelCommand[] = [];
    const host = document.createElement('div');
    document.body.append(host);
    const app = createPanel(state, (command) => {
      commands.push(command);
      if (command.type === 'update-settings') state.settings = command.settings;
    });
    app.mount(host);
    const click = async (text: string) => {
      [...host.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent?.trim() === text)!
        .click();
      await nextTick();
    };

    try {
      host.querySelector<HTMLButtonElement>('.pte-launcher')!.click();
      await nextTick();
      await click('编辑');
      const input = host.querySelector<HTMLInputElement>(
        '.pte-panel input[type="search"]',
      )!;
      expect(input.value).toBe('ruleA');
      await click('取消编辑');
      expect(input.value).toBe('当前条件');
      expect(state.settings.filters.excludeKeywords).toEqual(['当前条件']);
      expect(commands).toHaveLength(0);

      await click('应用');
      expect(state.settings.filters.excludeKeywords).toEqual(['ruleA']);
      expect(commands).toHaveLength(1);
    } finally {
      app.unmount();
    }
  });

  it('validates date and length bounds before applying them', async () => {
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
      hotStatus: 'loading',
      hotPosts: { byLikes: [], byReplies: [], byFavorites: [] },
    });
    const commands: PanelCommand[] = [];
    const host = document.createElement('div');
    document.body.append(host);
    const app = createPanel(state, (command) => {
      commands.push(command);
      if (command.type === 'update-settings') state.settings = command.settings;
    });
    app.mount(host);

    try {
      host.querySelector<HTMLButtonElement>('.pte-launcher')!.click();
      await nextTick();
      const dates = host.querySelectorAll<HTMLInputElement>(
        'input[type="datetime-local"]',
      );
      dates[0]!.value = '2026-12-14T18:00';
      dates[0]!.dispatchEvent(new Event('input', { bubbles: true }));
      dates[1]!.value = '2026-12-14T10:00';
      dates[1]!.dispatchEvent(new Event('input', { bubbles: true }));
      await nextTick();
      expect(host.textContent).toContain('开始时间不能晚于结束时间。');
      expect(commands).toHaveLength(0);

      dates[0]!.value = '2026-12-14T09:00';
      dates[0]!.dispatchEvent(new Event('input', { bubbles: true }));
      dates[0]!.dispatchEvent(new Event('change', { bubbles: true }));
      await nextTick();
      expect(commands).toHaveLength(1);

      const lengths = host.querySelectorAll<HTMLInputElement>('input[type="number"]');
      lengths[0]!.value = '20';
      lengths[0]!.dispatchEvent(new Event('input', { bubbles: true }));
      lengths[1]!.value = '10';
      lengths[1]!.dispatchEvent(new Event('input', { bubbles: true }));
      await nextTick();
      expect(host.textContent).toContain('最少字数不能大于最多字数。');
      await vi.runAllTimersAsync();
      expect(commands).toHaveLength(1);

      lengths[1]!.value = '30';
      lengths[1]!.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(180);
      expect(commands).toHaveLength(2);
      expect(state.settings.filters).toMatchObject({
        dateFrom: '2026-12-14T09:00',
        dateTo: '2026-12-14T10:00',
        minLength: 20,
        maxLength: 30,
      });
    } finally {
      app.unmount();
    }
  });
});

describe('ContentPanel daily hot posts', () => {
  it('shows loading first, switches rankings, opens IDs, and retries errors', async () => {
    document.body.replaceChildren();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 13, 10));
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
      hotStatus: 'loading',
      hotPosts: { byLikes: [], byReplies: [], byFavorites: [] },
    });
    const commands: PanelCommand[] = [];
    const host = document.createElement('div');
    document.body.append(host);
    const app = createPanel(state, (command) => commands.push(command));
    app.mount(host);
    const click = async (text: string) => {
      const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
        (item) => item.textContent?.trim() === text,
      );
      expect(button).toBeDefined();
      button!.click();
      await nextTick();
    };
    const visibleIds = () =>
      [...host.querySelectorAll('.pte-hot-id')].map((item) => item.textContent?.trim());

    try {
      host.querySelector<HTMLButtonElement>('.pte-launcher')!.click();
      await nextTick();
      await click('热帖');
      expect(host.querySelector('.pte-hot-date')?.textContent?.trim()).toBe(
        '2026-12-13',
      );
      expect(host.querySelector('.pte-panel-body')?.textContent).toContain('加载中');
      expect(host.querySelector('.pte-hot-metrics')).toBeNull();

      state.hotStatus = 'ready';
      state.hotPosts = {
        byLikes: [
          { pid: 101, content: '点赞榜第一名正文' },
          { pid: 102, content: '点赞榜第二名正文' },
          { pid: 103, content: '点赞榜第三名正文' },
          { pid: 104, content: '第四名正文不应显示' },
          { pid: 105, content: '第五名正文不应显示' },
        ],
        byReplies: [
          { pid: 103, content: '评论榜第一名正文' },
          { pid: 101, content: '评论榜第二名正文' },
          { pid: 105, content: '评论榜第三名正文' },
          { pid: 102, content: '第四名正文不应显示' },
          { pid: 104, content: '第五名正文不应显示' },
        ],
        byFavorites: [
          { pid: 104, content: '收藏榜第一名正文' },
          { pid: 102, content: '收藏榜第二名正文' },
          { pid: 103, content: '收藏榜第三名正文' },
          { pid: 105, content: '第四名正文不应显示' },
          { pid: 101, content: '第五名正文不应显示' },
        ],
      };
      await nextTick();
      expect(visibleIds()).toEqual(['#101', '#102', '#103', '#104', '#105']);
      expect(host.querySelectorAll('.pte-hot-item')).toHaveLength(5);
      expect(
        [...host.querySelectorAll('.pte-hot-rank')].map((item) =>
          item.textContent?.trim(),
        ),
      ).toEqual(['1', '2', '3', '4', '5']);
      expect(
        [...host.querySelectorAll('.pte-hot-content')].map((item) =>
          item.textContent?.trim(),
        ),
      ).toEqual(['点赞榜第一名正文', '点赞榜第二名正文', '点赞榜第三名正文']);
      expect(host.querySelector('.pte-panel-body')?.textContent).not.toContain(
        '第四名正文不应显示',
      );
      await click('按评论');
      expect(visibleIds()).toEqual(['#103', '#101', '#105', '#102', '#104']);
      expect(host.querySelectorAll('.pte-hot-content')).toHaveLength(3);
      await click('最多收藏');
      expect(visibleIds()).toEqual(['#104', '#102', '#103', '#105', '#101']);
      expect(host.querySelectorAll('.pte-hot-content')).toHaveLength(3);
      host.querySelector<HTMLButtonElement>('[aria-label="打开洞号 103"]')!.click();
      expect(commands).toContainEqual({ type: 'open-hot', pid: 103 });

      state.hotStatus = 'error';
      await nextTick();
      await click('重试');
      expect(commands).toContainEqual({ type: 'retry-hot' });
    } finally {
      app.unmount();
      vi.useRealTimers();
    }
  });
});
