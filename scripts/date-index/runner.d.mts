import type {
  BoundaryResult,
  IndexEntry,
  ProbeFunction,
  ProbeSample,
  SampleStore,
} from './core.mjs';

export interface RunCounters {
  requests: number;
  datesResolved: number;
  startedAt: string;
  elapsedMs: number;
}

export interface RunState {
  version: number;
  timezone: string;
  range: { from?: string; to?: string };
  updatedAt: string | null;
  entries: Record<string, IndexEntry>;
  counters: RunCounters;
  store: SampleStore;
}

export interface CoverageSummary {
  totalDates: number;
  exact: number;
  approximate: number;
  error: number;
  pending: number;
  emptyDays: number;
  unknownDays: number;
  range: { from: string; to: string };
}

export declare const CHECKPOINT_VERSION: number;

export declare function createRunState(options?: {
  from?: string;
  to?: string;
  entries?: Record<string, IndexEntry>;
  counters?: Partial<RunCounters>;
  dir?: string;
}): RunState;

export declare function loadRunState(options?: {
  from?: string;
  to?: string;
  dir?: string;
}): RunState;

export declare function persistState(
  state: RunState,
  options?: { dir?: string; writeShards?: boolean },
): number;

export declare function summarizeCoverage(
  state: RunState,
  from: string,
  to: string,
): CoverageSummary;

export interface BuildProbe extends ProbeFunction {
  resolveDate?: (options: {
    samples?: ProbeSample[];
    empties?: Array<{ pid: number; observedAt?: string }>;
    target: number;
    maxProbes?: number;
    probeWindow?: number;
  }) => Promise<BoundaryResult>;
}

export declare function runBuild(options: {
  probe: BuildProbe;
  state: RunState;
  dir?: string;
  from: string;
  to: string;
  maxDates?: number;
  maxProbesPerDate?: number;
  probeWindow?: number;
  persistEvery?: number;
  emptyTtlDays?: number;
  onProgress?: (info: unknown) => void;
  onDateResolved?: (entry: IndexEntry, result: BoundaryResult) => void;
}): Promise<{
  coverage: CoverageSummary;
  stopped: { date: string; reason: string; kind?: string } | null;
  resolved: number;
  requests: number;
}>;
