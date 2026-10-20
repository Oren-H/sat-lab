import { DEFAULT_SOLVER_SETTINGS } from '../solvers';
import type { ExperimentConfig } from './types';

export interface Preset {
  id: string;
  title: string;
  blurb: string;
  config: Omit<ExperimentConfig, 'workers' | 'name'>;
}

const k3 = { mode: 'fixed', value: 3, min: 1 } as const;

export const PRESETS: Preset[] = [
  {
    id: 'phase-transition',
    title: 'The 3-SAT phase transition',
    blurb:
      'Sweep the clause-to-variable ratio from 2 to 7 at n = 20. Satisfiability collapses from ~100% to ~0% around m/n ≈ 4.26, and CDCL works hardest right there.',
    config: {
      generator: {
        vars: { mode: 'fixed', value: 20, min: 1 },
        clauses: { mode: 'ratio', value: 85, min: 1, ratio: 4.26 },
        width: { ...k3 },
      },
      sweep: { enabled: true, target: 'clauses', from: 2, to: 7, step: 0.25 },
      instancesPerPoint: 40,
      solvers: ['cdcl', 'walksat'],
      solverSettings: { walksat: { noise: 0.5, maxFlips: 20_000, maxTries: 5 } },
      timeLimitMs: 2_000,
      seed: 'phase',
    },
  },
  {
    id: 'easy-hard-easy',
    title: 'Easy–hard–easy for CDCL',
    blurb:
      'Same sweep at n = 75 with CDCL alone. Under-constrained formulas fall to the first guesses, over-constrained ones die after a few conflicts; the hard ones sit at the threshold.',
    config: {
      generator: {
        vars: { mode: 'fixed', value: 75, min: 1 },
        clauses: { mode: 'ratio', value: 320, min: 1, ratio: 4.26 },
        width: { ...k3 },
      },
      sweep: { enabled: true, target: 'clauses', from: 2, to: 8, step: 0.25 },
      instancesPerPoint: 30,
      solvers: ['cdcl'],
      solverSettings: DEFAULT_SOLVER_SETTINGS,
      timeLimitMs: 5_000,
      seed: 'ehe',
    },
  },
  {
    id: 'brute-force-blowup',
    title: 'Brute force blows up',
    blurb:
      'Grow n from 4 to 26 at the threshold ratio. Brute force doubles its work with every variable and starts timing out; CDCL barely notices at this size.',
    config: {
      generator: {
        vars: { mode: 'fixed', value: 20, min: 1 },
        clauses: { mode: 'ratio', value: 85, min: 1, ratio: 4.26 },
        width: { ...k3 },
      },
      sweep: { enabled: true, target: 'vars', from: 4, to: 26, step: 2 },
      instancesPerPoint: 12,
      solvers: ['cdcl', 'bruteforce'],
      solverSettings: DEFAULT_SOLVER_SETTINGS,
      timeLimitMs: 3_000,
      seed: 'blowup',
    },
  },
  {
    id: 'cdcl-vs-walksat',
    title: 'CDCL vs WalkSAT as n grows',
    blurb:
      'n from 25 to 150 just below the threshold (m/n = 4.0), where most formulas are satisfiable. Local search pulls away as static-order CDCL grows exponentially.',
    config: {
      generator: {
        vars: { mode: 'fixed', value: 100, min: 1 },
        clauses: { mode: 'ratio', value: 400, min: 1, ratio: 4.0 },
        width: { ...k3 },
      },
      sweep: { enabled: true, target: 'vars', from: 25, to: 150, step: 25 },
      instancesPerPoint: 20,
      solvers: ['cdcl', 'walksat'],
      solverSettings: DEFAULT_SOLVER_SETTINGS,
      timeLimitMs: 5_000,
      seed: 'scaling',
    },
  },
  {
    id: 'mixed-width',
    title: 'Mixed-width random CNF',
    blurb:
      'Every size drawn at random: 10–30 variables, 10–150 clauses and 2–5 literals per clause. A head-to-head of all three solvers on a varied population.',
    config: {
      generator: {
        vars: { mode: 'max', value: 30, min: 10 },
        clauses: { mode: 'max', value: 150, min: 10, ratio: 4.26 },
        width: { mode: 'max', value: 5, min: 2 },
      },
      sweep: { enabled: false, target: 'clauses', from: 2, to: 6, step: 0.5 },
      instancesPerPoint: 200,
      solvers: ['cdcl', 'walksat', 'bruteforce'],
      solverSettings: { walksat: { noise: 0.5, maxFlips: 20_000, maxTries: 5 } },
      timeLimitMs: 3_000,
      seed: 'mixed',
    },
  },
  {
    id: 'two-sat',
    title: '2-SAT changes at m/n = 1',
    blurb:
      '2-SAT is solvable in polynomial time, and its random threshold is exactly 1. Sweep m/n from 0.2 to 2 at n = 100 and watch the curve fall there.',
    config: {
      generator: {
        vars: { mode: 'fixed', value: 100, min: 1 },
        clauses: { mode: 'ratio', value: 100, min: 1, ratio: 1 },
        width: { mode: 'fixed', value: 2, min: 1 },
      },
      sweep: { enabled: true, target: 'clauses', from: 0.2, to: 2, step: 0.1 },
      instancesPerPoint: 40,
      solvers: ['cdcl'],
      solverSettings: DEFAULT_SOLVER_SETTINGS,
      timeLimitMs: 2_000,
      seed: 'two-sat',
    },
  },
  {
    id: 'width-sweep',
    title: 'Wider clauses, easier formulas',
    blurb:
      'Fix n = 20 and m = 100, then widen clauses from 1 to 6 literals. Each extra literal makes a clause twice as hard to falsify.',
    config: {
      generator: {
        vars: { mode: 'fixed', value: 20, min: 1 },
        clauses: { mode: 'fixed', value: 100, min: 1, ratio: 5 },
        width: { ...k3 },
      },
      sweep: { enabled: true, target: 'width', from: 1, to: 6, step: 1 },
      instancesPerPoint: 40,
      solvers: ['cdcl', 'walksat', 'bruteforce'],
      solverSettings: { walksat: { noise: 0.5, maxFlips: 20_000, maxTries: 5 } },
      timeLimitMs: 2_000,
      seed: 'width',
    },
  },
];

export function findPreset(id: string | null | undefined): Preset | undefined {
  return PRESETS.find((p) => p.id === id);
}
