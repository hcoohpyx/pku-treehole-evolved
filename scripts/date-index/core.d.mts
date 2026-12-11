export interface ProbeSample {
  pid: number;
  timestamp: number;
}

export interface ProbeResult {
  pid: number;
  ok: boolean;
  post?: ProbeSample | null;
  kind?: string;
  message?: string;
  fatal?: boolean;
}

export interface ProbeFunction {
  (pids: number[]): Promise<ProbeResult[]>;
  latest?: () => Promise<ProbeSample[]>;
}

export interface BoundaryResult {
  before: ProbeSample | null;
  after: ProbeSample | null;
  status: 'exact' | 'approximate' | 'error';
  requestCount: number;
  errors: Array<{ pid: number; kind: string; message: string }>;
  fatal?: ProbeResult;
  unresolved: { fromPid: number; toPid: number } | null;
  probed: Array<[number, ProbeResult]>;
}

export interface IndexEntry {
  date: string;
  boundary: { timestamp: number; iso: string };
  before: ProbeSample | null;
  after: ProbeSample | null;
  dayHasVisiblePosts: boolean | null;
  status: 'exact' | 'approximate' | 'error';
  verifiedAt: string;
  probes: number | null;
  unresolved?: { fromPid: number; toPid: number } | null;
  note?: string;
}

export declare function parseDateString(value: string): {
  year: number;
  month: number;
  day: number;
};

export declare function shanghaiMidnightUtcMs(
  year: number,
  month: number,
  day: number,
): number;

export declare function dateStartSeconds(dateStr: string): number;

export declare function boundarySeconds(dateStr: string): number;

export declare function addDays(dateStr: string, days: number): string;

export declare function enumerateDates(fromDate: string, toDate: string): string[];

export declare function formatShanghaiDate(seconds: number): string;

export declare function formatShanghaiDateTime(seconds: number): string;

export declare class SampleStore {
  constructor(
    samples?: ProbeSample[],
    empties?: Array<{ pid: number; observedAt?: string }>,
  );
  readonly size: number;
  addSample(pid: number, timestamp: number, observedAt?: string): ProbeSample;
  addEmpty(pid: number, observedAt?: string): void;
  hasVisible(pid: number): boolean;
  isKnownEmpty(pid: number): boolean;
  pruneEmpties(maxAgeDays?: number, now?: number): number;
  bracketFor(target: number): { lo: ProbeSample | null; hi: ProbeSample | null };
  localRate(pidHint: number): number | null;
  toJSON(): {
    samples: ProbeSample[];
    empties: Array<{ pid: number; observedAt?: string }>;
  };
}

export declare function estimatePid(
  target: number,
  context: {
    lo: ProbeSample | null;
    hi: ProbeSample | null;
    store: SampleStore;
  },
): number | null;

export declare function nearestUnprobed(
  estimate: number,
  min: number,
  max: number,
  isProbed: (pid: number) => boolean,
): number | null;

export declare function resolveBoundary(options: {
  store: SampleStore;
  probe: ProbeFunction;
  target: number;
  maxProbes?: number;
  maxGapProbes?: number;
  probeWindow?: number;
  onProbe?: (info: { pid: number; result: ProbeResult; requestCount: number }) => void;
}): Promise<BoundaryResult>;

export declare function buildEntry(options: {
  date: string;
  result: BoundaryResult;
  verifiedAt: string;
}): IndexEntry;

export declare function validateEntry(entry: IndexEntry): string[];
