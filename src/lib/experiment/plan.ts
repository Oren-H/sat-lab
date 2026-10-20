import { describeParams, LIMITS, validateParams, type GeneratorParams } from '../generator';
import { SOLVERS } from '../solvers/types';
import type { ExperimentConfig, Job, SweepConfig, SweepTarget } from './types';

export const MAX_POINTS = 200;
export const MAX_INSTANCES_PER_POINT = 5_000;
export const MAX_JOBS = 50_000;

/** Is the swept quantity the clause ratio (rather than an integer count)? */
export function sweepsRatio(sweep: SweepConfig, params: GeneratorParams): boolean {
  return sweep.target === 'clauses' && params.clauses.mode === 'ratio';
}

/** Axis label for the swept parameter. */
export function sweepLabel(target: SweepTarget, params: GeneratorParams): string {
  switch (target) {
    case 'vars':
      return params.vars.mode === 'max' ? 'Max variables' : 'Variables (n)';
    case 'width':
      return params.width.mode === 'max' ? 'Max clause width' : 'Clause width (k)';
    case 'clauses':
      if (params.clauses.mode === 'ratio') return 'Clause ratio (m / n)';
      return params.clauses.mode === 'max' ? 'Max clauses' : 'Clauses (m)';
  }
}

/** The values a sweep visits, from `from` to `to` (inclusive) in steps of `step`. */
export function sweepValues(sweep: SweepConfig, params: GeneratorParams): number[] {
  const ratio = sweepsRatio(sweep, params);
  const { from, to, step } = sweep;
  if (!Number.isFinite(from) || !Number.isFinite(to) || !Number.isFinite(step) || step <= 0 || to < from) return [];
  const values: number[] = [];
  const count = Math.floor((to - from) / step + 1e-9) + 1;
  for (let i = 0; i < Math.min(count, MAX_POINTS + 1); i++) {
    const v = from + i * step;
    values.push(ratio ? Math.round(v * 1e6) / 1e6 : Math.round(v));
  }
  return [...new Set(values)];
}

/** Parameters at one sweep point: the swept field is replaced by x. */
export function applySweep(params: GeneratorParams, target: SweepTarget, x: number): GeneratorParams {
  const p: GeneratorParams = structuredClone(params);
  if (target === 'vars') p.vars.value = x;
  else if (target === 'width') p.width.value = x;
  else if (p.clauses.mode === 'ratio') p.clauses.ratio = x;
  else p.clauses.value = x;
  return p;
}

export function pointParams(config: ExperimentConfig, x: number | null): GeneratorParams {
  return x === null ? config.generator : applySweep(config.generator, config.sweep.target, x);
}

export function experimentPoints(config: ExperimentConfig): (number | null)[] {
  return config.sweep.enabled ? sweepValues(config.sweep, config.generator) : [null];
}

/** The seed of instance i at point p. Shown in the UI so any instance can be regenerated. */
export function instanceSeed(seed: string, point: number, instance: number): string {
  return `${seed}/p${point}/i${instance}`;
}

/** Every problem with a configuration, as user-facing sentences. */
export function validateConfig(config: ExperimentConfig): string[] {
  const errors: string[] = [];
  const points = experimentPoints(config);
  if (config.sweep.enabled) {
    const s = config.sweep;
    if (!(s.step > 0)) errors.push('Sweep step must be positive.');
    else if (s.to < s.from) errors.push('Sweep end must be at least the sweep start.');
    else if (points.length > MAX_POINTS) errors.push(`A sweep can have at most ${MAX_POINTS} points.`);
    if (s.from < 0) errors.push('Sweep values cannot be negative.');
    const seenErrors = new Set<string>();
    for (const x of points) {
      for (const e of validateParams(applySweep(config.generator, s.target, x as number))) {
        if (!seenErrors.has(e)) {
          seenErrors.add(e);
          errors.push(`At ${sweepLabel(s.target, config.generator).toLowerCase()} = ${x}: ${e}`);
        }
      }
    }
  } else {
    errors.push(...validateParams(config.generator));
  }
  const k = config.instancesPerPoint;
  if (!Number.isInteger(k) || k < 1 || k > MAX_INSTANCES_PER_POINT) {
    errors.push(`Instances per point must be between 1 and ${MAX_INSTANCES_PER_POINT}.`);
  }
  if (points.length * k > MAX_JOBS) errors.push(`At most ${MAX_JOBS.toLocaleString()} instances per experiment.`);
  if (!config.solvers.length) errors.push('Pick at least one solver.');
  if (!(config.timeLimitMs >= 1 && config.timeLimitMs <= 600_000)) errors.push('Time limit must be between 1 ms and 10 minutes.');
  const ws = config.solverSettings.walksat;
  if (config.solvers.includes('walksat')) {
    if (!(ws.noise >= 0 && ws.noise <= 1)) errors.push('WalkSAT noise must be between 0 and 1.');
    if (!(Number.isInteger(ws.maxFlips) && ws.maxFlips >= 1)) errors.push('WalkSAT max flips must be a positive integer.');
    if (!(Number.isInteger(ws.maxTries) && ws.maxTries >= 1)) errors.push('WalkSAT max tries must be a positive integer.');
  }
  if (!config.seed.trim()) errors.push('Seed cannot be empty.');
  if (config.generator.vars.value > LIMITS.maxVars) errors.push(`At most ${LIMITS.maxVars} variables.`);
  return errors;
}

/**
 * Jobs in run order. Instance index is the outer loop, so a partially finished
 * (or cancelled) sweep already has a few instances at every point.
 */
export function planJobs(config: ExperimentConfig): Job[] {
  const points = experimentPoints(config);
  const params = points.map((x) => pointParams(config, x));
  const jobs: Job[] = [];
  for (let i = 0; i < config.instancesPerPoint; i++) {
    for (let p = 0; p < points.length; p++) {
      jobs.push({
        jobId: jobs.length,
        point: p,
        x: points[p],
        instance: i,
        seed: instanceSeed(config.seed, p, i),
        params: params[p],
        solvers: config.solvers,
        settings: config.solverSettings,
        timeLimitMs: config.timeLimitMs,
      });
    }
  }
  return jobs;
}

/** Default experiment name, e.g. "CDCL vs WalkSAT · n=20 · m=4.26·n · k=3 · sweep m/n 2→6". */
export function autoName(config: ExperimentConfig): string {
  const solvers = config.solvers.map((s) => SOLVERS[s].short).join(' vs ');
  let name = `${solvers} · ${describeParams(config.generator)}`;
  if (config.sweep.enabled) {
    const label = sweepLabel(config.sweep.target, config.generator).replace(/ \(.*\)$/, '');
    name += ` · sweep ${label.toLowerCase()} ${config.sweep.from}→${config.sweep.to}`;
  }
  return name;
}
