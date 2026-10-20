import type { GeneratorParams } from '../generator';
import type { CheckedResult, SolverSettings } from '../solvers';
import type { Outcome, SolverId, StopReason } from '../solvers/types';

export type SweepTarget = 'vars' | 'clauses' | 'width';

export interface SweepConfig {
  enabled: boolean;
  target: SweepTarget;
  from: number;
  to: number;
  step: number;
}

export interface ExperimentConfig {
  name: string;
  generator: GeneratorParams;
  sweep: SweepConfig;
  instancesPerPoint: number;
  solvers: SolverId[];
  solverSettings: SolverSettings;
  timeLimitMs: number;
  seed: string;
  workers: number;
}

/** One solver run on one instance. */
export interface RunRecord {
  /** Index of the sweep point (0 when there is no sweep). */
  point: number;
  /** Value of the swept parameter at this point, or null without a sweep. */
  x: number | null;
  /** Index of the instance within its point. */
  instance: number;
  /** Seed string the instance was generated from. */
  seed: string;
  n: number;
  m: number;
  meanWidth: number;
  ratio: number;
  solver: SolverId;
  outcome: Outcome;
  stopReason: StopReason | null;
  timeMs: number;
  /** SAT answers: model re-checked against the formula. null for UNSAT/UNKNOWN. */
  verified: boolean | null;
  stats: Record<string, number>;
}

export type ExperimentStatus = 'running' | 'done' | 'cancelled' | 'interrupted' | 'error';

export interface Experiment {
  id: string;
  createdAt: number;
  finishedAt: number | null;
  status: ExperimentStatus;
  error?: string;
  config: ExperimentConfig;
  /** Swept values, one per point ([null] without a sweep). */
  points: (number | null)[];
  records: RunRecord[];
  totalJobs: number;
  env: { cores: number; userAgent: string };
}

export interface ExperimentMeta {
  id: string;
  name: string;
  createdAt: number;
  status: ExperimentStatus;
  runs: number;
  points: number;
  solvers: SolverId[];
}

// ---- Worker protocol -------------------------------------------------------

export interface Job {
  jobId: number;
  point: number;
  x: number | null;
  instance: number;
  seed: string;
  params: GeneratorParams;
  solvers: SolverId[];
  settings: SolverSettings;
  timeLimitMs: number;
}

/** A one-off solve of a given formula (used by the Generator page). */
export interface SolveRequest {
  requestId: number;
  numVars: number;
  clauses: Int32Array[];
  solver: SolverId;
  settings: SolverSettings;
  timeLimitMs: number;
  seed: string;
}

export type ToWorker =
  | { type: 'warmup'; settings: SolverSettings }
  | { type: 'job'; job: Job }
  | { type: 'solve'; request: SolveRequest };

export type FromWorker =
  | { type: 'ready' }
  | { type: 'result'; jobId: number; records: RunRecord[] }
  | { type: 'error'; jobId: number; message: string }
  | { type: 'solved'; requestId: number; result: CheckedResult }
  | { type: 'solve-error'; requestId: number; message: string };
