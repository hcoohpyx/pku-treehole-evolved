/**
 * 索引构建主循环：按日期倒序解析边界，支持中断续建与增量补齐。
 *
 * 请求全部串行发出，由调用方（浏览器驱动）负责节流与重试上限。
 */

import {
  SampleStore,
  boundarySeconds,
  buildEntry,
  enumerateDates,
  resolveBoundary,
} from './core.mjs';
import {
  appendError,
  loadCheckpoint,
  loadSamples,
  saveCheckpoint,
  saveSamples,
  writeShards,
} from './store.mjs';

export const CHECKPOINT_VERSION = 1;

export function createRunState({ from, to, entries = {}, counters = {}, dir } = {}) {
  const { samples, empties } = loadSamples(dir);
  return {
    version: CHECKPOINT_VERSION,
    timezone: 'Asia/Shanghai',
    range: { from, to },
    updatedAt: null,
    entries: { ...entries },
    counters: {
      requests: 0,
      datesResolved: 0,
      startedAt: new Date().toISOString(),
      elapsedMs: 0,
      ...counters,
    },
    store: new SampleStore(samples, empties),
  };
}

export function loadRunState({ from, to, dir } = {}) {
  const checkpoint = loadCheckpoint(dir);
  if (!checkpoint || checkpoint.version !== CHECKPOINT_VERSION) {
    return createRunState({ from, to, dir });
  }
  const state = createRunState({
    from: from ?? checkpoint.range?.from,
    to: to ?? checkpoint.range?.to,
    entries: checkpoint.entries ?? {},
    counters: checkpoint.counters ?? {},
    dir,
  });
  state.counters.startedAt = checkpoint.counters?.startedAt ?? state.counters.startedAt;
  state.counters.elapsedMs = checkpoint.counters?.elapsedMs ?? 0;
  return state;
}

export function persistState(
  state,
  { dir, writeShards: shouldWriteShards = true } = {},
) {
  const entries = Object.values(state.entries).sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  state.updatedAt = new Date().toISOString();
  saveCheckpoint(dir, {
    version: CHECKPOINT_VERSION,
    timezone: state.timezone,
    range: state.range,
    updatedAt: state.updatedAt,
    entries: state.entries,
    counters: state.counters,
  });
  saveSamples(dir, state.store);
  if (shouldWriteShards) {
    writeShards(dir, entries, { timezone: state.timezone });
  }
  return entries.length;
}

/** 统计覆盖情况：exact / approximate / error / 缺失。 */
export function summarizeCoverage(state, from, to) {
  const dates = enumerateDates(from, to);
  const summary = {
    totalDates: dates.length,
    exact: 0,
    approximate: 0,
    error: 0,
    pending: 0,
    emptyDays: 0,
    unknownDays: 0,
    range: { from, to },
  };
  for (const date of dates) {
    const entry = state.entries[date];
    if (!entry) {
      summary.pending += 1;
      continue;
    }
    if (entry.status === 'exact') summary.exact += 1;
    else if (entry.status === 'approximate') summary.approximate += 1;
    else summary.error += 1;
    if (entry.dayHasVisiblePosts === false) summary.emptyDays += 1;
    if (entry.dayHasVisiblePosts === null) summary.unknownDays += 1;
  }
  return summary;
}

/**
 * 运行一次构建。
 *
 * probe(pid)  -> { ok: true, post: { pid, timestamp } | null } | { ok: false, kind, message, fatal }
 * probe.latest() -> [{ pid, timestamp }]，用于取最新可见帖子作为初始锚点。
 */
