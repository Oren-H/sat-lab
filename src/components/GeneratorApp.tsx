import * as Plot from '@observablehq/plot';
import { strToU8, zipSync, type Zippable } from 'fflate';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChartDef } from '../lib/charts/builders';
import { instanceStats, parseDimacs, toDimacs, type CNF } from '../lib/cnf';
import { DEFAULT_PARAMS, generate, provenanceComments, validateParams, type GeneratorParams } from '../lib/generator';
import { downloadBlob } from '../lib/experiment/export';
import { solveInWorker } from '../lib/experiment/runner';
import { formatCount, formatMs } from '../lib/experiment/stats';
import { DEFAULT_SOLVER_SETTINGS, type CheckedResult, type SolverSettings } from '../lib/solvers';
import { SOLVERS, SOLVER_ORDER, type SolverId } from '../lib/solvers/types';
import ChartCard from './ChartCard';
import GeneratorForm from './GeneratorForm';
import { Badge, Callout, Hint, Icon, NumberField, useChartTheme } from './ui';

const PREVIEW_LINES = 300;
const AUTO_LIMIT = 100_000; // regenerate automatically below this many clauses

interface Source {
  cnf: CNF;
  kind: 'generated' | 'file';
  label: string;
  params?: GeneratorParams;
  seed?: string;
  clamped?: number;
}

type SolveState = { status: 'running'; cancel: () => void } | { status: 'done'; result: CheckedResult } | { status: 'error'; message: string };

function readUrl(): { params: GeneratorParams; seed: string } {
  const q = new URLSearchParams(window.location.search);
  let params = DEFAULT_PARAMS;
  try {
    const p = q.get('params');
    if (p) {
      const parsed = JSON.parse(p) as GeneratorParams;
      if (!validateParams(parsed).length) params = parsed;
    }
  } catch {
    /* ignore malformed links */
  }
  return { params, seed: q.get('seed') || 'example' };
}

function expectedClauses(p: GeneratorParams): number {
  const n = p.vars.value;
  return p.clauses.mode === 'ratio' ? Math.round(p.clauses.ratio * n) : p.clauses.value;
}

function histogramChart(id: string, title: string, subtitle: string, xLabel: string, counts: number[], start: number): ChartDef {
  const data = counts.map((count, i) => ({ k: i + start, count })).filter((d) => d.count > 0 || counts.length < 40);
  return {
    id,
    title,
    subtitle,
    legend: () => [],
    table: { columns: [xLabel, 'Count'], rows: data.map((d) => [d.k, d.count]) },
    render: (t, width) =>
      Plot.plot({
        width,
        height: 220,
        marginLeft: 56,
        marginBottom: 40,
        marginTop: 12,
        style: { background: 'transparent', color: t.ink, fontFamily: t.font, fontSize: '12px' },
        x: { type: 'band', padding: 0.2, ticks: data.length > 24 ? data.filter((_, i) => i % Math.ceil(data.length / 12) === 0).map((d) => d.k) : undefined },
        y: { nice: true, tickFormat: formatCount },
        marks: [
          Plot.gridY({ stroke: t.grid, strokeOpacity: 1 }),
          Plot.barY(data, { x: 'k', y: 'count', fill: t.solver.cdcl, rx2: Math.min(4, width / data.length / 4), insetLeft: 1, insetRight: 1 }),
          Plot.ruleY([0], { stroke: t.axis }),
          Plot.axisX({ label: xLabel, labelAnchor: 'center', labelArrow: 'none', tickSize: 0, fill: t.ink2 }),
          Plot.axisY({ label: 'Count', labelAnchor: 'top', labelArrow: 'none', tickSize: 0, fill: t.ink2 }),
          Plot.tip(data, Plot.pointerX({ x: 'k', y: 'count', fill: t.surface, stroke: t.axis, title: (d) => `${xLabel} ${d.k}: ${d.count.toLocaleString()}` })),
        ],
      }),
  };
}

