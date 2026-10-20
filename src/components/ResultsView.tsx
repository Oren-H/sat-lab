import { useMemo, useState } from 'react';
import {
  cactusChart,
  effortChart,
  FEATURE_LABEL,
  featureChart,
  formatX,
  headToHeadChart,
  outcomesChart,
  runsScatterChart,
  runtimeChart,
  satisfiabilityChart,
  solvedChart,
  varyingFeatures,
  type ChartContext,
  type ChartDef,
  type Feature,
} from '../lib/charts/builders';
import { describeParams } from '../lib/generator';
import { buildBundle, downloadBlob, experimentJson, MAX_BUNDLED_INSTANCES, runsCsv, slug, summaryCsv } from '../lib/experiment/export';
import { pointParams, sweepLabel, sweepsRatio } from '../lib/experiment/plan';
import {
  DEFAULT_FILTERS,
  filterByInstance,
  formatCount,
  formatMs,
  formatPct,
  instanceTruth,
  satCurve,
  summarize,
  totals,
  type ResultFilters,
} from '../lib/experiment/stats';
import type { Experiment } from '../lib/experiment/types';
import { SOLVERS, type SolverId } from '../lib/solvers/types';
import ChartCard, { ChartRegistryContext, useChartRegistry } from './ChartCard';
import { Badge, Callout, Icon, Segmented, useChartTheme } from './ui';

export interface RunProgress {
  done: number;
  total: number;
  phase: 'warming-up' | 'running';
  startedAt: number;
}

interface Props {
  exp: Experiment;
  progress: RunProgress | null;
  onCancel: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onRename: (name: string) => void;
}

const STATUS: Record<Experiment['status'], { label: string; tone: 'neutral' | 'good' | 'warn' | 'bad' }> = {
  running: { label: 'Running', tone: 'neutral' },
  done: { label: 'Complete', tone: 'good' },
  cancelled: { label: 'Cancelled', tone: 'warn' },
  interrupted: { label: 'Interrupted', tone: 'warn' },
  error: { label: 'Error', tone: 'bad' },
};

function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

