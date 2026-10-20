/**
 * Run one job — generate the instance, run every requested solver on it, and
 * package the results. Shared by the Web Worker and the Node CLI.
 */

import { instanceStats } from '../cnf';
import { generate, type GeneratorParams } from '../generator';
import { runSolver, type SolverSettings } from '../solvers';
import type { Job, RunRecord } from './types';

export function executeJob(job: Job): RunRecord[] {
  const { cnf } = generate(job.params, job.seed);
  const s = instanceStats(cnf);
  return job.solvers.map((solver) => {
    const r = runSolver(solver, cnf, job.timeLimitMs, job.settings, job.seed);
    return {
      point: job.point,
      x: job.x,
      instance: job.instance,
      seed: job.seed,
      n: s.numVars,
      m: s.numClauses,
      meanWidth: s.meanWidth,
      ratio: s.ratio,
      solver,
      outcome: r.outcome,
      stopReason: r.stopReason ?? null,
      timeMs: r.timeMs,
      verified: r.verified,
      stats: r.stats,
    };
  });
}

/**
 * JIT warm-up: run every solver on a handful of small instances so the first
 * measured runs are not penalised by cold, unoptimised code.
 */
export function warmUp(settings: SolverSettings): void {
  const params: GeneratorParams = {
    vars: { mode: 'fixed', value: 40, min: 1 },
    clauses: { mode: 'ratio', value: 0, min: 0, ratio: 4.2 },
    width: { mode: 'fixed', value: 3, min: 1 },
  };
  const small: GeneratorParams = { ...params, vars: { mode: 'fixed', value: 12, min: 1 } };
  const quick: SolverSettings = { walksat: { ...settings.walksat, maxFlips: 5_000, maxTries: 1 } };
  for (let i = 0; i < 4; i++) {
    const big = generate(params, `warmup-${i}`).cnf;
    runSolver('cdcl', big, 200, quick, `warmup-${i}`);
    runSolver('walksat', big, 200, quick, `warmup-${i}`);
    runSolver('bruteforce', generate(small, `warmup-${i}`).cnf, 200, quick, `warmup-${i}`);
  }
}
