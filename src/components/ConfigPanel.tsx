import { useMemo } from 'react';
import { autoName, experimentPoints, sweepLabel, sweepsRatio, validateConfig } from '../lib/experiment/plan';
import { PRESETS } from '../lib/experiment/presets';
import { formatMs } from '../lib/experiment/stats';
import type { ExperimentConfig, SweepTarget } from '../lib/experiment/types';
import { SOLVERS, SOLVER_ORDER, type SolverId } from '../lib/solvers/types';
import GeneratorForm from './GeneratorForm';
import { Hint, Icon, NumberField, Segmented, useChartTheme } from './ui';

interface Props {
  config: ExperimentConfig;
  onChange: (c: ExperimentConfig) => void;
  onRun: () => void;
  running: boolean;
  maxWorkers: number;
}

const SOLVER_BLURB: Record<SolverId, string> = {
  cdcl: 'Unit propagation, 1-UIP clause learning, backjumping. Fixed variable order, no restarts.',
  walksat: 'Local search: flip variables in a random falsified clause. Finds models; cannot prove UNSAT.',
  bruteforce: 'Tries all 2ⁿ assignments in order. Exact, and exponential in n.',
};

function preview(values: (number | null)[]): string {
  const xs = values.filter((v): v is number => v !== null);
  if (xs.length <= 6) return xs.join(', ');
  return `${xs.slice(0, 3).join(', ')}, …, ${xs.slice(-2).join(', ')}`;
}

