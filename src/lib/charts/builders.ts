/**
 * Every experiment chart, as a function from (data, theme, width) to an SVG
 * built with Observable Plot. Each chart also exposes its underlying table, so
 * nothing is readable only through colour or hover.
 */

import * as Plot from '@observablehq/plot';
import { SOLVERS, type SolverId } from '../solvers/types';
import {
  formatCount,
  formatMs,
  formatPct,
  instanceKey,
  isSolved,
  quantile,
  type PointSummary,
  type SatPoint,
  type Truth,
} from '../experiment/stats';
import type { Experiment, RunRecord } from '../experiment/types';
import type { ChartTheme } from './theme';

export interface LegendItem {
  label: string;
  color: string;
  shape: 'line' | 'dot' | 'rect' | 'ring';
}

export interface ChartTable {
  columns: string[];
  rows: (string | number | null)[][];
}

export interface ChartDef {
  id: string;
  title: string;
  subtitle: string;
  legend: (t: ChartTheme) => LegendItem[];
  render: (t: ChartTheme, width: number) => Element;
  table: ChartTable;
}

export interface ChartContext {
  exp: Experiment;
  /** Records after the instance filter. */
  records: RunRecord[];
  truth: Map<string, Truth>;
  summary: PointSummary[];
  sat: SatPoint[];
  points: (number | null)[];
  solvers: SolverId[];
  isSweep: boolean;
  ratioSweep: boolean;
  xLabel: string;
  includeUnsolved: boolean;
  timeLimitMs: number;
}

// ---- Shared helpers ---------------------------------------------------------

/** Times are drawn no lower than 1 µs so they fit on a log axis. */
const TIME_FLOOR = 0.001;
const tclamp = (ms: number) => Math.max(ms, TIME_FLOOR);

const trimNum = (x: number) => String(Number(x.toPrecision(6)));

export function timeTick(ms: number): string {
  if (ms >= 1000) return `${trimNum(ms / 1000)} s`;
  if (ms >= 1) return `${trimNum(ms)} ms`;
  return `${trimNum(ms * 1000)} µs`;
}

export const formatX = (x: number | null, ratio: boolean) =>
  x === null ? '—' : ratio ? String(Number(x.toFixed(4))) : String(x);

