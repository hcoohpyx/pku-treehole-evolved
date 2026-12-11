/**
 * 日期 → 洞号边界索引的核心算法。
 *
 * 纯逻辑模块：不联网、不读写文件，便于离线测试与在浏览器驱动中复用。
 *
 * 语义约定：
 * - 所有日期按 Asia/Shanghai 解释（该时区自 1991 年起固定为 UTC+08:00）。
 * - 日期 D 的边界是 D 次日 00:00（Asia/Shanghai）的 Unix 秒时间戳。
 * - before = 边界之前最后一个“已验证可见”的帖子；
 * - after  = 边界之后第一个“已验证可见”的帖子。
 * - 空结果（接口成功但没有该洞号）只代表“该洞号当前不可见”，
 *   不携带时间戳，因此绝不能用来移动时间边界。
 * - 探测失败（限流、登录失效、网络错误、结构变化）一律视为“未知”，
 *   绝不能当作“该洞号不存在”。
 */

export const SHANGHAI_OFFSET_MINUTES = 480;
export const MS_PER_DAY = 86_400_000;
export const SECONDS_PER_DAY = 86_400;

/** 解析 YYYY-MM-DD，并校验是否为真实存在的日历日。 */
export function parseDateString(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? '').trim());
  if (!match) throw new RangeError(`无效日期：${value}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new RangeError(`无效日期：${value}`);
  }
  return { year, month, day };
}

/** 某个上海时区日历日的 00:00 对应的 UTC 毫秒。 */
export function shanghaiMidnightUtcMs(year, month, day) {
  return Date.UTC(year, month - 1, day) - SHANGHAI_OFFSET_MINUTES * 60_000;
}

/** 日期当天的 00:00（Asia/Shanghai），单位为 Unix 秒。 */
export function dateStartSeconds(dateStr) {
  const { year, month, day } = parseDateString(dateStr);
  return Math.floor(shanghaiMidnightUtcMs(year, month, day) / 1000);
}

/**
 * 日期 D 的边界：D 次日 00:00（Asia/Shanghai），单位为 Unix 秒。
 * 这是索引里每个日期真正记录的那条时间线切分点。
 */
export function boundarySeconds(dateStr) {
  const { year, month, day } = parseDateString(dateStr);
  return Math.floor(shanghaiMidnightUtcMs(year, month, day + 1) / 1000);
}

/** 日期加减天数，返回 YYYY-MM-DD。 */
export function addDays(dateStr, days) {
  const { year, month, day } = parseDateString(dateStr);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return shifted.toISOString().slice(0, 10);
}

/** 闭区间的日期序列（升序）。 */
export function enumerateDates(fromDate, toDate) {
  const from = parseDateString(fromDate);
  const to = parseDateString(toDate);
  if (from.year > to.year || (from.year === to.year && from.month > to.month)) {
    throw new RangeError('开始日期不能晚于结束日期');
  }
  const dates = [];
  let cursor = fromDate;
  for (;;) {
    dates.push(cursor);
    if (cursor === toDate) break;
    cursor = addDays(cursor, 1);
    if (dates.length > 100_000) throw new RangeError('日期区间过大');
  }
  return dates;
}

const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const dateTimeFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** 把 Unix 秒格式化成上海时区的日期。 */
export function formatShanghaiDate(seconds) {
  return dateFormatter.format(new Date(seconds * 1000));
}

/** 把 Unix 秒格式化成上海时区的日期时间。 */
export function formatShanghaiDateTime(seconds) {
  return dateTimeFormatter.format(new Date(seconds * 1000));
}

function isValidSample(sample) {
  return (
    !!sample &&
    Number.isSafeInteger(sample.pid) &&
    sample.pid > 0 &&
    Number.isFinite(sample.timestamp) &&
    sample.timestamp > 0
  );
}

/**
 * 已验证的洞号样本缓存。
 *
 * samples：可见帖子，pid → timestamp，可用于插值与边界判定。
 * empties：接口成功但该洞号不可见的结果，只带观察时间；
 *          没有时间戳，因此不能移动边界，且可能随时间失效（帖子被恢复）。
 */
export class SampleStore {
  constructor(samples = [], empties = []) {
    this.samples = new Map();
    this.empties = new Map();
    for (const sample of samples) {
      if (isValidSample(sample)) this.samples.set(sample.pid, sample);
    }
    for (const entry of empties) {
      if (entry && Number.isSafeInteger(entry.pid) && entry.pid > 0) {
        this.empties.set(entry.pid, entry);
      }
    }
    this.sorted = [...this.samples.values()].sort(
      (left, right) => left.pid - right.pid,
    );
  }

  get size() {
    return this.samples.size;
  }

  addSample(pid, timestamp, observedAt) {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new RangeError('无效洞号');
    if (!Number.isFinite(timestamp) || timestamp <= 0) {
      throw new RangeError('无效时间戳，空结果不能进入样本集');
    }
    const sample = { pid, timestamp, observedAt };
    this.samples.set(pid, sample);
    this.empties.delete(pid);
    this.sorted = [...this.samples.values()].sort(
      (left, right) => left.pid - right.pid,
    );
    return sample;
  }

  addEmpty(pid, observedAt) {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new RangeError('无效洞号');
    this.empties.set(pid, { pid, observedAt });
  }

  hasVisible(pid) {
    return this.samples.has(pid);
  }

  isKnownEmpty(pid) {
    return this.empties.has(pid);
  }

  /** 丢弃可能失效的空结果（帖子可能被恢复），保留其观察时间用于判断。 */
  pruneEmpties(maxAgeDays = 7, now = Date.now()) {
    const limit = maxAgeDays * MS_PER_DAY;
    let removed = 0;
    for (const [pid, entry] of [...this.empties]) {
      const observed = Date.parse(entry.observedAt ?? '');
      if (!Number.isFinite(observed) || now - observed > limit) {
        this.empties.delete(pid);
        removed += 1;
      }
    }
    return removed;
  }

  /**
   * 找到时间戳目标两侧最近的可见样本。
   * lo：时间戳小于 target 的最大洞号样本；hi：时间戳不小于 target 的最小洞号样本。
   */
  bracketFor(target) {
    const samples = this.sorted;
    if (!samples.length) return { lo: null, hi: null };
    let low = 0;
    let high = samples.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (samples[mid].timestamp < target) low = mid + 1;
      else high = mid - 1;
    }
    const hi = low < samples.length ? samples[low] : null;
    const lo = high >= 0 ? samples[high] : null;
    if (lo && hi && lo.pid > hi.pid) return { lo: null, hi: null };
    return { lo, hi };
  }

  /** 洞号空间内的平均发帖速率（每秒多少个洞号），用于外推探测位置。 */
  localRate(pidHint) {
    const samples = this.sorted;
    if (samples.length < 2) return null;
    let index = samples.findIndex((sample) => sample.pid >= pidHint);
    if (index < 0) index = samples.length - 1;
    const right = samples[index];
    const left = samples[Math.max(0, index - 1)];
    if (!left || !right || left === right) return null;
    const span = right.timestamp - left.timestamp;
    if (span <= 0) return null;
    return (right.pid - left.pid) / span;
  }

  toJSON() {
    return {
      samples: [...this.samples.values()].sort((left, right) => left.pid - right.pid),
      empties: [...this.empties.values()].sort((left, right) => left.pid - right.pid),
    };
  }
}

/**
 * 估计目标时间戳对应的洞号位置。
 * 只用于挑选探测位置，结果必须由真实响应校验。
 */
export function estimatePid(target, { lo, hi, store }) {
  if (lo && hi) {
    const span = hi.timestamp - lo.timestamp;
    if (span > 0) {
      return lo.pid + ((target - lo.timestamp) * (hi.pid - lo.pid)) / span;
    }
    return (lo.pid + hi.pid) / 2;
  }
  const anchor = hi ?? lo;
  if (!anchor) return null;
  const rate = store.localRate(anchor.pid);
  if (!rate || !Number.isFinite(rate) || rate <= 0) return null;
  const delta = target - anchor.timestamp;
  return anchor.pid + delta * rate;
}

/** 找到离 estimate 最近的、尚未探测过的洞号。 */
export function nearestUnprobed(estimate, min, max, isProbed) {
  const center = Math.max(min, Math.min(max, Math.round(estimate)));
  for (let distance = 0; distance <= max - min; distance += 1) {
    const down = center - distance;
    const up = center + distance;
    if (down >= min && !isProbed(down)) return down;
    if (up <= max && !isProbed(up)) return up;
  }
  return null;
}

/**
 * 解析单个日期的边界。
 *
 * probe(pids) 必须返回与入参一一对应的结果数组：
 *   { pid, ok: true, post: { pid, timestamp } | null }  —— 成功，post 为 null 表示该洞号当前不可见
 *   { pid, ok: false, kind, message, fatal }             —— 失败（限流/登录失效/网络/结构变化）
 *
 * 传入的洞号按数组顺序串行探测，调用方负责保证请求间隔。
 *
 * 返回值：
 *   before / after：边界前最后一个、边界后第一个已验证可见帖子
 *   status：exact（全区间已验证）/ approximate（区间未完全验证）/ error（探测失败）
 */
export async function resolveBoundary({
  store,
  probe,
  target,
  maxProbes = 40,
  maxGapProbes = 64,
  probeWindow = 3,
  onProbe,
}) {
  const probed = new Map();
  const errors = [];
  let requestCount = 0;
  let lo = null;
  let hi = null;

  const bracket = store.bracketFor(target);
  lo = bracket.lo;
  hi = bracket.hi;

  const visibleSamples = new Map();
  const knownEmpty = new Set();

  const remember = (pid, post) => {
    if (post) {
      visibleSamples.set(pid, post);
      if (post.timestamp < target) {
        if (!lo || pid > lo.pid) lo = post;
      } else if (!hi || pid < hi.pid) hi = post;
    } else {
      knownEmpty.add(pid);
    }
  };

  const isProbed = (pid) => probed.has(pid);

  /** 一次批量探测；驱动层负责串行与请求间隔。 */
  const runProbes = async (pids) => {
    const fresh = pids.filter((pid) => !probed.has(pid));
    if (!fresh.length) return [];
    const results = await probe(fresh);
    const list = Array.isArray(results) ? results : [];
    const byPid = new Map();
    for (const result of list) {
      if (!result || !Number.isSafeInteger(result.pid)) continue;
      byPid.set(result.pid, result);
    }
    const output = [];
    for (const pid of fresh) {
      const result = byPid.get(pid) ?? {
        pid,
        ok: false,
        kind: 'missing',
        message: '探测未返回该洞号的结果',
      };
      probed.set(pid, result);
      requestCount += 1;
      onProbe?.({ pid, result, requestCount });
      if (!result.ok) {
        errors.push({
          pid,
          kind: result.kind ?? 'unknown',
          message: result.message ?? '',
        });
      } else {
        remember(pid, result.post);
      }
      output.push(result);
    }
    return output;
  };

  const unresolvedRange = () => {
    if (!lo || !hi) return null;
    return { fromPid: lo.pid + 1, toPid: hi.pid - 1 };
  };

  const gapFullyProbed = () => {
    if (!lo || !hi) return false;
    for (let pid = lo.pid + 1; pid < hi.pid; pid += 1) {
      // 失败的探测不算“已确认不可见”，否则会把错误当成空结果。
      const result = probed.get(pid);
      if (!result || !result.ok) return false;
    }
    return true;
  };

  /**
   * 边界之前是否真的没有任何可见帖子。
   * 只有当 1 到 hi.pid-1 的每个洞号都被成功探测并确认为不可见时才成立，
   * 否则“边界前没有帖子”只是未知，不能写成事实。
   */
  const noVisibleBefore = () => {
    if (!hi) return false;
    for (let pid = 1; pid < hi.pid; pid += 1) {
      if (knownEmpty.has(pid)) continue;
      if (store.isKnownEmpty(pid)) continue;
      return false;
    }
    return true;
  };

  // 1) 收敛到边界两侧都存在可见帖子。
  // 割线估算在单侧逼近时会退化成缓慢的几何收敛（真实数据实测 60 次仍不闭合），
  // 因此连续两轮缺口缩减不足一半就回退到二分中点，保证缺口按对数收敛。
  let guard = 0;
  let previousGap = null;
  let stalledRounds = 0;
  while (requestCount < maxProbes && guard < 200) {
    guard += 1;
    if (lo && hi && gapFullyProbed()) break;
    const min = lo ? lo.pid + 1 : 1;
    const max = hi ? hi.pid - 1 : Number.MAX_SAFE_INTEGER;
    if (min > max) break;
    const estimate = stalledRounds >= 2 ? null : estimatePid(target, { lo, hi, store });
    const center =
      estimate === null || !Number.isFinite(estimate)
        ? Math.floor((min + max) / 2)
        : Math.round(estimate);
    const wanted = [];
    const seen = new Set();
    for (let offset = 0; offset < probeWindow; offset += 1) {
      for (const candidate of [center - offset, center + offset]) {
        if (candidate < min || candidate > max) continue;
        if (isProbed(candidate) || seen.has(candidate)) continue;
        seen.add(candidate);
        wanted.push(candidate);
        if (wanted.length >= probeWindow) break;
      }
      if (wanted.length >= probeWindow) break;
    }
    if (!wanted.length) {
      const fallback = nearestUnprobed(center, min, max, isProbed);
      if (fallback === null) break;
      wanted.push(fallback);
    }
    let fatal = null;
    const results = await runProbes(wanted);
    for (const result of results) {
      if (!result.ok && result.fatal) {
        fatal = result;
        break;
      }
    }
    if (fatal) {
      return {
        status: 'error',
        before: lo,
        after: hi,
        requestCount,
        errors,
        fatal,
        unresolved: unresolvedRange(),
        probed: [...probed.entries()],
      };
    }

    const gap = lo && hi ? hi.pid - lo.pid : null;
    if (gap !== null && previousGap !== null) {
      stalledRounds = gap * 2 >= previousGap ? stalledRounds + 1 : 0;
    }
    previousGap = gap;
  }

  // 2) 确认边界两侧之间的洞号全部不可见，边界才算精确。
  if (lo && hi) {
    let rounds = 0;
    while (lo && hi && requestCount < maxProbes && rounds < 20) {
      rounds += 1;
      const pending = [];
      for (let pid = lo.pid + 1; pid < hi.pid; pid += 1) {
        if (isProbed(pid)) continue;
        if (
          pending.length >= maxGapProbes ||
          requestCount + pending.length >= maxProbes
        )
          break;
        pending.push(pid);
      }
      if (!pending.length) break;
      const results = await runProbes(pending);
      const fatal = results.find((result) => !result.ok && result.fatal);
      if (fatal) {
        return {
          status: 'error',
          before: lo,
          after: hi,
          requestCount,
          errors,
          fatal,
          unresolved: unresolvedRange(),
          probed: [...probed.entries()],
        };
      }
      // 区间里如果出现可见帖子，lo/hi 会被更新，需要继续确认更小的区间。
      if (results.some((result) => !result.ok)) break;
    }
  }

  const exact = !!(lo && hi && gapFullyProbed()) || !!(hi && noVisibleBefore());
  return {
    status: exact ? 'exact' : 'approximate',
    before: lo,
    after: hi,
    requestCount,
    errors,
    unresolved: exact ? null : unresolvedRange(),
    probed: [...probed.entries()],
  };
}

/**
 * 由解析结果生成索引条目。
 *
 * - status 为 exact 时，before/after 就是边界两侧最近的可见帖子，
 *   dayHasVisiblePosts 可以确定。
 * - status 为 approximate 时，before/after 只是已验证的锚点，
 *   区间可能还夹着未验证的洞号，因此 dayHasVisiblePosts 记为未知。
 * - status 为 error 时不写入任何边界，避免把失败当成“当天没有帖子”。
 */
export function buildEntry({ date, result, verifiedAt }) {
  const boundary = boundarySeconds(date);
  const start = dateStartSeconds(date);
  const status = result.status;
  const usable = status !== 'error';
  const before =
    usable && result.before
      ? { pid: result.before.pid, timestamp: result.before.timestamp }
      : null;
  const after =
    usable && result.after
      ? { pid: result.after.pid, timestamp: result.after.timestamp }
      : null;
  let dayHasVisiblePosts = null;
  if (status === 'exact') {
    dayHasVisiblePosts = before ? before.timestamp >= start : false;
  }
  const entry = {
    date,
    boundary: { timestamp: boundary, iso: `${formatShanghaiDateTime(boundary)}+08:00` },
    before,
    after,
    dayHasVisiblePosts,
    status,
    verifiedAt,
    probes: result.requestCount ?? null,
  };
  if (status === 'approximate') {
    entry.unresolved = result.unresolved ?? null;
    entry.note = '边界区间尚未全部验证，仅作为近似锚点使用';
  }
  if (status === 'error') {
    entry.note = result.fatal?.message ?? '探测失败，未取得可验证的边界';
  }
  return entry;
}

/** 校验索引条目自身是否自洽（时间顺序、状态语义）。 */
export function validateEntry(entry) {
  const problems = [];
  if (!entry || typeof entry !== 'object') return ['条目缺失'];
  const boundary = boundarySeconds(entry.date);
  if (entry.boundary?.timestamp !== boundary) problems.push('边界时间与日期不一致');
  const before = entry.before ?? null;
  const after = entry.after ?? null;
  if (before && before.timestamp >= boundary)
    problems.push('边界前帖子的时间不早于边界');
  if (after && after.timestamp < boundary) problems.push('边界后帖子的时间早于边界');
  if (before && after && before.pid >= after.pid)
    problems.push('边界前洞号不小于边界后洞号');
  if (before && after && before.timestamp > after.timestamp) {
    problems.push('边界前帖子的时间晚于边界后帖子');
  }
  if (entry.status === 'exact') {
    if (!before || !after) problems.push('精确索引缺少边界锚点');
    if (entry.unresolved) problems.push('精确索引不应带有未验证区间');
  }
  return problems;
}
