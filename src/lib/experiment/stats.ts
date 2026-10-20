import { SOLVERS, type SolverId } from '../solvers/types';
import type { RunRecord } from './types';

/** What is known about an instance, pooling every solver that ran on it. */
export type Truth = 'SAT' | 'UNSAT' | 'UNKNOWN' | 'CONFLICT';

export interface ResultFilters {
  /** Restrict to instances known to be satisfiable / unsatisfiable. */
  instances: 'all' | 'sat' | 'unsat';
  /** Count unsolved runs (at the time they actually used) in runtime/effort aggregates. */
  includeUnsolved: boolean;
}

export const DEFAULT_FILTERS: ResultFilters = { instances: 'all', includeUnsolved: true };

export const instanceKey = (r: Pick<RunRecord, 'point' | 'instance'>) => `${r.point}:${r.instance}`;

/**
 * An instance is SAT if any solver returned a verified model, UNSAT if a
 * complete solver proved it, UNKNOWN if nobody answered, and CONFLICT if the
 * solvers disagree (which would indicate a bug).
 */
export function instanceTruth(records: RunRecord[]): Map<string, Truth> {
  const truth = new Map<string, Truth>();
  for (const r of records) {
    const key = instanceKey(r);
    const prev = truth.get(key) ?? 'UNKNOWN';
    let mine: Truth = 'UNKNOWN';
    if (r.outcome === 'SAT' && r.verified) mine = 'SAT';
    else if (r.outcome === 'UNSAT') mine = 'UNSAT';
    let next: Truth = prev;
    if (prev === 'UNKNOWN') next = mine;
    else if (mine !== 'UNKNOWN' && mine !== prev) next = 'CONFLICT';
    truth.set(key, next);
  }
  return truth;
}

export function filterByInstance(records: RunRecord[], truth: Map<string, Truth>, filters: ResultFilters): RunRecord[] {
  if (filters.instances === 'all') return records;
  const want: Truth = filters.instances === 'sat' ? 'SAT' : 'UNSAT';
  return records.filter((r) => truth.get(instanceKey(r)) === want);
}

export const isSolved = (r: RunRecord) => r.outcome !== 'UNKNOWN';

/** Quantile of an ascending array (linear interpolation between order statistics). */
export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export interface Dist {
  count: number;
  median: number;
  q1: number;
  q3: number;
  mean: number;
  p90: number;
  min: number;
  max: number;
}

export function distribution(values: number[]): Dist {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  const mean = s.length ? s.reduce((a, b) => a + b, 0) / s.length : NaN;
  return {
    count: s.length,
    median: quantile(s, 0.5),
    q1: quantile(s, 0.25),
    q3: quantile(s, 0.75),
    mean,
    p90: quantile(s, 0.9),
    min: s.length ? s[0] : NaN,
    max: s.length ? s[s.length - 1] : NaN,
  };
}

export interface PointSummary {
  point: number;
  x: number | null;
  solver: SolverId;
  runs: number;
  solved: number;
  sat: number;
  unsat: number;
  unknown: number;
  timeouts: number;
  solvedFrac: number;
  time: Dist;
  work: Record<string, Dist>;
}

