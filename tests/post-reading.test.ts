import { afterEach, describe, expect, it, vi } from 'vitest';
import { TreeholeAdapter } from '../src/adapter/treehole-adapter';
import { PostReadingEnhancer } from '../src/ui/post-reading';

const reading = new PostReadingEnhancer();
afterEach(() => {
  reading.destroy();
  document.body.replaceChildren();
});

function fixture() {
  document.body.innerHTML = `<article class="flow-item-row"><div class="flow-item">
    <div class="box-header"><span class="box-id">#123</span><span class="box-header-badge">9<i class="icon-reply"></i></span></div>
    <div class="box-content"><div class="fold-container"><div class="content-fold-body" style="line-height:20px">完整主帖正文</div><div class="fold-text">展开</div></div></div>
    </div><div class="flow-reply-row">${[1, 2, 3, 4].map((i) => `<div class="flow-reply"><div class="box-content">回复${i}</div></div>`).join('')}</div></article>`;
  const row = document.querySelector<HTMLElement>('.flow-item-row')!;
  const adapter = new TreeholeAdapter(document);
  return { adapter, post: adapter.parseRow(row)! };
}

describe('native reading previews', () => {
  it('folds without changing parsed/copyable text and retains expansion on refresh', () => {
    const { adapter, post } = fixture();
    const body = post.root.querySelector<HTMLElement>('.content-fold-body')!;
    Object.defineProperty(body, 'scrollHeight', { value: 500 });
    const open = vi.fn();
    post.row.addEventListener('click', open);
    reading.sync(post);
    const toggle = post.row.querySelector<HTMLButtonElement>('.pte-reading-toggle')!;
    expect(toggle.hidden).toBe(false);
    expect(toggle.textContent).toBe('展开全文');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click();
    expect(open).not.toHaveBeenCalled();
    expect(body.classList.contains('pte-reading-expanded')).toBe(true);
    reading.sync(post);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(adapter.parseRow(post.row)?.content).toBe(post.content);
    expect(adapter.parseRow(post.row)?.replyTexts).toEqual(post.replyTexts);
    toggle.click();
    expect(body.classList.contains('pte-reading-expanded')).toBe(false);
  });

  it('keeps two replies and forwards all-replies to the native detail handler', () => {
    const { post } = fixture();
    const open = vi.fn();
    post.root.addEventListener('click', open);
    reading.sync(post);
    expect(post.row.querySelectorAll('.pte-reply-hidden')).toHaveLength(2);
    const button = post.row.querySelector<HTMLButtonElement>('.pte-all-replies')!;
    expect(button.textContent).toBe('查看全部 9 条回复');
    button.click();
    expect(open).toHaveBeenCalledOnce();
    reading.sync(post, 20);
    expect(button.textContent).toBe('查看全部 20 条回复');
    expect(post.row.querySelectorAll('.pte-all-replies')).toHaveLength(1);
    expect(
      post.row.querySelector<HTMLButtonElement>('.pte-reading-toggle')!.hidden,
    ).toBe(true);
  });

  it.each([1, 2])(
    'omits all-replies when all %i replies are already visible',
    (count) => {
      const { adapter, post } = fixture();
      post.replyElements.slice(count).forEach((reply) => reply.remove());
      post.root.querySelector('.box-header-badge')!.firstChild!.textContent =
        String(count);
      const visiblePost = adapter.parseRow(post.row)!;

      reading.sync(visiblePost);

      expect(visiblePost.replyElements).toHaveLength(count);
      expect(post.row.querySelector('.pte-reply-hidden')).toBeNull();
      expect(post.row.querySelector('.pte-all-replies')).toBeNull();
    },
  );

  it('restores every native reply and removes reading controls in native position', () => {
    const { post } = fixture();
    reading.sync(post, 9, 'below');
    expect(post.row.querySelectorAll('.pte-reply-hidden')).toHaveLength(2);
    expect(post.row.querySelector('.pte-all-replies')).not.toBeNull();

    reading.sync(post, 9, 'native');
    expect(post.row.classList.contains('pte-reading-row')).toBe(false);
    expect(post.row.querySelectorAll('.pte-reply-hidden')).toHaveLength(0);
    expect(post.row.querySelector('.pte-all-replies')).toBeNull();
    expect(post.row.querySelector('.pte-reading-toggle')).toBeNull();
    expect(post.replyElements).toHaveLength(4);

    reading.sync(post, 9, 'below');
    expect(post.row.querySelectorAll('.pte-reply-hidden')).toHaveLength(2);
    expect(post.row.querySelectorAll('.pte-all-replies')).toHaveLength(1);
  });

  it('does not fold details and resets recycled rows to collapsed', () => {
    const { post } = fixture();
    reading.sync({ ...post, isDetail: true });
    expect(post.row.querySelector('.pte-reading-toggle')).toBeNull();
    reading.sync(post);
    post.row.querySelector<HTMLButtonElement>('.pte-reading-toggle')!.click();
    reading.sync({ ...post, id: '456' });
    expect(
      post.row.querySelector('.pte-reading-toggle')?.getAttribute('aria-expanded'),
    ).toBe('false');
    post.row.remove();
    reading.prune();
    expect(post.row.querySelector('.pte-reading-toggle')).toBeNull();
    expect(post.row.querySelector('.pte-reply-hidden')).toBeNull();
  });
});