export async function runBuild({
  probe,
  state,
  dir,
  from,
  to,
  maxDates = Number.POSITIVE_INFINITY,
  maxProbesPerDate = 40,
  probeWindow = 1,
  persistEvery = 5,
  emptyTtlDays = 7,
  onProgress,
  onDateResolved,
}) {
  const startedAt = Date.now();
  const baseElapsedMs = state.counters.elapsedMs ?? 0;
  const dates = enumerateDates(from, to).reverse();
  state.range = { from, to };
  state.store.pruneEmpties(emptyTtlDays);

  if (!state.store.size && typeof probe.latest === 'function') {
    const latest = await probe.latest();
    const observedAt = new Date().toISOString();
    for (const post of latest ?? []) {
      if (post && Number.isSafeInteger(post.pid) && Number.isFinite(post.timestamp)) {
        state.store.addSample(post.pid, post.timestamp, observedAt);
      }
    }
  }

  let resolved = 0;
  let stopped = null;

  for (const date of dates) {
    if (state.entries[date]) continue;
    if (resolved >= maxDates) break;

    const target = boundarySeconds(date);
    // 浏览器驱动支持页面内整日解析时优先使用，避免逐轮 evaluate 的信道延迟。
    // 只传目标时间附近的样本：随着缓存增长到数万个，全量序列化会拖慢页面注入。
    // 裁剪只会让搜索回退到更保守的估算，不会改变边界的判定语义。
    let pageContext = null;
    if (typeof probe.resolveDate === 'function') {
      const { samples, empties } = state.store.toJSON();
      const byTime = [...samples].sort((a, b) => a.timestamp - b.timestamp);
      const firstAfter = byTime.findIndex((sample) => sample.timestamp >= target);
      const pivot = firstAfter < 0 ? byTime.length : firstAfter;
      const nearby = byTime.slice(Math.max(0, pivot - 40), pivot + 40);
      const minPid = nearby.length ? Math.min(...nearby.map((s) => s.pid)) : 0;
      const maxPid = nearby.length ? Math.max(...nearby.map((s) => s.pid)) : 0;
      pageContext = {
        samples: nearby,
        empties: empties.filter((empty) => empty.pid >= minPid && empty.pid <= maxPid),
      };
    }
    const result =
      typeof probe.resolveDate === 'function'
        ? await probe.resolveDate({
            ...pageContext,
            target,
            maxProbes: maxProbesPerDate,
            probeWindow,
          })
        : await resolveBoundary({
            store: state.store,
            probe,
            target,
            maxProbes: maxProbesPerDate,
          });

    // 把本次探测到的样本写回缓存，跨日期与跨次运行复用。
    const observedAt = new Date().toISOString();
    for (const [pid, probeResult] of result.probed ?? []) {
      if (!probeResult.ok) continue;
      if (probeResult.post)
        state.store.addSample(
          probeResult.post.pid,
          probeResult.post.timestamp,
          observedAt,
        );
      else state.store.addEmpty(pid, observedAt);
    }

    state.counters.requests += result.requestCount;
    state.counters.datesResolved += 1;
    const entry = buildEntry({ date, result, verifiedAt: observedAt });
    state.entries[date] = entry;
    resolved += 1;

    for (const error of result.errors ?? []) {
      appendError(dir, { date, ...error });
    }

    onDateResolved?.(entry, result);

    if (result.status === 'error' && result.fatal) {
      stopped = {
        date,
        reason: result.fatal.message ?? 'fatal',
        kind: result.fatal.kind,
      };
      break;
    }

    if (resolved % persistEvery === 0) {
      state.counters.elapsedMs = baseElapsedMs + (Date.now() - startedAt);
      persistState(state, { dir });
      onProgress?.({
        resolved,
        date,
        requests: state.counters.requests,
        elapsedMs: state.counters.elapsedMs,
        coverage: summarizeCoverage(state, from, to),
      });
    }
  }

  state.counters.elapsedMs = baseElapsedMs + (Date.now() - startedAt);
  persistState(state, { dir });
  const coverage = summarizeCoverage(state, from, to);
  onProgress?.({
    resolved,
    requests: state.counters.requests,
    elapsedMs: state.counters.elapsedMs,
    coverage,
    stopped,
  });
  return { coverage, stopped, resolved, requests: state.counters.requests };
}
