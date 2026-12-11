// Real MV3/Edge integration using a fresh profile and intercepted fixture responses.
// Never connects to a logged-in browser or requests real Treehole post data.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const work = path.join(root, '.wxt');
mkdirSync(work, { recursive: true });
const profile = mkdtempSync(path.join(work, 'history-browser-'));
const browserPath = [
  process.env.BROWSER_BIN,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].find((candidate) => candidate && existsSync(candidate));
assert(browserPath, 'Set BROWSER_BIN to an Edge/Chromium executable');
const extension = path.join(root, '.output/chrome-mv3');
assert(existsSync(path.join(extension, 'manifest.json')), 'Run npm run build first');
const child = spawn(
  browserPath,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
    'about:blank',
  ],
  { windowsHide: true, stdio: 'ignore' },
);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let socket;
let send;
try {
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; !existsSync(portFile) && i < 100; i += 1) await delay(100);
  const port = Number(readFileSync(portFile, 'utf8').split('\n')[0]);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const target = targets.find((item) => item.type === 'page');
  assert(target, 'No browser page');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const pending = new Map();
  const errors = [];
  let nextId = 0;
  send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 15000);
      pending.set(id, { resolve, reject, timeout });
      socket.send(JSON.stringify({ id, method, params }));
    });
  const requests = [];
  let pidFixture = false;
  const pidRequests = [];
  const start = new Date('2026-12-11T12:00:00+08:00').getTime() / 1000;
  const posts = Array.from({ length: 12000 }, (_, index) => ({
    pid: 20000 - index,
    timestamp: start - index * 600,
    text: `历史帖子 ${index}：测试课程资料`,
    is_top: 0,
    reply: 1,
    comment_list: [
      { cid: 50000 - index, text: index % 7 === 0 ? '屏蔽词回复' : '正常回复' },
    ],
  }));
  const html = `<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><title>日期定位本地测试</title>
    <style>body{font-family:system-ui;margin:24px;background:#eee}#eagleMapContainer{height:85vh;overflow:auto;max-width:820px}.box{padding:16px;background:white}.flow-item-row{margin:10px}</style>
    <div id="app"><h1>树洞日期定位测试</h1><div id="eagleMapContainer"><div id="table_list" class="flow-container" style="min-height:20000px"><div class="flow-chunk"><div id="flow"><div class="flow-item-row">
      <div class="flow-item"><div class="box"><div class="box-header"><span class="box-id">#99999</span> 2026-12-11 12:00</div>
      <div class="box-content"><div class="content-fold-body">当前帖子</div></div></div></div>
    </div></div></div></div></div>
    <div class="sidebar-container" style="position:fixed;right:0;top:0;background:white;z-index:1000"></div></div>
    <script>
      const store = {
        $id: 'pc', alert: false, alertType: '', holeData: {},
        changeHoleData(data) { this.holeData = data; },
        changeAlertType(type) { this.alertType = type; },
        changeAlert(open) {
          this.alert = open;
          const sidebar = document.querySelector('.sidebar-container');
          sidebar.classList.toggle('sidebar-on', open);
          if (open) {
            window.nativeOpens = (window.nativeOpens || 0) + 1;
            sidebar.innerHTML = '<div class="sidebar2"><div class="flow-item-row sidebar-flow-item"><div class="box-top"><div class="box-post"><code class="box-id">#' + this.holeData.pid + '</code><div class="box-content-detail">原站详情正文</div></div></div></div><button id="close-detail" >关闭详情</button></div>';
            document.getElementById('close-detail').onclick = () => this.changeAlert(false);
          } else sidebar.replaceChildren();
        },
      };
      document.getElementById('app').__vue_app__ = { config: { globalProperties: {
        $route: { path: '/pc/index' }, $pinia: { _s: new Map([['pc', store]]) },
      } } };
    </script></html>`;
  async function respond({ requestId, request }) {
    const url = new URL(request.url);
    let body = html;
    let type = 'text/html; charset=utf-8';
    if (
      ['/chapi/api/v3/hole/list_comments', '/chapi/api/v3/hole/list'].includes(
        url.pathname,
      )
    ) {
      const page = Number(url.searchParams.get('page'));
      requests.push(page);
      assert.equal(url.searchParams.get('limit'), '10');
      assert.equal(
        url.searchParams.get('comment_stream'),
        url.pathname.endsWith('list_comments') ? '1' : null,
      );
      const auth = Object.entries(request.headers).find(
        ([key]) => key.toLowerCase() === 'authorization',
      )?.[1];
      assert.equal(auth, 'Bearer local-fixture-only');
      let list = posts.slice((page - 1) * 10, page * 10);
      if (pidFixture) {
        assert.equal(page, 1, 'Old history must never use deep pagination');
        const pid = Number(url.searchParams.get('pid') || 1000);
        pidRequests.push(pid);
        list =
          pid === 117
            ? []
            : [
                {
                  pid,
                  timestamp:
                    new Date('2020-01-01T00:00:00+08:00').getTime() / 1000 +
                    (pid - 100) * 3600,
                  text: '2020年历史正文',
                  reply: 1,
                  is_top: 0,
                  comment_list: url.pathname.endsWith('list_comments')
                    ? [{ text: '2020年回复预览' }]
                    : [],
                },
              ];
      }
      body = JSON.stringify({ code: 20000, data: { list } });
      type = 'application/json';
    }
    await send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: type }],
      body: Buffer.from(body).toString('base64'),
    });
  }
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const task = pending.get(message.id);
      if (!task) return;
      pending.delete(message.id);
      clearTimeout(task.timeout);
      if (message.error) task.reject(new Error(JSON.stringify(message.error)));
      else task.resolve(message.result);
    } else if (message.method === 'Fetch.requestPaused') {
      respond(message.params).catch((error) => errors.push(String(error)));
    } else if (message.method === 'Runtime.exceptionThrown') {
      errors.push(JSON.stringify(message.params.exceptionDetails));
    }
  });
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails)
      throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  async function waitFor(expression, timeout = 30000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      assert.deepEqual(errors, []);
      if (await evaluate(expression)) return;
      await delay(100);
    }
    throw new Error(
      `Timed out: ${expression}\n` +
        (await evaluate('document.body.innerText.slice(0, 2500)')),
    );
  }
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1360,
    height: 950,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Shanghai' });
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  });
  await send('Fetch.enable', {
    patterns: [{ urlPattern: 'https://treehole.pku.edu.cn/*' }],
  });
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source:
      "localStorage.setItem('token','local-fixture-only');localStorage.setItem('pku-uuid','fixture-uuid');",
  });
  await send('Page.navigate', { url: 'https://treehole.pku.edu.cn/ch/web/' });
  await waitFor("Boolean(document.querySelector('.pte-launcher'))");
  await evaluate("document.querySelector('.pte-launcher').click()");
  await waitFor("Boolean(document.querySelector('.pte-panel input[type=date]'))");
  await evaluate(`(() => { for (const input of document.querySelectorAll('.pte-panel input[type=date]')) {
    input.value='2026-12-01'; input.dispatchEvent(new Event('input',{bubbles:true})); input.dispatchEvent(new Event('change',{bubbles:true}));
  } })()`);
  await waitFor(
    "document.querySelector('.pte-history .is-indeterminate [role=progressbar]') && document.querySelector('.pte-panel .is-indeterminate [role=progressbar]')",
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.pte-history [role=progressbar]').hasAttribute('aria-valuenow')",
    ),
    false,
  );
  assert.equal(
    await evaluate(
      "getComputedStyle(document.querySelector('.pte-history .pte-progress-track'), '::after').animationName",
    ),
    'pte-progress-sweep',
  );
  const locatingShot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(
    path.join(work, 'history-locating.png'),
    Buffer.from(locatingShot.data, 'base64'),
  );
  await waitFor(
    "Number(document.querySelector('.pte-history [role=progressbar]')?.getAttribute('aria-valuenow')) > 0 && Number(document.querySelector('.pte-history [role=progressbar]')?.getAttribute('aria-valuenow')) < 100",
  );
  const progressValues = await evaluate(
    "[...document.querySelectorAll('[role=progressbar]')].map(bar => bar.getAttribute('aria-valuenow'))",
  );
  assert.equal(progressValues.length, 2);
  assert.equal(progressValues[0], progressValues[1]);
  assert.equal(Number(progressValues[0]) % 10, 0);
  await waitFor(
    "document.querySelector('.pte-history-post') && document.querySelector('.pte-history')?.getAttribute('aria-busy') === 'true'",
  );
  const streamedPosts = await evaluate(
    "document.querySelectorAll('.pte-history-post').length",
  );
  assert(
    streamedPosts > 0 && streamedPosts < 144,
    'Results must appear before the batch finishes',
  );
  const progressLayout = await evaluate(`
    [...document.querySelectorAll('.pte-history-progress')].map(bar => {
      const parent = bar.parentElement;
      const style = getComputedStyle(parent);
      return {
        width: bar.getBoundingClientRect().width,
        available: parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        text: bar.textContent.trim(),
      };
    })
  `);
  assert.equal(progressLayout.length, 2);
  for (const bar of progressLayout) {
    assert(bar.width > 0);
    assert(
      Math.abs(bar.width - bar.available / 2) < 1,
      'Progress bar should be half width',
    );
    assert.equal(bar.text, '', 'Progress bar must not show a percentage label');
  }
  assert.doesNotMatch(await evaluate('document.body.innerText'), /已请求\s*\d+\s*页/);
  const loadingShot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(
    path.join(work, 'history-loading.png'),
    Buffer.from(loadingShot.data, 'base64'),
  );
  await waitFor(
    "document.querySelector('.pte-history')?.getAttribute('aria-busy') === 'false' && Boolean(document.querySelector('.pte-history-post'))",
  );
  const firstBatchRequests = requests.length;
  assert.equal(
    await evaluate("document.querySelector('.pte-history').parentElement.id"),
    'eagleMapContainer',
  );
  assert.equal(
    await evaluate("getComputedStyle(document.getElementById('table_list')).display"),
    'none',
    'Native virtual spacer must not leave a blank scroll region',
  );
  assert.deepEqual(
    await evaluate(
      "[...document.querySelectorAll('[role=progressbar]')].map(bar => bar.getAttribute('aria-valuenow'))",
    ),
    ['100', '100'],
  );
  // Also counts cancelled requests while the two date inputs are saved.
  assert(
    firstBatchRequests <= 16,
    `Too many initial requests: ${firstBatchRequests}; pages: ${requests.join(', ')}`,
  );
  assert.deepEqual(requests.slice(-13), [
    1,
    16,
    137,
    136, // Calibrate, predict, and verify the boundary.
    136,
    137,
    136,
    138,
    137,
    139,
    138,
    140,
    139, // Preserve overlap reads.
  ]);
  assert(Math.max(...requests) > 100, 'Did not jump to historical pages');
  assert.equal(
    await evaluate("Boolean(document.querySelector('.pte-auto-load-sentinel'))"),
    false,
  );
  // Real MV3 isolated-to-MAIN bridge: card click opens the site's store-driven
  // drawer without a route change, new target, or another history lookup.
  assert.equal(
    await evaluate("Boolean(document.querySelector('.pte-history-link'))"),
    false,
  );
  assert.equal(
    await evaluate(
      "[...document.querySelectorAll('button')].some(b => b.textContent.trim()==='继续加载历史帖')",
    ),
    false,
  );
  const beforeDetail = requests.length;
  const beforeUrl = await evaluate('location.href');
  const cardPid = await evaluate(
    "document.querySelector('.pte-history-post').dataset.ptePostId",
  );
  await evaluate("document.querySelector('.pte-history-post > .flow-item').click()");
  await waitFor(
    "Boolean(document.querySelector('.sidebar-on .sidebar-flow-item .box-id'))",
  );
  assert.equal(
    await evaluate("document.querySelector('.sidebar-on .box-id').textContent"),
    '#' + cardPid,
  );
  assert.equal(await evaluate('location.href'), beforeUrl);
  await evaluate(
    "document.querySelector('.sidebar-on').dispatchEvent(new Event('scroll'))",
  );
  await delay(300);
  assert.equal(
    requests.length,
    beforeDetail,
    'Opening/scrolling detail must not reload the date session',
  );
  assert.equal(await evaluate('window.nativeOpens'), 1);
  await evaluate("document.querySelector('#close-detail').click()");
  for (let i = 0; i < 10; i += 1) {
    const done = await evaluate(
      "document.querySelector('.pte-history-status').textContent.includes('加载完毕')",
    );
    if (done) break;
    const beforeScroll = requests.length;
    await evaluate(
      "document.getElementById('eagleMapContainer').scrollTop = document.getElementById('eagleMapContainer').scrollHeight",
    );
    await waitFor(
      "document.querySelector('.pte-history').getAttribute('aria-busy') === 'true'",
    );
    await waitFor(
      "document.querySelector('.pte-history').getAttribute('aria-busy') === 'false'",
    );
    assert(
      requests.length > beforeScroll,
      'Reaching the bottom should load the next batch',
    );
  }
  await waitFor(
    "document.querySelector('.pte-history-status').textContent.includes('加载完毕')",
  );
  assert.equal(
    await evaluate("document.querySelectorAll('.pte-history-post').length"),
    144,
  );
  // A wide feed keeps native-sized main cards and a horizontal reply strip.
  await evaluate(
    "document.querySelector('.pte-panel-header button').click(); document.getElementById('eagleMapContainer').style.maxWidth='none'",
  );
  await delay(100);
  const wideLayout = await evaluate(`(() => {
    const post=document.querySelector('.pte-history-post');
    const main=post.querySelector('.flow-item');
    const reply=post.querySelector('.flow-reply-row');
    const actions=post.querySelector('.pte-post-actions');
    return {width:main.getBoundingClientRect().width,
      mainTop:main.getBoundingClientRect().top, replyTop:reply.getBoundingClientRect().top,
      replyLeft:reply.getBoundingClientRect().left, mainRight:main.getBoundingClientRect().right,
      actionsTop:actions.getBoundingClientRect().top, mainBottom:main.getBoundingClientRect().bottom,
      overflow:getComputedStyle(reply).overflowX,
      font:getComputedStyle(main).fontSize,
      nativeFont:getComputedStyle(document.querySelector('[data-pte-post-id="99999"] .flow-item')).fontSize};
  })()`);
  assert.equal(wideLayout.width, 600);
  assert(Math.abs(wideLayout.mainTop - wideLayout.replyTop) < 2);
  assert(wideLayout.replyLeft >= wideLayout.mainRight);
  assert(wideLayout.actionsTop >= wideLayout.mainBottom);
  assert.equal(wideLayout.overflow, 'auto');
  assert.equal(wideLayout.font, wideLayout.nativeFont);
  await evaluate("document.getElementById('eagleMapContainer').scrollTop=0");
  const wideShot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(
    path.join(work, 'history-native-layout.png'),
    Buffer.from(wideShot.data, 'base64'),
  );
  await evaluate(
    "document.querySelector('.pte-launcher').click(); document.getElementById('eagleMapContainer').style.maxWidth='820px'",
  );
  await delay(100);
  const narrowLayout = await evaluate(`(() => {
    const post=document.querySelector('.pte-history-post');
    return {replyTop:post.querySelector('.flow-reply-row').getBoundingClientRect().top,
      mainBottom:post.querySelector('.flow-item').getBoundingClientRect().bottom,
      width:post.getBoundingClientRect().width, available:post.clientWidth};
  })()`);
  assert(narrowLayout.replyTop >= narrowLayout.mainBottom);
  assert(narrowLayout.width <= narrowLayout.available + 1);
  const beforeLocalFilter = requests.length;
  assert.equal(
    await evaluate("document.querySelector('.pte-post-actions').open"),
    false,
  );
  assert.equal(
    await evaluate(
      "getComputedStyle(document.querySelector('.pte-actions-content')).display",
    ),
    'none',
  );
  await evaluate("document.querySelector('.pte-actions-toggle').click()");
  assert.equal(
    await evaluate("document.querySelector('.pte-post-actions').open"),
    true,
  );
  assert.equal(
    await evaluate(
      "getComputedStyle(document.querySelector('.pte-actions-content')).display",
    ),
    'flex',
  );
  await evaluate("document.querySelector('.pte-actions-toggle').click()");
  assert.equal(
    await evaluate("document.querySelector('.pte-post-actions').open"),
    false,
  );
  await evaluate(
    `(() => { const input=document.querySelector('.pte-panel input[type=search]');input.value='屏蔽词';input.dispatchEvent(new Event('input',{bubbles:true})); })()`,
  );
  await waitFor(
    "document.querySelectorAll('.pte-history-post.pte-filtered').length > 0",
  );
  assert.equal(
    requests.length,
    beforeLocalFilter,
    'Local filters unexpectedly refetched history',
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.pte-history-status').textContent.includes('123 / 144')",
    ),
    true,
  );
  const screenshot = await send('Page.captureScreenshot', { format: 'png' });
  const screenshotPath = path.join(work, 'history-integration.png');
  writeFileSync(screenshotPath, Buffer.from(screenshot.data, 'base64'));
  const beforeThemeChange = requests.length;
  await evaluate(
    "[...document.querySelectorAll('.pte-tabs button')].find(b=>b.textContent.trim()==='外观').click()",
  );
  await waitFor("document.querySelector('.pte-panel option[value=system]')");
  await evaluate(
    "(() => { const s=document.querySelector('.pte-panel select');s.value='system';s.dispatchEvent(new Event('change',{bubbles:true})); })()",
  );
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'dark' }],
  });
  await waitFor("document.documentElement.classList.contains('pte-theme-dark')");
  assert.equal(
    await evaluate(
      "getComputedStyle(document.querySelector('.pte-panel')).backgroundColor",
    ),
    'rgb(18, 18, 18)',
  );
  const darkShot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(
    path.join(work, 'history-system-dark.png'),
    Buffer.from(darkShot.data, 'base64'),
  );
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'light' }],
  });
  await waitFor("document.documentElement.classList.contains('pte-theme-light')");
  // Date inputs and the two shortcut rows must stay inside a narrow sidebar.
  await send('Emulation.setDeviceMetricsOverride', {
    width: 320,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await evaluate(
    "[...document.querySelectorAll('.pte-tabs button')].find(b=>b.textContent.trim()==='筛选').click()",
  );
  await delay(100);
  const mobilePanel = await evaluate(`(() => {
    const panel=document.querySelector('.pte-panel');
    const buttons=[...document.querySelectorAll('.pte-date-shortcuts button')].map(x=>x.getBoundingClientRect().top);
    return {width:panel.getBoundingClientRect().width, client:panel.clientWidth, scroll:panel.scrollWidth,
      bodyClient:panel.querySelector('.pte-panel-body').clientWidth, bodyScroll:panel.querySelector('.pte-panel-body').scrollWidth, buttons};
  })()`);
  assert.equal(
    mobilePanel.width,
    await evaluate('document.documentElement.clientWidth'),
  );
  assert(mobilePanel.scroll <= mobilePanel.client);
  assert(mobilePanel.bodyScroll <= mobilePanel.bodyClient);
  assert.equal(mobilePanel.buttons[0], mobilePanel.buttons[2]);
  assert.equal(mobilePanel.buttons[3], mobilePanel.buttons[4]);
  assert(mobilePanel.buttons[3] > mobilePanel.buttons[0]);
  const mobileShot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(
    path.join(work, 'history-panel-mobile.png'),
    Buffer.from(mobileShot.data, 'base64'),
  );
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1360,
    height: 950,
    deviceScaleFactor: 1,
    mobile: false,
  });
  assert.equal(
    requests.length,
    beforeThemeChange,
    'Theme changes must not refetch history',
  );
  await evaluate(
    "[...document.querySelectorAll('.pte-tabs button')].find(b=>b.textContent.trim()==='筛选').click()",
  );
  await waitFor("document.querySelector('.pte-date-shortcuts')");
  await evaluate(
    "[...document.querySelectorAll('.pte-date-shortcuts button')].find(b=>b.textContent.trim()==='上一天').click()",
  );
  await waitFor(
    "[...document.querySelectorAll('.pte-panel input[type=date]')].every(i=>i.value==='2026-11-30')",
  );
  await evaluate(
    "[...document.querySelectorAll('.pte-date-shortcuts button')].find(b=>b.textContent.trim()==='下一天').click()",
  );
  await waitFor(
    "[...document.querySelectorAll('.pte-panel input[type=date]')].every(i=>i.value==='2026-12-01')",
  );
  await evaluate("history.pushState({}, '', '/ch/web/postDetail?pid=18631')");
  await waitFor(
    "!document.querySelector('.pte-history') && !document.querySelector('.pte-native-during-history')",
  );
  assert.equal(
    await evaluate(
      "document.querySelector('[data-pte-post-id=\"99999\"]').classList.contains('pte-filtered')",
    ),
    false,
  );
  assert.deepEqual(errors, []);
  // Test the actual stylesheet with an isolated meter: animation must interpolate,
  // finish exactly, reset new batches immediately, and keep animation enabled
  // under reduced motion as explicitly requested for the extension's progress UI.
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  });
  await evaluate(`(() => {
    const bar = document.createElement('div');
    bar.id = 'progress-motion-test';
    bar.className = 'pte-history-progress';
    bar.dataset.progress = '10';
    bar.innerHTML = '<div class="pte-progress-track"><div class="pte-progress-fill" style="--pte-progress: 0.1"></div></div>';
    document.body.append(bar);
  })()`);
  const motionFill =
    "document.querySelector('#progress-motion-test .pte-progress-fill')";
  const motionScale = `new DOMMatrixReadOnly(getComputedStyle(${motionFill}).transform).a`;
  assert.equal(await evaluate(motionScale), 0.1);
  await evaluate(`${motionFill}.style.setProperty('--pte-progress', '0.7')`);
  await delay(180);
  const intermediateScale = await evaluate(motionScale);
  assert(
    intermediateScale > 0.1 && intermediateScale < 0.7,
    'Progress must interpolate, not jump',
  );
  await delay(600);
  assert.equal(await evaluate(motionScale), 0.7);
  await evaluate(`document.querySelector('#progress-motion-test').dataset.progress = '0';
    ${motionFill}.style.setProperty('--pte-progress', '0')`);
  assert.equal(
    await evaluate(motionScale),
    0,
    'New batches must not animate backwards',
  );
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await evaluate(`document.querySelector('#progress-motion-test').dataset.progress = '70';
    ${motionFill}.style.setProperty('--pte-progress', '0.7')`);
  assert.equal(
    await evaluate(`getComputedStyle(${motionFill}).transitionDuration`),
    '0.65s',
  );
  await delay(750);
  assert.equal(await evaluate(motionScale), 0.7);
  await evaluate(
    "document.querySelector('#progress-motion-test').classList.add('is-indeterminate')",
  );
  assert.equal(
    await evaluate(
      "getComputedStyle(document.querySelector('#progress-motion-test .pte-progress-track'), '::after').animationName",
    ),
    'pte-progress-sweep',
  );
  await evaluate("document.querySelector('#progress-motion-test').remove()");
  await send('Emulation.setEmulatedMedia', { features: [] });
  // Exercise the production old-date route, not just the standalone algorithm.
  pidFixture = true;
  await evaluate(`(() => {
    for (const input of document.querySelectorAll('.pte-panel input[type=date]')) {
      input.value='2020-01-01';
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.dispatchEvent(new Event('change',{bubbles:true}));
    }
  })()`);
  await delay(300);
  await evaluate("history.pushState({}, '', '/ch/web/')");
  await waitFor(
    "document.querySelector('.pte-history-post') && document.querySelector('.pte-history')?.getAttribute('aria-busy') === 'true'",
  );
  await waitFor(
    "document.querySelector('.pte-history')?.getAttribute('aria-busy') === 'false'",
  );
  assert.equal(
    await evaluate("document.querySelectorAll('.pte-history-post').length"),
    9,
  );
  assert(
    await evaluate(
      "document.querySelector('.pte-history').textContent.includes('2020年回复预览')",
    ),
  );
  assert(await evaluate('!!document.querySelector(\'[data-pte-post-id="123"]\')'));
  assert(pidRequests.length < 35);
  assert.deepEqual(errors, []);
  const pidShot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(
    path.join(work, 'history-pid-2020.png'),
    Buffer.from(pidShot.data, 'base64'),
  );
  console.log(
    JSON.stringify(
      {
        passed: true,
        firstBatchRequests,
        totalRequests: requests.length,
        matchedPosts: 144,
        streamedPosts,
        screenshot: screenshotPath,
      },
      null,
      2,
    ),
  );
} finally {
  if (send) await send('Browser.close').catch(() => {});
  socket?.close();
  if (child.exitCode === null) child.kill();
  await delay(500);
  // Only remove this test's freshly created profile, never an existing user profile.
  if (
    path.dirname(path.resolve(profile)) === path.resolve(work) &&
    path.basename(profile).startsWith('history-browser-')
  ) {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
