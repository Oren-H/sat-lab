import { describe, expect, it } from 'vitest';
import { createRng } from '../src/lib/rng';
import { floydSample, generate, validateParams, type GeneratorParams } from '../src/lib/generator';
import { instanceStats, parseDimacs, toDimacs } from '../src/lib/cnf';

const fixed = (n: number, m: number, k: number): GeneratorParams => ({
  vars: { mode: 'fixed', value: n, min: 1 },
  clauses: { mode: 'fixed', value: m, min: 1, ratio: 4.26 },
  width: { mode: 'fixed', value: k, min: 1 },
});

describe('rng', () => {
  it('is deterministic per seed and differs across seeds', () => {
    const a = createRng('seed-1');
    const b = createRng('seed-1');
    const c = createRng('seed-2');
    const xs = Array.from({ length: 20 }, () => a.u32());
    expect(Array.from({ length: 20 }, () => b.u32())).toEqual(xs);
    expect(Array.from({ length: 20 }, () => c.u32())).not.toEqual(xs);
  });

  it('int(n) stays in range and is roughly uniform', () => {
    const rng = createRng('uniform');
    const counts = new Array(7).fill(0);
    const N = 70_000;
    for (let i = 0; i < N; i++) counts[rng.int(7)]++;
    for (const c of counts) expect(Math.abs(c - N / 7)).toBeLessThan(0.05 * (N / 7));
  });
});

describe('floydSample', () => {
  it('returns k distinct values in 1..n', () => {
    const rng = createRng('floyd');
    for (let t = 0; t < 500; t++) {
      const n = 1 + rng.int(30);
      const k = rng.int(n + 1);
      const s = floydSample(n, k, rng);
      expect(s.length).toBe(k);
      expect(new Set(s).size).toBe(k);
      for (const x of s) expect(x >= 1 && x <= n).toBe(true);
    }
  });

  it('makes every k-subset equally likely', () => {
    const rng = createRng('floyd-uniform');
    const counts = new Map<string, number>();
    const N = 60_000; // C(5,2) = 10 subsets
    for (let i = 0; i < N; i++) {
      const key = floydSample(5, 2, rng).sort().join(',');
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    expect(counts.size).toBe(10);
    for (const c of counts.values()) expect(Math.abs(c - N / 10)).toBeLessThan(0.06 * (N / 10));
  });
});

describe('generate', () => {
  it('is reproducible from the seed', () => {
    const p = fixed(30, 120, 3);
    expect(toDimacs(generate(p, 'abc').cnf)).toBe(toDimacs(generate(p, 'abc').cnf));
    expect(toDimacs(generate(p, 'abc').cnf)).not.toBe(toDimacs(generate(p, 'abd').cnf));
  });

  it('produces exactly the requested shape in fixed mode', () => {
    const { cnf } = generate(fixed(25, 100, 4), 's');
    expect(cnf.numVars).toBe(25);
    expect(cnf.clauses.length).toBe(100);
    for (const c of cnf.clauses) {
      expect(c.length).toBe(4);
      const vars = Array.from(c, Math.abs);
      expect(new Set(vars).size).toBe(4);
      expect([...vars].sort((a, b) => a - b)).toEqual(vars);
      for (const v of vars) expect(v >= 1 && v <= 25).toBe(true);
    }
  });

  it('negates about half of the literals', () => {
    const { cnf } = generate(fixed(50, 2000, 3), 'signs');
    let neg = 0;
    for (const c of cnf.clauses) for (const l of c) if (l < 0) neg++;
    expect(Math.abs(neg / 6000 - 0.5)).toBeLessThan(0.03);
  });

  it('samples within [min, max] in max mode, per clause for width', () => {
    const p: GeneratorParams = {
      vars: { mode: 'max', value: 40, min: 10 },
      clauses: { mode: 'max', value: 60, min: 5, ratio: 0 },
      width: { mode: 'max', value: 5, min: 2 },
    };
    const widths = new Set<number>();
    const ns = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const { cnf } = generate(p, `max-${i}`);
      expect(cnf.numVars >= 10 && cnf.numVars <= 40).toBe(true);
      expect(cnf.clauses.length >= 5 && cnf.clauses.length <= 60).toBe(true);
      ns.add(cnf.numVars);
      for (const c of cnf.clauses) {
        expect(c.length >= 2 && c.length <= 5).toBe(true);
        widths.add(c.length);
      }
    }
    expect(widths.size).toBe(4);
    expect(ns.size).toBeGreaterThan(20);
  });

  it('uses m = round(ratio · n) in ratio mode', () => {
    const p: GeneratorParams = { ...fixed(50, 0, 3), clauses: { mode: 'ratio', value: 0, min: 0, ratio: 4.26 } };
    expect(generate(p, 'r').cnf.clauses.length).toBe(213);
  });

  it('clamps width to n and reports it', () => {
    const g = generate(fixed(2, 10, 5), 'clamp');
    expect(g.clampedClauses).toBe(10);
    for (const c of g.cnf.clauses) expect(c.length).toBe(2);
  });

  it('handles degenerate zero sizes', () => {
    expect(generate(fixed(0, 3, 3), 'z').cnf.clauses.every((c) => c.length === 0)).toBe(true);
    expect(generate(fixed(5, 0, 3), 'z').cnf.clauses.length).toBe(0);
  });

  it('rejects invalid parameters', () => {
    expect(validateParams(fixed(-1, 3, 3)).length).toBeGreaterThan(0);
    expect(validateParams({ ...fixed(5, 5, 3), width: { mode: 'max', value: 2, min: 3 } }).length).toBeGreaterThan(0);
    expect(validateParams(fixed(10, 40, 3))).toEqual([]);
  });
});

describe('DIMACS', () => {
  it('round-trips', () => {
    const { cnf } = generate(fixed(12, 40, 3), 'dimacs');
    const text = toDimacs(cnf, ['hello']);
    const back = parseDimacs(text);
    expect(back.numVars).toBe(12);
    expect(back.clauses.map((c) => Array.from(c))).toEqual(cnf.clauses.map((c) => Array.from(c)));
  });

  it('parses multi-line clauses, comments and the SATLIB % terminator', () => {
    const cnf = parseDimacs('c x\np cnf 3 2\n1 -2\n 3 0 -1\n0\n%\n0\n');
    expect(cnf.clauses.map((c) => Array.from(c))).toEqual([[1, -2, 3], [-1]]);
  });

  it('computes instance stats', () => {
    const s = instanceStats(parseDimacs('p cnf 4 3\n1 -2 0\n-1 0\n0\n'));
    expect(s.widthHistogram).toEqual([1, 1, 1]);
    expect(s.unusedVars).toBe(2);
    expect(s.pureVars).toBe(1); // x2 only appears negated
  });
});
