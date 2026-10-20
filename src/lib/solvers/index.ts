import { normalize, satisfies, type CNF } from '../cnf';
import { solveBruteForce } from './bruteforce';
import { solveCDCL } from './cdcl';
import { solveWalkSAT } from './walksat';
import type { SolveResult, SolverId } from './types';

export * from './types';
export { solveBruteForce, solveCDCL, solveWalkSAT };

export interface SolverSettings {
  walksat: { noise: number; maxFlips: number; maxTries: number };
}

export const DEFAULT_SOLVER_SETTINGS: SolverSettings = {
  walksat: { noise: 0.5, maxFlips: 100_000, maxTries: 10 },
};

export interface CheckedResult extends SolveResult {
  /** For SAT answers: was the returned model re-checked against the formula and found correct? */
  verified: boolean | null;
}

/**
 * Run one solver on a formula and independently verify any model it returns.
 * `seed` drives WalkSAT's randomness (the other two solvers are deterministic).
 */
export function runSolver(
  id: SolverId,
  cnf: CNF,
  timeLimitMs: number,
  settings: SolverSettings,
  seed: string,
): CheckedResult {
  const clean = normalize(cnf).cnf;
  let result: SolveResult;
  switch (id) {
    case 'cdcl':
      result = solveCDCL(clean, { timeLimitMs });
      break;
    case 'bruteforce':
      result = solveBruteForce(clean, { timeLimitMs });
      break;
    case 'walksat':
      result = solveWalkSAT(clean, { timeLimitMs, ...settings.walksat, seed: `${seed}#walksat` });
      break;
  }
  const verified = result.outcome === 'SAT' ? !!result.model && satisfies(cnf, result.model) : null;
  return { ...result, verified };
}
