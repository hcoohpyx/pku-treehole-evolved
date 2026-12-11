import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TreeholeAdapter } from '../src/adapter/treehole-adapter';

function createRow(id: string, content: string, replies: string[] = []): HTMLElement {
  const row = document.createElement('div');
  row.className = 'flow-item-row';
  const post = document.createElement('div');
  post.className = 'flow-item';
  post.innerHTML = `
    <div class="box">
      <div class="box-header"><span class="box-id">#${id}</span> 12-10 12:00</div>
      <div class="box-content"><div class="fold-container"><div class="content-fold-body"></div></div></div>
    </div>
  `;
  post.querySelector('.content-fold-body')!.textContent = content;
  const replyArea = document.createElement('div');
  replyArea.className = 'flow-reply-row';
  replies.forEach((reply, index) => {
    const element = document.createElement('div');
    element.className = 'flow-reply';
    element.innerHTML = `<span class="box-id">#900${index}</span><span></span>`;
    element.querySelector('span:last-child')!.textContent = reply;
    replyArea.append(element);
  });
  row.append(post, replyArea);
  return row;
}

describe('TreeholeAdapter', () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  it('parses the main id inside the post and excludes reply ids', () => {
    const row = createRow('123', '主帖正文', ['回复一', '回复二']);
    document.body.append(row);
    const post = new TreeholeAdapter(document).parseRow(row)!;

    expect(post.id).toBe('123');
    expect(post.content).toBe('主帖正文');
    expect(post.replyTexts).toEqual(['#9000回复一', '#9001回复二']);
    expect(post.searchText).toContain('回复二');
    expect(post.date?.getFullYear()).toBe(new Date().getFullYear());
  });

  it('emits newly loaded rows only once', () => {
    document.body.append(createRow('1', '一'));
    const adapter = new TreeholeAdapter(document);
    const callback = vi.fn();
    adapter.scan(callback);
    adapter.scan(callback);

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback.mock.calls[0]![0]).toHaveLength(1);
  });

  it('observes dynamically added posts', async () => {
    const adapter = new TreeholeAdapter(document);
    const callback = vi.fn();
    adapter.start(callback);
    document.body.append(createRow('2', '滚动后新增'));
    await vi.waitFor(() => expect(callback).toHaveBeenCalledTimes(1));
    adapter.stop();

    expect(callback.mock.calls[0]![0][0].id).toBe('2');
  });

  it('emits a row again after the page detaches and reuses its DOM', async () => {
    const row = createRow('10', '复用的帖子');
    document.body.append(row);
    const adapter = new TreeholeAdapter(document);
    const callback = vi.fn();
    adapter.start(callback);
    row.remove();
    await vi.waitFor(() => expect(callback).toHaveBeenLastCalledWith([]));
    document.body.append(row);
    await vi.waitFor(() => expect(callback.mock.calls.at(-1)?.[0]?.[0]?.id).toBe('10'));
    adapter.stop();
  });

  it('re-emits a row when its replies change', () => {
    const row = createRow('3', '主帖', ['旧回复']);
    document.body.append(row);
    const adapter = new TreeholeAdapter(document);
    const callback = vi.fn();
    adapter.scan(callback);
    const newReply = createRow('4', '临时', ['新回复']).querySelector('.flow-reply')!;
    row.querySelector('.flow-reply-row')!.append(newReply);
    adapter.scan(callback);

    expect(callback).toHaveBeenCalledTimes(2);
    expect(callback.mock.calls[1]![0][0].replyTexts).toHaveLength(2);
  });

  it('requests a refresh when the original page rewrites row classes', async () => {
    const row = createRow('5', '持续筛选');
    document.body.append(row);
    const adapter = new TreeholeAdapter(document);
    const callback = vi.fn();
    adapter.start(callback);
    callback.mockClear();

    row.classList.add('original-page-update');
    await vi.waitFor(() => expect(callback).toHaveBeenCalledTimes(1));
    adapter.stop();

    expect(callback.mock.calls[0]![0]).toHaveLength(0);
  });

  it('ignores mutations created by extension controls', async () => {
    const row = createRow('6', '操作栏');
    document.body.append(row);
    const adapter = new TreeholeAdapter(document);
    const callback = vi.fn();
    adapter.start(callback);
    callback.mockClear();

    const actions = document.createElement('div');
    actions.dataset.pteUi = 'actions';
    row.append(actions);
    actions.append(document.createElement('button'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    adapter.stop();

    expect(callback).not.toHaveBeenCalled();
  });
});

