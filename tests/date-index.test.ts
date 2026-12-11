import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SampleStore,
  addDays,
  boundarySeconds,
  buildEntry,
  dateStartSeconds,
  enumerateDates,
  formatShanghaiDateTime,
  resolveBoundary,
  validateEntry,
} from '../scripts/date-index/core.mjs';
import {
  loadRunState,
  runBuild,
  summarizeCoverage,
} from '../scripts/date-index/runner.mjs';
import { recheckEntries, verifyShards } from '../scripts/date-index/verify.mjs';
import { writeShards } from '../scripts/date-index/store.mjs';

interface TimelineOptions {
  count: number;
  start: number;
  spacing: number;
  hidden?: (pid: number) => boolean;
}

function createTimeline(options: TimelineOptions) {
  const posts = new Map<number, number>();
  for (let pid = 1; pid <= options.count; pid += 1) {
    if (options.hidden?.(pid)) continue;
    posts.set(pid, options.start + pid * options.spacing);
  }
  const calls: number[] = [];
  const probe = async (pids: number[]) => {
    const results = [];
    for (const pid of pids) {
      calls.push(pid);
      const timestamp = posts.get(pid);
      results.push(
        timestamp === undefined
          ? { pid, ok: true, post: null }
          : { pid, ok: true, post: { pid, timestamp } },
      );
    }
    return results;
  };
  return { posts, probe, calls };
}

function expectedBoundaryPair(posts: Map<number, number>, target: number) {
  let before: { pid: number; timestamp: number } | null = null;
  let after: { pid: number; timestamp: number } | null = null;
  for (const [pid, timestamp] of [...posts.entries()].sort((a, b) => a[0] - b[0])) {
    if (timestamp < target) {
      if (!before || pid > before.pid) before = { pid, timestamp };
    } else if (!after || pid < after.pid) {
      after = { pid, timestamp };
    }
  }
  return { before, after };
}

