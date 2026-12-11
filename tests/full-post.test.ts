import { describe, it, expect, vi } from 'vitest';
import { fetchFullPostText } from '../src/adapter/full-post';

const post = { pid: 123, text: '正文\n第二行', reply: 2 };
const comment = (cid: number) => ({
  cid,
  pid: 123,
  text: `评论${cid}`,
  name_tag: cid === 1 ? 'Alice' : 'Bob',
});
const signal = () => new AbortController().signal;
const pause = async () => {};

describe('copy full post', () => {
  it('includes names, full text and comments in chronological order', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(post)
      .mockResolvedValueOnce({ total: 2, list: [comment(2), comment(1)] })
      .mockResolvedValueOnce(post);
    expect(await fetchFullPostText('123', signal(), request, pause)).toBe(
      '#123\n正文\n第二行\n\n回复：\nAlice：评论1\nBob：评论2',
    );
  });
  it('rejects more than 200 comments before downloading comments', async () => {
    const request = vi.fn().mockResolvedValue({ ...post, reply: 201 });
    await expect(fetchFullPostText('123', signal(), request, pause)).rejects.toThrow(
      '超过200条评论的树洞暂不支持复制',
    );
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('fetches all pages including the exact 200 boundary', async () => {
    const request = vi.fn(async (path: string, params: Record<string, string>) =>
      path === 'hole/get'
        ? { ...post, reply: 200 }
        : {
            total: 200,
            list: Array.from({ length: 10 }, (_, i) =>
              comment((Number(params.page) - 1) * 10 + i + 1),
            ),
          },
    );
    const result = await fetchFullPostText('123', signal(), request, pause);
    expect(result).toContain('Bob：评论200');
    expect(request).toHaveBeenCalledTimes(22);
  });
  it.each([
    { total: 3, list: [comment(1)] },
    { total: 2, list: [comment(1)] },
    { total: 2, list: [comment(1), comment(1)] },
    { total: 2, list: [comment(1), { ...comment(2), name_tag: null }] },
  ])('rejects incomplete, changed or malformed comments', async (data) => {
    const request = vi.fn().mockResolvedValueOnce(post).mockResolvedValueOnce(data);
    await expect(fetchFullPostText('123', signal(), request, pause)).rejects.toThrow();
  });
  it('handles zero comments and verifies the post again', async () => {
    const request = vi.fn().mockResolvedValue({ ...post, reply: 0 });
    expect(await fetchFullPostText('123', signal(), request, pause)).toContain(
      '（暂无评论）',
    );
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('rejects changes at final verification', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(post)
      .mockResolvedValueOnce({ total: 2, list: [comment(1), comment(2)] })
      .mockResolvedValueOnce({ ...post, reply: 3 });
    await expect(fetchFullPostText('123', signal(), request, pause)).rejects.toThrow(
      '发生变化',
    );
  });
  it('does not fetch when cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const request = vi.fn();
    await expect(
      fetchFullPostText('123', controller.signal, request, pause),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
});