it('parses desktop detail separately from its feed row, including dynamic comments', async () => {
  document.body.innerHTML = `<div class="sidebar"><div class="flow-item-row sidebar-flow-item">
    <div class="sidebar-toolbar">原站操作</div>
    <div class="box-top"><div class="box box-post"><div class="box-header"><code class="box-id">#123</code> 2026-12-11 12:00</div>
      <div class="box-content box-content-detail"><span>详情全文</span></div></div></div>
    <div class="box comment-box"><div class="commnet_box_inner"><div class="box-header"><code class="box-id">#9999</code></div><div class="box-content">Alice：回复</div></div></div>
  </div></div>`;
  const adapter = new TreeholeAdapter(document);
  const callback = vi.fn();
  adapter.start(callback);
  const post = callback.mock.calls[0]![0][0];
  expect(post).toMatchObject({ id: '123', content: '详情全文', isDetail: true });
  expect(post.replyElements).toHaveLength(1);
  const copy = document.createElement('button');
  copy.className = 'pte-reply-copy';
  copy.textContent = '复制回复';
  post.replyElements[0].append(copy);
  expect(adapter.parseRow(post.row)?.replyTexts[0]).not.toContain('复制回复');
  document.querySelector('.box-content-detail span')!.firstChild!.textContent =
    '更新全文';
  await vi.waitFor(() =>
    expect(callback.mock.calls.at(-1)?.[0][0].content).toBe('更新全文'),
  );
  adapter.stop();
});

it('parses the /web/ detail layout where the post is a bare .box', () => {
  document.body.innerHTML = `<div class="sidebar"><div class="flow-item-row sidebar-flow-item">
    <div class="box box-tip sidebar-toolbar"><span>举报</span></div>
    <div class="box"><div class="box-header"><code class="box-id">#8828291</code> 12-11 19:11</div>
      <div class="content-fold-body"><div class="box-content box-content-detail">主帖正文</div></div></div>
    <div class="box"><div class="box-header"><code class="box-id">#40684868</code></div>
      <div class="content-fold-body"><div class="box-content box-content-detail">[Alice] 回复</div></div></div>
  </div></div>`;
  const row = document.querySelector<HTMLElement>('.sidebar-flow-item')!;
  const post = new TreeholeAdapter(document).parseRow(row);
  expect(post).toMatchObject({ id: '8828291', content: '主帖正文', isDetail: true });
  expect(post?.root).toBe(row.children[1]);
  expect(post?.replyElements).toHaveLength(1);
});

it('parses standalone details without mistaking a comment ID for the post', () => {
  document.body.innerHTML = `<div class="postDetialC"><div class="listItemC"><div class="itemTop"><span class="tNum">#456</span><span class="tTime">2026-12-11 10:00</span></div><div class="itemContentBox">独立详情</div></div><div class="itemReplyC"><div class="replyItem">Alice：回复</div></div></div>`;
  const post = new TreeholeAdapter(document).parseRow(
    document.querySelector('.postDetialC') as HTMLElement,
  );
  expect(post).toMatchObject({ id: '456', content: '独立详情', isDetail: true });
  expect(post?.replyTexts).toEqual(['Alice：回复']);
});

it('refreshes detail references when the native refresh replaces identical markup', () => {
  document.body.innerHTML = `<div class="flow-item-row sidebar-flow-item"><div class="box-top"><div class="box-post"><div class="box-header"><code class="box-id">#123</code></div><div class="box-content-detail">相同内容</div></div></div><div class="comment-box">相同回复</div></div>`;
  const row = document.querySelector<HTMLElement>('.sidebar-flow-item')!;
  const adapter = new TreeholeAdapter(document);
  const callback = vi.fn();
  adapter.scan(callback);
  const old = callback.mock.calls[0]![0][0];
  row.innerHTML = row.innerHTML;
  adapter.scan(callback);
  expect(callback).toHaveBeenCalledTimes(2);
  expect(callback.mock.calls[1]![0][0].root).not.toBe(old.root);
  expect(callback.mock.calls[1]![0][0].replyElements[0]).not.toBe(old.replyElements[0]);
});
