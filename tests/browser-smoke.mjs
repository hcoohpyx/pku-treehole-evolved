import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';

const targets = await fetch('http://localhost:9224/json/list').then((response) =>
  response.json(),
);
const target = targets.find(
  (item) => item.url === 'http://localhost:4173/treehole.html',
);
assert(target, '未找到本地树洞测试页');

const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});

let nextId = 0;
const pending = new Map();
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (!message.id) return;
  const request = pending.get(message.id);
  if (!request) return;
  pending.delete(message.id);
  if (message.error) request.reject(new Error(JSON.stringify(message.error)));
  else request.resolve(message.result);
});

function send(method, params = {}) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const response = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (response.exceptionDetails) {
    throw new Error(JSON.stringify(response.exceptionDetails));
  }
  return response.result.value;
}

async function waitFor(expression, label) {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    if (await evaluate(expression)) return;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error(`等待超时：${label}`);
}

async function activatePage() {
  await send('Page.setWebLifecycleState', { state: 'active' });
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
}

async function setValue(selector, value, eventType = 'input') {
  await evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) throw new Error('找不到元素：' + ${JSON.stringify(selector)});
    element.value = ${JSON.stringify(value)};
    element.dispatchEvent(new Event(${JSON.stringify(eventType)}, { bubbles: true }));
  })()`);
}

async function clickPanelButton(text) {
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.pte-panel button')].find(
      (item) => item.textContent.trim() === ${JSON.stringify(text)},
    );
    if (!button) throw new Error('找不到面板按钮：' + ${JSON.stringify(text)});
    button.click();
  })()`);
}

async function clickTab(text) {
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.pte-tabs button')].find(
      (item) => item.textContent.trim() === ${JSON.stringify(text)},
    );
    if (!button) throw new Error('找不到标签：' + ${JSON.stringify(text)});
    button.click();
  })()`);
}

async function openPanel() {
  await evaluate(`document.querySelector('.pte-launcher')?.click()`);
  await waitFor(`Boolean(document.querySelector('.pte-panel'))`, '打开侧边栏');
}

async function closePanel() {
  await evaluate(`document.querySelector('.pte-panel-header button')?.click()`);
  await waitFor(`Boolean(document.querySelector('.pte-launcher'))`, '关闭侧边栏');
}

async function trustedClick(selector) {
  const rect = await evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) throw new Error('找不到点击元素');
    element.scrollIntoView({ block: 'center' });
    const rect = element.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`);
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: rect.x,
    y: rect.y,
    button: 'left',
    clickCount: 1,
  });
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: rect.x,
    y: rect.y,
    button: 'left',
    clickCount: 1,
  });
}

