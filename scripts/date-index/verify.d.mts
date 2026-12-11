import type { IndexEntry, ProbeFunction } from './core.mjs';

export declare const INDEX_SEMANTICS: Record<string, string>;

export declare function verifyShards(
  dir?: string,
  years?: number[],
): {
  checked: number;
  problems: Array<{ date: string; errors: string[] }>;
  byYear: Array<{ year: number; count: number; file: string }>;
};

export interface RecheckResult {
  date: string;
  status: string;
  checks: Array<{
    side: string;
    pid: number;
    ok: boolean;
    reason: string | null;
  }>;
}

export declare function recheckEntries(
  entries: IndexEntry[],
  probe: ProbeFunction,
): Promise<RecheckResult[]>;

export declare function writeManifest(
  dir: string | undefined,
  options: {
    from: string;
    to: string;
    coverage: unknown;
    counters?: {
      requests?: number;
      datesResolved?: number;
      elapsedMs?: number;
      startedAt?: string;
    };
    extra?: Record<string, unknown>;
  },
): Record<string, unknown>;
