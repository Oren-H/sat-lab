import type { ClauseMode, CountMode, CountParam, GeneratorParams } from '../lib/generator';
import { LIMITS } from '../lib/generator';
import type { SweepTarget } from '../lib/experiment/types';
import { Hint, NumberField, Segmented } from './ui';

interface Props {
  params: GeneratorParams;
  onChange: (p: GeneratorParams) => void;
  /** The parameter currently being swept (its value comes from the sweep). */
  sweeping?: SweepTarget | null;
}

const countModes: { value: CountMode; label: string; title: string }[] = [
  { value: 'fixed', label: 'Exact', title: 'Use exactly this number' },
  { value: 'max', label: 'Up to max', title: 'Sample uniformly between a minimum and this maximum' },
];

function CountRow({
  title,
  hint,
  param,
  max,
  onChange,
  swept,
  maxHint,
}: {
  title: string;
  hint: string;
  param: CountParam;
  max: number;
  onChange: (p: CountParam) => void;
  swept: boolean;
  maxHint: string;
}) {
  return (
    <div className="param-row">
      <div className="param-row__head">
        <span className="param-row__title">{title}</span>
        <Segmented size="sm" label={`${title} mode`} value={param.mode} options={countModes} onChange={(mode) => onChange({ ...param, mode })} />
      </div>
      <div className="param-row__inputs">
        {param.mode === 'max' && (
          <>
            <NumberField label="from" integer min={0} max={max} value={param.min} onChange={(min) => onChange({ ...param, min })} width="7.5rem" />
            <NumberField label="to" integer min={0} max={max} value={param.value} disabled={swept} onChange={(value) => onChange({ ...param, value })} width="7.5rem" />
          </>
        )}
        {param.mode === 'fixed' && (
          <NumberField aria-label={title} integer min={0} max={max} value={param.value} disabled={swept} onChange={(value) => onChange({ ...param, value })} width="9rem" />
        )}
        {swept && <span className="swept-tag">set by sweep</span>}
      </div>
      <Hint>{param.mode === 'max' ? maxHint : hint}</Hint>
    </div>
  );
}

export default function GeneratorForm({ params, onChange, sweeping = null }: Props) {
  const c = params.clauses;
  const clauseModes: { value: ClauseMode; label: string; title: string }[] = [
    ...countModes,
    { value: 'ratio', label: 'Ratio m/n', title: 'Set m = round(ratio × n)' },
  ];
  const sweptClauses = sweeping === 'clauses';
  const approxM =
    params.vars.mode === 'fixed'
      ? `${Math.round(c.ratio * params.vars.value).toLocaleString()} clauses at n = ${params.vars.value}`
      : `m = round(${c.ratio} × n) for each sampled n`;

  return (
    <div className="param-grid">
      <CountRow
        title="Variables"
        param={params.vars}
        max={LIMITS.maxVars}
        swept={sweeping === 'vars'}
        onChange={(vars) => onChange({ ...params, vars })}
        hint="Number of Boolean variables n."
        maxHint="n is drawn uniformly from this range, once per instance."
      />

      <div className="param-row">
        <div className="param-row__head">
          <span className="param-row__title">Clauses</span>
          <Segmented size="sm" label="Clauses mode" value={c.mode} options={clauseModes} onChange={(mode) => onChange({ ...params, clauses: { ...c, mode } })} />
        </div>
        <div className="param-row__inputs">
          {c.mode === 'ratio' && (
            <NumberField aria-label="Clause-to-variable ratio" min={0} max={LIMITS.maxRatio} value={c.ratio} disabled={sweptClauses} onChange={(ratio) => onChange({ ...params, clauses: { ...c, ratio } })} width="9rem" suffix="× n" />
          )}
          {c.mode === 'fixed' && (
            <NumberField aria-label="Clauses" integer min={0} max={LIMITS.maxClauses} value={c.value} disabled={sweptClauses} onChange={(value) => onChange({ ...params, clauses: { ...c, value } })} width="9rem" />
          )}
          {c.mode === 'max' && (
            <>
              <NumberField label="from" integer min={0} max={LIMITS.maxClauses} value={c.min} onChange={(min) => onChange({ ...params, clauses: { ...c, min } })} width="7.5rem" />
              <NumberField label="to" integer min={0} max={LIMITS.maxClauses} value={c.value} disabled={sweptClauses} onChange={(value) => onChange({ ...params, clauses: { ...c, value } })} width="7.5rem" />
            </>
          )}
          {sweptClauses && <span className="swept-tag">set by sweep</span>}
        </div>
        <Hint>
          {c.mode === 'ratio'
            ? sweptClauses
              ? 'm = round(ratio × n), with the ratio taken from the sweep.'
              : `${approxM}. The 3-SAT threshold is near 4.27.`
            : c.mode === 'max'
              ? 'm is drawn uniformly from this range, once per instance.'
              : 'Number of clauses m.'}
        </Hint>
      </div>

      <CountRow
        title="Clause width"
        param={params.width}
        max={LIMITS.maxWidth}
        swept={sweeping === 'width'}
        onChange={(width) => onChange({ ...params, width })}
        hint="Distinct variables per clause, k (3 for 3-SAT). Clamped to n."
        maxHint="Each clause draws its own width from this range. Width 0 means an empty, unsatisfiable clause."
      />
    </div>
  );
}
