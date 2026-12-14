// MV3 transport integration with a deterministic native-list consumer.
// Uses an isolated headless profile and fixture responses, never a user's login.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
const root = process.cwd(),
  work = path.join(root, '.wxt');
mkdirSync(work, { recursive: true });
const profile = mkdtempSync(path.join(work, 'history-browser-'));
const executable = [
  process.env.BROWSER_BIN,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe')
    : undefined,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && existsSync(p));
assert(executable, 'Set BROWSER_BIN to a Chrome/Edge/Chromium executable');
const extension = path.join(root, '.output/chrome-mv3');
const isBrandedChrome = [
  'chrome.exe',
  'google-chrome',
  'google-chrome-stable',
  'google chrome',
].includes(path.basename(executable).toLowerCase());
const child = spawn(
  executable,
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
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
let socket, send;
const posts = Array.from({ length: 72 }, (_, i) => ({
  pid: 1000 - i,
  timestamp: Date.parse('2026-12-11T23:00:00+08:00') / 1000 - i * 3600,
  text: `正文 ${i} ` + '长正文测试，原生内容与链接保持完整。'.repeat(80),
  praise_num: 0,
  likenum: 0,
  reply: 4,
  is_top: 0,
  tag: '原生标签',
  media_ids: '12',
  comment_list: Array.from({ length: 4 }, (_, j) => ({
    cid: 2000 - i * 4 - j,
    name_tag: 'Alice',
    text: `回复 ${i}-${j}`,
  })),
}));
let hotFixture = false;
let holdHistoryResponses = false;
const hotDay =
  Date.parse(
    `${new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })}T12:00:00+08:00`,
  ) / 1000;
const hotTime = (dayOffset, hour) => hotDay + dayOffset * 86400 + (hour - 12) * 3600;
const hotPosts = [
  {
    pid: 7001,
    timestamp: hotTime(0, 12),
    text: '热帖一',
    praise_num: 5,
    likenum: 2,
    reply: 9,
    is_top: 0,
    comment_list: [{ text: '热帖评论不应显示' }],
  },
  {
    pid: 7002,
    timestamp: hotTime(0, 11),
    text: `热帖二${'，很长的正文'.repeat(30)}`,
    praise_num: 30,
    likenum: 4,
    reply: 1,
    is_top: 0,
    comment_list: [{ text: '热帖评论不应显示' }],
  },
  {
    pid: 7003,
    timestamp: hotTime(0, 10),
    text: '热帖三',
    praise_num: 20,
    likenum: 8,
    reply: 4,
    is_top: 0,
    comment_list: [{ text: '热帖评论不应显示' }],
  },
  {
    pid: 7004,
    timestamp: hotTime(0, 9),
    text: '第四名正文不应显示',
    praise_num: 1,
    likenum: 1,
    reply: 0,
    is_top: 0,
    comment_list: [{ text: '热帖评论不应显示' }],
  },
  {
    pid: 7000,
    timestamp: hotTime(-1, 12),
    text: '昨日帖',
    praise_num: 100,
    likenum: 100,
    reply: 100,
    is_top: 0,
  },
];
const html = `<!doctype html><html><meta charset="UTF-8"><title>Native history fixture</title><style>body{margin:0}.app-wrapper-box{height:90vh;overflow:auto}.flow-item-row{margin:12px;padding:12px;background:#eee;min-height:100px}.sidebar{position:fixed;right:0;top:0;width:500px;background:white}</style><div id="app"><div class="app-wrapper-box"><div id="eagleMapContainer"><div id="table_list"></div></div></div></div><script src="/fixture-native.js"></script></html>`;
const site = `
const legacy=location.pathname==='/web/';
let page=0,loading=false,finished=false,generation=0;
window.nativeRenders=0; window.nativeDetails=0;
const feed=document.getElementById('table_list');
function render(post){
 const row=document.createElement('article');row.className='flow-item-row';row.dataset.nativeRendered='true';
 row.innerHTML='<div class="flow-item"><div class="box"><div class="box-header"><code class="box-id"></code><time></time><span class="box-header-badge">4<i class="icon-reply"></i></span><span class="native-tag"></span></div><div class="box-content"><div class="content-fold-body"></div></div></div></div><div class="flow-reply-row"><div class="flow-reply"><div class="box-content"></div></div></div>';
 row.querySelector('.box-id').textContent='#'+post.pid;
 row.querySelector('time').textContent=new Date(post.timestamp*1000).toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'});
 row.querySelector('.native-tag').textContent=post.tag;
 row.querySelector('.content-fold-body').textContent=post.text;
 row.querySelector('.flow-reply-row').replaceChildren(...post.comment_list.map(reply=>{const r=document.createElement('div');r.className='flow-reply';const c=document.createElement('div');c.className='box-content';c.textContent=reply.name_tag+': '+reply.text;r.append(c);return r;}));
 row.querySelector('.flow-item').onclick=()=>{window.nativeDetails++;const d=document.createElement('div');d.className='sidebar-container sidebar-on';d.innerHTML='<div class="sidebar sidebar2"><div class="flow-item-row sidebar-flow-item"><div class="box-top"><div class="box box-post"><div class="box-header"><code class="box-id">#'+post.pid+'</code></div><div class="box-content-detail"></div></div></div></div><button id="close-native">关闭</button></div>';d.querySelector('.box-content-detail').textContent=post.text;d.querySelector('button').onclick=()=>d.remove();document.getElementById('app').append(d);};
 feed.append(row);window.nativeRenders++;
}
async function load(){
 if(loading||finished)return;loading=true;const own=generation;
 const xhr=new XMLHttpRequest();xhr.open('GET',(legacy?'/api/pku_hole':'/chapi/api/v3/hole/list_comments')+'?page='+(page+1)+'&limit=10');
 xhr.onload=()=>{if(own!==generation)return;const body=JSON.parse(xhr.responseText);const list=legacy?body.data.data:body.data.list;list.forEach(render);page++;loading=false;finished=list.length<10;};
 xhr.onabort=()=>{if(own===generation)loading=false;};xhr.send();
}
function refresh(){generation++;page=0;loading=false;finished=false;feed.replaceChildren();load();}
const store={changeSubmit(value){if(value)refresh();},commit(type,value){if(type==='CHANGE_SUBMIT'&&value)refresh();}};
if(legacy)document.getElementById('app').__vue__={$route:{path:'/'},$store:store};
else document.getElementById('app').__vue_app__={config:{globalProperties:{$route:{path:'/pc/index'},$pinia:{_s:new Map([['pc',store]])}}}};
window.loadNativePage=load;
document.querySelector('.app-wrapper-box').addEventListener('scroll',e=>{if(e.target.scrollTop+e.target.clientHeight>=e.target.scrollHeight-160)load();});
localStorage.setItem('token','fixture-only');localStorage.setItem('pku-uuid','fixture-only');load();
`;
function legacyScreenshotName(route) {
  return route === '/web/' ? 'reading-legacy.png' : 'reading-modern.png';
}
try {
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; !existsSync(portFile) && i < 100; i++) await delay(100);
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
  socket = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r, j) => {
    socket.onopen = r;
    socket.onerror = j;
  });
  let id = 0;
  const pending = new Map(),
    errors = [];
  send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      const timeout = setTimeout(() => {
        pending.delete(n);
        reject(Error('CDP timeout ' + method));
      }, 15000);
      pending.set(n, { resolve, reject, timeout });
      socket.send(JSON.stringify({ id: n, method, params }));
    });
  socket.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.id) {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      clearTimeout(p.timeout);
      if (m.error) p.reject(Error(JSON.stringify(m.error)));
      else p.resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown')
      errors.push(m.params.exceptionDetails);
    else if (m.method === 'Fetch.requestPaused')
      void respond(m.params).catch((e) => {
        if (!String(e).includes('Invalid InterceptionId')) errors.push(String(e));
      });
  };
  async function respond({ requestId, request }) {
    const url = new URL(request.url);
    let body = '',
      type = 'text/html';
    if (url.pathname === '/fixture-native.js') {
      body = site;
      type = 'application/javascript';
    } else if (url.pathname === '/ch/web/pc/index' || url.pathname === '/web/')
      body = html;
    else if (url.pathname.includes('/hole/list') || url.pathname === '/api/pku_hole') {
      await delay(150);
      while (holdHistoryResponses) await delay(25);
      const page = Number(url.searchParams.get('page') || 1),
        limit = Number(url.searchParams.get('limit') || 10),
        source =
          hotFixture && url.pathname === '/chapi/api/v3/hole/list' ? hotPosts : posts,
        list = source.slice((page - 1) * limit, page * limit);
      body = JSON.stringify(
        url.pathname === '/api/pku_hole'
          ? {
              success: true,
              data: {
                data: list,
                last_page: Math.ceil(posts.length / limit),
                total: posts.length,
              },
            }
          : { code: 20000, data: { list } },
      );
      type = 'application/json';
    }
    await send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: type }],
      body: Buffer.from(body).toString('base64'),
    });
  }
  async function evaluate(expression) {
    const r = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  }
  async function waitFor(expression, timeout = 25000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      assert.deepEqual(errors, []);
      if (await evaluate(expression)) return;
      await delay(100);
    }
    throw Error(
      'Timed out: ' +
        expression +
        '\n' +
        (await evaluate('document.body.innerText.slice(0,2000)')),
    );
  }
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Fetch.enable', {
    patterns: [{ urlPattern: 'https://treehole.pku.edu.cn/*' }],
  });
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Shanghai' });
  hotFixture = true;
  await send('Page.navigate', { url: 'https://treehole.pku.edu.cn/ch/web/pc/index' });
  await waitFor(`document.querySelector('[aria-label="打开树洞增强面板"]')`);
  await evaluate(`document.querySelector('[aria-label="打开树洞增强面板"]').click()`);
  await waitFor(`document.querySelector('.pte-panel')`);
  await evaluate(
    `[...document.querySelectorAll('.pte-tabs button')].find(button=>button.textContent.trim()==='热帖').click()`,
  );
  await waitFor(`document.querySelectorAll('.pte-hot-id').length===4`);
  assert(
    await evaluate(
      `document.querySelector('.pte-hot-date')?.textContent.trim()===new Date().toLocaleDateString('sv-SE')`,
    ),
  );
  const hotIds = () =>
    evaluate(
      `[...document.querySelectorAll('.pte-hot-id')].map(button=>button.textContent.trim())`,
    );
  assert.equal(
    await evaluate(`document.querySelectorAll('.pte-hot-metrics button').length`),
    3,
  );
  assert.deepEqual(await hotIds(), ['#7002', '#7003', '#7001', '#7004']);
  assert.deepEqual(
    await evaluate(
      `[...document.querySelectorAll('.pte-hot-rank')].map(rank=>rank.textContent.trim())`,
    ),
    ['1', '2', '3', '4'],
  );
  assert.deepEqual(
    await evaluate(
      `[...document.querySelectorAll('.pte-hot-content')].map(content=>content.textContent.trim().slice(0,3))`,
    ),
    ['热帖二', '热帖三', '热帖一'],
  );
  assert(
    await evaluate(
      `document.querySelectorAll('.pte-hot-item')[3].querySelector('.pte-hot-content')===null && !document.querySelector('.pte-hot-list').textContent.includes('第四名正文不应显示') && !document.querySelector('.pte-hot-list').textContent.includes('热帖评论不应显示')`,
    ),
  );
  assert(
    await evaluate(
      `getComputedStyle(document.querySelector('.pte-hot-content')).webkitLineClamp==='2'`,
    ),
  );
  assert(
    await evaluate(`(()=>{
      const rows=[...document.querySelectorAll('.pte-hot-item')].map(item=>item.getBoundingClientRect());
      return rows.every((row,index)=>row.left===rows[0].left && (index===0 || row.top>rows[index-1].top));
    })()`),
  );
  await evaluate(
    `[...document.querySelectorAll('.pte-hot-metrics button')].find(button=>button.textContent.trim()==='按评论').click()`,
  );
  assert.deepEqual(await hotIds(), ['#7001', '#7003', '#7002', '#7004']);
  await evaluate(
    `[...document.querySelectorAll('.pte-hot-metrics button')].find(button=>button.textContent.trim()==='最多收藏').click()`,
  );
  assert.deepEqual(await hotIds(), ['#7003', '#7002', '#7001', '#7004']);
  assert.equal(
    await evaluate(`document.querySelectorAll('.pte-hot-content').length`),
    3,
  );
  assert(
    await evaluate(
      `[...document.querySelectorAll('.pte-hot-id')].every(button=>/^#\\d+$/.test(button.textContent.trim()))`,
    ),
  );
  hotFixture = false;
  console.log(
    'PASS automatic today pagination and like/reply/favorite rankings with previews',
  );
  for (const route of ['/ch/web/pc/index', '/web/']) {
    await send('Page.navigate', { url: 'https://treehole.pku.edu.cn' + route });
    await waitFor(
      `document.querySelector('[aria-label="打开树洞增强面板"]') && document.querySelector('[data-native-rendered]')`,
    );
    await evaluate(`document.querySelector('[aria-label="打开树洞增强面板"]').click()`);
    await waitFor(`document.querySelectorAll('input[type=datetime-local]').length===2`);
    await evaluate(`(()=>{
      window.lengthProbe=document.querySelector('[data-native-rendered]');
      window.lengthProbe.querySelector('.content-fold-body').textContent='短';
      const input=document.querySelectorAll('.pte-panel input[type=number]')[0];
      input.value='2';input.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await waitFor(`window.lengthProbe.classList.contains('pte-filtered')`);
    assert.equal(
      await evaluate(
        `document.querySelectorAll('#table_list .flow-item-row:not(.pte-filtered)').length`,
      ),
      9,
    );
    await evaluate(`(()=>{
      const inputs=document.querySelectorAll('.pte-panel input[type=number]');
      inputs[0].value='';inputs[0].dispatchEvent(new Event('input',{bubbles:true}));
      inputs[1].value='2';inputs[1].dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await waitFor(
      `!window.lengthProbe.classList.contains('pte-filtered') && [...document.querySelectorAll('#table_list .flow-item-row')].filter(row=>row!==window.lengthProbe).every(row=>row.classList.contains('pte-filtered'))`,
    );
    await evaluate(`(()=>{
      const input=document.querySelectorAll('.pte-panel input[type=number]')[1];
      input.value='';input.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await waitFor(
      `document.querySelectorAll('#table_list .flow-item-row.pte-filtered').length===0`,
    );
    holdHistoryResponses = true;
    await evaluate(
      `document.querySelectorAll('input[type=datetime-local]').forEach((input,index)=>{input.value=index===0?'2026-12-10T00:00':'2026-12-10T23:59';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));})`,
    );
    await waitFor(`document.querySelector('.pte-history-skeletons')?.hidden===false`);
    await evaluate(`(()=>{
      const chunk=document.createElement('div');chunk.className='flow-chunk';
      const loader=document.createElement('div');loader.id='native-loading-fixture';
      loader.style.cssText='color: white; font-size: 20px; text-align: center;';
      loader.textContent='加载中...';chunk.append(loader);
      document.getElementById('table_list').append(chunk);
    })()`);
    await waitFor(
      `document.querySelector('#native-loading-fixture')?.hidden && document.querySelector('.pte-history-footer')?.nextElementSibling?.id==='native-loading-fixture'`,
    );
    holdHistoryResponses = false;
    const nativeLoadingStyle = await evaluate(
      `(()=>{const footer=document.querySelector('.pte-history-footer');const style=getComputedStyle(footer);return {color:style.color,fontSize:style.fontSize,textAlign:style.textAlign,text:footer.textContent};})()`,
    );
    assert.equal(nativeLoadingStyle.color, 'rgb(255, 255, 255)');
    assert.equal(nativeLoadingStyle.fontSize, '20px');
    assert.equal(nativeLoadingStyle.textAlign, 'center');
    assert.equal(nativeLoadingStyle.text, '正在探索更多神洞...');
    assert.equal(
      await evaluate(`document.querySelectorAll('.pte-skeleton-card').length`),
      3,
    );
    await waitFor(
      `document.querySelector('.pte-history') && document.querySelectorAll('[data-native-rendered]').length===10 && document.querySelector('#table_list .box-id')?.textContent==='#976'`,
    );
    assert.equal(
      await evaluate(`document.querySelectorAll('.pte-history-post').length`),
      0,
    );
    assert.equal(
      await evaluate(`document.querySelector('#table_list .native-tag').textContent`),
      '原生标签',
    );
    await evaluate(
      `window.firstNativeCard=document.querySelector('[data-native-rendered]');window.loadNativePage()`,
    );
    await waitFor(`document.querySelectorAll('[data-native-rendered]').length===20`);
    assert(
      await evaluate(
        `window.firstNativeCard===document.querySelector('[data-native-rendered]')`,
      ),
    );
    await evaluate(`window.loadNativePage()`);
    await waitFor(`document.querySelectorAll('[data-native-rendered]').length===24`);
    assert(
      await evaluate(
        `Array.from(document.querySelectorAll('#table_list time')).every(t=>t.textContent.startsWith('2026-12-10'))`,
      ),
    );
    assert(await evaluate(`document.querySelector('.pte-history-progress').hidden`));
    assert(await evaluate(`document.querySelector('.pte-history-skeletons').hidden`));
    assert.equal(
      await evaluate(
        `getComputedStyle(document.querySelector('.pte-history')).position`,
      ),
      'sticky',
    );
    assert.equal(
      await evaluate(`document.querySelector('.pte-all-replies').textContent`),
      '查看全部 4 条回复',
    );
    assert.equal(
      await evaluate(
        `Array.from(document.querySelector('[data-native-rendered]').querySelectorAll('.flow-reply')).filter(r=>getComputedStyle(r).display!=='none').length`,
      ),
      2,
    );
    const allRepliesStyle = await evaluate(
      `(()=>{const s=getComputedStyle(document.querySelector('.pte-all-replies'));return {background:s.backgroundColor,border:s.borderTopWidth};})()`,
    );
    assert.notEqual(allRepliesStyle.background, 'rgba(0, 0, 0, 0)');
    assert.notEqual(allRepliesStyle.background, 'transparent');
    assert.equal(allRepliesStyle.border, '1px');
    assert(
      await evaluate(
        `(()=>{const b=document.querySelector('.content-fold-body');return b.scrollHeight>b.clientHeight && !document.querySelector('.pte-reading-toggle').hidden;})()`,
      ),
    );
    await evaluate(`document.querySelector('.pte-reading-toggle').click()`);
    assert.equal(await evaluate('window.nativeDetails'), 0);
    assert(
      await evaluate(
        `(()=>{const b=document.querySelector('.content-fold-body');return b.scrollHeight<=b.clientHeight+1;})()`,
      ),
    );
    await evaluate(
      `document.querySelector('.pte-reading-toggle').click();document.querySelector('.pte-actions-toggle').click();`,
    );
    assert.equal(
      await evaluate(
        `getComputedStyle(document.querySelector('[data-menu="copy"] .pte-action-menu-body')).display`,
      ),
      'none',
    );
    await evaluate(`document.querySelector('[data-menu="copy"] > summary').click()`);
    assert.equal(
      await evaluate(
        `getComputedStyle(document.querySelector('[data-menu="copy"] .pte-action-menu-body')).display`,
      ),
      'grid',
    );
    assert(
      await evaluate(
        `document.querySelector('[data-pte-action="copy-full"]').getBoundingClientRect().height>0`,
      ),
    );
    await evaluate(`document.querySelector('.pte-actions-toggle').click()`);
    await evaluate(`(() => {
      const root = document.documentElement;
      root.classList.remove('pte-theme-light');
      root.classList.add('pte-theme-dark');
      const colors = {
        '--pte-bg': '#121212',
        '--pte-text': '#e6e1e5',
        '--pte-card': '#1d1b20',
        '--pte-reply': '#2b2930',
      };
      for (const [name, value] of Object.entries(colors)) root.style.setProperty(name, value);
    })()`);
    await delay(100);
    const screenshot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(
      path.join(work, legacyScreenshotName(route)),
      Buffer.from(screenshot.data, 'base64'),
    );
    await evaluate(`document.querySelector('#table_list .pte-all-replies').click()`);
    await waitFor(`document.querySelector('.sidebar-flow-item .pte-post-actions')`);
    assert.equal(await evaluate('window.nativeDetails'), 1);
    await evaluate(`document.getElementById('close-native').click()`);
    await evaluate(
      `document.querySelectorAll('input[type=datetime-local]').forEach((input,index)=>{input.value=index===0?'2026-12-10T01:30':'2026-12-10T03:00';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));})`,
    );
    await waitFor(
      `document.querySelectorAll('[data-native-rendered]').length===2 && document.querySelector('#table_list .box-id')?.textContent==='#956'`,
    );
    assert.deepEqual(
      await evaluate(
        `Array.from(document.querySelectorAll('#table_list .box-id'),node=>node.textContent)`,
      ),
      ['#956', '#955'],
    );
    await evaluate(
      `document.querySelectorAll('input[type=datetime-local]').forEach(input=>{input.value='';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));})`,
    );
    await waitFor(
      `!document.querySelector('.pte-history') && document.querySelector('#table_list .box-id')?.textContent==='#1000'`,
    );
    console.log(
      'PASS native pagination, reading previews, copy menu, progress cleanup, native detail and reset:',
      route,
    );
  }
  assert.deepEqual(errors, []);
} finally {
  if (send) await send('Browser.close').catch(() => {});
  socket?.close();
  if (child.exitCode === null) child.kill();
  await delay(500);
  if (
    path.dirname(path.resolve(profile)) === path.resolve(work) &&
    path.basename(profile).startsWith('history-browser-')
  )
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
