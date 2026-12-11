/**
 * 索引数据的文件读写。
 *
 * 目录结构：
 *   data/date-index/manifest.json          版本、时区、范围、覆盖情况与语义说明
 *   data/date-index/YYYY.json              按年份分片的正式索引
 *   data/date-index/samples.json           跨次运行复用的洞号样本缓存
 *   data/date-index/errors.jsonl            错误记录（追加写）
 *   data/date-index/checkpoints/build-state.json  构建检查点（中断后可续建）
 *
 * 所有写入都先写临时文件再重命名，避免中断时留下半截文件。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 默认数据目录；测试环境里 import.meta.url 不是 file 协议，退回工作目录。 */
export function defaultDataDir() {
  try {
    return fileURLToPath(new URL('../../data/date-index/', import.meta.url));
  } catch {
    return path.resolve(process.cwd(), 'data/date-index');
  }
}

export function resolveDataDir(dir) {
  return dir ? path.resolve(dir) : defaultDataDir();
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/** 原子写入：先写临时文件，再重命名覆盖。 */
export function writeJsonAtomic(file, value) {
  const dir = path.dirname(file);
  ensureDir(dir);
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  try {
    fs.renameSync(temp, file);
  } catch {
    fs.rmSync(file, { force: true });
    fs.renameSync(temp, file);
  }
}

export function appendJsonl(file, value) {
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, `${JSON.stringify(value)}\n`, 'utf8');
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function samplesPath(dir) {
  return path.join(resolveDataDir(dir), 'samples.json');
}

export function checkpointPath(dir) {
  return path.join(resolveDataDir(dir), 'checkpoints', 'build-state.json');
}

export function manifestPath(dir) {
  return path.join(resolveDataDir(dir), 'manifest.json');
}

export function errorsPath(dir) {
  return path.join(resolveDataDir(dir), 'errors.jsonl');
}

export function shardPath(dir, year) {
  return path.join(resolveDataDir(dir), `${year}.json`);
}

export function loadSamples(dir) {
  const raw = readJson(samplesPath(dir), null);
  if (!raw) return { samples: [], empties: [] };
  return { samples: raw.samples ?? [], empties: raw.empties ?? [] };
}

export function saveSamples(dir, store) {
  writeJsonAtomic(samplesPath(dir), {
    updatedAt: new Date().toISOString(),
    ...store.toJSON(),
  });
}

export function loadCheckpoint(dir) {
  return readJson(checkpointPath(dir), null);
}

export function saveCheckpoint(dir, state) {
  writeJsonAtomic(checkpointPath(dir), state);
}

export function appendError(dir, record) {
  appendJsonl(errorsPath(dir), { at: new Date().toISOString(), ...record });
}

/**
 * 写出正式索引分片。
 * 正式索引只收录 exact / approximate（真实锚点）；error 与未解析日期
 * 只留在检查点和 errors.jsonl 中，避免把失败记录当成正式边界数据。
 */
export function writeShards(dir, entries, { timezone = 'Asia/Shanghai' } = {}) {
  const byYear = new Map();
  for (const entry of entries) {
    if (entry.status !== 'exact' && entry.status !== 'approximate') continue;
    const year = Number(entry.date.slice(0, 4));
    if (!byYear.has(year)) byYear.set(year, []);
    byYear.get(year).push(entry);
  }
  const written = [];
  for (const [year, list] of [...byYear.entries()].sort((a, b) => a[0] - b[0])) {
    const sorted = [...list].sort((a, b) => a.date.localeCompare(b.date));
    writeJsonAtomic(shardPath(dir, year), {
      version: 1,
      timezone,
      year,
      updatedAt: new Date().toISOString(),
      entries: sorted,
    });
    written.push({ year, count: sorted.length, file: shardPath(dir, year) });
  }
  return written;
}

export function readShards(dir, years) {
  const result = new Map();
  for (const year of years) {
    const raw = readJson(shardPath(dir, year), null);
    if (!raw) continue;
    for (const entry of raw.entries ?? []) result.set(entry.date, entry);
  }
  return result;
}

/** 统计文件大小（字节）。 */
export function measureFiles(dir) {
  const base = resolveDataDir(dir);
  const files = [];
  const walk = (current) => {
    for (const item of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, item.name);
      if (item.isDirectory()) walk(full);
      else
        files.push({
          file: path.relative(base, full).split(path.sep).join('/'),
          bytes: fs.statSync(full).size,
        });
    }
  };
  if (fs.existsSync(base)) walk(base);
  return files.sort((a, b) => a.file.localeCompare(b.file));
}