/** Aggregate runs per (sweep point, solver). */
export function summarize(
  records: RunRecord[],
  points: (number | null)[],
  solvers: SolverId[],
  includeUnsolved: boolean,
): PointSummary[] {
  const groups = new Map<string, RunRecord[]>();
  for (const r of records) {
    const key = `${r.point}|${r.solver}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = []));
    g.push(r);
  }
  const out: PointSummary[] = [];
  points.forEach((x, point) => {
    for (const solver of solvers) {
      const runs = groups.get(`${point}|${solver}`) ?? [];
      const counted = includeUnsolved ? runs : runs.filter(isSolved);
      const statNames = Object.keys(SOLVERS[solver].statLabels);
      const work: Record<string, Dist> = {};
      for (const name of statNames) work[name] = distribution(counted.map((r) => r.stats[name]));
      const solved = runs.filter(isSolved).length;
      out.push({
        point,
        x,
        solver,
        runs: runs.length,
        solved,
        sat: runs.filter((r) => r.outcome === 'SAT').length,
        unsat: runs.filter((r) => r.outcome === 'UNSAT').length,
        unknown: runs.filter((r) => r.outcome === 'UNKNOWN').length,
        timeouts: runs.filter((r) => r.stopReason === 'timeout').length,
        solvedFrac: runs.length ? solved / runs.length : NaN,
        time: distribution(counted.map((r) => r.timeMs)),
        work,
      });
    }
  });
  return out;
}

export interface SatPoint {
  point: number;
  x: number | null;
  instances: number;
  sat: number;
  unsat: number;
  unknown: number;
  /** Fraction of decided instances that are satisfiable. */
  pSat: number;
  /** Bounds if every undecided instance were UNSAT / SAT. */
  pSatLow: number;
  pSatHigh: number;
}

/** Fraction of satisfiable instances per sweep point — the phase-transition curve. */
export function satCurve(points: (number | null)[], truth: Map<string, Truth>): SatPoint[] {
  const acc = points.map((x, point) => ({ point, x, instances: 0, sat: 0, unsat: 0, unknown: 0 }));
  for (const [key, t] of truth) {
    const p = Number(key.split(':')[0]);
    const a = acc[p];
    if (!a) continue;
    a.instances++;
    if (t === 'SAT') a.sat++;
    else if (t === 'UNSAT') a.unsat++;
    else a.unknown++;
  }
  return acc.map((a) => ({
    ...a,
    pSat: a.sat + a.unsat ? a.sat / (a.sat + a.unsat) : NaN,
    pSatLow: a.instances ? a.sat / a.instances : NaN,
    pSatHigh: a.instances ? (a.sat + a.unknown) / a.instances : NaN,
  }));
}

export interface ExperimentTotals {
  runs: number;
  instances: number;
  sat: number;
  unsat: number;
  unknown: number;
  conflicts: number;
  verificationFailures: number;
}

export function totals(records: RunRecord[], truth: Map<string, Truth>): ExperimentTotals {
  let sat = 0;
  let unsat = 0;
  let unknown = 0;
  let conflicts = 0;
  for (const t of truth.values()) {
    if (t === 'SAT') sat++;
    else if (t === 'UNSAT') unsat++;
    else if (t === 'CONFLICT') conflicts++;
    else unknown++;
  }
  return {
    runs: records.length,
    instances: truth.size,
    sat,
    unsat,
    unknown,
    conflicts,
    verificationFailures: records.filter((r) => r.outcome === 'SAT' && r.verified === false).length,
  };
}

// ---- Formatting -------------------------------------------------------------

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  if (ms < 0.01) return `${(ms * 1000).toFixed(1)} µs`;
  if (ms < 1) return `${ms.toFixed(3)} ms`;
  if (ms < 10) return `${ms.toFixed(2)} ms`;
  if (ms < 1000) return `${ms.toFixed(1)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  return `${(ms / 60_000).toFixed(1)} min`;
}

export function formatCount(x: number): string {
  if (!Number.isFinite(x)) return '—';
  const a = Math.abs(x);
  if (a >= 1e9) return `${(x / 1e9).toFixed(a >= 1e10 ? 0 : 1)}B`;
  if (a >= 1e6) return `${(x / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  if (a >= 1e4) return `${(x / 1e3).toFixed(a >= 1e5 ? 0 : 1)}K`;
  if (Number.isInteger(x)) return x.toLocaleString('en-US');
  return x.toFixed(a < 1 ? 3 : 1);
}

export function formatPct(f: number): string {
  if (!Number.isFinite(f)) return '—';
  return `${(f * 100).toFixed(f === 0 || f === 1 ? 0 : 1)}%`;
}