export default function GeneratorApp() {
  const theme = useChartTheme();
  const initial = useMemo(readUrl, []);
  const [params, setParams] = useState<GeneratorParams>(initial.params);
  const [seed, setSeed] = useState(initial.seed);
  const [source, setSource] = useState<Source | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  const [batch, setBatch] = useState(20);
  const [timeLimit, setTimeLimit] = useState(10_000);
  const [settings, setSettings] = useState<SolverSettings>(DEFAULT_SOLVER_SETTINGS);
  const [solves, setSolves] = useState<Partial<Record<SolverId, SolveState>>>({});
  const [copied, setCopied] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const errors = useMemo(() => validateParams(params), [params]);
  const big = expectedClauses(params) > AUTO_LIMIT || params.clauses.mode === 'max';

  const regenerate = () => {
    if (errors.length) return;
    try {
      const g = generate(params, seed);
      setSource({ cnf: g.cnf, kind: 'generated', label: `seed ${seed}`, params, seed, clamped: g.clampedClauses });
      setGenError(null);
    } catch (e) {
      setGenError(e instanceof Error ? e.message : String(e));
    }
  };

  // Regenerate as you type (debounced) for reasonably sized instances.
  useEffect(() => {
    if (errors.length || (big && source)) return;
    const t = setTimeout(regenerate, 200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, seed]);

  // Any new formula invalidates previous solver results.
  useEffect(() => {
    setSolves((prev) => {
      for (const s of Object.values(prev)) if (s?.status === 'running') s.cancel();
      return {};
    });
  }, [source]);

  const stats = useMemo(() => (source ? instanceStats(source.cnf) : null), [source]);
  const dimacs = useMemo(
    () => (source ? toDimacs(source.cnf, source.kind === 'generated' ? provenanceComments(source.params!, source.seed!) : [`loaded from ${source.label}`]) : ''),
    [source],
  );
  const preview = useMemo(() => {
    const lines = dimacs.split('\n');
    return { text: lines.slice(0, PREVIEW_LINES).join('\n'), total: lines.length - 1 };
  }, [dimacs]);

  const charts = useMemo(() => {
    if (!source || !stats) return [];
    const n = source.cnf.numVars;
    const occ = new Array<number>(n).fill(0);
    for (const c of source.cnf.clauses) for (const l of c) occ[Math.abs(l) - 1]++;
    const maxOcc = occ.reduce((a, b) => Math.max(a, b), 0);
    const occHist = new Array<number>(maxOcc + 1).fill(0);
    for (const o of occ) occHist[o]++;
    const list = [
      histogramChart(
        'occurrences',
        'Occurrences per variable',
        `How many clauses each variable appears in (mean ${(stats.totalLiterals / Math.max(1, n)).toFixed(2)}). For uniform random k-SAT this is close to a Poisson distribution.`,
        'Occurrences',
        occHist,
        0,
      ),
    ];
    if (stats.maxWidth !== stats.minWidth) {
      list.unshift(
        histogramChart('widths', 'Clause widths', `Number of clauses with each width (mean ${stats.meanWidth.toFixed(2)}).`, 'Literals in clause', stats.widthHistogram.slice(stats.minWidth), stats.minWidth),
      );
    }
    return list;
  }, [source, stats]);

  const solve = (id: SolverId) => {
    if (!source) return;
    const { promise, cancel } = solveInWorker({
      numVars: source.cnf.numVars,
      clauses: source.cnf.clauses,
      solver: id,
      settings,
      timeLimitMs: timeLimit,
      seed: source.seed ?? source.label,
    });
    setSolves((s) => ({ ...s, [id]: { status: 'running', cancel } }));
    promise.then(
      (result) => setSolves((s) => ({ ...s, [id]: { status: 'done', result } })),
      (err: Error) => setSolves((s) => ({ ...s, [id]: err.message === 'Cancelled' ? undefined : { status: 'error', message: err.message } })),
    );
  };

  const loadFile = async (file: File) => {
    try {
      const cnf = parseDimacs(await file.text());
      setSource({ cnf, kind: 'file', label: file.name });
      setGenError(null);
    } catch (e) {
      setGenError(`Could not read ${file.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const downloadBatch = () => {
    const files: Zippable = {};
    for (let i = 0; i < batch; i++) {
      const s = `${seed}/i${i}`;
      files[`instance_${String(i).padStart(4, '0')}.cnf`] = strToU8(toDimacs(generate(params, s).cnf, provenanceComments(params, s)));
    }
    downloadBlob(`sat-lab-${batch}-instances.zip`, new Blob([zipSync(files, { level: 6 }) as BlobPart], { type: 'application/zip' }));
  };

  const fileName = source?.kind === 'file' ? source.label.replace(/\.cnf$/i, '') + '.cnf' : `random-${seed.replace(/[^\w-]+/g, '_')}.cnf`;

  return (
    <div className="gen">
      <aside className="gen__side card">
        <h2 className="gen__h">Parameters</h2>
        <GeneratorForm params={params} onChange={setParams} />
        <div className="num-field num-field--block">
          <label className="num-field__label" htmlFor="gen-seed">seed</label>
          <span className="seed">
            <input id="gen-seed" type="text" value={seed} spellCheck={false} onChange={(e) => setSeed(e.target.value)} />
            <button type="button" className="btn btn--ghost btn--icon" title="Random seed" onClick={() => setSeed(Math.random().toString(36).slice(2, 8))}>
              <Icon name="dice" size={16} />
              <span className="sr-only">Random seed</span>
            </button>
          </span>
        </div>
        <Hint>The same parameters and seed always give the same formula. Experiment instances use seeds like “phase/p3/i17”.</Hint>
        {errors.length > 0 && (
          <ul className="errors" role="alert">
            {errors.map((e) => (
              <li key={e}>
                <Icon name="warning" size={14} /> {e}
              </li>
            ))}
          </ul>
        )}
        <div className="gen__actions">
          <button type="button" className="btn btn--primary" onClick={regenerate} disabled={errors.length > 0}>
            Generate
          </button>
          <button type="button" className="btn" onClick={() => fileInput.current?.click()}>
            <Icon name="upload" size={14} /> Open .cnf
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".cnf,.dimacs,.txt"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) loadFile(f);
              e.target.value = '';
            }}
          />
        </div>
        <div className="gen__batch">
          <NumberField label="batch of" integer min={1} max={2000} value={batch} onChange={setBatch} width="7rem" />
          <button type="button" className="btn" onClick={downloadBatch} disabled={errors.length > 0}>
            <Icon name="download" size={14} /> {batch} instances (.zip)
          </button>
        </div>
        <Hint>Batch instances use the seeds “{seed}/i0”, “{seed}/i1”, … With “Up to max” modes, each instance draws its own sizes.</Hint>
      </aside>

      <main className="gen__main">
        {genError && <Callout tone="bad" title="Could not generate">{genError}</Callout>}
        {source && stats && (
          <>
            <header className="gen__head">
              <div>
                <h2>{source.kind === 'file' ? source.label : 'Random instance'}</h2>
                <p className="muted">{source.kind === 'file' ? 'Loaded from a DIMACS file' : `Generated from seed “${source.seed}”`}</p>
              </div>
            </header>
            {source.clamped ? (
              <Callout tone="warn" title={`${source.clamped.toLocaleString()} clause${source.clamped > 1 ? 's were' : ' was'} narrowed to n = ${source.cnf.numVars}`}>
                A clause holds distinct variables, so its width cannot exceed the number of variables.
              </Callout>
            ) : null}
            <div className="tiles">
              <div className="tile">
                <span className="tile__label">Variables</span>
                <span className="tile__value">{formatCount(stats.numVars)}</span>
                <span className="tile__sub">{stats.unusedVars ? `${stats.unusedVars} never used` : 'all used'}</span>
              </div>
              <div className="tile">
                <span className="tile__label">Clauses</span>
                <span className="tile__value">{formatCount(stats.numClauses)}</span>
                <span className="tile__sub">
                  {stats.unitClauses} unit · {stats.emptyClauses} empty
                </span>
              </div>
              <div className="tile">
                <span className="tile__label">Ratio m / n</span>
                <span className="tile__value">{stats.numVars ? stats.ratio.toFixed(3) : '—'}</span>
                <span className="tile__sub">3-SAT threshold ≈ 4.27</span>
              </div>
              <div className="tile">
                <span className="tile__label">Clause width</span>
                <span className="tile__value">{stats.minWidth === stats.maxWidth ? stats.minWidth : stats.meanWidth.toFixed(2)}</span>
                <span className="tile__sub">{stats.minWidth === stats.maxWidth ? 'every clause' : `mean, range ${stats.minWidth}–${stats.maxWidth}`}</span>
              </div>
              <div className="tile">
                <span className="tile__label">Pure variables</span>
                <span className="tile__value">{formatCount(stats.pureVars)}</span>
                <span className="tile__sub">appear with one sign only</span>
              </div>
            </div>

            <section className="card section">
              <header className="section__head">
                <h3>Solve this instance</h3>
                <div className="section__tools">
                  <NumberField label="time limit" integer min={1} max={600000} value={timeLimit} onChange={setTimeLimit} suffix="ms" width="9rem" />
                </div>
              </header>
              <div className="solve-grid">
                {SOLVER_ORDER.map((id) => {
                  const st = solves[id];
                  return (
                    <div key={id} className="solve-card">
                      <header>
                        <span className="legend__key legend__key--dot" style={{ ['--key' as string]: theme.solver[id] }} aria-hidden="true" />
                        <strong>{SOLVERS[id].name}</strong>
                        {st?.status === 'running' ? (
                          <button type="button" className="btn btn--sm btn--danger" onClick={st.cancel}>
                            <Icon name="stop" size={12} /> Stop
                          </button>
                        ) : (
                          <button type="button" className="btn btn--sm" onClick={() => solve(id)}>
                            <Icon name="play" size={12} /> Run
                          </button>
                        )}
                      </header>
                      {id === 'walksat' && (
                        <div className="row row--3">
                          <NumberField label="noise" min={0} max={1} step={0.05} value={settings.walksat.noise} onChange={(noise) => setSettings({ walksat: { ...settings.walksat, noise } })} />
                          <NumberField label="flips" integer min={1} value={settings.walksat.maxFlips} onChange={(maxFlips) => setSettings({ walksat: { ...settings.walksat, maxFlips } })} />
                          <NumberField label="tries" integer min={1} value={settings.walksat.maxTries} onChange={(maxTries) => setSettings({ walksat: { ...settings.walksat, maxTries } })} />
                        </div>
                      )}
                      {id === 'bruteforce' && stats.numVars > 30 && <Hint>2^{stats.numVars} assignments: expect a timeout.</Hint>}
                      {st?.status === 'running' && <p className="muted">Solving…</p>}
                      {st?.status === 'error' && <p className="errors">{st.message}</p>}
                      {st?.status === 'done' && <SolveResultView result={st.result} id={id} />}
                    </div>
                  );
                })}
              </div>
            </section>

            {charts.length > 0 && (
              <div className="chart-grid">
                {charts.map((def) => (
                  <ChartCard key={def.id} def={def} fileBase={fileName.replace(/\.cnf$/, '')} />
                ))}
              </div>
            )}

            <section className="card section">
              <header className="section__head">
                <h3>DIMACS</h3>
                <div className="section__tools">
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(dimacs);
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                      } catch {
                        /* clipboard blocked */
                      }
                    }}
                  >
                    <Icon name={copied ? 'check' : 'copy'} size={14} /> {copied ? 'Copied' : 'Copy'}
                  </button>
                  <button type="button" className="btn btn--sm btn--primary" onClick={() => downloadBlob(fileName, dimacs, 'text/plain')}>
                    <Icon name="download" size={14} /> {fileName}
                  </button>
                </div>
              </header>
              <pre className="dimacs">{preview.text}</pre>
              {preview.total > PREVIEW_LINES && (
                <p className="hint">
                  Showing the first {PREVIEW_LINES} of {preview.total.toLocaleString()} lines.
                </p>
              )}
            </section>
          </>
        )}
        {!source && !genError && (
          <div className="empty card">
            <p>{big ? 'Large instance: press Generate to build it.' : 'Generating…'}</p>
          </div>
        )}
      </main>
    </div>
  );
}

function SolveResultView({ result, id }: { result: CheckedResult; id: SolverId }) {
  const info = SOLVERS[id];
  const model = result.model ? Array.from(result.model, (v, i) => (v ? i + 1 : -(i + 1))) : null;
  return (
    <div className="solve-result">
      <p className="solve-result__line">
        <Badge tone={result.outcome === 'SAT' ? 'sat' : result.outcome === 'UNSAT' ? 'unsat' : 'unknown'}>{result.outcome}</Badge>
        <span>{formatMs(result.timeMs)}</span>
        {result.stopReason && <span className="muted">({result.stopReason})</span>}
        {result.verified === true && (
          <span className="verified">
            <Icon name="check" size={14} /> model verified
          </span>
        )}
        {result.verified === false && <Badge tone="bad">model is wrong</Badge>}
      </p>
      <dl className="kv kv--compact">
        {Object.entries(info.statLabels).map(([k, label]) => (
          <div key={k}>
            <dt>{label}</dt>
            <dd>{k === 'fractionExplored' ? `${(result.stats[k] * 100).toPrecision(3)}%` : formatCount(result.stats[k])}</dd>
          </div>
        ))}
      </dl>
      {model && (
        <details>
          <summary>Satisfying assignment</summary>
          <p className="mono model">
            {model.slice(0, 400).join(' ')}
            {model.length > 400 ? ' …' : ''}
          </p>
        </details>
      )}
    </div>
  );
}
