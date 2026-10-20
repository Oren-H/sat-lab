/**
 * Random CNF generation.
 *
 * The model is the classic *fixed clause-length* model of random k-SAT
 * (Mitchell, Selman & Levesque, 1992), generalised so that each of the three
 * size parameters — number of variables n, number of clauses m and clause
 * width k — is either a fixed number or a maximum to sample from.
 *
 * Exact sampling procedure, in RNG-draw order (this is what makes a seed
 * reproducible):
 *   1. n  ← vars.value, or uniform on {vars.min … vars.value} in "max" mode.
 *   2. m  ← clauses.value; uniform on {clauses.min … clauses.value} in "max"
 *          mode; or round(ratio · n) in "ratio" mode.
 *   3. For each clause j = 1 … m, independently:
 *        a. k_j ← width.value, or uniform on {width.min … width.value} in
 *           "max" mode (sampled per clause). Clamped to n, since a clause
 *           holds k_j *distinct* variables.
 *        b. Choose a uniformly random k_j-subset of {1 … n} with Robert
 *           Floyd's algorithm.
 *        c. Sort the chosen variables ascending, then negate each one
 *           independently with probability 1/2 (one fair coin per variable).
 * Clauses are drawn with replacement, so a formula may contain the same
 * clause twice — exactly as in the textbook model.
 */

import { createRng, type Rng } from './rng';
import type { CNF } from './cnf';

export type CountMode = 'fixed' | 'max';
export type ClauseMode = CountMode | 'ratio';

export interface CountParam {
  mode: CountMode;
  /** The exact value ("fixed") or the inclusive maximum ("max"). */
  value: number;
  /** Inclusive lower bound used only in "max" mode. */
  min: number;
}

export interface ClauseParam {
  mode: ClauseMode;
  value: number;
  min: number;
  /** Clause-to-variable ratio α used only in "ratio" mode: m = round(α · n). */
  ratio: number;
}

export interface GeneratorParams {
  vars: CountParam;
  clauses: ClauseParam;
  width: CountParam;
}

export interface GeneratedInstance {
  cnf: CNF;
  seed: string;
  /** Clauses whose sampled width exceeded n and was clamped down to n. */
  clampedClauses: number;
}

export const LIMITS = {
  maxVars: 100_000,
  maxClauses: 2_000_000,
  maxWidth: 1_000,
  maxRatio: 1_000,
} as const;

export const DEFAULT_PARAMS: GeneratorParams = {
  vars: { mode: 'fixed', value: 20, min: 1 },
  clauses: { mode: 'ratio', value: 85, min: 1, ratio: 4.26 },
  width: { mode: 'fixed', value: 3, min: 1 },
};

/** Human-readable problems with a parameter set (empty when valid). */
export function validateParams(p: GeneratorParams): string[] {
  const errors: string[] = [];
  const checkInt = (label: string, x: number, lo: number, hi: number) => {
    if (!Number.isInteger(x) || x < lo || x > hi) errors.push(`${label} must be an integer between ${lo} and ${hi}.`);
  };
  checkInt('Variables', p.vars.value, 0, LIMITS.maxVars);
  if (p.vars.mode === 'max') {
    checkInt('Minimum variables', p.vars.min, 0, LIMITS.maxVars);
    if (p.vars.min > p.vars.value) errors.push('Minimum variables cannot exceed the maximum.');
  }
  if (p.clauses.mode === 'ratio') {
    if (!Number.isFinite(p.clauses.ratio) || p.clauses.ratio < 0 || p.clauses.ratio > LIMITS.maxRatio) {
      errors.push(`Clause ratio must be between 0 and ${LIMITS.maxRatio}.`);
    }
  } else {
    checkInt('Clauses', p.clauses.value, 0, LIMITS.maxClauses);
    if (p.clauses.mode === 'max') {
      checkInt('Minimum clauses', p.clauses.min, 0, LIMITS.maxClauses);
      if (p.clauses.min > p.clauses.value) errors.push('Minimum clauses cannot exceed the maximum.');
    }
  }
  checkInt('Clause width', p.width.value, 0, LIMITS.maxWidth);
  if (p.width.mode === 'max') {
    checkInt('Minimum clause width', p.width.min, 0, LIMITS.maxWidth);
    if (p.width.min > p.width.value) errors.push('Minimum clause width cannot exceed the maximum.');
  }
  return errors;
}

function sampleCount(p: CountParam, rng: Rng): number {
  return p.mode === 'fixed' ? p.value : rng.range(p.min, p.value);
}

/**
 * Floyd's algorithm: a uniformly random k-subset of {1 … n} using exactly k
 * RNG draws. Returned in insertion order (callers sort it).
 *
 * For j = n−k+1 … n, draw t uniformly from {1 … j}; insert t unless it is
 * already chosen, in which case insert j (which cannot be chosen yet, because
 * every earlier draw was ≤ j − 1). Every k-subset ends up equally likely.
 */
export function floydSample(n: number, k: number, rng: Rng): number[] {
  const chosen = new Set<number>();
  const out: number[] = [];
  for (let j = n - k + 1; j <= n; j++) {
    const t = rng.range(1, j);
    const pick = chosen.has(t) ? j : t;
    chosen.add(pick);
    out.push(pick);
  }
  return out;
}

/** Generate one random CNF instance. Deterministic in (params, seed). */
export function generate(params: GeneratorParams, seed: string): GeneratedInstance {
  const errors = validateParams(params);
  if (errors.length) throw new Error(errors.join(' '));
  const rng = createRng(seed);

  const n = sampleCount(params.vars, rng);
  const m =
    params.clauses.mode === 'ratio'
      ? Math.round(params.clauses.ratio * n)
      : sampleCount(params.clauses as CountParam, rng); // mode is 'fixed' or 'max' here
  if (m > LIMITS.maxClauses) throw new Error(`Instance would have ${m} clauses (limit ${LIMITS.maxClauses}).`);

  const clauses: Int32Array[] = new Array(m);
  let clampedClauses = 0;
  for (let j = 0; j < m; j++) {
    let k = sampleCount(params.width, rng);
    if (k > n) {
      k = n;
      clampedClauses++;
    }
    const vars = floydSample(n, k, rng).sort((a, b) => a - b);
    const clause = new Int32Array(k);
    for (let i = 0; i < k; i++) clause[i] = rng.bit() ? -vars[i] : vars[i];
    clauses[j] = clause;
  }
  return { cnf: { numVars: n, clauses }, seed, clampedClauses };
}

/** Short description of a parameter set, e.g. "n=20 · m=4.26n · k=3". */
export function describeParams(p: GeneratorParams): string {
  const count = (name: string, c: CountParam) =>
    c.mode === 'fixed' ? `${name}=${c.value}` : `${name}∈[${c.min},${c.value}]`;
  const clauses =
    p.clauses.mode === 'ratio'
      ? `m=${p.clauses.ratio}·n`
      : p.clauses.mode === 'fixed'
        ? `m=${p.clauses.value}`
        : `m∈[${p.clauses.min},${p.clauses.value}]`;
  return `${count('n', p.vars)} · ${clauses} · ${count('k', p.width)}`;
}

/** Comment lines describing how an instance was generated (for DIMACS headers). */
export function provenanceComments(p: GeneratorParams, seed: string): string[] {
  return [
    'generated by SAT Lab (random fixed-clause-length model)',
    `params ${describeParams(p)}`,
    `params-json ${JSON.stringify(p)}`,
    `seed ${seed}`,
  ];
}