describe('日期与时区', () => {
  it('把边界解释为次日北京时间零点', () => {
    expect(formatShanghaiDateTime(boundarySeconds('2026-12-10'))).toBe(
      '2026-12-11 00:00:00',
    );
    expect(formatShanghaiDateTime(dateStartSeconds('2026-12-10'))).toBe(
      '2026-12-10 00:00:00',
    );
  });

  it('处理闰日、月末与跨年', () => {
    expect(formatShanghaiDateTime(boundarySeconds('2024-02-28'))).toBe(
      '2024-02-29 00:00:00',
    );
    expect(formatShanghaiDateTime(boundarySeconds('2023-02-28'))).toBe(
      '2023-03-01 00:00:00',
    );
    expect(formatShanghaiDateTime(boundarySeconds('2025-12-31'))).toBe(
      '2026-01-01 00:00:00',
    );
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('枚举闭区间日期', () => {
    const dates = enumerateDates('2020-12-30', '2021-01-02');
    expect(dates).toEqual(['2020-12-30', '2020-12-31', '2021-01-01', '2021-01-02']);
    expect(() => enumerateDates('2021-01-02', '2021-01-01')).toThrow();
  });
});

describe('边界解析', () => {
  it('在存在缺号的时间线上定位边界前后帖子', async () => {
    const start = dateStartSeconds('2026-01-05');
    const timeline = createTimeline({
      count: 5000,
      start,
      spacing: 20,
      hidden: (pid) => pid % 7 === 0,
    });
    const store = new SampleStore([
      { pid: 1, timestamp: start + 20 },
      { pid: 5000, timestamp: start + 5000 * 20 },
    ]);
    const target = boundarySeconds('2026-01-05');
    const result = await resolveBoundary({ store, probe: timeline.probe, target });

    expect(result.status).toBe('exact');
    const expected = expectedBoundaryPair(timeline.posts, target);
    expect(result.before?.pid).toBe(expected.before?.pid);
    expect(result.after?.pid).toBe(expected.after?.pid);
    expect(result.before!.timestamp).toBeLessThan(target);
    expect(result.after!.timestamp).toBeGreaterThanOrEqual(target);
  });

  it('连续缺号时仍然给出最近的可见帖子', async () => {
    const start = dateStartSeconds('2026-02-01');
    const timeline = createTimeline({
      count: 3000,
      start,
      spacing: 25,
      hidden: (pid) => pid >= 1200 && pid <= 1206,
    });
    const store = new SampleStore([
      { pid: 1, timestamp: start + 25 },
      { pid: 3000, timestamp: start + 3000 * 25 },
    ]);
    const target = start + 1200 * 25;
    const result = await resolveBoundary({ store, probe: timeline.probe, target });

    expect(result.status).toBe('exact');
    expect(result.before?.pid).toBe(1199);
    expect(result.after?.pid).toBe(1207);
  });

  it('单侧缓慢收敛时回退二分，在对数级请求内闭合边界', async () => {
    // 非线性发帖速率会让割线估值长期低估真实边界，只有二分回退才能快速夹住。
    const start = dateStartSeconds('2026-01-05');
    const timestampOf = (pid: number) => start + Math.floor((pid * pid) / 100);
    const posts = new Map<number, number>();
    for (let pid = 1; pid <= 4000; pid += 1) posts.set(pid, timestampOf(pid));
    const probe = async (pids: number[]) =>
      pids.map((pid) => ({
        pid,
        ok: true,
        post: posts.has(pid) ? { pid, timestamp: posts.get(pid)! } : null,
      }));
    const store = new SampleStore([
      { pid: 1, timestamp: timestampOf(1) },
      { pid: 4000, timestamp: timestampOf(4000) },
    ]);
    const target = timestampOf(3000) + 1;
    const result = await resolveBoundary({ store, probe, target, maxProbes: 80 });

    expect(result.status).toBe('exact');
    expect(result.before?.pid).toBe(3000);
    expect(result.after?.pid).toBe(3001);
    expect(result.requestCount).toBeLessThanOrEqual(80);
  });

  it('限流被识别为致命失败，不会被当成洞号不存在', async () => {
    const probe = async (pids: number[]) =>
      pids.map((pid) => ({
        pid,
        ok: false,
        kind: 'rate-limit',
        message: '请求过于频繁',
        fatal: true,
      }));
    const store = new SampleStore([
      { pid: 1, timestamp: 1000 },
      { pid: 900, timestamp: 9000 },
    ]);
    const result = await resolveBoundary({ store, probe, target: 5000 });

    expect(result.status).toBe('error');
    expect(result.fatal?.kind).toBe('rate-limit');
    const entry = buildEntry({
      date: '2026-01-01',
      result,
      verifiedAt: new Date().toISOString(),
    });
    // 失败时不能写入任何边界，也不能声称当天没有帖子。
    expect(entry.before).toBeNull();
    expect(entry.after).toBeNull();
    expect(entry.dayHasVisiblePosts).toBeNull();
    expect(entry.status).toBe('error');
  });

  it('单个探测失败只会让该日期变成近似锚点', async () => {
    const start = Math.floor(Date.UTC(2026, 2, 1) / 1000);
    const timeline = createTimeline({ count: 2000, start, spacing: 30 });
    let broken = false;
    const probe = async (pids: number[]) => {
      if (!broken) {
        broken = true;
        return pids.map((pid) => ({
          pid,
          ok: false,
          kind: 'request',
          message: '网络错误',
        }));
      }
      return timeline.probe(pids);
    };
    const store = new SampleStore([
      { pid: 1, timestamp: start + 30 },
      { pid: 2000, timestamp: start + 2000 * 30 },
    ]);
    const result = await resolveBoundary({ store, probe, target: start + 100 * 30 });
    expect(result.status).not.toBe('error');
    expect(result.errors.length).toBeGreaterThan(0);
  });
});

describe('索引条目语义', () => {
  it('区分边界前与边界后的帖子，并标记当天是否有可见帖子', async () => {
    const start = dateStartSeconds('2026-01-02');
    const timeline = createTimeline({ count: 5000, start, spacing: 20 });
    const store = new SampleStore([
      { pid: 1, timestamp: start + 20 },
      { pid: 5000, timestamp: start + 5000 * 20 },
    ]);
    const date = '2026-01-02';
    const target = boundarySeconds(date);
    const result = await resolveBoundary({ store, probe: timeline.probe, target });
    const entry = buildEntry({ date, result, verifiedAt: new Date().toISOString() });

    expect(entry.status).toBe('exact');
    expect(entry.before!.timestamp).toBeLessThan(entry.boundary.timestamp);
    expect(entry.after!.timestamp).toBeGreaterThanOrEqual(entry.boundary.timestamp);
    expect(entry.before!.pid).toBeLessThan(entry.after!.pid);
    expect(entry.dayHasVisiblePosts).toBe(true);
    expect(validateEntry(entry)).toEqual([]);
  });

  it('当天没有可见帖子时明确标记', async () => {
    // 整天只对应少量洞号，才能把“当天无可见帖子”验证到精确。
    const start = dateStartSeconds('2026-01-01');
    const spacing = 3456;
    const timeline = createTimeline({
      count: 50,
      start,
      spacing,
      hidden: (pid) => pid <= 25,
    });
    const store = new SampleStore([
      { pid: 26, timestamp: start + 26 * spacing },
      { pid: 50, timestamp: start + 50 * spacing },
    ]);
    const date = '2026-01-01';
    const target = boundarySeconds(date);
    const result = await resolveBoundary({ store, probe: timeline.probe, target });
    const entry = buildEntry({ date, result, verifiedAt: new Date().toISOString() });

    expect(entry.status).toBe('exact');
    expect(entry.before).toBeNull();
    expect(entry.after!.pid).toBe(26);
    expect(entry.dayHasVisiblePosts).toBe(false);
  });

  it('未验证完的区间只作为近似锚点', async () => {
    const start = dateStartSeconds('2026-01-03');
    const timeline = createTimeline({
      count: 5000,
      start,
      spacing: 20,
      hidden: (pid) => pid >= 4315 && pid <= 4330,
    });
    // 两侧锚点已知，中间 16 个洞号在本批次内无法全部确认。
    const store = new SampleStore([
      { pid: 1, timestamp: start + 20 },
      { pid: 4314, timestamp: start + 4314 * 20 },
      { pid: 4331, timestamp: start + 4331 * 20 },
      { pid: 5000, timestamp: start + 5000 * 20 },
    ]);
    const date = '2026-01-03';
    const target = boundarySeconds(date);
    const result = await resolveBoundary({
      store,
      probe: timeline.probe,
      target,
      maxProbes: 5,
    });
    const entry = buildEntry({ date, result, verifiedAt: new Date().toISOString() });

    expect(entry.status).toBe('approximate');
    expect(entry.before?.pid).toBe(4314);
    expect(entry.after?.pid).toBe(4331);
    expect(entry.unresolved).toEqual({ fromPid: 4315, toPid: 4330 });
    expect(entry.dayHasVisiblePosts).toBeNull();
    expect(entry.note).toContain('近似锚点');
  });

  it('校验器能发现被篡改的条目', () => {
    const entry = {
      date: '2026-01-02',
      boundary: { timestamp: boundarySeconds('2026-01-02'), iso: 'x' },
      before: { pid: 100, timestamp: boundarySeconds('2026-01-02') + 10 },
      after: { pid: 50, timestamp: boundarySeconds('2026-01-02') },
      dayHasVisiblePosts: true,
      status: 'exact' as const,
      verifiedAt: new Date().toISOString(),
      probes: 3,
    };
    const problems = validateEntry(entry);
    expect(problems.length).toBeGreaterThan(0);
  });
});

describe('构建与续建', () => {
  it('中断后可以从检查点继续，且不重复请求已确认的洞号', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'date-index-'));
    const start = dateStartSeconds('2026-01-01');
    const timeline = createTimeline({
      count: 20000,
      start,
      spacing: 30,
      hidden: (pid) => pid % 11 === 0,
    });
    const calls: number[] = [];
    const probe = async (pids: number[]) => {
      calls.push(...pids);
      return timeline.probe(pids);
    };
    probe.latest = async () => [{ pid: 20000, timestamp: start + 20000 * 30 }];

    const from = '2026-01-01';
    const to = '2026-01-05';
    const first = loadRunState({ from, to, dir });
    const firstRun = await runBuild({
      probe,
      state: first,
      dir,
      from,
      to,
      maxDates: 2,
      persistEvery: 1,
    });
    expect(firstRun.resolved).toBe(2);
    expect(firstRun.coverage.exact).toBe(2);

    const second = loadRunState({ from, to, dir });
    expect(Object.keys(second.entries)).toHaveLength(2);
    const secondRun = await runBuild({
      probe,
      state: second,
      dir,
      from,
      to,
      persistEvery: 1,
    });
    expect(secondRun.coverage.exact).toBe(5);

    // 续建只为剩下的日期发起请求。
    const secondCalls = calls.length - firstRun.requests;
    expect(secondCalls).toBeGreaterThan(0);
    expect(secondCalls).toBeLessThan(calls.length);

    const coverage = summarizeCoverage(second, from, to);
    expect(coverage.pending).toBe(0);
    expect(coverage.exact).toBe(5);

    // 正式分片与检查点分开保存。
    const shard = JSON.parse(fs.readFileSync(path.join(dir, '2026.json'), 'utf8')) as {
      entries: Array<{ date: string }>;
    };
    expect(shard.entries).toHaveLength(5);
    expect(fs.existsSync(path.join(dir, 'checkpoints', 'build-state.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'samples.json'))).toBe(true);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('遇到限流时停止构建并保留已完成的部分', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'date-index-'));
    const start = dateStartSeconds('2026-01-01');
    const timeline = createTimeline({ count: 20000, start, spacing: 30 });
    let blocked = false;
    const probe = async (pids: number[]) => {
      if (blocked) {
        return pids.map((pid) => ({
          pid,
          ok: false,
          kind: 'rate-limit',
          message: '请求过于频繁',
          fatal: true,
        }));
      }
      const results = await timeline.probe(pids);
      blocked = true;
      return results;
    };
    probe.latest = async () => [{ pid: 5000, timestamp: start + 5000 * 30 }];

    const from = '2026-01-01';
    const to = '2026-01-04';
    const state = loadRunState({ from, to, dir });
    const result = await runBuild({ probe, state, dir, from, to, persistEvery: 1 });

    expect(result.stopped).not.toBeNull();
    expect(result.coverage.error).toBeGreaterThanOrEqual(1);
    // error 只留在检查点与错误日志，不进入正式分片。
    const shardFile = path.join(dir, '2026.json');
    if (fs.existsSync(shardFile)) {
      const shard = JSON.parse(fs.readFileSync(shardFile, 'utf8')) as {
        entries: Array<{ status: string }>;
      };
      expect(shard.entries.every((entry) => entry.status !== 'error')).toBe(true);
    }
    const checkpoint = JSON.parse(
      fs.readFileSync(path.join(dir, 'checkpoints', 'build-state.json'), 'utf8'),
    ) as { entries: Record<string, { status: string }> };
    expect(
      Object.values(checkpoint.entries).some((entry) => entry.status === 'error'),
    ).toBe(true);
    expect(fs.existsSync(path.join(dir, 'errors.jsonl'))).toBe(true);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('登录失效会停止构建，且不会写入边界', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'date-index-'));
    const probe = async (pids: number[]) =>
      pids.map((pid) => ({
        pid,
        ok: false,
        kind: 'auth',
        message: '登录状态失效',
        fatal: true,
      }));
    probe.latest = async () => [{ pid: 5000, timestamp: 5000 }];
    const from = '2026-01-01';
    const to = '2026-01-02';
    const state = loadRunState({ from, to, dir });
    const result = await runBuild({ probe, state, dir, from, to, persistEvery: 1 });

    expect(result.stopped?.kind).toBe('auth');
    const entry = state.entries[to]!;
    expect(entry.status).toBe('error');
    expect(entry.before).toBeNull();
    expect(entry.after).toBeNull();
    expect(entry.dayHasVisiblePosts).toBeNull();

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('超时不会被当成洞号不存在', async () => {
    const probe = async (pids: number[]) =>
      pids.map((pid) => ({
        pid,
        ok: false,
        kind: 'timeout',
        message: '请求超时',
      }));
    const store = new SampleStore([
      { pid: 1, timestamp: 1000 },
      { pid: 900, timestamp: 9000 },
    ]);
    const result = await resolveBoundary({ store, probe, target: 5000 });
    // 超时既不会伪造空结果，也不会把已有锚点升级成精确边界。
    expect(result.status).toBe('approximate');
    const entry = buildEntry({
      date: '2026-01-01',
      result,
      verifiedAt: new Date().toISOString(),
    });
    expect(entry.dayHasVisiblePosts).toBeNull();
    expect(entry.unresolved).not.toBeNull();
  });
});

describe('独立校验', () => {
  const makeEntry = (date: string) => {
    const boundary = boundarySeconds(date);
    return {
      date,
      boundary: { timestamp: boundary, iso: formatShanghaiDateTime(boundary) },
      before: { pid: 100, timestamp: boundary - 5 },
      after: { pid: 102, timestamp: boundary + 5 },
      dayHasVisiblePosts: true,
      status: 'exact' as const,
      verifiedAt: new Date().toISOString(),
      probes: 3,
    };
  };

  it('离线校验接受合法分片并发现边界被篡改的条目', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'date-index-verify-'));
    const good = makeEntry('2026-01-01');
    writeShards(dir, [good]);
    expect(verifyShards(dir).problems).toEqual([]);

    const bad = { ...makeEntry('2026-01-02'), boundary: { timestamp: 1, iso: 'x' } };
    writeShards(dir, [good, bad]);
    const result = verifyShards(dir);
    expect(result.checked).toBe(2);
    expect(result.problems.map((p) => p.date)).toContain('2026-01-02');

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('在线复核直接重查锚点洞号并比对时间戳', async () => {
    const entry = makeEntry('2026-01-01');
    const probe = async (pids: number[]) =>
      pids.map((pid) => ({
        pid,
        ok: true,
        post:
          pid === 100
            ? { pid, timestamp: entry.before.timestamp }
            : { pid, timestamp: entry.after.timestamp + 1 },
      }));
    const [result] = await recheckEntries([entry], probe);
    expect(result!.checks.find((c) => c.side === 'before')?.ok).toBe(true);
    expect(result!.checks.find((c) => c.side === 'after')?.ok).toBe(false);

    const missing = async (pids: number[]) =>
      pids.map((pid) => ({ pid, ok: true, post: null }));
    const [second] = await recheckEntries([entry], missing);
    expect(second!.checks.every((c) => !c.ok)).toBe(true);
  });
});
