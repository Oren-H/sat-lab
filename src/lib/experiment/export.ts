import { strToU8, zipSync, type Zippable } from 'fflate';
import { toDimacs } from '../cnf';
import { describeParams, generate, provenanceComments } from '../generator';
import { SOLVERS, type SolverId } from '../solvers/types';
import { pointParams, sweepLabel } from './plan';
import type { PointSummary } from './stats';
import type { Experiment } from './types';

export function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(columns: string[], rows: unknown[][]): string {
  return [columns, ...rows].map((r) => r.map(csvEscape).join(',')).join('\n') + '\n';
}

function statColumns(solvers: SolverId[]): string[] {
  const cols: string[] = [];
  for (const s of solvers) for (const k of Object.keys(SOLVERS[s].statLabels)) if (!cols.includes(k)) cols.push(k);
  return cols;
}

/** One row per (instance, solver) run. */
export function runsCsv(exp: Experiment): string {
  const stats = statColumns(exp.config.solvers);
  const columns = [
    'point', 'x', 'instance', 'seed', 'n', 'm', 'mean_width', 'ratio',
    'solver', 'outcome', 'stop_reason', 'time_ms', 'verified', ...stats,
  ];
  const rows = exp.records.map((r) => [
    r.point, r.x, r.instance, r.seed, r.n, r.m, r.meanWidth, r.ratio,
    r.solver, r.outcome, r.stopReason, r.timeMs, r.verified, ...stats.map((k) => r.stats[k]),
  ]);
  return toCsv(columns, rows);
}

/** One row per (sweep point, solver) aggregate. */
export function summaryCsv(exp: Experiment, summary: PointSummary[]): string {
  const stats = statColumns(exp.config.solvers);
  const columns = [
    'point', 'x', 'solver', 'runs', 'solved', 'sat', 'unsat', 'unknown', 'timeouts', 'solved_frac',
    'time_median_ms', 'time_q1_ms', 'time_q3_ms', 'time_mean_ms', 'time_p90_ms', 'time_max_ms',
    ...stats.flatMap((k) => [`${k}_median`, `${k}_mean`]),
  ];
  const rows = summary.map((s) => [
    s.point, s.x, s.solver, s.runs, s.solved, s.sat, s.unsat, s.unknown, s.timeouts, s.solvedFrac,
    s.time.median, s.time.q1, s.time.q3, s.time.mean, s.time.p90, s.time.max,
    ...stats.flatMap((k) => [s.work[k]?.median, s.work[k]?.mean]),
  ]);
  return toCsv(columns, rows);
}

export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'experiment';
}

export function downloadBlob(filename: string, data: Blob | string, type = 'text/plain'): void {
  const blob = typeof data === 'string' ? new Blob([data], { type }) : data;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function experimentJson(exp: Experiment): string {
  return JSON.stringify(exp, null, 2);
}

/** Max instances to include as DIMACS files in the bundle. */
export const MAX_BUNDLED_INSTANCES = 2_000;

export interface BundleOptions {
  summary: PointSummary[];
  charts: { name: string; svg: string }[];
  includeInstances: boolean;
}

/** A zip of everything an experiment produced. */
export function buildBundle(exp: Experiment, opts: BundleOptions): Uint8Array {
  const files: Zippable = {};
  const c = exp.config;
  const instanceCount = new Set(exp.records.map((r) => `${r.point}:${r.instance}`)).size;
  const readme = [
    `SAT Lab experiment: ${c.name}`,
    `Created: ${new Date(exp.createdAt).toISOString()}`,
    `Status: ${exp.status}`,
    '',
    `Generator: ${describeParams(c.generator)}`,
    c.sweep.enabled
      ? `Sweep: ${sweepLabel(c.sweep.target, c.generator)} from ${c.sweep.from} to ${c.sweep.to} step ${c.sweep.step} (${exp.points.length} points)`
      : 'Sweep: none',
    `Instances per point: ${c.instancesPerPoint}`,
    `Solvers: ${c.solvers.map((s) => SOLVERS[s].name).join(', ')}`,
    `Time limit per run: ${c.timeLimitMs} ms`,
    `Seed: ${c.seed}`,
    `Workers: ${c.workers} (machine reported ${exp.env.cores} logical cores)`,
    '',
    'Files',
    '  experiment.json   configuration, environment and every run record',
    '  runs.csv          one row per (instance, solver) run',
    '  summary.csv       aggregates per (sweep point, solver)',
    '  charts/*.svg      every chart, as vector graphics',
    opts.includeInstances
      ? '  instances/*.cnf   every instance in DIMACS format (regenerated from its seed)'
      : '  (instances not included; regenerate any of them from its seed on the Generator page)',
    '',
    'Instance i at sweep point p was generated from the seed "<seed>/p<p>/i<i>".',
  ].join('\n');
  files['README.txt'] = strToU8(readme + '\n');
  files['experiment.json'] = strToU8(experimentJson(exp));
  files['runs.csv'] = strToU8(runsCsv(exp));
  files['summary.csv'] = strToU8(summaryCsv(exp, opts.summary));
  if (opts.charts.length) {
    const charts: Zippable = {};
    for (const ch of opts.charts) charts[`${ch.name}.svg`] = strToU8(ch.svg);
    files['charts'] = charts;
  }
  if (opts.includeInstances && instanceCount <= MAX_BUNDLED_INSTANCES) {
    const instances: Zippable = {};
    const seen = new Set<string>();
    for (const r of exp.records) {
      const key = `p${r.point}_i${r.instance}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const params = pointParams(c, r.x);
      const { cnf } = generate(params, r.seed);
      instances[`${key}.cnf`] = strToU8(toDimacs(cnf, provenanceComments(params, r.seed)));
    }
    files['instances'] = instances;
  }
  return zipSync(files, { level: 6 });
}