const passed = [];
try {
  await send('Page.enable');
  await activatePage();
  await waitFor(
    `document.querySelectorAll('.pte-post-actions').length === 3`,
    '首次帖子识别',
  );
  assert.equal(
    await evaluate(`document.querySelectorAll('.pte-search-badge').length`),
    0,
  );
  assert.equal(
    await evaluate(
      `[...document.querySelectorAll('.pte-post-actions')].every((actions) => !actions.closest('.flow-item'))`,
    ),
    true,
  );
  passed.push('首次解析、原生搜索保持独立与外置操作栏');

  await setValue('input[placeholder*="搜索"]', '课程');
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(
    await evaluate(
      `document.querySelectorAll('.flow-item-row:not(.pte-filtered)').length`,
    ),
    3,
  );
  await openPanel();
  const searchInputs = await evaluate(
    `[...document.querySelectorAll('.pte-panel input[type="search"]')].map((input) => input.placeholder)`,
  );
  assert.equal(searchInputs.length, 1);
  await evaluate(`(() => {
    const input = document.querySelector('.pte-panel input[type="search"]');
    input.value = '广告';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(
    `document.querySelectorAll('.flow-item-row:not(.pte-filtered)').length === 2`,
    '屏蔽词实时筛选',
  );
  await evaluate(
    `document.querySelectorAll('.flow-item-row.pte-filtered').forEach((row) => row.classList.remove('pte-filtered'))`,
  );
  await waitFor(
    `document.querySelectorAll('.flow-item-row:not(.pte-filtered)').length === 2`,
    '原站改写样式后恢复筛选',
  );
  await setValue('.pte-panel input[placeholder="规则名称"]', '屏蔽广告');
  await clickPanelButton('保存规则');
  await waitFor(
    `document.querySelector('.pte-panel').textContent.includes('屏蔽广告')`,
    '保存筛选规则',
  );
  await clickPanelButton('编辑');
  await setValue('.pte-panel input[placeholder="规则名称"]', '屏蔽拼车');
  await setValue('.pte-panel input[type="search"]', '拼车');
  await clickPanelButton('保存修改');
  await waitFor(
    `document.querySelector('.pte-panel').textContent.includes('屏蔽拼车')`,
    '保存已有规则修改',
  );
  assert.equal(
    await evaluate(`document.querySelectorAll('.pte-panel .pte-list-item').length`),
    1,
  );
  await waitFor(
    `document.querySelectorAll('.flow-item-row:not(.pte-filtered)').length === 2`,
    '已有规则使用更新后的筛选条件',
  );
  await clickPanelButton('重置');
  await waitFor(
    `document.querySelectorAll('.flow-item-row:not(.pte-filtered)').length === 3`,
    '重置筛选',
  );
  assert.equal(
    await evaluate(`document.querySelector('input[placeholder*="搜索"]').value`),
    '课程',
  );
  passed.push('屏蔽词实时筛选、持续恢复、新增及编辑规则与原生搜索独立');

  await clickTab('收藏');
  await setValue('.pte-panel input[placeholder="收藏夹名称"]', '学习');
  await clickPanelButton('创建');
  await waitFor(
    `[...document.querySelectorAll('.pte-folder-button')].some((button) => button.textContent.includes('学习'))`,
    '创建收藏夹',
  );
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.pte-folder-button')].find((item) => item.textContent.includes('学习'));
    button.click();
  })()`);
  await closePanel();
  await evaluate(`(() => {
    const actions = document.querySelector('[data-pte-post-id="101"] .pte-post-actions');
    const select = actions.querySelector('select');
    select.value = [...select.options].find((option) => option.textContent === '学习').value;
    actions.querySelector('[data-pte-action="favorite"]').click();
  })()`);
  await waitFor(
    `document.querySelector('[data-pte-post-id="101"] [data-pte-action="favorite"]').textContent === '取消收藏'`,
    '加入指定收藏夹',
  );
  await openPanel();
  await clickTab('收藏');
  assert.equal(
    await evaluate(
      `document.querySelector('.pte-panel').textContent.includes('计算概论 课程资料 推荐')`,
    ),
    true,
  );
  passed.push('创建收藏夹、指定收藏及正文快照');

  await closePanel();
  await evaluate(
    `document.querySelector('[data-pte-post-id="102"] [data-pte-action="hide"]').click()`,
  );
  await waitFor(
    `document.querySelector('[data-pte-post-id="102"]').classList.contains('pte-filtered')`,
    '隐藏帖子',
  );
  await openPanel();
  await clickTab('管理');
  await evaluate(`(() => {
    const item = [...document.querySelectorAll('.pte-list-item')].find((element) => element.textContent.includes('#102'));
    item.querySelector('button').click();
  })()`);
  await waitFor(
    `!document.querySelector('[data-pte-post-id="102"]').classList.contains('pte-filtered')`,
    '恢复隐藏',
  );
  passed.push('不感兴趣与撤销隐藏');

  await closePanel();
  assert.equal(
    await evaluate(
      `document.querySelectorAll('[data-pte-action="toggle-read"]').length`,
    ),
    0,
  );
  passed.push('已读入口与自动标记已移除');

  await send('Browser.grantPermissions', {
    origin: 'http://localhost:4173',
    permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
  });
  await trustedClick('[data-pte-post-id="101"] [data-pte-action="copy-id"]');
  await waitFor(
    `document.querySelector('.pte-toast')?.textContent === '已复制帖子编号'`,
    '复制编号提示',
  );
  assert.equal(await evaluate(`navigator.clipboard.readText()`), '101');
  assert.equal(
    await evaluate(
      `[...document.querySelectorAll('.flow-item-row')].every((row) => row.dataset.detailOpened !== 'true')`,
    ),
    true,
  );
  passed.push('真实剪贴板复制及操作栏详情点击隔离');

  await openPanel();
  await clickTab('外观');
  assert.deepEqual(
    await evaluate(
      `[...document.querySelectorAll('.pte-panel select')[0].options].map((option) => option.value)`,
    ),
    ['system', 'light', 'dark'],
  );
  await evaluate(`(() => {
    const checkbox = document.querySelector('.pte-panel input[type="checkbox"]');
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(
    `document.documentElement.classList.contains('pte-compact')`,
    '紧凑模式',
  );
  await evaluate(`(() => {
    const selects = document.querySelectorAll('.pte-panel select');
    selects[1].value = 'native';
    selects[1].dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(
    `!document.documentElement.classList.contains('pte-replies-below') && document.querySelectorAll('.pte-reply-hidden').length === 0`,
    '原版评论位置',
  );
  await evaluate(`(() => {
    const selects = document.querySelectorAll('.pte-panel select');
    selects[1].value = 'below';
    selects[1].dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(
    `document.documentElement.classList.contains('pte-replies-below')`,
    '下方评论位置',
  );
  passed.push('原站三态主题入口、评论位置与紧凑模式');

  await clickTab('筛选');
  await evaluate(`(() => {
    const input = document.querySelector('.pte-panel input[type="search"]');
    input.value = '动态新增';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(
    `document.querySelectorAll('.flow-item-row:not(.pte-filtered)').length === 3`,
    '动态加载前启用屏蔽词',
  );
  await closePanel();
  await evaluate(`(() => {
    const row = document.querySelector('[data-pte-post-id="103"]').cloneNode(true);
    row.querySelector('.flow-item .box-id').textContent = '#104';
    row.querySelector('.content-fold-body').textContent = '动态新增 数据结构';
    row.querySelectorAll('.pte-post-actions, .pte-reply-copy').forEach((element) => element.remove());
    row.classList.remove('pte-filtered');
    document.querySelector('#flow').append(row);
  })()`);
  await waitFor(
    `Boolean(document.querySelector('[data-pte-post-id="104"] .pte-post-actions'))`,
    '动态新增帖子处理',
  );
  await waitFor(
    `document.querySelector('[data-pte-post-id="104"]').classList.contains('pte-filtered')`,
    '动态新增帖子持续筛选',
  );
  passed.push('MutationObserver 动态加载并持续筛选');

  await openPanel();
  await clickTab('筛选');
  await evaluate(`(() => {
    window.__treeholeAutoLoadFixture = true;
    window.__treeholeAutoLoadAppended = false;
    window.__treeholeAutoLoadScrolls = 0;
    const exclusions = document.querySelector('.pte-panel input[type="search"]');
    exclusions.value = '计算概论 未名湖 广告 动态新增';
    exclusions.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(
    `document.querySelector('[data-pte-post-id="105"]')?.classList.contains('pte-filtered') === false && !document.querySelector('.pte-auto-load-sentinel')`,
    '筛选驱动自动加载并在命中后停止',
  );
  assert.equal(await evaluate(`window.__treeholeAutoLoadScrolls >= 1`), true);
  assert.equal(
    await evaluate(`(() => {
      const container = document.querySelector('#eagleMapContainer').getBoundingClientRect();
      const target = document.querySelector('[data-pte-post-id="105"]').getBoundingClientRect();
      return target.bottom > container.top && target.top < container.bottom;
    })()`),
    true,
  );
  assert.equal(
    await evaluate(
      `document.querySelector('.pte-panel').textContent.includes('已找到符合条件的帖子')`,
    ),
    true,
  );
  const filterScreenshot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(
    '.wxt/filter-auto-load-smoke.png',
    Buffer.from(filterScreenshot.data, 'base64'),
  );
  await clickPanelButton('重置');
  passed.push('屏蔽词无结果时容器分页，命中后停止并滚动定位');

  await send('Page.reload', { ignoreCache: true });
  await activatePage();
  await waitFor(
    `document.querySelectorAll('.pte-post-actions').length === 3`,
    '刷新后重新识别',
  );
  assert.equal(
    await evaluate(
      `document.querySelectorAll('[data-pte-action="toggle-read"]').length`,
    ),
    0,
  );
  assert.equal(
    await evaluate(`document.documentElement.classList.contains('pte-compact')`),
    true,
  );
  await openPanel();
  assert.equal(
    await evaluate(
      `document.querySelector('.pte-panel').textContent.includes('屏蔽拼车')`,
    ),
    true,
  );
  assert.equal(
    await evaluate(
      `document.querySelector('.pte-panel').textContent.includes('屏蔽广告')`,
    ),
    false,
  );
  await clickTab('收藏');
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.pte-folder-button')].find((item) => item.textContent.includes('学习'));
    button.click();
  })()`);
  await waitFor(
    `document.querySelector('.pte-panel').textContent.includes('计算概论 课程资料 推荐')`,
    '刷新后收藏持久化',
  );
  passed.push('刷新后的主题、收藏和已有筛选规则持久化，已读入口保持移除');

  const screenshot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync('.wxt/mvp-smoke.png', Buffer.from(screenshot.data, 'base64'));
  console.log(JSON.stringify({ passed, screenshot: '.wxt/mvp-smoke.png' }, null, 2));
} finally {
  socket.close();
}
