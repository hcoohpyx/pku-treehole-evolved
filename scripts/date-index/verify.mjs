/**
 * 独立校验与 manifest 生成。
 *
 * 离线校验：重新读取分片文件，逐条检查边界时间、前后锚点、PID/时间顺序与状态一致性。
 * 在线复核（可选）：对指定日期直接重新查询 before/after 洞号，
 * 要求接口返回的时间戳与索引记录完全一致；不一致说明帖子已被删除/恢复或数据被篡改。
 *
 * 用法（Node REPL 或脚本内）：
 *   import { verifyShards, recheckEntries, writeManifest } from './verify.mjs';
 */

import fs from 'node:fs';
import { boundarySeconds, validateEntry } from './core.mjs';
import {
  measureFiles,
  readShards,
  resolveDataDir,
  writeJsonAtomic,
  manifestPath,
} from './store.mjs';

export const INDEX_SEMANTICS = {
  boundary: '每个日期 D 的边界是 D 次日北京时间 00:00（Asia/Shanghai）。',
  before: '边界前最后一个已验证可见帖子的洞号与时间戳，不是“当天最后一帖”。',
  after: '边界后第一个已验证可见帖子的洞号与时间戳。',
  exact: 'before/after 锚点及其间所有洞号均已成功探测，中间洞号均确认不可见。',
  approximate:
    '锚点真实，但锚点之间的洞号未全部验证，unresolved 记录未闭合区间，不能当作精确索引。',
  dayHasVisiblePosts:
    '仅 exact 条目给出当天是否有可见帖子；approximate 为 null（未知）。',
  volatility: '索引反映 verifiedAt 时的可见数据；帖子删除/恢复后需局部复核修复。',
  emptyProbe: '成功空响应只证明该洞号当时不可见，不携带时间戳，不能据此移动时间边界。',
  errors:
    '失败日期不进入正式分片，只记录于 checkpoints/build-state.json 与 errors.jsonl。',
};

/** 离线校验所有分片，返回 { checked, problems, byYear }。 */
export function verifyShards(dir, years) {
  const base = resolveDataDir(dir);
  const targetYears =
    years ??
    fs
      .readdirSync(base)
      .filter((name) => /^\d{4}\.json$/.test(name))
      .map((name) => Number(name.slice(0, 4)));
  const problems = [];
  let checked = 0;
  const byYear = [];
  const seen = new Map();

  for (const year of targetYears) {
    const shards = readShards(dir, [year]);
    if (!shards.size) continue;
    const sorted = [...shards.values()].sort((a, b) => a.date.localeCompare(b.date));
    for (const entry of sorted) {
      checked += 1;
      const errors = validateEntry(entry);
      if (errors.length) problems.push({ date: entry.date, errors });
      if (seen.has(entry.date))
        problems.push({ date: entry.date, errors: ['日期在多个分片重复出现'] });
      seen.set(entry.date, year);

      if (entry.boundary?.timestamp !== boundarySeconds(entry.date)) {
        problems.push({
          date: entry.date,
          errors: ['边界时间戳与次日北京时间零点不一致'],
        });
      }
      if (entry.before && entry.after && entry.before.pid >= entry.after.pid) {
        problems.push({ date: entry.date, errors: ['before.pid 必须小于 after.pid'] });
      }
      if (entry.before && entry.before.timestamp >= entry.boundary.timestamp) {
        problems.push({ date: entry.date, errors: ['before 时间戳必须早于边界'] });
      }
      if (entry.after && entry.after.timestamp < entry.boundary.timestamp) {
        problems.push({ date: entry.date, errors: ['after 时间戳必须不早于边界'] });
      }
    }
    byYear.push({ year, count: sorted.length, file: `${year}.json` });
  }

  return { checked, problems, byYear };
}

/**
 * 在线独立复核：直接重新查询条目引用的洞号，比对时间戳。
 * 只读、串行；不重建边界，不修改索引。
 * 所有锚点在一次批量调用中串行重查，避免逐锚点往返的信道延迟。
 */
export async function recheckEntries(entries, probe) {
  const pids = [];
  for (const entry of entries) {
    for (const side of ['before', 'after']) {
      const anchor = entry[side];
      if (anchor && !pids.includes(anchor.pid)) pids.push(anchor.pid);
    }
  }
  const fetched = pids.length ? await probe(pids) : [];
  const byPid = new Map();
  if (Array.isArray(fetched)) {
    for (const item of fetched) {
      if (item && Number.isSafeInteger(item.pid)) byPid.set(item.pid, item);
    }
  } else if (fetched instanceof Map) {
    for (const [pid, item] of fetched) byPid.set(pid, item);
  }

  const results = [];
  for (const entry of entries) {
    const record = { date: entry.date, status: entry.status, checks: [] };
    for (const side of ['before', 'after']) {
      const anchor = entry[side];
      if (!anchor) continue;
      const item = byPid.get(anchor.pid);
      if (!item?.ok) {
        record.checks.push({
          side,
          pid: anchor.pid,
          ok: false,
          reason: item?.kind ?? 'no-result',
        });
        continue;
      }
      if (!item.post) {
        record.checks.push({
          side,
          pid: anchor.pid,
          ok: false,
          reason: '锚点帖子当前不可见（可能已删除）',
        });
        continue;
      }
      record.checks.push({
        side,
        pid: anchor.pid,
        ok: item.post.timestamp === anchor.timestamp,
        reason: item.post.timestamp === anchor.timestamp ? null : '时间戳与索引不一致',
      });
    }
    results.push(record);
  }
  return results;
}

/** 生成 manifest.json，记录覆盖范围、语义与文件清单。 */
export function writeManifest(
  dir,
  { from, to, coverage, counters = {}, extra = {} } = {},
) {
  const files = measureFiles(dir).filter((f) => f.file !== 'manifest.json');
  const manifest = {
    version: 1,
    generatedAt: new Date().toISOString(),
    timezone: 'Asia/Shanghai',
    requestedRange: { from, to },
    coverage,
    counters: {
      requests: counters.requests ?? 0,
      datesResolved: counters.datesResolved ?? 0,
      elapsedMs: counters.elapsedMs ?? 0,
      startedAt: counters.startedAt ?? null,
    },
    semantics: INDEX_SEMANTICS,
    files,
    ...extra,
  };
  writeJsonAtomic(manifestPath(dir), manifest);
  return manifest;
}
