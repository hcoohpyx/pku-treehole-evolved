import type { Settings, TreeholePost, UserData } from '../core/model';

const signatures = new WeakMap<HTMLElement, string>();

function submenu(label: string, name: string): [HTMLDetailsElement, HTMLDivElement] {
  const menu = document.createElement('details');
  menu.className = 'pte-action-menu';
  menu.dataset.menu = name;
  const summary = document.createElement('summary');
  summary.textContent = label;
  const body = document.createElement('div');
  body.className = 'pte-action-menu-body';
  menu.append(summary, body);
  return [menu, body];
}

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
    const signature = JSON.stringify([
      post.id,
      features.copy,
      features.favorites,
      features.hidden,
      activeFolderId,
      data.folders.map((folder) => [
        folder.id,
        folder.name,
        folder.posts.some((p) => p.id === post.id),
      ]),
    ]);
    if (signatures.get(actions) !== signature) {
      const openMenus = [
        ...content.querySelectorAll<HTMLDetailsElement>('details[open]'),
      ].map((menu) => menu.dataset.menu);
      const previousFolderSelect = content.querySelector<HTMLSelectElement>(
        '[data-menu="favorite"] select',
      );
      const selectedFolder =
        previousFolderSelect?.dataset.folderManuallySelected === 'true'
          ? previousFolderSelect.value
          : undefined;
      content.replaceChildren();

      if (features.copy) {
        const [menu, body] = submenu('复制', 'copy');
        for (const [label, action, description] of [
          ['仅正文', 'copy-content', '只复制主帖文字，不含洞号和回复'],
          ['仅洞号', 'copy-id', '只复制数字编号，便于搜索'],
          ['正文＋洞号', 'copy-all', '主帖文字及编号，不含回复'],
          [
            '正文＋洞号＋全部回复',
            'copy-full',
            '读取全部回复；暂不支持超过 200 条的帖子',
          ],
        ]) {
          const button = actionButton(label!, action!, post.id);
          const help = document.createElement('small');
          help.textContent = description!;
          button.append(help);
          body.append(button);
        }
        content.append(menu);
      }

      if (features.favorites) {
        const [menu, body] = submenu('收藏', 'favorite');
        const select = document.createElement('select');
        select.setAttribute('aria-label', `选择帖子 ${post.id} 的收藏夹`);
        const preserveSelection = data.folders.some(
          (folder) => folder.id === selectedFolder,
        );
        const preferredFolderId = preserveSelection ? selectedFolder : activeFolderId;
        select.dataset.folderManuallySelected = String(preserveSelection);
        data.folders.forEach((folder) => {
          const option = document.createElement('option');
          option.value = folder.id;
          option.textContent = folder.name;
          option.selected = folder.id === preferredFolderId;
          select.append(option);
        });
        const button = actionButton('收藏', 'favorite', post.id);
        const updateLabel = () => {
          const folder = data.folders.find((item) => item.id === select.value);
          const isFavorite = folder?.posts.some((favorite) => favorite.id === post.id);
          button.textContent =
            folder && isFavorite
              ? `取消「${folder.name}」收藏`
              : `收藏到「${folder?.name ?? '收藏夹'}」`;
        };
        select.addEventListener('change', () => {
          select.dataset.folderManuallySelected = 'true';
          updateLabel();
        });
        updateLabel();
        body.append(select, button);
        content.append(menu);
      }

      if (features.hidden) {
        const group = document.createElement('div');
        group.className = 'pte-action-danger';
        group.append(actionButton('不感兴趣', 'hide', post.id));
        content.append(group);
      }
      content.querySelectorAll<HTMLDetailsElement>('details').forEach((menu) => {
        menu.open = openMenus.includes(menu.dataset.menu);
      });
      signatures.set(actions, signature);
    }
  }

  post.replyElements.forEach((reply, index) => {
    let button = reply.querySelector<HTMLButtonElement>('.pte-reply-copy');
    if (!features.copy) {
      button?.remove();
      return;
    }
    if (!button) {
      button = actionButton('复制回复', 'copy-reply', post.id);
      button.className = 'pte-reply-copy';
    }
    const nativeActions = reply.querySelector<HTMLElement>('.reply-actions');
    if (nativeActions) nativeActions.prepend(button);
    else reply.append(button);
    button.dataset.postId = post.id;
    button.dataset.replyIndex = String(index);
  });
}