export default function ResultsView({ exp, progress, onCancel, onEdit, onDelete, onRename }: Props) {
  const theme = useChartTheme();
  const { registry, exportAll } = useChartRegistry();
  const c = exp.config;
  const solvers = c.solvers;
  const isSweep = c.sweep.enabled;
  const ratioSweep = isSweep && sweepsRatio(c.sweep, c.generator);
  const xLabel = isSweep ? sweepLabel(c.sweep.target, c.generator) : 'Point';
  const fileBase = slug(c.name);

  const [filters, setFilters] = useState<ResultFilters>(DEFAULT_FILTERS);
  const [effortSolver, setEffortSolver] = useState<SolverId>(solvers[0]);
  const [effortStat, setEffortStat] = useState<string>(SOLVERS[solvers[0]].workStat);
  const [pair, setPair] = useState<[SolverId, SolverId]>([solvers[0], solvers[1] ?? solvers[0]]);
  const [renaming, setRenaming] = useState(false);
  const [page, setPage] = useState(0);
  const [bundling, setBundling] = useState(false);
  const [withInstances, setWithInstances] = useState(true);

  const truth = useMemo(() => instanceTruth(exp.records), [exp.records]);
  const records = useMemo(() => filterByInstance(exp.records, truth, filters), [exp.records, truth, filters]);
  const summary = useMemo(() => summarize(records, exp.points, solvers, filters.includeUnsolved), [records, exp.points, solvers, filters.includeUnsolved]);
  const sat = useMemo(() => satCurve(exp.points, truth), [exp.points, truth]);
  const tot = useMemo(() => totals(exp.records, truth), [exp.records, truth]);
  const features = useMemo(() => varyingFeatures(exp.records), [exp.records]);
  const [featurePick, setFeature] = useState<Feature | null>(null);
  const feature = featurePick && features.includes(featurePick) ? featurePick : features[0];

  const ctx = useMemo<ChartContext>(
    () => ({ exp, records, truth, summary, sat, points: exp.points, solvers, isSweep, ratioSweep, xLabel, includeUnsolved: filters.includeUnsolved, timeLimitMs: c.timeLimitMs }),
    [exp, records, truth, summary, sat, solvers, isSweep, ratioSweep, xLabel, filters.includeUnsolved, c.timeLimitMs],
  );

  const charts = useMemo(() => {
    if (!exp.records.length) return [];
    const list: { def: ChartDef; controls?: 'effort' | 'pair' | 'feature'; wide?: boolean }[] = [];
    if (isSweep) {
      list.push({ def: satisfiabilityChart(ctx) });
      list.push({ def: runtimeChart(ctx) });
      list.push({ def: solvedChart(ctx) });
      list.push({ def: effortChart(ctx, effortSolver, effortStat), controls: 'effort' });
      list.push({ def: runsScatterChart(ctx), wide: true });
      list.push({ def: outcomesChart(ctx) });
      list.push({ def: cactusChart(ctx) });
    } else {
      list.push({ def: runsScatterChart(ctx), wide: true });
      list.push({ def: outcomesChart(ctx) });
      list.push({ def: cactusChart(ctx) });
      list.push({ def: effortChart(ctx, effortSolver, effortStat), controls: 'effort' });
    }
    if (solvers.length >= 2 && pair[0] !== pair[1]) list.push({ def: headToHeadChart(ctx, pair[0], pair[1]), controls: 'pair' });
    if (feature) list.push({ def: featureChart(ctx, feature), controls: 'feature' });
    return list;
  }, [ctx, isSweep, effortSolver, effortStat, pair, feature, solvers.length, exp.records.length]);

  const plannedRuns = exp.totalJobs * solvers.length;
  const decided = tot.sat + tot.unsat;
  const elapsed = (exp.finishedAt ?? Date.now()) - exp.createdAt;
  const running = exp.status === 'running';
  const pct = progress && progress.total ? progress.done / progress.total : 0;
  const eta =
    progress && progress.done > 0 && progress.phase === 'running'
      ? ((Date.now() - progress.startedAt) / progress.done) * (progress.total - progress.done)
      : null;

  const perSolver = solvers.map((s) => {
    const runs = records.filter((r) => r.solver === s);
    const counted = filters.includeUnsolved ? runs : runs.filter((r) => r.outcome !== 'UNKNOWN');
    const times = counted.map((r) => r.timeMs).sort((a, b) => a - b);
    const med = times.length ? times[Math.floor((times.length - 1) / 2)] * 0.5 + times[Math.ceil((times.length - 1) / 2)] * 0.5 : NaN;
    return { s, runs: runs.length, solved: runs.filter((r) => r.outcome !== 'UNKNOWN').length, med };
  });

  const downloadBundle = () => {
    setBundling(true);
    setTimeout(() => {
      try {
        const zip = buildBundle(exp, { summary, charts: exportAll(), includeInstances: withInstances });
        downloadBlob(`${fileBase}.zip`, new Blob([zip as BlobPart], { type: 'application/zip' }));
      } finally {
        setBundling(false);
      }
    }, 30);
  };

  const PAGE = 50;
  const pages = Math.max(1, Math.ceil(records.length / PAGE));
  const pageRows = records.slice(page * PAGE, page * PAGE + PAGE);
  const instanceCount = new Set(exp.records.map((r) => `${r.point}:${r.instance}`)).size;

  return (
    <ChartRegistryContext.Provider value={registry}>
      <article className="results" aria-live="polite">
        <header className="results__head">
          <div className="results__title">
            {renaming ? (
              <form
                className="rename"
                onSubmit={(e) => {
                  e.preventDefault();
                  const v = new FormData(e.currentTarget).get('name');
                  if (typeof v === 'string' && v.trim()) onRename(v.trim());
                  setRenaming(false);
                }}
              >
                <input name="name" defaultValue={c.name} autoFocus aria-label="Experiment name" onBlur={() => setRenaming(false)} />
              </form>
            ) : (
              <h2>
                {c.name}
                <button type="button" className="btn btn--ghost btn--icon" onClick={() => setRenaming(true)} title="Rename">
                  <Icon name="edit" size={14} />
                  <span className="sr-only">Rename</span>
                </button>
              </h2>
            )}
            <p className="results__meta">
              <Badge tone={STATUS[exp.status].tone}>{STATUS[exp.status].label}</Badge>
              <span>{new Date(exp.createdAt).toLocaleString()}</span>
              <span>·</span>
              <span>{duration(elapsed)}</span>
              <span>·</span>
              <span>{describeParams(c.generator)}</span>
            </p>
          </div>
          <div className="results__actions">
            {running ? (
              <button type="button" className="btn btn--danger" onClick={onCancel}>
                <Icon name="stop" size={14} /> Stop
              </button>
            ) : (
              <>
                <button type="button" className="btn" onClick={onEdit} title="Load this configuration into the form">
                  <Icon name="edit" size={14} /> Edit &amp; re-run
                </button>
                <button type="button" className="btn btn--ghost" onClick={onDelete} title="Delete from this browser">
                  <Icon name="trash" size={14} />
                  <span className="sr-only">Delete</span>
                </button>
              </>
            )}
          </div>
        </header>

        {running && progress && (
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
            <div className="progress__bar">
              <span style={{ width: `${(pct * 100).toFixed(1)}%` }} />
            </div>
            <p className="progress__label">
              {progress.phase === 'warming-up'
                ? 'Warming up solvers…'
                : `${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} instances · ${formatPct(pct)}${eta !== null ? ` · about ${duration(eta)} left` : ''}`}
            </p>
          </div>
        )}

        {exp.status === 'error' && <Callout tone="bad" title="The experiment stopped with an error">{exp.error}</Callout>}
        {tot.conflicts > 0 && (
          <Callout tone="bad" title={`Solvers disagree on ${tot.conflicts} instance${tot.conflicts > 1 ? 's' : ''}`}>
            One solver returned a verified model while another claimed UNSAT. This indicates a bug; please download the bundle and inspect those instances.
          </Callout>
        )}
        {tot.verificationFailures > 0 && (
          <Callout tone="bad" title={`${tot.verificationFailures} returned model${tot.verificationFailures > 1 ? 's' : ''} failed verification`}>
            A solver answered SAT with an assignment that does not satisfy the formula.
          </Callout>
        )}

        {!exp.records.length ? (
          <div className="empty card">
            <p>{running ? 'Waiting for the first results…' : 'This experiment has no results.'}</p>
          </div>
        ) : (
          <>
            <div className="tiles">
              <div className="tile">
                <span className="tile__label">Instances</span>
                <span className="tile__value">{formatCount(instanceCount)}</span>
                <span className="tile__sub">{isSweep ? `${exp.points.length} sweep points × ${c.instancesPerPoint}` : `${formatCount(exp.records.length)} of ${formatCount(plannedRuns)} runs`}</span>
              </div>
              <div className="tile">
                <span className="tile__label">Satisfiable</span>
                <span className="tile__value">{decided ? formatPct(tot.sat / decided) : '—'}</span>
                <span className="tile__sub">
                  {tot.sat} SAT · {tot.unsat} UNSAT{tot.unknown ? ` · ${tot.unknown} undetermined` : ''}
                </span>
              </div>
              {perSolver.map(({ s, runs, solved, med }) => (
                <div className="tile" key={s}>
                  <span className="tile__label">
                    <span className="legend__key legend__key--dot" style={{ ['--key' as string]: theme.solver[s] }} aria-hidden="true" />
                    {SOLVERS[s].name} median
                  </span>
                  <span className="tile__value">{formatMs(med)}</span>
                  <span className="tile__sub">
                    answered {solved.toLocaleString()} of {runs.toLocaleString()} runs
                  </span>
                </div>
              ))}
            </div>

            <div className="filters" role="group" aria-label="Filters for every chart and table below">
              <div className="filters__item">
                <span className="filters__label">Instances</span>
                <Segmented
                  size="sm"
                  label="Instances"
                  value={filters.instances}
                  onChange={(instances) => {
                    setFilters({ ...filters, instances });
                    setPage(0);
                  }}
                  options={[
                    { value: 'all', label: 'All' },
                    { value: 'sat', label: 'Satisfiable', title: 'Only instances some solver satisfied' },
                    { value: 'unsat', label: 'Unsatisfiable', title: 'Only instances a complete solver refuted' },
                  ]}
                />
              </div>
              <label className="filters__item check">
                <input type="checkbox" checked={filters.includeUnsolved} onChange={(e) => setFilters({ ...filters, includeUnsolved: e.target.checked })} />
                Count runs that gave up in runtime &amp; effort
              </label>
              <span className="filters__note">Applies to every chart and table below.</span>
            </div>

            <div className="chart-grid">
              {charts.map(({ def, controls, wide }) => (
                <ChartCard
                  key={def.id}
                  def={def}
                  fileBase={fileBase}
                  wide={wide}
                  controls={
                    controls === 'effort' ? (
                      <>
                        <label className="select">
                          <span>Solver</span>
                          <select
                            value={effortSolver}
                            onChange={(e) => {
                              const s = e.target.value as SolverId;
                              setEffortSolver(s);
                              setEffortStat(SOLVERS[s].workStat);
                            }}
                          >
                            {solvers.map((s) => (
                              <option key={s} value={s}>{SOLVERS[s].name}</option>
                            ))}
                          </select>
                        </label>
                        <label className="select">
                          <span>Counter</span>
                          <select value={effortStat} onChange={(e) => setEffortStat(e.target.value)}>
                            {Object.entries(SOLVERS[effortSolver].statLabels).map(([k, label]) => (
                              <option key={k} value={k}>{label}</option>
                            ))}
                          </select>
                        </label>
                      </>
                    ) : controls === 'pair' ? (
                      <>
                        {[0, 1].map((i) => (
                          <label className="select" key={i}>
                            <span>{i === 0 ? 'x-axis' : 'y-axis'}</span>
                            <select
                              value={pair[i]}
                              onChange={(e) => {
                                const next = [...pair] as [SolverId, SolverId];
                                next[i] = e.target.value as SolverId;
                                if (next[0] === next[1]) next[1 - i] = pair[i];
                                setPair(next);
                              }}
                            >
                              {solvers.map((s) => (
                                <option key={s} value={s}>{SOLVERS[s].name}</option>
                              ))}
                            </select>
                          </label>
                        ))}
                      </>
                    ) : controls === 'feature' ? (
                      <label className="select">
                        <span>Feature</span>
                        <select value={feature} onChange={(e) => setFeature(e.target.value as Feature)}>
                          {features.map((f) => (
                            <option key={f} value={f}>{FEATURE_LABEL[f]}</option>
                          ))}
                        </select>
                      </label>
                    ) : undefined
                  }
                />
              ))}
            </div>

            <section className="card section">
              <header className="section__head">
                <h3>Summary by {isSweep ? xLabel.toLowerCase() : 'solver'}</h3>
                <button type="button" className="btn btn--sm" onClick={() => downloadBlob(`${fileBase}-summary.csv`, summaryCsv(exp, summary), 'text/csv')}>
                  <Icon name="download" size={14} /> summary.csv
                </button>
              </header>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      {isSweep && <th scope="col">{xLabel}</th>}
                      <th scope="col">Solver</th>
                      <th scope="col">Runs</th>
                      <th scope="col">SAT</th>
                      <th scope="col">UNSAT</th>
                      <th scope="col">No answer</th>
                      <th scope="col">Median time</th>
                      <th scope="col">Mean time</th>
                      <th scope="col">90th pct.</th>
                      <th scope="col">Median work</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.map((s) => (
                      <tr key={`${s.point}-${s.solver}`}>
                        {isSweep && <td>{formatX(s.x, ratioSweep)}</td>}
                        <td>
                          <span className="legend__key legend__key--dot" style={{ ['--key' as string]: theme.solver[s.solver] }} aria-hidden="true" />
                          {SOLVERS[s.solver].name}
                        </td>
                        <td>{s.runs}</td>
                        <td>{s.sat}</td>
                        <td>{s.unsat}</td>
                        <td>{s.unknown}</td>
                        <td>{formatMs(s.time.median)}</td>
                        <td>{formatMs(s.time.mean)}</td>
                        <td>{formatMs(s.time.p90)}</td>
                        <td>
                          {formatCount(s.work[SOLVERS[s.solver].workStat]?.median)} <span className="muted">{SOLVERS[s.solver].workLabel.toLowerCase()}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="card section">
              <header className="section__head">
                <h3>Every run</h3>
                <button type="button" className="btn btn--sm" onClick={() => downloadBlob(`${fileBase}-runs.csv`, runsCsv(exp), 'text/csv')}>
                  <Icon name="download" size={14} /> runs.csv
                </button>
              </header>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Instance seed</th>
                      <th scope="col">n</th>
                      <th scope="col">m</th>
                      <th scope="col">Solver</th>
                      <th scope="col">Outcome</th>
                      <th scope="col">Time</th>
                      <th scope="col">Work</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pageRows.map((r) => (
                      <tr key={`${r.seed}-${r.solver}`}>
                        <td>
                          <a className="mono" href={`/generator?params=${encodeURIComponent(JSON.stringify(pointParams(c, r.x)))}&seed=${encodeURIComponent(r.seed)}`} title="Open this instance in the generator">
                            {r.seed}
                          </a>
                        </td>
                        <td>{r.n}</td>
                        <td>{r.m}</td>
                        <td>{SOLVERS[r.solver].name}</td>
                        <td>
                          <Badge tone={r.outcome === 'SAT' ? 'sat' : r.outcome === 'UNSAT' ? 'unsat' : 'unknown'}>{r.outcome}</Badge>
                          {r.stopReason && <span className="muted"> {r.stopReason}</span>}
                        </td>
                        <td>{formatMs(r.timeMs)}</td>
                        <td>
                          {formatCount(r.stats[SOLVERS[r.solver].workStat])} <span className="muted">{SOLVERS[r.solver].workLabel.toLowerCase()}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {pages > 1 && (
                <nav className="pager" aria-label="Runs pages">
                  <button type="button" className="btn btn--sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
                  <span>
                    Page {page + 1} of {pages}
                  </span>
                  <button type="button" className="btn btn--sm" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next</button>
                </nav>
              )}
            </section>

            <section className="card section downloads">
              <header className="section__head">
                <h3>Download</h3>
              </header>
              <div className="downloads__main">
                <button type="button" className="btn btn--primary" onClick={downloadBundle} disabled={bundling}>
                  <Icon name="download" size={16} /> {bundling ? 'Preparing…' : 'Everything (.zip)'}
                </button>
                <label className="check">
                  <input type="checkbox" checked={withInstances} disabled={instanceCount > MAX_BUNDLED_INSTANCES} onChange={(e) => setWithInstances(e.target.checked)} />
                  Include every instance as DIMACS .cnf
                  {instanceCount > MAX_BUNDLED_INSTANCES && <span className="muted"> (only up to {MAX_BUNDLED_INSTANCES.toLocaleString()} instances)</span>}
                </label>
              </div>
              <p className="hint">The bundle holds a README, the configuration and every record as JSON, both CSV files and every chart as SVG.</p>
              <div className="downloads__row">
                <button type="button" className="btn btn--sm" onClick={() => downloadBlob(`${fileBase}-runs.csv`, runsCsv(exp), 'text/csv')}>runs.csv</button>
                <button type="button" className="btn btn--sm" onClick={() => downloadBlob(`${fileBase}-summary.csv`, summaryCsv(exp, summary), 'text/csv')}>summary.csv</button>
                <button type="button" className="btn btn--sm" onClick={() => downloadBlob(`${fileBase}.json`, experimentJson(exp), 'application/json')}>experiment.json</button>
              </div>
            </section>

            <details className="card section config-details">
              <summary>
                <h3>Configuration</h3>
              </summary>
              <dl className="kv">
                <dt>Generator</dt>
                <dd>{describeParams(c.generator)}</dd>
                <dt>Sweep</dt>
                <dd>{isSweep ? `${xLabel} from ${c.sweep.from} to ${c.sweep.to}, step ${c.sweep.step} (${exp.points.length} points)` : 'None'}</dd>
                <dt>Instances per point</dt>
                <dd>{c.instancesPerPoint}</dd>
                <dt>Solvers</dt>
                <dd>{solvers.map((s) => SOLVERS[s].name).join(', ')}</dd>
                {solvers.includes('walksat') && (
                  <>
                    <dt>WalkSAT</dt>
                    <dd>
                      noise p = {c.solverSettings.walksat.noise}, {c.solverSettings.walksat.maxFlips.toLocaleString()} flips × {c.solverSettings.walksat.maxTries} tries
                    </dd>
                  </>
                )}
                <dt>Time limit</dt>
                <dd>{formatMs(c.timeLimitMs)} per run</dd>
                <dt>Seed</dt>
                <dd className="mono">{c.seed}</dd>
                <dt>Parallel workers</dt>
                <dd>
                  {c.workers} (of {exp.env.cores} logical cores)
                </dd>
              </dl>
            </details>
          </>
        )}
      </article>
    </ChartRegistryContext.Provider>
  );
}
