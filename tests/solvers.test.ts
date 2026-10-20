import { describe, expect, it } from 'vitest';
import { generate, type GeneratorParams } from '../src/lib/generator';
import { parseDimacs, satisfies, type CNF } from '../src/lib/cnf';
import { DEFAULT_SOLVER_SETTINGS, runSolver, solveBruteForce, solveCDCL, solveWalkSAT } from '../src/lib/solvers';
import { createRng } from '../src/lib/rng';

const LIMIT = { timeLimitMs: 10_000 };
// Small flip budgets keep WalkSAT quick on the UNSAT instances, where it can only give up.
const QUICK = { walksat: { noise: 0.5, maxFlips: 2_000, maxTries: 3 } };

/** Pigeonhole principle: p pigeons in h holes, UNSAT when p > h. */
function pigeonhole(p: number, h: number): CNF {
  const v = (i: number, j: number) => i * h + j + 1;
  const clauses: number[][] = [];
  for (let i = 0; i < p; i++) clauses.push(Array.from({ length: h }, (_, j) => v(i, j)));
  for (let j = 0; j < h; j++)
    for (let a = 0; a < p; a++) for (let b = a + 1; b < p; b++) clauses.push([-v(a, j), -v(b, j)]);
  return { numVars: p * h, clauses: clauses.map((c) => Int32Array.from(c)) };
}

describe('known formulas', () => {
  const empty: CNF = { numVars: 3, clauses: [] };
  const emptyClause = parseDimacs('p cnf 2 2\n1 2 0\n0\n');
  const contradiction = parseDimacs('p cnf 1 2\n1 0\n-1 0\n');

  it('handles the empty formula and empty clauses', () => {
    for (const solve of [solveCDCL, solveBruteForce]) {
      expect(solve(empty, LIMIT).outcome).toBe('SAT');
      expect(solve(emptyClause, LIMIT).outcome).toBe('UNSAT');
      expect(solve(contradiction, LIMIT).outcome).toBe('UNSAT');
    }
    const ws = { ...LIMIT, ...DEFAULT_SOLVER_SETTINGS.walksat, seed: 'w' };
    expect(solveWalkSAT(empty, ws).outcome).toBe('SAT');
    expect(solveWalkSAT(emptyClause, ws)).toMatchObject({ outcome: 'UNKNOWN', stopReason: 'empty-clause' });
    expect(solveWalkSAT(contradiction, { ...ws, maxFlips: 100, maxTries: 2 })).toMatchObject({
      outcome: 'UNKNOWN',
      stopReason: 'flip-limit',
    });
  });

  it('proves pigeonhole formulas UNSAT', () => {
    expect(solveCDCL(pigeonhole(5, 4), LIMIT).outcome).toBe('UNSAT');
    expect(solveBruteForce(pigeonhole(4, 3), LIMIT).outcome).toBe('UNSAT');
    const sat = solveCDCL(pigeonhole(4, 4), LIMIT);
    expect(sat.outcome).toBe('SAT');
    expect(satisfies(pigeonhole(4, 4), sat.model!)).toBe(true);
  });

  it('brute force enumerates in counting order', () => {
    // Only x1 = x2 = x3 = true satisfies this; that is assignment #8 (binary 111).
    const r = solveBruteForce(parseDimacs('p cnf 3 3\n1 0\n2 0\n3 0\n'), LIMIT);
    expect(r.outcome).toBe('SAT');
    expect(r.stats.assignments).toBe(8);
    expect(Array.from(r.model!)).toEqual([1, 1, 1]);
  });

  it('times out instead of running forever', () => {
    const r = solveBruteForce(pigeonhole(8, 7), { timeLimitMs: 50 });
    expect(r).toMatchObject({ outcome: 'UNKNOWN', stopReason: 'timeout' });
    expect(r.timeMs).toBeLessThan(1000);
  });
});

describe('random instances: solvers agree', () => {
  it('CDCL and brute force agree, and every model checks out', () => {
    const rng = createRng('agree');
    let sat = 0;
    let unsat = 0;
    for (let t = 0; t < 600; t++) {
      const n = 1 + rng.int(12);
      const p: GeneratorParams = {
        vars: { mode: 'fixed', value: n, min: 1 },
        clauses: { mode: 'ratio', value: 0, min: 0, ratio: 1 + rng.next() * 7 },
        width: { mode: 'max', value: 1 + rng.int(5), min: 1 },
      };
      const seed = `agree-${t}`;
      const { cnf } = generate(p, seed);
      const bf = runSolver('bruteforce', cnf, 10_000, DEFAULT_SOLVER_SETTINGS, seed);
      const cd = runSolver('cdcl', cnf, 10_000, DEFAULT_SOLVER_SETTINGS, seed);
      const ws = runSolver('walksat', cnf, 10_000, QUICK, seed);
      expect(cd.outcome, `instance ${seed}`).toBe(bf.outcome);
      if (bf.outcome === 'SAT') {
        sat++;
        expect(bf.verified).toBe(true);
        expect(cd.verified).toBe(true);
        expect(ws.outcome).toBe('SAT'); // tiny satisfiable instances: WalkSAT should always succeed
        expect(ws.verified).toBe(true);
      } else {
        unsat++;
        expect(ws.outcome).toBe('UNKNOWN');
      }
    }
    expect(sat).toBeGreaterThan(50);
    expect(unsat).toBeGreaterThan(50);
  });

  it('CDCL handles larger 3-SAT instances near the threshold', () => {
    let solved = 0;
    for (let t = 0; t < 20; t++) {
      const seed = `big-${t}`;
      const { cnf } = generate(
        {
          vars: { mode: 'fixed', value: 75, min: 1 },
          clauses: { mode: 'ratio', value: 0, min: 0, ratio: 4.26 },
          width: { mode: 'fixed', value: 3, min: 1 },
        },
        seed,
      );
      const cd = runSolver('cdcl', cnf, 20_000, DEFAULT_SOLVER_SETTINGS, seed);
      expect(cd.outcome).not.toBe('UNKNOWN');
      if (cd.outcome === 'SAT') expect(cd.verified).toBe(true);
      else {
        const ws = runSolver('walksat', cnf, 2000, QUICK, seed);
        expect(ws.outcome).toBe('UNKNOWN');
      }
      solved++;
    }
    expect(solved).toBe(20);
  });
});
