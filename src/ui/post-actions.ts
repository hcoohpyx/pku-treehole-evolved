import type { Settings, TreeholePost, UserData } from '../core/model';

function actionButton(
  label: string,
  action: string,
  postId: string,
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.dataset.pteAction = action;
  button.dataset.postId = postId;
  return button;
}

export function syncPostActions(
  post: TreeholePost,
  settings: Settings,
  data: UserData,
  activeFolderId: string,
): void {
  const { features } = settings;
  post.root.querySelectorAll('.pte-post-actions').forEach((actions) => {
    actions.remove();
  });
  let actions = post.row.querySelector<HTMLElement>(':scope > .pte-post-actions');
  const shouldShowActions = features.copy || features.favorites || features.hidden;

  if (!shouldShowActions) {
    actions?.remove();
  } else {
    if (!actions) {
      actions = document.createElement('details');
      actions.className = 'pte-post-actions';
      actions.dataset.pteUi = 'actions';
      const toggle = document.createElement('summary');
      toggle.className = 'pte-actions-toggle';
      toggle.setAttribute('aria-label', '更多功能：展开或收起帖子操作');
      toggle.title = '展开或收起帖子操作';
      const chevron = document.createElement('span');
      chevron.className = 'pte-actions-chevron';
      chevron.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.textContent = '更多功能';
      toggle.append(chevron, label);
      const content = document.createElement('div');
      content.className = 'pte-actions-content';
      actions.append(toggle, content);
    }
    // Details place controls below the main post, not after all comments.
    if (post.isDetail) post.root.after(actions);
    else post.row.append(actions);
    // Keep the details/summary nodes (and open state) through filtering or saves.
    const content = actions.querySelector<HTMLElement>('.pte-actions-content')!;
    content.replaceChildren();

    if (features.copy) {
      content.append(
        actionButton('复制正文', 'copy-content', post.id),
        actionButton('复制编号', 'copy-id', post.id),
        actionButton('复制正文和编号', 'copy-all', post.id),
        actionButton('复制全文', 'copy-full', post.id),
      );
    }

    if (features.favorites) {
      const select = document.createElement('select');
      select.setAttribute('aria-label', `选择帖子 ${post.id} 的收藏夹`);
      data.folders.forEach((folder) => {
        const option = document.createElement('option');
        option.value = folder.id;
        option.textContent = folder.name;
        option.selected = folder.id === activeFolderId;
        select.append(option);
      });
      const isFavorite = data.folders.some(
        (folder) =>
          folder.id === activeFolderId &&
          folder.posts.some((favorite) => favorite.id === post.id),
      );
      content.append(
        select,
        actionButton(isFavorite ? '取消收藏' : '收藏', 'favorite', post.id),
      );
    }

    if (features.hidden) {
      content.append(actionButton('不感兴趣', 'hide', post.id));
    }
  }

  post.replyElements.forEach((reply, index) => {
    reply.querySelectorAll(':scope > .pte-reply-copy').forEach((button) => {
      button.remove();
    });
    if (!features.copy) return;
    const button = actionButton('复制回复', 'copy-reply', post.id);
    button.className = 'pte-reply-copy';
    button.dataset.replyIndex = String(index);
    reply.append(button);
  });
}
