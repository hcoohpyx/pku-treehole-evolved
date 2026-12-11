import type { IndexEntry, ProbeSample } from './core.mjs';

export declare function defaultDataDir(): string;
export declare function resolveDataDir(dir?: string): string;
export declare function writeJsonAtomic(file: string, value: unknown): void;
export declare function appendJsonl(file: string, value: unknown): void;
export declare function readJson<T = unknown>(
  file: string,
  fallback?: T | null,
): T | null;
export declare function samplesPath(dir?: string): string;
export declare function checkpointPath(dir?: string): string;
export declare function manifestPath(dir?: string): string;
export declare function errorsPath(dir?: string): string;
export declare function shardPath(dir: string | undefined, year: number): string;
export declare function loadSamples(dir?: string): {
  samples: ProbeSample[];
  empties: Array<{ pid: number; observedAt?: string }>;
};
export declare function saveSamples(
  dir: string | undefined,
  store: { toJSON(): unknown },
): void;
export declare function loadCheckpoint(dir?: string): Record<string, unknown> | null;
export declare function saveCheckpoint(dir: string | undefined, state: unknown): void;
export declare function appendError(dir: string | undefined, record: unknown): void;
export declare function writeShards(
  dir: string | undefined,
  entries: IndexEntry[],
  options?: { timezone?: string },
): Array<{ year: number; count: number; file: string }>;
export declare function readShards(
  dir: string | undefined,
  years: number[],
): Map<string, IndexEntry>;
export declare function measureFiles(
  dir?: string,
): Array<{ file: string; bytes: number }>;
