export const FULL_POST_COMMENT_LIMIT = 200;
const pageSize = 10;
type RecordValue = Record<string, unknown>;

function record(value: unknown): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('原站数据格式变化，无法确认全文完整性');
  return value as RecordValue;
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('无法确认评论总数，未复制');
  if (value > FULL_POST_COMMENT_LIMIT)
    throw new Error(`超过${FULL_POST_COMMENT_LIMIT}条评论的树洞暂不支持复制`);
  return value;
}

export async function requestFullPostData(
  path: string,
  params: Record<string, string>,
  signal: AbortSignal,
): Promise<unknown> {
  if (location.origin !== 'https://treehole.pku.edu.cn')
    throw new Error('请在树洞原站使用');
  const token = localStorage.getItem('token');
  if (!token) throw new Error('请先登录树洞');
  const response = await fetch(`/chapi/api/v3/${path}?${new URLSearchParams(params)}`, {
    signal,
    credentials: 'include',
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${token}`,
      uuid: localStorage.getItem('pku-uuid') || '94B7DB0A74D347E7A6B29AE9569079AC',
      userAgent: localStorage.getItem('isApp') === '1' ? 'pku_web_inapp' : 'pku_web',
      Accept: 'application/json',
    },
  });
  if (!response.ok) throw new Error(`获取全文失败（${response.status}），请稍后重试`);
  const body = record(await response.json());
  if (body.code !== 20000) throw new Error('原站拒绝请求，请检查登录状态或稍后重试');
  return body.data;
}

export async function fetchFullPostText(
  id: string,
  signal: AbortSignal,
  request = requestFullPostData,
  pause: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 500)),
): Promise<string> {
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0)
    throw new Error('无效洞号');
  const get = async (path: string, params: Record<string, string>) => {
    signal.throwIfAborted();
    const result = record(await request(path, params, signal));
    signal.throwIfAborted();
    return result;
  };
  const post = await get('hole/get', { pid: id });
  if (String(post.pid) !== id || typeof post.text !== 'string')
    throw new Error('帖子数据不完整，未复制');
  const total = count(post.reply);
  const replies = new Map<number, { name: string; text: string }>();
  for (
    let page = 1;
    replies.size < total && page <= Math.ceil(total / pageSize);
    page++
  ) {
    await pause();
    const data = await get('comment/list', {
      pid: id,
      page: String(page),
      limit: String(pageSize),
      sort: '0',
    });
    if (count(data.total) !== total)
      throw new Error('评论数量发生变化，请重试复制全文');
    if (!Array.isArray(data.list)) throw new Error('评论数据不完整，未复制');
    for (const raw of data.list) {
      const reply = record(raw);
      if (
        typeof reply.cid !== 'number' ||
        !Number.isSafeInteger(reply.cid) ||
        reply.cid <= 0 ||
        String(reply.pid) !== id ||
        typeof reply.text !== 'string' ||
        typeof reply.name_tag !== 'string' ||
        !reply.name_tag.trim() ||
        replies.has(reply.cid)
      )
        throw new Error('评论数据变化或不完整，请重试复制全文');
      replies.set(reply.cid, { name: reply.name_tag, text: reply.text });
    }
  }
  if (replies.size !== total) throw new Error('评论未完整加载，未复制，请稍后重试');
  await pause();
  const latest = await get('hole/get', { pid: id });
  if (
    count(latest.reply) !== total ||
    latest.text !== post.text ||
    String(latest.pid) !== id
  )
    throw new Error('帖子或评论发生变化，请重试复制全文');
  return `#${id}\n${post.text}\n\n回复：\n${
    [...replies.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, reply]) => `${reply.name}：${reply.text}`)
      .join('\n') || '（暂无评论）'
  }`;
}
