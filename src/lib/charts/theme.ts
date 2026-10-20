/**
 * Chart colour tokens. Solver colours are categorical slots 1–3 of the
 * validated reference palette (blue, orange, aqua), which pass every
 * colour-vision-deficiency check pairwise in both light and dark mode.
 * Each solver keeps its colour in every chart, whichever solvers are shown.
 */

import type { SolverId } from '../solvers/types';
import type { Truth } from '../experiment/stats';

export interface ChartTheme {
  mode: 'light' | 'dark';
  surface: string;
  ink: string;
  ink2: string;
  muted: string;
  grid: string;
  axis: string;
  font: string;
  solver: Record<SolverId, string>;
  truth: Record<Truth, string>;
}

const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

export const LIGHT: ChartTheme = {
  mode: 'light',
  surface: '#fcfcfb',
  ink: '#0b0b0b',
  ink2: '#52514e',
  muted: '#898781',
  grid: '#e1e0d9',
  axis: '#c3c2b7',
  font: FONT,
  solver: { cdcl: '#2a78d6', walksat: '#eb6834', bruteforce: '#1baf7a' },
  truth: { SAT: '#008300', UNSAT: '#6250d6', UNKNOWN: '#a8a69f', CONFLICT: '#d03b3b' },
};

export const DARK: ChartTheme = {
  mode: 'dark',
  surface: '#1a1a19',
  ink: '#f0efec',
  ink2: '#c3c2b7',
  muted: '#898781',
  grid: '#2c2c2a',
  axis: '#383835',
  font: FONT,
  solver: { cdcl: '#3987e5', walksat: '#d95926', bruteforce: '#199e70' },
  truth: { SAT: '#008300', UNSAT: '#9085e9', UNKNOWN: '#6b6a65', CONFLICT: '#d03b3b' },
};

export function currentMode(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light';
  const forced = document.documentElement.dataset.theme;
  if (forced === 'light' || forced === 'dark') return forced;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export const themeFor = (mode: 'light' | 'dark') => (mode === 'dark' ? DARK : LIGHT);
