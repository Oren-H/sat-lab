import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { currentMode, themeFor, type ChartTheme } from '../lib/charts/theme';

// ---- Hooks --------------------------------------------------------------------

/** The chart theme, kept in sync with the site's light/dark setting. */
export function useChartTheme(): ChartTheme {
  const [mode, setMode] = useState<'light' | 'dark'>(() => currentMode());
  useEffect(() => {
    const update = () => setMode(currentMode());
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', update);
    window.addEventListener('sat-lab:theme', update);
    update();
    return () => {
      mq.removeEventListener('change', update);
      window.removeEventListener('sat-lab:theme', update);
    };
  }, []);
  return themeFor(mode);
}

/** Width of an element's content box, updated on resize. */
export function useElementWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    // Measure immediately; the observer only reports after the next rendered frame.
    setWidth(Math.floor(node.getBoundingClientRect().width));
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0].contentRect.width);
      setWidth((prev) => (Math.abs(prev - w) >= 1 ? w : prev));
    });
    ro.observe(node);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

// ---- Icons --------------------------------------------------------------------

const paths = {
  play: 'M7 4.5v15l12-7.5z',
  stop: 'M6 6h12v12H6z',
  download: 'M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19.5h14',
  table: 'M4 5h16v14H4zM4 10h16M4 14.5h16M10 10v9',
  chart: 'M4 19.5h16M7 16v-5M12 16V7M17 16v-8',
  trash: 'M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12',
  dice: 'M5 5h14v14H5zM9 9h.01M15 15h.01M15 9h.01M9 15h.01M12 12h.01',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  upload: 'M12 16V5m0 0L7.5 9.5M12 5l4.5 4.5M5 19.5h14',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  warning: 'M12 4 2.5 20h19zM12 10v4.5M12 17.5h.01',
  x: 'M6 6l12 12M18 6 6 18',
  edit: 'M5 19h3.5L19 8.5 15.5 5 5 15.5zM13.5 7l3.5 3.5',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01',
  history: 'M4 12a8 8 0 1 0 2.5-5.8M4 4v4h4M12 8v4l3 2',
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const filled = name === 'play' || name === 'stop';
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill={filled ? 'currentColor' : 'none'}
      stroke={filled ? 'none' : 'currentColor'}
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="icon"
    >
      <path d={paths[name]} />
    </svg>
  );
}

// ---- Form controls --------------------------------------------------------------

interface NumberFieldProps {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  label?: string;
  suffix?: string;
  width?: string;
  disabled?: boolean;
  'aria-label'?: string;
}

/** A number input that lets you type freely and commits only valid numbers. */
export function NumberField({ value, onChange, min, max, step, integer, label, suffix, width, disabled, ...rest }: NumberFieldProps) {
  const id = useId();
  const [text, setText] = useState(String(value));
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    if (Number(text) !== value) setText(String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const commit = (s: string) => {
    setText(s);
    const v = Number(s);
    const ok = s.trim() !== '' && Number.isFinite(v) && (!integer || Number.isInteger(v)) && (min === undefined || v >= min) && (max === undefined || v <= max);
    setInvalid(!ok);
    if (ok) onChange(v);
  };
  return (
    <span className={`num-field${invalid ? ' is-invalid' : ''}`} style={width ? { width } : undefined}>
      {label && (
        <label htmlFor={id} className="num-field__label">
          {label}
        </label>
      )}
      <input
        id={id}
        type="number"
        inputMode={integer ? 'numeric' : 'decimal'}
        value={text}
        min={min}
        max={max}
        step={step ?? (integer ? 1 : 'any')}
        disabled={disabled}
        aria-invalid={invalid}
        aria-label={rest['aria-label']}
        onChange={(e) => commit(e.target.value)}
        onBlur={() => {
          if (invalid) {
            setText(String(value));
            setInvalid(false);
          }
        }}
      />
      {suffix && <span className="num-field__suffix">{suffix}</span>}
    </span>
  );
}

interface SegmentedProps<T extends string> {
  value: T;
  options: { value: T; label: string; title?: string }[];
  onChange: (v: T) => void;
  label: string;
  size?: 'sm' | 'md';
}

export function Segmented<T extends string>({ value, options, onChange, label, size = 'md' }: SegmentedProps<T>) {
  return (
    <div className={`segmented segmented--${size}`} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          title={o.title}
          className={o.value === value ? 'is-active' : ''}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Hint({ children }: { children: ReactNode }) {
  return <p className="hint">{children}</p>;
}

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'sat' | 'unsat' | 'unknown' | 'good' | 'warn' | 'bad'; children: ReactNode }) {
  return <span className={`badge badge--${tone}`}>{children}</span>;
}

export function Callout({ tone, title, children }: { tone: 'warn' | 'bad' | 'info'; title: string; children?: ReactNode }) {
  return (
    <div className={`callout callout--${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>
      <Icon name={tone === 'info' ? 'info' : 'warning'} size={18} />
      <div>
        <strong>{title}</strong>
        {children && <div className="callout__body">{children}</div>}
      </div>
    </div>
  );
}
