// Real Chrome/Edge MV3 integration using a fresh profile and intercepted fixture responses.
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
const profile = mkdtempSync(path.join(work, 'layout-browser-'));
const browserPath = [
  process.env.BROWSER_BIN,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe')
    : undefined,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].find((candidate) => candidate && existsSync(candidate));
assert(browserPath, 'Set BROWSER_BIN to a Chrome/Edge/Chromium executable');
const extension = path.join(root, '.output/chrome-mv3');
assert(existsSync(path.join(extension, 'manifest.json')), 'Run npm run build first');
const isBrandedChrome = [
  'chrome.exe',
  'google-chrome',
  'google-chrome-stable',
  'google chrome',
].includes(path.basename(browserPath).toLowerCase());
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
    ...(isBrandedChrome
      ? ['--enable-unsafe-extension-debugging']
      : [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]),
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
  // Branded Chrome requires a browser-level CDP session instead of --load-extension.
  if (isBrandedChrome) {
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    const browserSocket = new WebSocket(version.webSocketDebuggerUrl);
    try {
      await new Promise((resolve, reject) => {
        browserSocket.onopen = resolve;
        browserSocket.onerror = reject;
      });
      const response = await new Promise((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(Error('Extensions.loadUnpacked timeout')),
          15000,
        );
        browserSocket.onmessage = (event) => {
          const message = JSON.parse(event.data);
          if (message.id !== 1) return;
          clearTimeout(timeout);
          resolve(message);
        };
        browserSocket.send(
          JSON.stringify({
            id: 1,
            method: 'Extensions.loadUnpacked',
            params: { path: extension },
          }),
        );
      });
      if (response.error) throw Error(JSON.stringify(response.error));
      assert(response.result?.id, 'Chrome did not load the extension');
    } finally {
      browserSocket.close();
    }
  }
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

  const html = readFileSync(
    path.join(root, 'tests/fixtures/native-detail.html'),
    'utf8',
  );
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
      send('Fetch.fulfillRequest', {
        requestId: message.params.requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
        body: Buffer.from(html).toString('base64'),
      }).catch((e) => errors.push(String(e)));
    } else if (message.method === 'Runtime.exceptionThrown')
      errors.push(JSON.stringify(message.params.exceptionDetails));
  });
  async function evaluate(expression) {
    const r = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  }
  async function waitFor(expression) {
    for (let i = 0; i < 100; i++) {
      assert.deepEqual(errors, []);
      if (await evaluate(expression)) return;
      await delay(100);
    }
    throw new Error('Timed out: ' + expression);
  }
  async function rect(selector) {
    return evaluate(
      `(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom}})()`,
    );
  }
  async function assertReplyActionsSeparate() {
    const copy = await rect('.sidebar .comment-box .pte-reply-copy');
    const reply = await rect('.sidebar .comment-box .reply-btn');
    assert(copy.right <= reply.x, 'Copy reply must sit beside the native reply action');
  }
  async function click(selector) {
    const r = await rect(selector);
    const x = r.x + r.width / 2,
      y = r.y + r.height / 2;
    await send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
    await send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
  }
  async function viewport(width, height = 900) {
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await delay(250);
  }
  await send('Runtime.enable');
  await send('Page.enable');
  await viewport(1528);
  await send('Fetch.enable', {
    patterns: [{ urlPattern: 'https://treehole.pku.edu.cn/*' }],
  });
  await send('Page.navigate', { url: 'https://treehole.pku.edu.cn/ch/web/pc/index' });
  await waitFor("document.querySelectorAll('.pte-post-actions').length===2");
  await waitFor("document.querySelector('.pte-launcher img')?.naturalWidth > 0");
  assert.equal(
    await evaluate("document.querySelectorAll('.sidebar .pte-reply-copy').length"),
    2,
  );
  await assertReplyActionsSeparate();
  assert(
    await evaluate(
      "document.querySelector('.sidebar-flow-item > .box-top').nextElementSibling.matches('.pte-post-actions')",
    ),
  );
  await click('.sidebar .pte-actions-toggle');
  assert(await evaluate("document.querySelector('.sidebar details').open"));
  // Real trusted pointer input: dragging must not accidentally open the panel.
  const original = await rect('.pte-launcher');
  const x = original.x + 32,
    y = original.y + 32;
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'left',
    clickCount: 1,
  });
  for (let i = 1; i <= 8; i++)
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: x + ((60 - x) * i) / 8,
      y: y + ((90 - y) * i) / 8,
      button: 'left',
      buttons: 1,
    });
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: 60,
    y: 90,
    button: 'left',
    clickCount: 1,
  });
  await delay(100);
  assert.equal(await evaluate("!!document.querySelector('.pte-panel')"), false);
  const moved = await rect('.pte-launcher');
  assert(moved.x < 100 && moved.y < 120);
  await send('Page.reload');
  await waitFor("document.querySelector('.pte-launcher img')?.naturalWidth > 0");
  const restored = await rect('.pte-launcher');
  assert(Math.abs(restored.x - moved.x) < 2 && Math.abs(restored.y - moved.y) < 2);
  await click('.pte-launcher');
  await waitFor("!!document.querySelector('.pte-panel')");
  await delay(250);
  const before = await rect('.sidebar');
  const panel = await rect('.pte-panel');
  const appRect = await rect('#app');
  assert(before.right <= panel.x + 1, 'Native detail must not overlap settings');
  assert(appRect.right <= panel.x + 1, 'Main app must reserve the panel width');
  assert(before.width >= 700, 'Wide desktop must keep detail comfortable to read');
  const desktop = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(
    path.join(work, 'detail-dock-desktop.png'),
    Buffer.from(desktop.data, 'base64'),
  );
  for (const width of [950, 640, 320]) {
    await viewport(width, 800);
    await assertReplyActionsSeparate();
    const detail = await rect('.sidebar'),
      settings = await rect('.pte-panel');
    if (width > 760) assert(detail.right <= settings.x + 1);
    else {
      assert(
        detail.bottom <= settings.y + 1,
        'Bottom dock must leave reading space above',
      );
      assert(settings.height <= 400);
      assert.equal(settings.width, width);
    }
    assert(detail.x >= 0 && detail.width > 0);
    assert(
      await evaluate(
        "document.querySelector('.pte-panel-body').scrollWidth <= document.querySelector('.pte-panel-body').clientWidth",
      ),
    );
  }
  const mobile = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(
    path.join(work, 'detail-dock-mobile.png'),
    Buffer.from(mobile.data, 'base64'),
  );
  await click('.pte-panel-header button');
  await waitFor("!!document.querySelector('.pte-launcher')");
  assert.equal(
    await evaluate(
      "document.documentElement.style.getPropertyValue('--pte-dock-height')",
    ),
    '0px',
  );
  const clamped = await rect('.pte-launcher');
  assert(
    clamped.x >= 0 && clamped.right <= 320 && clamped.y >= 0 && clamped.bottom <= 800,
  );
  await viewport(1528);
  await click('.pte-launcher');
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
  });
  await waitFor("!!document.querySelector('.pte-launcher')");
  await delay(250);
  assert((await rect('.sidebar')).right > 1500, 'Closing restores native position');

  await click('.pte-launcher');
  await waitFor("!!document.querySelector('.pte-panel')");
  for (const [index, view] of [
    [2, 'hot'],
    [3, 'favorites'],
    [4, 'manage'],
    [5, 'appearance'],
  ]) {
    await click(`.pte-tabs button:nth-child(${index})`);
    await delay(100);
    assert(
      await evaluate(
        "document.querySelector('.pte-panel-body').scrollWidth <= document.querySelector('.pte-panel-body').clientWidth",
      ),
      `${view} must not overflow horizontally`,
    );
    if (view === 'hot' || view === 'appearance') {
      const capture = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(
        path.join(work, `panel-${view}.png`),
        Buffer.from(capture.data, 'base64'),
      );
    }
  }
  // This minimal fixture has no native theme bridge; set the public variables for a CSS-only dark render.
  await evaluate(`(() => {
    const root = document.documentElement;
    root.classList.remove('pte-theme-light');
    root.classList.add('pte-theme-enabled', 'pte-theme-dark');
    const colors = {
      '--pte-bg': '#121212',
      '--pte-text': '#e6e1e5',
      '--pte-card': '#1d1b20',
      '--pte-reply': '#2b2930',
    };
    for (const [name, value] of Object.entries(colors)) root.style.setProperty(name, value);
  })()`);
  await delay(100);
  const dark = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(
    path.join(work, 'panel-appearance-dark.png'),
    Buffer.from(dark.data, 'base64'),
  );

  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify(
      {
        passed: true,
        checks: [
          'detail actions',
          'duplicate PID contexts',
          'icon image',
          'drag without click',
          'persist position',
          'desktop push',
          'narrow bottom dock',
          'resize bounds',
          'close/Escape restore',
          'all panel tabs',
          'dark panel rendering',
        ],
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
    path.basename(profile).startsWith('layout-browser-')
  ) {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
