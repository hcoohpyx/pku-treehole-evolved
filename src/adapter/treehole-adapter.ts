import type { TreeholePost } from '../core/model';
import { normalizeContent, parsePostDate } from '../core/text';

export const TREEHOLE_SELECTORS = {
  row: '.flow-item-row',
  post: '.flow-item',
  header: '.box-header',
  id: '.box-id',
  content: '.box-content .content-fold-body',
  replyArea: '.flow-reply-row',
  reply: '.flow-reply',
  detailRow: '.postDetialC',
} as const;

const ROWS = `${TREEHOLE_SELECTORS.row}, ${TREEHOLE_SELECTORS.detailRow}`;

function directChild(parent: HTMLElement, selector: string): HTMLElement | null {
  return (
    (Array.from(parent.children).find((child) => child.matches(selector)) as
      HTMLElement | undefined) ?? null
  );
}

function textWithoutExtensionUi(element: HTMLElement): string {
  const clone = element.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[data-pte-ui], .pte-reply-copy').forEach((ui) => {
    ui.remove();
  });
  return normalizeContent(clone.textContent);
}

export class TreeholeAdapter {
  private readonly rowSignatures = new WeakMap<Element, string>();
  private readonly rowElements = new WeakMap<
    Element,
    { root: HTMLElement; replies: HTMLElement[] }
  >();
  private observer: MutationObserver | null = null;

  constructor(private readonly document: Document) {}

  parseRow(row: HTMLElement): TreeholePost | null {
    if (row.matches('.sidebar-flow-item, .postDetialC')) return this.parseDetail(row);
    const root = directChild(row, TREEHOLE_SELECTORS.post);
    const contentElement = root?.querySelector<HTMLElement>(TREEHOLE_SELECTORS.content);
    const idText = root
      ?.querySelector(TREEHOLE_SELECTORS.id)
      ?.textContent?.match(/\d+/)?.[0];
    if (!root || !contentElement || !idText) return null;

    const content = normalizeContent(contentElement.textContent);
    const publishedAt = normalizeContent(
      root.querySelector(TREEHOLE_SELECTORS.header)?.textContent,
    );
    const replyArea = directChild(row, TREEHOLE_SELECTORS.replyArea);
    const replyElements = Array.from(
      replyArea?.querySelectorAll<HTMLElement>(TREEHOLE_SELECTORS.reply) ?? [],
    );
    const replyTexts = replyElements.map(textWithoutExtensionUi);

    return {
      id: idText,
      row,
      root,
      content,
      searchText: [content, ...replyTexts].join('\n'),
      publishedAt,
      date: parsePostDate(publishedAt),
      replyElements,
      replyTexts,
    };
  }

  private parseDetail(row: HTMLElement): TreeholePost | null {
    const desktop = row.matches('.sidebar-flow-item');
    // The live desktop detail has two shapes: a .box-top wrapper (older build)
    // or a bare .box that contains the post header and body (current /web/).
    const root = desktop
      ? (directChild(row, '.box-top') ??
        (Array.from(row.children).find(
          (child) =>
            child.matches('.box') &&
            child.querySelector('.box-id') &&
            child.querySelector('.box-content-detail'),
        ) as HTMLElement | undefined) ??
        null)
      : directChild(row, '.listItemC');
    const body = root?.querySelector<HTMLElement>(
      desktop ? '.box-content-detail' : '.itemContentBox',
    );
    const id = root
      ?.querySelector(desktop ? '.box-id' : '.tNum')
      ?.textContent?.match(/\d+/)?.[0];
    if (!root || !body || !id) return null;
    const publishedAt = normalizeContent(
      root.querySelector(desktop ? '.box-header' : '.itemTop')?.textContent,
    );
    const replyElements = [
      ...row.querySelectorAll<HTMLElement>(
        desktop
          ? ':scope > .comment-box, :scope > .box:has(.box-content-detail)'
          : '.itemReplyC .replyItem',
      ),
    ].filter((reply) => reply !== root);
    const replyTexts = replyElements.map(textWithoutExtensionUi);
    const content = textWithoutExtensionUi(body);
    return {
      id,
      row,
      root,
      content,
      publishedAt,
      date: parsePostDate(publishedAt),
      replyElements,
      replyTexts,
      searchText: [content, ...replyTexts].join('\n'),
      isDetail: true,
    };
  }

  scan(onPosts: (posts: TreeholePost[]) => void, emitUnchanged = false): void {
    const posts: TreeholePost[] = [];
    this.document.querySelectorAll<HTMLElement>(ROWS).forEach((row) => {
      if (row.closest('[data-pte-ui]')) return;
      const post = this.parseRow(row);
      if (!post) return;
      const signature = JSON.stringify([
        post.id,
        post.content,
        post.publishedAt,
        post.replyTexts,
      ]);
      const previous = this.rowElements.get(row);
      if (
        this.rowSignatures.get(row) === signature &&
        previous?.root === post.root &&
        previous.replies.length === post.replyElements.length &&
        previous.replies.every((reply, index) => reply === post.replyElements[index])
      )
        return;
      this.rowSignatures.set(row, signature);
      this.rowElements.set(row, { root: post.root, replies: post.replyElements });
      posts.push(post);
    });
    if (posts.length || emitUnchanged) onPosts(posts);
  }

  start(onPosts: (posts: TreeholePost[]) => void): void {
    this.scan(onPosts);
    this.observer = new MutationObserver((mutations) => {
      // Vue can detach and later reuse the same row element. Forget detached rows
      // so a controller that pruned them receives them again when reattached.
      for (const mutation of mutations) {
        for (const node of mutation.removedNodes) {
          if (!(node instanceof Element) || node.closest('[data-pte-ui]')) continue;
          if (node.matches(ROWS)) this.rowSignatures.delete(node);
          node.querySelectorAll(ROWS).forEach((row) => this.rowSignatures.delete(row));
        }
      }
      const hasRelevantMutation = mutations.some((mutation) => {
        const target =
          mutation.target instanceof Element
            ? mutation.target
            : mutation.target.parentElement;
        if (target?.closest('[data-pte-ui]')) return false;
        if (mutation.type === 'attributes') {
          return target?.matches(ROWS) ?? false;
        }

        const changedNodes = [...mutation.addedNodes, ...mutation.removedNodes];
        if (target?.closest('[data-pte-ui], .pte-reply-copy')) return false;
        if (
          changedNodes.length > 0 &&
          changedNodes.every(
            (node) =>
              node instanceof Element && node.matches('[data-pte-ui], .pte-reply-copy'),
          )
        ) {
          return false;
        }
        if (target?.closest(ROWS)) return true;
        return changedNodes.some(
          (node) =>
            node instanceof Element &&
            (node.matches(ROWS) || Boolean(node.querySelector(ROWS))),
        );
      });
      if (hasRelevantMutation) this.scan(onPosts, true);
    });
    this.observer.observe(this.document.body, {
      attributes: true,
      attributeFilter: ['class'],
      childList: true,
      characterData: true,
      subtree: true,
    });
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
  }
}
