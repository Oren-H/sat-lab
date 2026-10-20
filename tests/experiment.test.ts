import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { executeJob } from '../src/lib/experiment/execute';
import { buildBundle, runsCsv, summaryCsv, toCsv } from '../src/lib/experiment/export';
import { experimentPoints, planJobs, sweepValues, validateConfig } from '../src/lib/experiment/plan';
import { PRESETS } from '../src/lib/experiment/presets';
import { instanceTruth, quantile, satCurve, summarize } from '../src/lib/experiment/stats';
import type { Experiment, ExperimentConfig } from '../src/lib/experiment/types';

const base = (): ExperimentConfig => ({ ...structuredClone(PRESETS[0].config), name: 'test', workers: 1 });

describe('plan', () => {
  it('expands float ratio sweeps without drift', () => {
    const c = base();
    expect(sweepValues(c.sweep, c.generator)).toEqual([
      2, 2.25, 2.5, 2.75, 3, 3.25, 3.5, 3.75, 4, 4.25, 4.5, 4.75, 5, 5.25, 5.5, 5.75, 6, 6.25, 6.5, 6.75, 7,
    ]);
    expect(sweepValues({ ...c.sweep, from: 0.2, to: 2, step: 0.1 }, c.generator)).toHaveLength(19);
  });

  it('rounds integer sweeps and removes duplicates', () => {
    const c = base();
    expect(sweepValues({ enabled: true, target: 'vars', from: 4, to: 10, step: 2 }, c.generator)).toEqual([4, 6, 8, 10]);
  });

  it('interleaves points so partial runs cover the whole sweep', () => {
    const c = { ...base(), instancesPerPoint: 3 };
    const jobs = planJobs(c);
    const points = experimentPoints(c).length;
    expect(jobs).toHaveLength(points * 3);
    expect(jobs.slice(0, points).map((j) => j.point)).toEqual([...Array(points).keys()]);
    expect(jobs[0].seed).toBe('phase/p0/i0');
    expect(jobs[points].seed).toBe('phase/p0/i1');
  });

  it('every preset is a valid configuration', () => {
    for (const p of PRESETS) expect(validateConfig({ ...structuredClone(p.config), name: p.id, workers: 2 }), p.id).toEqual([]);
  });

  it('reports invalid configurations', () => {
    expect(validateConfig({ ...base(), solvers: [] })).toContain('Pick at least one solver.');
    expect(validateConfig({ ...base(), sweep: { ...base().sweep, step: 0 } }).length).toBeGreaterThan(0);
  });
});

describe('stats', () => {
  it('computes interpolated quantiles', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([5], 0.9)).toBe(5);
    expect(Number.isNaN(quantile([], 0.5))).toBe(true);
  });
});

function smallExperiment(): Experiment {
  const config: ExperimentConfig = {
    ...base(),
    generator: { ...base().generator, vars: { mode: 'fixed', value: 10, min: 1 } },
    sweep: { enabled: true, target: 'clauses', from: 3, to: 6, step: 1.5 },
    instancesPerPoint: 6,
    solvers: ['cdcl', 'walksat', 'bruteforce'],
    solverSettings: { walksat: { noise: 0.5, maxFlips: 2000, maxTries: 2 } },
  };
  const jobs = planJobs(config);
  return {
    id: 't',
    createdAt: 0,
    finishedAt: 1,
    status: 'done',
    config,
    points: experimentPoints(config),
    records: jobs.flatMap(executeJob),
    totalJobs: jobs.length,
    env: { cores: 1, userAgent: 'test' },
  };
}

describe('experiment results', () => {
  const exp = smallExperiment();
  const truth = instanceTruth(exp.records);
  const summary = summarize(exp.records, exp.points, exp.config.solvers, true);

  it('runs every solver on every instance and never disagrees', () => {
    expect(exp.records).toHaveLength(exp.totalJobs * 3);
    expect([...truth.values()].includes('CONFLICT')).toBe(false);
    expect([...truth.values()].includes('UNKNOWN')).toBe(false); // complete solvers decide n = 10 instantly
    for (const r of exp.records) if (r.outcome === 'SAT') expect(r.verified).toBe(true);
  });

  it('summarises per point and solver', () => {
    expect(summary).toHaveLength(exp.points.length * 3);
    for (const s of summary) {
      expect(s.runs).toBe(6);
      expect(s.sat + s.unsat + s.unknown).toBe(6);
    }
    const curve = satCurve(exp.points, truth);
    expect(curve.map((c) => c.instances)).toEqual([6, 6, 6]);
    expect(curve[0].pSat).toBeGreaterThanOrEqual(curve[2].pSat);
  });

  it('writes consistent CSV files', () => {
    const runs = runsCsv(exp).trim().split('\n');
    expect(runs).toHaveLength(exp.records.length + 1);
    expect(runs[0].startsWith('point,x,instance,seed,n,m')).toBe(true);
    expect(summaryCsv(exp, summary).trim().split('\n')).toHaveLength(summary.length + 1);
    expect(toCsv(['a'], [['x,"y"']])).toBe('a\n"x,""y"""\n');
  });

  it('bundles everything, including regenerated instances, into a zip', () => {
    const zip = unzipSync(buildBundle(exp, { summary, charts: [{ name: 'c', svg: '<svg/>' }], includeInstances: true }));
    const names = Object.keys(zip);
    for (const f of ['README.txt', 'experiment.json', 'runs.csv', 'summary.csv', 'charts/c.svg']) expect(names).toContain(f);
    const cnfs = names.filter((n) => n.startsWith('instances/') && n.endsWith('.cnf'));
    expect(cnfs).toHaveLength(exp.totalJobs);
    const first = strFromU8(zip['instances/p0_i0.cnf']);
    expect(first).toContain('c seed phase/p0/i0');
    expect(first).toContain('p cnf 10 30');
    expect(JSON.parse(strFromU8(zip['experiment.json'])).records).toHaveLength(exp.records.length);
  });
});