export default function ConfigPanel({ config, onChange, onRun, running, maxWorkers }: Props) {
  const theme = useChartTheme();
  const errors = useMemo(() => validateConfig(config), [config]);
  const points = useMemo(() => experimentPoints(config), [config]);
  const set = <K extends keyof ExperimentConfig>(key: K, value: ExperimentConfig[K]) => onChange({ ...config, [key]: value });
  const s = config.sweep;
  const ratio = sweepsRatio(s, config.generator);
  const instances = points.length * config.instancesPerPoint;
  const runs = instances * config.solvers.length;
  const worstCase = (runs * config.timeLimitMs) / Math.max(1, config.workers);

  const sweepTargets: { value: SweepTarget; label: string }[] = [
    { value: 'vars', label: 'Variables' },
    { value: 'clauses', label: config.generator.clauses.mode === 'ratio' ? 'Ratio m/n' : 'Clauses' },
    { value: 'width', label: 'Width' },
  ];

  const toggleSolver = (id: SolverId, on: boolean) => {
    const next = on ? [...config.solvers, id] : config.solvers.filter((x) => x !== id);
    set('solvers', SOLVER_ORDER.filter((x) => next.includes(x)));
  };

  return (
    <form
      className="config"
      onSubmit={(e) => {
        e.preventDefault();
        if (!errors.length && !running) onRun();
      }}
    >
      <section className="config__section">
        <label className="select select--block">
          <span>Start from a preset</span>
          <select
            value=""
            onChange={(e) => {
              const p = PRESETS.find((x) => x.id === e.target.value);
              if (p) onChange({ ...structuredClone(p.config), name: '', workers: config.workers });
            }}
          >
            <option value="" disabled>
              Choose an experiment…
            </option>
            {PRESETS.map((p) => (
              <option key={p.id} value={p.id}>{p.title}</option>
            ))}
          </select>
        </label>
      </section>

      <section className="config__section">
        <h3 className="config__h">
          <span className="step">1</span> Random instances
        </h3>
        <GeneratorForm params={config.generator} onChange={(generator) => set('generator', generator)} sweeping={s.enabled ? s.target : null} />
      </section>

      <section className="config__section">
        <h3 className="config__h">
          <span className="step">2</span> Sweep
          <label className="switch">
            <input type="checkbox" checked={s.enabled} onChange={(e) => set('sweep', { ...s, enabled: e.target.checked })} />
            <span className="switch__track" aria-hidden="true" />
            <span className="sr-only">Sweep a parameter</span>
          </label>
        </h3>
        {s.enabled ? (
          <>
            <Segmented label="Parameter to sweep" value={s.target} options={sweepTargets} onChange={(target) => set('sweep', { ...s, target })} />
            <div className="row row--3">
              <NumberField label="from" min={0} integer={!ratio} value={s.from} onChange={(from) => set('sweep', { ...s, from })} />
              <NumberField label="to" min={0} integer={!ratio} value={s.to} onChange={(to) => set('sweep', { ...s, to })} />
              <NumberField label="step" min={ratio ? 0.001 : 1} integer={!ratio} value={s.step} onChange={(step) => set('sweep', { ...s, step })} />
            </div>
            <Hint>
              {points.length} point{points.length === 1 ? '' : 's'} of {sweepLabel(s.target, config.generator).toLowerCase()}: {preview(points)}
            </Hint>
          </>
        ) : (
          <Hint>Off: every instance uses the parameters above. Turn on to vary one parameter across a range.</Hint>
        )}
      </section>

      <section className="config__section">
        <h3 className="config__h">
          <span className="step">3</span> Solvers
        </h3>
        <div className="solver-list">
          {SOLVER_ORDER.map((id) => {
            const on = config.solvers.includes(id);
            return (
              <div key={id} className={`solver-option${on ? ' is-on' : ''}`}>
                <label className="solver-option__main">
                  <input type="checkbox" checked={on} onChange={(e) => toggleSolver(id, e.target.checked)} />
                  <span className="legend__key legend__key--dot" style={{ ['--key' as string]: theme.solver[id] }} aria-hidden="true" />
                  <span>
                    <strong>{SOLVERS[id].name}</strong>
                    <span className="solver-option__blurb">{SOLVER_BLURB[id]}</span>
                  </span>
                </label>
                {id === 'walksat' && on && (
                  <div className="row row--3 solver-option__settings">
                    <NumberField
                      label="noise p"
                      min={0}
                      max={1}
                      step={0.05}
                      value={config.solverSettings.walksat.noise}
                      onChange={(noise) => set('solverSettings', { walksat: { ...config.solverSettings.walksat, noise } })}
                    />
                    <NumberField
                      label="flips / try"
                      integer
                      min={1}
                      value={config.solverSettings.walksat.maxFlips}
                      onChange={(maxFlips) => set('solverSettings', { walksat: { ...config.solverSettings.walksat, maxFlips } })}
                    />
                    <NumberField
                      label="tries"
                      integer
                      min={1}
                      value={config.solverSettings.walksat.maxTries}
                      onChange={(maxTries) => set('solverSettings', { walksat: { ...config.solverSettings.walksat, maxTries } })}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="config__section">
        <h3 className="config__h">
          <span className="step">4</span> Run
        </h3>
        <div className="row row--2">
          <NumberField label={s.enabled ? 'instances per point' : 'instances'} integer min={1} max={5000} value={config.instancesPerPoint} onChange={(v) => set('instancesPerPoint', v)} />
          <NumberField label="time limit per run" min={1} max={600000} integer value={config.timeLimitMs} onChange={(v) => set('timeLimitMs', v)} suffix="ms" />
        </div>
        <div className="row row--2">
          <span className="num-field">
            <label className="num-field__label" htmlFor="seed">seed</label>
            <span className="seed">
              <input id="seed" type="text" value={config.seed} spellCheck={false} onChange={(e) => set('seed', e.target.value)} />
              <button type="button" className="btn btn--ghost btn--icon" title="Random seed" onClick={() => set('seed', Math.random().toString(36).slice(2, 8))}>
                <Icon name="dice" size={16} />
                <span className="sr-only">Random seed</span>
              </button>
            </span>
          </span>
          <NumberField label="parallel workers" integer min={1} max={maxWorkers} value={config.workers} onChange={(v) => set('workers', v)} />
        </div>
        <Hint>The seed fixes every instance, so the same configuration always produces the same formulas. Use 1 worker for the least noisy timings.</Hint>
        <label className="num-field num-field--block">
          <span className="num-field__label">name (optional)</span>
          <input type="text" value={config.name} placeholder={autoName(config)} onChange={(e) => set('name', e.target.value)} />
        </label>
      </section>

      <div className="config__footer">
        {errors.length > 0 ? (
          <ul className="errors" role="alert">
            {errors.slice(0, 4).map((e) => (
              <li key={e}>
                <Icon name="warning" size={14} /> {e}
              </li>
            ))}
          </ul>
        ) : (
          <p className="estimate">
            <strong>{instances.toLocaleString()}</strong> instance{instances === 1 ? '' : 's'} × {config.solvers.length} solver{config.solvers.length === 1 ? '' : 's'} = <strong>{runs.toLocaleString()}</strong> runs
            <span className="muted"> · at most {formatMs(worstCase)} if every run hits the limit</span>
          </p>
        )}
        <button type="submit" className="btn btn--primary btn--block" disabled={errors.length > 0 || running}>
          <Icon name="play" size={14} /> {running ? 'Running…' : 'Run experiment'}
        </button>
      </div>
    </form>
  );
}