function extent(values: number[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}

function logDomain(values: number[]): [number, number] {
  const [lo, hi] = extent(values.filter((v) => v > 0));
  if (!Number.isFinite(lo)) return [0.01, 1];
  const a = 10 ** Math.floor(Math.log10(lo));
  let b = 10 ** Math.ceil(Math.log10(hi));
  if (b <= a) b = a * 10;
  return [a, b];
}

function logTicks([lo, hi]: [number, number]): number[] {
  const ticks: number[] = [];
  for (let e = Math.round(Math.log10(lo)); e <= Math.round(Math.log10(hi)); e++) ticks.push(10 ** e);
  if (ticks.length <= 2) {
    const extra: number[] = [];
    for (const t of ticks) extra.push(t, 2 * t, 5 * t);
    return extra.filter((t) => t >= lo && t <= hi);
  }
  if (ticks.length > 7) return ticks.filter((_, i) => i % 2 === 0);
  return ticks;
}

/** Deterministic jitter in [-1, 1] from a string key. */
function jitter(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return ((h >>> 0) / 4294967295) * 2 - 1;
}

function frame(t: ChartTheme, width: number, height: number, extra: Partial<Plot.PlotOptions> = {}): Plot.PlotOptions {
  return {
    width,
    height,
    marginTop: 28,
    marginRight: 20,
    marginBottom: 44,
    marginLeft: 64,
    style: { background: 'transparent', color: t.ink, fontFamily: t.font, fontSize: '12px', overflow: 'visible' },
    ...extra,
  };
}

type ScaleTicks = { ticks?: unknown; tickFormat?: unknown };
const tickOpts = (scale?: ScaleTicks) => ({
  ...(scale?.ticks !== undefined ? { ticks: scale.ticks } : {}),
  ...(scale?.tickFormat !== undefined ? { tickFormat: scale.tickFormat } : {}),
});

/** Explicit axis marks do not inherit the scale's ticks or format, so pass the scale in. */
const axisX = (t: ChartTheme, label: string, scale?: ScaleTicks, opts: Record<string, unknown> = {}) =>
  Plot.axisX({ label, labelAnchor: 'center', labelArrow: 'none', stroke: t.axis, fill: t.ink2, tickSize: 4, ...tickOpts(scale), ...opts } as Plot.AxisXOptions);

const axisY = (t: ChartTheme, label: string, scale?: ScaleTicks, opts: Record<string, unknown> = {}) =>
  Plot.axisY({ label, labelAnchor: 'top', labelArrow: 'none', stroke: t.axis, fill: t.ink2, tickSize: 0, tickPadding: 6, ...tickOpts(scale), ...opts } as Plot.AxisYOptions);

const PCT = { domain: [0, 1], ticks: [0, 0.25, 0.5, 0.75, 1], tickFormat: '.0%' };
const timeScale = (domain: [number, number]) => ({ type: 'log' as const, domain, ticks: logTicks(domain), tickFormat: timeTick });
const countLogScale = (domain: [number, number]) => ({ type: 'log' as const, domain, ticks: logTicks(domain), tickFormat: formatCount });
/** Counters are integers: label only the integer ticks of a linear axis. */
const intTick = (d: number) => (Number.isInteger(d) ? formatCount(d) : '');

const tipStyle = (t: ChartTheme) => ({ fill: t.surface, stroke: t.axis, fontSize: 12, lineHeight: 1.35 });

function solverScale(ctx: ChartContext, t: ChartTheme) {
  return { domain: ctx.solvers, range: ctx.solvers.map((s) => t.solver[s]) };
}

export function solverLegend(solvers: SolverId[], t: ChartTheme, shape: LegendItem['shape']): LegendItem[] {
  return solvers.map((s) => ({ label: SOLVERS[s].name, color: t.solver[s], shape }));
}

const TRUTH_ORDER: Truth[] = ['SAT', 'UNSAT', 'UNKNOWN'];
const TRUTH_LABEL: Record<Truth, string> = {
  SAT: 'Satisfiable',
  UNSAT: 'Unsatisfiable',
  UNKNOWN: 'Undetermined',
  CONFLICT: 'Solvers disagree',
};

function truthLegend(t: ChartTheme, present: Set<Truth>, shape: LegendItem['shape']): LegendItem[] {
  const order: Truth[] = [...TRUTH_ORDER, 'CONFLICT'];
  return order.filter((k) => present.has(k)).map((k) => ({ label: TRUTH_LABEL[k], color: t.truth[k], shape }));
}

/** x-axis options for a sweep: show every point as a tick when there are few. */
function sweepX(ctx: ChartContext) {
  const xs = ctx.points.filter((x): x is number => x !== null);
  const [lo, hi] = extent(xs);
  const pad = xs.length > 1 ? (hi - lo) * 0.03 : 1;
  return {
    domain: [lo - pad, hi + pad],
    ticks: xs.length <= 12 ? xs : undefined,
    tickFormat: (x: number) => formatX(x, ctx.ratioSweep),
  };
}

/** One row per sweep point, used for tooltips that list every series at that x. */
function perPointTip(
  ctx: ChartContext,
  rows: { x: number; solver: SolverId; value: number; extra?: string }[],
  format: (v: number) => string,
) {
  const byX = new Map<number, { x: number; y: number; title: string[] }>();
  for (const r of rows) {
    let e = byX.get(r.x);
    if (!e) byX.set(r.x, (e = { x: r.x, y: -Infinity, title: [`${ctx.xLabel} = ${formatX(r.x, ctx.ratioSweep)}`] }));
    if (Number.isFinite(r.value)) e.y = Math.max(e.y, r.value);
    e.title.push(`${SOLVERS[r.solver].name}: ${format(r.value)}${r.extra ? `  ${r.extra}` : ''}`);
  }
  return [...byX.values()].filter((e) => Number.isFinite(e.y)).map((e) => ({ ...e, title: e.title.join('\n') }));
}

// ---- 1. Satisfiability curve -----------------------------------------------

export function satisfiabilityChart(ctx: ChartContext): ChartDef {
  const data = ctx.sat.filter((d) => d.instances > 0 && d.x !== null) as (SatPoint & { x: number })[];
  const undecided = data.some((d) => d.unknown > 0);
  return {
    id: 'satisfiability',
    title: 'Fraction of satisfiable instances',
    subtitle: undecided
      ? `Among decided instances, per ${ctx.xLabel.toLowerCase()}. The band spans undecided instances counted as all UNSAT … all SAT.`
      : `Each instance is classified by the solvers' pooled verdicts, per ${ctx.xLabel.toLowerCase()}.`,
    legend: () => [],
    table: {
      columns: [ctx.xLabel, 'Instances', 'SAT', 'UNSAT', 'Undetermined', 'P(SAT)'],
      rows: data.map((d) => [formatX(d.x, ctx.ratioSweep), d.instances, d.sat, d.unsat, d.unknown, formatPct(d.pSat)]),
    },
    render: (t, width) =>
      Plot.plot({
        ...frame(t, width, 300),
        x: sweepX(ctx),
        y: PCT,
        marks: [
          Plot.gridY({ ticks: [0, 0.25, 0.5, 0.75, 1], stroke: t.grid, strokeOpacity: 1 }),
          Plot.ruleY([0], { stroke: t.axis }),
          undecided
            ? Plot.areaY(data, { x: 'x', y1: 'pSatLow', y2: 'pSatHigh', fill: t.ink, fillOpacity: 0.08 })
            : null,
          Plot.lineY(data, { x: 'x', y: 'pSat', stroke: t.ink, strokeWidth: 2, strokeLinejoin: 'round', strokeLinecap: 'round' }),
          Plot.dot(data, { x: 'x', y: 'pSat', r: 4, fill: t.ink, stroke: t.surface, strokeWidth: 2 }),
          axisX(t, ctx.xLabel, sweepX(ctx)),
          axisY(t, 'Satisfiable', PCT),
          Plot.ruleX(data, Plot.pointerX({ x: 'x', stroke: t.axis })),
          Plot.tip(
            data,
            Plot.pointerX({
              x: 'x',
              y: 'pSat',
              ...tipStyle(t),
              title: (d: SatPoint) =>
                `${ctx.xLabel} = ${formatX(d.x, ctx.ratioSweep)}\nP(SAT) ${formatPct(d.pSat)}\n${d.sat} SAT · ${d.unsat} UNSAT${d.unknown ? ` · ${d.unknown} undetermined` : ''}`,
            }),
          ),
        ],
      }),
  };
}

// ---- 2. Runtime vs sweep ---------------------------------------------------

export function runtimeChart(ctx: ChartContext): ChartDef {
  const rows = ctx.summary
    .filter((s) => s.x !== null && s.time.count > 0)
    .map((s) => ({ x: s.x as number, solver: s.solver, median: s.time.median, q1: s.time.q1, q3: s.time.q3, n: s.time.count }));
  const domain = logDomain([...rows.flatMap((r) => [tclamp(r.q1), tclamp(r.q3)]), ctx.timeLimitMs]);
  const tips = perPointTip(
    ctx,
    rows.map((r) => ({ x: r.x, solver: r.solver, value: tclamp(r.median), extra: `(IQR ${formatMs(r.q1)}–${formatMs(r.q3)})` })),
    formatMs,
  );
  return {
    id: 'runtime',
    title: 'Median runtime',
    subtitle: `Median time per run with the interquartile band, log scale. ${
      ctx.includeUnsolved ? 'Unsolved runs count at the time they used.' : 'Solved runs only.'
    }`,
    legend: (t) => solverLegend(ctx.solvers, t, 'line'),
    table: {
      columns: [ctx.xLabel, 'Solver', 'Runs counted', 'Median', 'Q1', 'Q3'],
      rows: rows.map((r) => [formatX(r.x, ctx.ratioSweep), SOLVERS[r.solver].name, r.n, formatMs(r.median), formatMs(r.q1), formatMs(r.q3)]),
    },
    render: (t, width) =>
      Plot.plot({
        ...frame(t, width, 320),
        x: sweepX(ctx),
        y: timeScale(domain),
        color: solverScale(ctx, t),
        marks: [
          Plot.gridY({ ticks: logTicks(domain), stroke: t.grid, strokeOpacity: 1 }),
          Plot.ruleY([ctx.timeLimitMs], { stroke: t.muted }),
          Plot.text([ctx.timeLimitMs], { y: (d: number) => d, frameAnchor: 'right', text: () => 'time limit', dy: -7, fill: t.muted, textAnchor: 'end' }),
          Plot.areaY(rows, { x: 'x', y1: (d) => tclamp(d.q1), y2: (d) => tclamp(d.q3), z: 'solver', fill: 'solver', fillOpacity: 0.1 }),
          Plot.lineY(rows, { x: 'x', y: (d) => tclamp(d.median), z: 'solver', stroke: 'solver', strokeWidth: 2, strokeLinejoin: 'round', strokeLinecap: 'round' }),
          Plot.dot(rows, { x: 'x', y: (d) => tclamp(d.median), fill: 'solver', r: 4, stroke: t.surface, strokeWidth: 2 }),
          axisX(t, ctx.xLabel, sweepX(ctx)),
          axisY(t, 'Time per run', timeScale(domain)),
          Plot.ruleX(tips, Plot.pointerX({ x: 'x', stroke: t.axis })),
          Plot.tip(tips, Plot.pointerX({ x: 'x', y: 'y', title: 'title', ...tipStyle(t) })),
        ],
      }),
  };
}

// ---- 3. Solved fraction vs sweep ---------------------------------------------

export function solvedChart(ctx: ChartContext): ChartDef {
  const rows = ctx.summary
    .filter((s) => s.x !== null && s.runs > 0)
    .map((s) => ({ x: s.x as number, solver: s.solver, frac: s.solvedFrac, solved: s.solved, runs: s.runs, timeouts: s.timeouts }));
  const tips = perPointTip(
    ctx,
    rows.map((r) => ({ x: r.x, solver: r.solver, value: r.frac, extra: `(${r.solved}/${r.runs})` })),
    formatPct,
  );
  return {
    id: 'solved',
    title: 'Runs that returned an answer',
    subtitle: 'Share of runs that ended in SAT or UNSAT rather than timing out or (WalkSAT) running out of flips.',
    legend: (t) => solverLegend(ctx.solvers, t, 'line'),
    table: {
      columns: [ctx.xLabel, 'Solver', 'Runs', 'Solved', 'Timeouts', 'Solved %'],
      rows: rows.map((r) => [formatX(r.x, ctx.ratioSweep), SOLVERS[r.solver].name, r.runs, r.solved, r.timeouts, formatPct(r.frac)]),
    },
    render: (t, width) =>
      Plot.plot({
        ...frame(t, width, 280),
        x: sweepX(ctx),
        y: PCT,
        color: solverScale(ctx, t),
        marks: [
          Plot.gridY({ ticks: [0, 0.25, 0.5, 0.75, 1], stroke: t.grid, strokeOpacity: 1 }),
          Plot.ruleY([0], { stroke: t.axis }),
          Plot.lineY(rows, { x: 'x', y: 'frac', z: 'solver', stroke: 'solver', strokeWidth: 2, strokeLinejoin: 'round' }),
          Plot.dot(rows, { x: 'x', y: 'frac', fill: 'solver', r: 4, stroke: t.surface, strokeWidth: 2 }),
          axisX(t, ctx.xLabel, sweepX(ctx)),
          axisY(t, 'Answered', PCT),
          Plot.ruleX(tips, Plot.pointerX({ x: 'x', stroke: t.axis })),
          Plot.tip(tips, Plot.pointerX({ x: 'x', y: 'y', title: 'title', ...tipStyle(t) })),
        ],
      }),
  };
}

// ---- 4. Search effort ----------------------------------------------------------

export function effortChart(ctx: ChartContext, solver: SolverId, stat: string): ChartDef {
  const info = SOLVERS[solver];
  const label = info.statLabels[stat] ?? stat;
  const base = {
    id: `effort`,
    title: `Search effort · ${info.name}`,
    legend: () => [] as LegendItem[],
  };

  if (ctx.isSweep) {
    const rows = ctx.summary
      .filter((s) => s.solver === solver && s.x !== null && s.work[stat]?.count > 0)
      .map((s) => ({ x: s.x as number, median: s.work[stat].median, q1: s.work[stat].q1, q3: s.work[stat].q3, mean: s.work[stat].mean }));
    const positive = rows.length > 0 && rows.every((r) => r.q1 > 0);
    const domain = positive ? logDomain(rows.flatMap((r) => [r.q1, r.q3])) : undefined;
    return {
      ...base,
      subtitle: `Median ${label.toLowerCase()} per run with the interquartile band${positive ? ', log scale' : ''}. Machine-independent, unlike time.`,
      table: {
        columns: [ctx.xLabel, `Median ${label}`, 'Q1', 'Q3', 'Mean'],
        rows: rows.map((r) => [formatX(r.x, ctx.ratioSweep), r.median, r.q1, r.q3, r.mean]),
      },
      render: (t, width) => {
        const color = t.solver[solver];
        const yScale = positive ? countLogScale(domain!) : { nice: true, zero: true, tickFormat: intTick };
        return Plot.plot({
          ...frame(t, width, 300),
          x: sweepX(ctx),
          y: yScale,
          marks: [
            Plot.gridY({ ...(positive ? { ticks: logTicks(domain!) } : {}), stroke: t.grid, strokeOpacity: 1 }),
            Plot.areaY(rows, { x: 'x', y1: 'q1', y2: 'q3', fill: color, fillOpacity: 0.1 }),
            Plot.lineY(rows, { x: 'x', y: 'median', stroke: color, strokeWidth: 2, strokeLinejoin: 'round' }),
            Plot.dot(rows, { x: 'x', y: 'median', fill: color, r: 4, stroke: t.surface, strokeWidth: 2 }),
            axisX(t, ctx.xLabel, sweepX(ctx)),
            axisY(t, label, yScale),
            Plot.ruleX(rows, Plot.pointerX({ x: 'x', stroke: t.axis })),
            Plot.tip(
              rows,
              Plot.pointerX({
                x: 'x',
                y: 'median',
                ...tipStyle(t),
                title: (r: (typeof rows)[number]) =>
                  `${ctx.xLabel} = ${formatX(r.x, ctx.ratioSweep)}\nMedian ${formatCount(r.median)}\nIQR ${formatCount(r.q1)}–${formatCount(r.q3)}`,
              }),
            ),
          ],
        });
      },
    };
  }

  // Single point: the distribution of the counter across runs.
  const runs = ctx.records.filter((r) => r.solver === solver && (ctx.includeUnsolved || isSolved(r)));
  const values = runs.map((r) => r.stats[stat]).filter(Number.isFinite).sort((a, b) => a - b);
  const positive = values.length > 0 && values[0] > 0;
  const domain = positive ? logDomain(values) : undefined;
  const med = quantile(values, 0.5);
  return {
    ...base,
    subtitle: `${label} in each run (one dot per run); the tick marks the median, ${formatCount(med)}.`,
    table: {
      columns: ['Instance seed', 'Outcome', label],
      rows: runs.map((r) => [r.seed, r.outcome, r.stats[stat]]),
    },
    render: (t, width) => {
      const color = t.solver[solver];
      const xScale = positive ? countLogScale(domain!) : { nice: true, tickFormat: intTick };
      return Plot.plot({
        ...frame(t, width, 170, { marginLeft: 24, marginTop: 14 }),
        x: xScale,
        y: { domain: [-1.4, 1.4], axis: null },
        marks: [
          Plot.gridX({ ...(positive ? { ticks: logTicks(domain!) } : {}), stroke: t.grid, strokeOpacity: 1 }),
          ...splitDots(runs, {
            x: (r: RunRecord) => r.stats[stat],
            y: (r: RunRecord) => jitter(r.seed),
            r: 3,
            stroke: color,
            fill: color,
          }),
          Plot.tickX([med], { stroke: t.ink, strokeWidth: 2 }),
          axisX(t, label, xScale),
          Plot.tip(
            runs,
            Plot.pointer({
              x: (r: RunRecord) => r.stats[stat],
              y: (r: RunRecord) => jitter(r.seed),
              ...tipStyle(t),
              title: (r: RunRecord) => `${formatCount(r.stats[stat])} ${label.toLowerCase()}\n${r.outcome} · ${formatMs(r.timeMs)}\nseed ${r.seed}`,
            }),
          ),
        ],
      });
    },
  };
}

/** Solved runs as filled dots, unsolved runs as hollow rings (two marks: Plot drops null fills). */
function splitDots(runs: RunRecord[], opts: Plot.DotOptions): Plot.Dot[] {
  return [
    Plot.dot(runs.filter(isSolved), { ...opts, fillOpacity: 0.55 }),
    Plot.dot(runs.filter((r) => !isSolved(r)), { ...opts, fill: 'none', strokeOpacity: 0.9 }),
  ];
}

// ---- 5. Cactus plot -------------------------------------------------------------

export function cactusChart(ctx: ChartContext): ChartDef {
  const rows: { solver: SolverId; rank: number; time: number }[] = [];
  for (const s of ctx.solvers) {
    const times = ctx.records.filter((r) => r.solver === s && isSolved(r)).map((r) => r.timeMs).sort((a, b) => a - b);
    times.forEach((time, i) => rows.push({ solver: s, rank: i + 1, time }));
  }
  const instances = new Set(ctx.records.map(instanceKey)).size;
  const domain = logDomain([...rows.map((r) => tclamp(r.time)), ctx.timeLimitMs]);
  const solvedCounts = ctx.solvers.map((s) => `${SOLVERS[s].name} ${rows.filter((r) => r.solver === s).length}`).join(' · ');
  return {
    id: 'cactus',
    title: 'Cactus plot',
    subtitle: `Instances solved (x) within a given time per instance (y). Further right and lower is better. Solved of ${instances}: ${solvedCounts}.`,
    legend: (t) => solverLegend(ctx.solvers, t, 'line'),
    table: {
      columns: ['Solver', 'Instances solved', 'Time of the slowest of them'],
      rows: rows.map((r) => [SOLVERS[r.solver].name, r.rank, formatMs(r.time)]),
    },
    render: (t, width) =>
      Plot.plot({
        ...frame(t, width, 300),
        x: { domain: [0, Math.max(instances, 1)], nice: true },
        y: timeScale(domain),
        color: solverScale(ctx, t),
        marks: [
          Plot.gridY({ ticks: logTicks(domain), stroke: t.grid, strokeOpacity: 1 }),
          Plot.ruleY([ctx.timeLimitMs], { stroke: t.muted }),
          Plot.ruleX([instances], { stroke: t.axis }),
          Plot.lineY(rows, { x: 'rank', y: (d) => tclamp(d.time), z: 'solver', stroke: 'solver', strokeWidth: 2, strokeLinejoin: 'round', curve: 'step-before' }),
          Plot.dot(rows, Plot.selectLast({ x: 'rank', y: (d) => tclamp(d.time), z: 'solver', fill: 'solver', r: 4, stroke: t.surface, strokeWidth: 2 })),
          axisX(t, 'Instances solved'),
          axisY(t, 'Time per instance', timeScale(domain)),
          Plot.tip(
            rows,
            Plot.pointer({
              x: 'rank',
              y: (d) => tclamp(d.time),
              ...tipStyle(t),
              title: (d: (typeof rows)[number]) => `${SOLVERS[d.solver].name}\n${d.rank} solved within ${formatMs(d.time)} each`,
            }),
          ),
        ],
      }),
  };
}

// ---- 6. All runs -----------------------------------------------------------------

export function runsScatterChart(ctx: ChartContext): ChartDef {
  const runs = ctx.records;
  const domain = logDomain([...runs.map((r) => tclamp(r.timeMs)), ctx.timeLimitMs]);
  const solverIndex = new Map(ctx.solvers.map((s, i) => [s, i] as const));
  const S = ctx.solvers.length;
  const title = (r: RunRecord) =>
    `${SOLVERS[r.solver].name}: ${r.outcome}${r.stopReason ? ` (${r.stopReason})` : ''} in ${formatMs(r.timeMs)}\nn=${r.n}, m=${r.m}\nseed ${r.seed}`;
  const table: ChartTable = {
    columns: ['Instance seed', ctx.isSweep ? ctx.xLabel : 'Point', 'Solver', 'Outcome', 'Time'],
    rows: runs.map((r) => [r.seed, formatX(r.x, ctx.ratioSweep), SOLVERS[r.solver].name, r.outcome, formatMs(r.timeMs)]),
  };
  const legend = (t: ChartTheme): LegendItem[] => [
    ...solverLegend(ctx.solvers, t, 'dot'),
    { label: 'Gave up (hollow)', color: t.muted, shape: 'ring' },
  ];

  if (ctx.isSweep) {
    const xs = ctx.points.filter((x): x is number => x !== null);
    const spacing = xs.length > 1 ? Math.min(...xs.slice(1).map((x, i) => x - xs[i])) : 1;
    const offset = (r: RunRecord) => {
      const slot = S > 1 ? ((solverIndex.get(r.solver) ?? 0) - (S - 1) / 2) / S : 0;
      return (r.x as number) + spacing * (slot * 0.6 + jitter(r.seed) * (0.18 / S));
    };
    return {
      id: 'runs',
      title: 'Every run',
      subtitle: 'One dot per run, log scale; solvers side by side at each point. Hollow rings are runs that gave up.',
      legend,
      table,
      render: (t, width) =>
        Plot.plot({
          ...frame(t, width, 340),
          x: sweepX(ctx),
          y: timeScale(domain),
          color: solverScale(ctx, t),
          marks: [
            Plot.gridY({ ticks: logTicks(domain), stroke: t.grid, strokeOpacity: 1 }),
            Plot.ruleY([ctx.timeLimitMs], { stroke: t.muted }),
            ...splitDots(runs, { x: offset, y: (r: RunRecord) => tclamp(r.timeMs), r: 2.5, stroke: 'solver', fill: 'solver' }),
            axisX(t, ctx.xLabel, sweepX(ctx)),
            axisY(t, 'Time per run', timeScale(domain)),
            Plot.tip(runs, Plot.pointer({ x: offset, y: (r: RunRecord) => tclamp(r.timeMs), title, ...tipStyle(t) })),
          ],
        }),
    };
  }

  const yOf = (r: RunRecord) => (solverIndex.get(r.solver) ?? 0) + jitter(r.seed) * 0.28;
  const medians = ctx.solvers.map((s, i) => {
    const times = runs.filter((r) => r.solver === s && (ctx.includeUnsolved || isSolved(r))).map((r) => r.timeMs).sort((a, b) => a - b);
    return { i, solver: s, median: tclamp(quantile(times, 0.5)) };
  });
  return {
    id: 'runs',
    title: 'Every run',
    subtitle: 'One dot per run, log scale; the black tick is each solver’s median. Hollow rings are runs that gave up.',
    legend,
    table,
    render: (t, width) =>
      Plot.plot({
        ...frame(t, width, 60 + S * 70, { marginLeft: 92, marginTop: 14 }),
        x: timeScale(domain),
        y: { domain: [-0.5, S - 0.5], reverse: true },
        color: solverScale(ctx, t),
        marks: [
          Plot.gridX({ ticks: logTicks(domain), stroke: t.grid, strokeOpacity: 1 }),
          Plot.ruleX([ctx.timeLimitMs], { stroke: t.muted }),
          ...splitDots(runs, { x: (r: RunRecord) => tclamp(r.timeMs), y: yOf, r: 2.5, stroke: 'solver', fill: 'solver' }),
          Plot.ruleX(medians.filter((m) => Number.isFinite(m.median)), { x: 'median', y1: (m) => m.i - 0.38, y2: (m) => m.i + 0.38, stroke: t.ink, strokeWidth: 2 }),
          axisX(t, 'Time per run', timeScale(domain)),
          Plot.axisY({ ticks: ctx.solvers.map((_, i) => i), tickFormat: (i: number) => SOLVERS[ctx.solvers[i]]?.name ?? '', tickSize: 0, fill: t.ink2, label: null }),
          Plot.tip(runs, Plot.pointer({ x: (r: RunRecord) => tclamp(r.timeMs), y: yOf, title, ...tipStyle(t) })),
        ],
      }),
  };
}

// ---- 7. Head to head -----------------------------------------------------------

export function headToHeadChart(ctx: ChartContext, a: SolverId, b: SolverId): ChartDef {
  const byKey = new Map<string, { a?: RunRecord; b?: RunRecord }>();
  for (const r of ctx.records) {
    if (r.solver !== a && r.solver !== b) continue;
    const key = instanceKey(r);
    let e = byKey.get(key);
    if (!e) byKey.set(key, (e = {}));
    if (r.solver === a) e.a = r;
    else e.b = r;
  }
  const rows = [...byKey.entries()]
    .filter(([, e]) => e.a && e.b)
    .map(([key, e]) => ({
      key,
      seed: e.a!.seed,
      ta: tclamp(e.a!.timeMs),
      tb: tclamp(e.b!.timeMs),
      oa: e.a!.outcome,
      ob: e.b!.outcome,
      truth: ctx.truth.get(key) ?? 'UNKNOWN',
    }));
  // A run "wins" when it answered and the other did not, or answered faster.
  let aWins = 0;
  let bWins = 0;
  for (const r of rows) {
    const sa = r.oa !== 'UNKNOWN';
    const sb = r.ob !== 'UNKNOWN';
    if (sa && (!sb || r.ta < r.tb)) aWins++;
    else if (sb && (!sa || r.tb < r.ta)) bWins++;
  }
  const domain = logDomain([...rows.flatMap((r) => [r.ta, r.tb]), ctx.timeLimitMs]);
  const present = new Set(rows.map((r) => r.truth));
  const A = SOLVERS[a].name;
  const B = SOLVERS[b].name;
  return {
    id: 'head-to-head',
    title: `${A} vs ${B}, instance by instance`,
    subtitle: `Each dot is one instance, log–log. Below the diagonal ${B} was faster. Better on: ${A} ${aWins} · ${B} ${bWins} · neither ${rows.length - aWins - bWins}.`,
    legend: (t) => truthLegend(t, present, 'dot'),
    table: {
      columns: ['Instance seed', 'Instance', `${A} outcome`, `${A} time`, `${B} outcome`, `${B} time`],
      rows: rows.map((r) => [r.seed, TRUTH_LABEL[r.truth], r.oa, formatMs(r.ta), r.ob, formatMs(r.tb)]),
    },
    render: (t, width) => {
      const size = Math.min(width, 460);
      return Plot.plot({
        ...frame(t, size, size, { marginLeft: 64, marginBottom: 48 }),
        x: timeScale(domain),
        y: timeScale(domain),
        marks: [
          Plot.gridX({ ticks: logTicks(domain), stroke: t.grid, strokeOpacity: 1 }),
          Plot.gridY({ ticks: logTicks(domain), stroke: t.grid, strokeOpacity: 1 }),
          Plot.line([[domain[0], domain[0]], [domain[1], domain[1]]], { stroke: t.axis, strokeWidth: 1 }),
          Plot.ruleX([ctx.timeLimitMs], { stroke: t.muted }),
          Plot.ruleY([ctx.timeLimitMs], { stroke: t.muted }),
          Plot.dot(rows, { x: 'ta', y: 'tb', r: 4, fill: (r) => t.truth[r.truth as Truth], stroke: t.surface, strokeWidth: 1.5, fillOpacity: 0.85 }),
          axisX(t, `${A} time`, timeScale(domain)),
          axisY(t, `${B} time`, timeScale(domain)),
          Plot.tip(
            rows,
            Plot.pointer({
              x: 'ta',
              y: 'tb',
              ...tipStyle(t),
              title: (r: (typeof rows)[number]) => `${A}: ${r.oa} in ${formatMs(r.ta)}\n${B}: ${r.ob} in ${formatMs(r.tb)}\nseed ${r.seed}`,
            }),
          ),
        ],
      });
    },
  };
}

// ---- 8. Outcomes -------------------------------------------------------------------

const OUTCOME_ORDER = ['SAT', 'UNSAT', 'UNKNOWN'] as const;
const OUTCOME_LABEL = { SAT: 'SAT', UNSAT: 'UNSAT', UNKNOWN: 'No answer' } as const;

export function outcomesChart(ctx: ChartContext): ChartDef {
  const legend = (t: ChartTheme): LegendItem[] => [
    { label: 'Returned SAT', color: t.truth.SAT, shape: 'rect' },
    { label: 'Returned UNSAT', color: t.truth.UNSAT, shape: 'rect' },
    { label: 'No answer', color: t.truth.UNKNOWN, shape: 'rect' },
  ];
  const outcomeColor = (t: ChartTheme) => ({
    domain: [...OUTCOME_ORDER],
    range: [t.truth.SAT, t.truth.UNSAT, t.truth.UNKNOWN],
  });

  if (!ctx.isSweep) {
    const rows = ctx.solvers.flatMap((s) => {
      const runs = ctx.records.filter((r) => r.solver === s);
      return OUTCOME_ORDER.map((o) => ({
        solver: SOLVERS[s].name,
        outcome: o,
        count: runs.filter((r) => r.outcome === o).length,
        total: runs.length,
      }));
    });
    return {
      id: 'outcomes',
      title: 'What each solver returned',
      subtitle: 'Runs per outcome. WalkSAT can never return UNSAT: on unsatisfiable instances it runs out of flips or time.',
      legend,
      table: {
        columns: ['Solver', 'Outcome', 'Runs', 'Share'],
        rows: rows.map((r) => [r.solver, OUTCOME_LABEL[r.outcome], r.count, formatPct(r.count / r.total)]),
      },
      render: (t, width) =>
        Plot.plot({
          ...frame(t, width, 40 + ctx.solvers.length * 44, { marginLeft: 92, marginBottom: 36, marginTop: 8 }),
          x: { nice: true, tickFormat: formatCount },
          y: { domain: ctx.solvers.map((s) => SOLVERS[s].name), padding: 0.45 },
          color: outcomeColor(t),
          marks: [
            Plot.gridX({ stroke: t.grid, strokeOpacity: 1 }),
            Plot.barX(rows, Plot.stackX({ y: 'solver', x: 'count', fill: 'outcome', order: [...OUTCOME_ORDER], insetLeft: 1, insetRight: 1 })),
            Plot.ruleX([0], { stroke: t.axis }),
            axisX(t, 'Runs', { tickFormat: formatCount }),
            Plot.axisY({ tickSize: 0, fill: t.ink2, label: null }),
            Plot.tip(
              rows,
              Plot.pointer(
                Plot.stackX({
                  y: 'solver',
                  x: 'count',
                  z: 'outcome',
                  order: [...OUTCOME_ORDER],
                  ...tipStyle(t),
                  title: (r: (typeof rows)[number]) => `${r.solver}: ${OUTCOME_LABEL[r.outcome]}\n${r.count} runs (${formatPct(r.count / r.total)})`,
                }),
              ),
            ),
          ],
        }),
    };
  }

  const rows = ctx.summary.flatMap((s) =>
    OUTCOME_ORDER.map((o) => ({
      x: formatX(s.x, ctx.ratioSweep),
      solver: SOLVERS[s.solver].name,
      outcome: o,
      frac: s.runs ? (o === 'SAT' ? s.sat : o === 'UNSAT' ? s.unsat : s.unknown) / s.runs : 0,
      count: o === 'SAT' ? s.sat : o === 'UNSAT' ? s.unsat : s.unknown,
    })),
  );
  const xDomain = ctx.points.map((x) => formatX(x, ctx.ratioSweep));
  const longest = Math.max(...xDomain.map((d) => d.length));
  return {
    id: 'outcomes',
    title: 'What each solver returned',
    subtitle: `Share of runs per outcome at each ${ctx.xLabel.toLowerCase()}, one row per solver.`,
    legend,
    table: {
      columns: [ctx.xLabel, 'Solver', 'Outcome', 'Runs', 'Share'],
      rows: rows.map((r) => [r.x, r.solver, OUTCOME_LABEL[r.outcome], r.count, formatPct(r.frac)]),
    },
    render: (t, width) => {
      // Show as many band labels as fit without colliding.
      const fit = Math.max(1, Math.floor((width - 140) / (longest * 7 + 14)));
      const every = Math.ceil(xDomain.length / fit);
      const xTicks = xDomain.filter((_, i) => i % every === 0);
      return Plot.plot({
        ...frame(t, width, 40 + ctx.solvers.length * 96, { marginLeft: 48, marginRight: 92 }),
        x: { domain: xDomain, padding: 0.12, ticks: xTicks },
        y: { domain: [0, 1], ticks: [0, 0.5, 1], tickFormat: '.0%' },
        fy: { domain: ctx.solvers.map((s) => SOLVERS[s].name), padding: 0.25 },
        color: outcomeColor(t),
        marks: [
          Plot.barY(rows, Plot.stackY({ x: 'x', y: 'frac', fy: 'solver', fill: 'outcome', order: [...OUTCOME_ORDER], insetTop: 1, insetBottom: 1 })),
          Plot.axisX({ ticks: xTicks, tickSize: 0, fill: t.ink2, label: ctx.xLabel, labelAnchor: 'center', labelArrow: 'none' }),
          Plot.axisY({ tickSize: 0, fill: t.ink2, label: null, ticks: [0, 0.5, 1], tickFormat: '.0%' }),
          Plot.axisFy({ anchor: 'right', fill: t.ink2, label: null, tickSize: 0 }),
          Plot.tip(
            rows,
            Plot.pointer(
              Plot.stackY({
                x: 'x',
                y: 'frac',
                fy: 'solver',
                z: 'outcome',
                order: [...OUTCOME_ORDER],
                ...tipStyle(t),
                title: (r: (typeof rows)[number]) => `${r.solver} at ${r.x}\n${OUTCOME_LABEL[r.outcome]}: ${r.count} (${formatPct(r.frac)})`,
              }),
            ),
          ),
        ],
      });
    },
  };
}

// ---- 9. Runtime vs instance features --------------------------------------------

export type Feature = 'n' | 'm' | 'ratio' | 'meanWidth';
export const FEATURE_LABEL: Record<Feature, string> = {
  n: 'Variables (n)',
  m: 'Clauses (m)',
  ratio: 'Clause ratio (m / n)',
  meanWidth: 'Mean clause width',
};

/** Features that actually vary across the experiment's instances. */
export function varyingFeatures(records: RunRecord[]): Feature[] {
  return (Object.keys(FEATURE_LABEL) as Feature[]).filter((f) => {
    const [lo, hi] = extent(records.map((r) => r[f]));
    return Number.isFinite(lo) && hi - lo > 1e-9;
  });
}

export function featureChart(ctx: ChartContext, feature: Feature): ChartDef {
  const runs = ctx.records;
  const domain = logDomain([...runs.map((r) => tclamp(r.timeMs)), ctx.timeLimitMs]);
  const label = FEATURE_LABEL[feature];
  return {
    id: 'features',
    title: 'Runtime against instance shape',
    subtitle: `Time of every run against the instance's actual ${label.toLowerCase()}. Hollow rings gave up.`,
    legend: (t) => [
      ...solverLegend(ctx.solvers, t, 'dot'),
      { label: 'Gave up (hollow)', color: t.muted, shape: 'ring' },
    ],
    table: {
      columns: ['Instance seed', label, 'Solver', 'Outcome', 'Time'],
      rows: runs.map((r) => [r.seed, Number(r[feature].toFixed(3)), SOLVERS[r.solver].name, r.outcome, formatMs(r.timeMs)]),
    },
    render: (t, width) =>
      Plot.plot({
        ...frame(t, width, 320),
        x: { nice: true },
        y: timeScale(domain),
        color: solverScale(ctx, t),
        marks: [
          Plot.gridY({ ticks: logTicks(domain), stroke: t.grid, strokeOpacity: 1 }),
          Plot.ruleY([ctx.timeLimitMs], { stroke: t.muted }),
          ...splitDots(runs, {
            x: (r: RunRecord) => r[feature] + (feature === 'n' || feature === 'm' ? jitter(r.seed + r.solver) * 0.25 : 0),
            y: (r: RunRecord) => tclamp(r.timeMs),
            r: 2.5,
            stroke: 'solver',
            fill: 'solver',
          }),
          axisX(t, label),
          axisY(t, 'Time per run', timeScale(domain)),
          Plot.tip(
            runs,
            Plot.pointer({
              x: (r: RunRecord) => r[feature],
              y: (r: RunRecord) => tclamp(r.timeMs),
              ...tipStyle(t),
              title: (r: RunRecord) => `${SOLVERS[r.solver].name}: ${r.outcome} in ${formatMs(r.timeMs)}\n${label} ${Number(r[feature].toFixed(3))}\nseed ${r.seed}`,
            }),
          ),
        ],
      }),
  };
}
