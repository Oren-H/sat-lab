export type SolverId = 'cdcl' | 'walksat' | 'bruteforce';
export type Outcome = 'SAT' | 'UNSAT' | 'UNKNOWN';

/** Why a solver stopped without an answer. */
export type StopReason = 'timeout' | 'flip-limit' | 'empty-clause';

export interface SolveResult {
  outcome: Outcome;
  /** A satisfying assignment when outcome is SAT (model[v - 1] = value of v). */
  model?: Uint8Array;
  stopReason?: StopReason;
  /** Wall-clock time spent inside the solver, in milliseconds. */
  timeMs: number;
  /** Solver-specific counters (decisions, flips, assignments checked, …). */
  stats: Record<string, number>;
}

export interface CommonOptions {
  /** Give up (outcome UNKNOWN, stopReason "timeout") after this many milliseconds. */
  timeLimitMs: number;
}

export interface WalkSatOptions extends CommonOptions {
  /** Probability of a random-walk move when no free move exists. */
  noise: number;
  /** Flips per try before restarting from a fresh random assignment. */
  maxFlips: number;
  /** Number of tries (restarts) before giving up. */
  maxTries: number;
  /** Seed for WalkSAT's own random choices. */
  seed: string;
}

export interface SolverInfo {
  id: SolverId;
  name: string;
  short: string;
  complete: boolean;
  /** The headline "work" counter for this solver and its label. */
  workStat: string;
  workLabel: string;
  statLabels: Record<string, string>;
}

export const SOLVERS: Record<SolverId, SolverInfo> = {
  cdcl: {
    id: 'cdcl',
    name: 'CDCL',
    short: 'CDCL',
    complete: true,
    workStat: 'conflicts',
    workLabel: 'Conflicts',
    statLabels: {
      decisions: 'Decisions',
      propagations: 'Propagations',
      conflicts: 'Conflicts',
      learnedClauses: 'Learned clauses',
      meanLearnedLength: 'Mean learned clause length',
      maxDecisionLevel: 'Max decision level',
      levelsSkipped: 'Levels skipped by backjumping',
    },
  },
  walksat: {
    id: 'walksat',
    name: 'WalkSAT',
    short: 'WalkSAT',
    complete: false,
    workStat: 'flips',
    workLabel: 'Flips',
    statLabels: {
      flips: 'Flips',
      tries: 'Tries',
      freebieMoves: 'Free moves (break = 0)',
      randomMoves: 'Random-walk moves',
      greedyMoves: 'Greedy moves',
      bestUnsat: 'Fewest unsatisfied clauses seen',
    },
  },
  bruteforce: {
    id: 'bruteforce',
    name: 'Brute force',
    short: 'Brute force',
    complete: true,
    workStat: 'assignments',
    workLabel: 'Assignments checked',
    statLabels: {
      assignments: 'Assignments checked',
      clauseChecks: 'Clause evaluations',
      fractionExplored: 'Fraction of 2ⁿ explored',
    },
  },
};

export const SOLVER_ORDER: SolverId[] = ['cdcl', 'walksat', 'bruteforce'];
