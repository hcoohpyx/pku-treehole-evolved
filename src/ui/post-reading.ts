import type { CommentPosition, TreeholePost } from '../core/model';

interface ReadingState {
  id: string;
  body: HTMLElement;
  toggle: HTMLButtonElement;
  expanded: boolean;
  observer?: ResizeObserver;
}

/** Enhance the native cards in place; never replace their content or event handlers. */
export class PostReadingEnhancer {
  private readonly states = new Map<HTMLElement, ReadingState>();

  sync(
    post: TreeholePost,
    replyCount?: number,
    commentPosition: CommentPosition = 'below',
  ): void {
    if (post.isDetail || commentPosition === 'native') {
      if (this.states.has(post.row) || post.row.classList.contains('pte-reading-row'))
        this.restoreRow(post.row);
      return;
    }
    const body = post.root.querySelector<HTMLElement>('.content-fold-body');
    if (!body) return;
    let state = this.states.get(post.row);
    if (state && (state.id !== post.id || state.body !== body)) {
      this.remove(post.row, state);
      state = undefined;
    }
    if (!post.row.classList.contains('pte-reading-row'))
      post.row.classList.add('pte-reading-row');
    body.classList.add('pte-reading-body');
    if (!state) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'pte-reading-toggle';
      toggle.dataset.pteUi = 'reading';
      state = { id: post.id, body, toggle, expanded: false };
      this.states.set(post.row, state);
      const current = state;
      toggle.addEventListener('click', (event) => {
        event.stopPropagation();
        current.expanded = !current.expanded;
        this.update(current);
      });
      if (typeof ResizeObserver !== 'undefined') {
        state.observer = new ResizeObserver(() => this.update(current));
        state.observer.observe(body);
      }
    }
    if (body.nextElementSibling !== state.toggle) body.after(state.toggle);
    this.update(state);

    post.replyElements.forEach((reply, index) => {
      reply.classList.toggle('pte-reply-hidden', index >= 2);
    });
    const badge = post.root
      .querySelector('.icon-reply, .icon-reply-o')
      ?.closest('.box-header-badge')
      ?.textContent?.match(/\d+/)?.[0];
    const count = replyCount ?? (badge === undefined ? undefined : Number(badge));
    let all = post.row.querySelector<HTMLButtonElement>(':scope > .pte-all-replies');
    if ((count ?? post.replyElements.length) > 0) {
      if (!all) {
        all = document.createElement('button');
        all.type = 'button';
        all.className = 'pte-all-replies';
        all.dataset.pteUi = 'reading';
        all.addEventListener('click', (event) => {
          event.stopPropagation();
          // Forward to the site's own detail opener (Vue 2 and Vue 3).
          post.row.querySelector<HTMLElement>(':scope > .flow-item')?.click();
        });
        const actions = post.row.querySelector(':scope > .pte-post-actions');
        post.row.insertBefore(all, actions);
      }
      all.textContent =
        count === undefined ? '查看全部回复' : `查看全部 ${count} 条回复`;
    } else all?.remove();
  }

  private restoreRow(row: HTMLElement): void {
    const state = this.states.get(row);
    if (state) {
      this.remove(row, state);
      return;
    }
    row.classList.remove('pte-reading-row');
    row.querySelector(':scope > .pte-all-replies')?.remove();
    row
      .querySelectorAll('.pte-reply-hidden')
      .forEach((reply) => reply.classList.remove('pte-reply-hidden'));
  }

  private update(state: ReadingState): void {
    const { body, toggle, expanded } = state;
    body.classList.toggle('pte-reading-expanded', expanded);
    toggle.textContent = expanded ? '收起全文' : '展开全文';
    toggle.setAttribute('aria-expanded', String(expanded));
    const style = getComputedStyle(body);
    const lineHeight =
      parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5 || 24;
    toggle.hidden = body.scrollHeight <= lineHeight * 6 + 2;
  }

  prune(): void {
    for (const [row, state] of this.states) {
      if (!row.isConnected) this.remove(row, state);
    }
  }

  private remove(row: HTMLElement, state: ReadingState): void {
    state.observer?.disconnect();
    state.toggle.remove();
    state.body.classList.remove('pte-reading-body', 'pte-reading-expanded');
    row.classList.remove('pte-reading-row');
    row.querySelector(':scope > .pte-all-replies')?.remove();
    row
      .querySelectorAll('.pte-reply-hidden')
      .forEach((reply) => reply.classList.remove('pte-reply-hidden'));
    this.states.delete(row);
  }

  destroy(): void {
    for (const [row, state] of this.states) this.remove(row, state);
  }
}
