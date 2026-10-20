import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ChartDef, LegendItem } from '../lib/charts/builders';
import { chartToSvg, svgToPng } from '../lib/charts/export';
import { LIGHT } from '../lib/charts/theme';
import { downloadBlob, toCsv } from '../lib/experiment/export';
import { Icon, useChartTheme, useElementWidth } from './ui';

// ---- Registry: lets the results view export every visible chart at once ----

type Exporter = () => { name: string; svg: string };
type Registry = { register: (id: string, fn: Exporter) => () => void };
export const ChartRegistryContext = createContext<Registry | null>(null);

export function useChartRegistry() {
  const map = useRef(new Map<string, Exporter>());
  const registry = useMemo<Registry>(
    () => ({
      register: (id, fn) => {
        map.current.set(id, fn);
        return () => {
          if (map.current.get(id) === fn) map.current.delete(id);
        };
      },
    }),
    [],
  );
  const exportAll = useCallback(() => [...map.current.values()].map((fn) => fn()), []);
  return { registry, exportAll };
}

// ---- Legend ---------------------------------------------------------------------

export function Legend({ items }: { items: LegendItem[] }) {
  if (!items.length) return null;
  return (
    <ul className="legend" aria-label="Legend">
      {items.map((item) => (
        <li key={item.label}>
          <span className={`legend__key legend__key--${item.shape}`} style={{ ['--key' as string]: item.color }} aria-hidden="true" />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

// ---- Card -------------------------------------------------------------------------

const MAX_TABLE_ROWS = 400;

interface Props {
  def: ChartDef;
  fileBase: string;
  controls?: ReactNode;
  wide?: boolean;
}

export default function ChartCard({ def, fileBase, controls, wide }: Props) {
  const theme = useChartTheme();
  const [plotRef, width] = useElementWidth<HTMLDivElement>();
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const [error, setError] = useState<string | null>(null);
  const registry = useContext(ChartRegistryContext);
  const name = `${fileBase}-${def.id}`;

  useEffect(() => {
    const node = plotRef.current;
    if (!node || view !== 'chart' || width < 50) return;
    try {
      node.replaceChildren(def.render(theme, width));
      setError(null);
    } catch (err) {
      console.error(err);
      setError(err instanceof Error ? err.message : String(err));
      node.replaceChildren();
    }
  }, [def, theme, width, view, plotRef]);

  useEffect(() => registry?.register(def.id, () => ({ name: def.id, svg: chartToSvg(def, LIGHT).svg })), [def, registry]);

  const downloadSvg = () => downloadBlob(`${name}.svg`, chartToSvg(def, LIGHT).svg, 'image/svg+xml');
  const downloadPng = async () => downloadBlob(`${name}.png`, await svgToPng(chartToSvg(def, LIGHT, 1100)));
  const downloadCsv = () => downloadBlob(`${name}.csv`, toCsv(def.table.columns, def.table.rows), 'text/csv');

  const rows = def.table.rows;
  return (
    <section className={`card chart-card${wide ? ' chart-card--wide' : ''}`} aria-label={def.title}>
      <header className="chart-card__head">
        <div>
          <h3>{def.title}</h3>
          <p className="chart-card__sub">{def.subtitle}</p>
        </div>
        <div className="chart-card__tools">
          <div className="segmented segmented--sm" role="radiogroup" aria-label="View">
            <button type="button" role="radio" aria-checked={view === 'chart'} className={view === 'chart' ? 'is-active' : ''} onClick={() => setView('chart')} title="Chart">
              <Icon name="chart" size={14} />
            </button>
            <button type="button" role="radio" aria-checked={view === 'table'} className={view === 'table' ? 'is-active' : ''} onClick={() => setView('table')} title="Table">
              <Icon name="table" size={14} />
            </button>
          </div>
          <details className="menu">
            <summary className="btn btn--ghost btn--sm" title="Download this chart">
              <Icon name="download" size={14} />
              <span className="sr-only">Download</span>
            </summary>
            <div className="menu__list" role="menu">
              <button type="button" role="menuitem" onClick={downloadSvg}>SVG (vector)</button>
              <button type="button" role="menuitem" onClick={downloadPng}>PNG (2×)</button>
              <button type="button" role="menuitem" onClick={downloadCsv}>CSV (chart data)</button>
            </div>
          </details>
        </div>
      </header>
      {controls && <div className="chart-card__controls">{controls}</div>}
      <Legend items={def.legend(theme)} />
      {error && view === 'chart' && <p className="chart-card__error">Could not draw this chart: {error}</p>}
      {/* Plot owns this node's children; React must never render into it. Kept mounted so its width stays observed. */}
      <div className="chart-card__plot" ref={plotRef} hidden={view !== 'chart'} />
      {view === 'table' && (
        <div className="table-wrap chart-card__table">
          <table className="data-table">
            <thead>
              <tr>
                {def.table.columns.map((c) => (
                  <th key={c} scope="col">{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, MAX_TABLE_ROWS).map((r, i) => (
                <tr key={i}>
                  {r.map((v, j) => (
                    <td key={j}>{v === null || (typeof v === 'number' && !Number.isFinite(v)) ? '—' : typeof v === 'number' ? Number(v.toPrecision(6)).toLocaleString('en-US') : v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > MAX_TABLE_ROWS && (
            <p className="hint">
              Showing {MAX_TABLE_ROWS} of {rows.length.toLocaleString()} rows. <button type="button" className="link" onClick={downloadCsv}>Download all as CSV</button>.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
