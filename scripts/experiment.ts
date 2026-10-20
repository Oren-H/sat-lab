/**
 * Run an experiment headlessly in Node (one thread) and write the same
 * runs.csv / summary.csv / experiment.json files the web lab exports.
 *
 *   npm run experiment -- --preset phase-transition --out results/phase
 *   npm run experiment -- --preset brute-force-blowup --instances 5
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { executeJob, warmUp } from '../src/lib/experiment/execute';
import { experimentJson, runsCsv, summaryCsv } from '../src/lib/experiment/export';
import { autoName, experimentPoints, planJobs, validateConfig } from '../src/lib/experiment/plan';
import { findPreset, PRESETS } from '../src/lib/experiment/presets';
import { instanceTruth, satCurve, summarize } from '../src/lib/experiment/stats';
import type { Experiment, ExperimentConfig } from '../src/lib/experiment/types';
import { die, parseArgs } from './args';

const { flags } = parseArgs(process.argv.slice(2));
const preset = findPreset(flags.preset);
if (!preset) die(`--preset must be one of: ${PRESETS.map((p) => p.id).join(', ')}`);

const config: ExperimentConfig = { ...structuredClone(preset.config), name: '', workers: 1 };
if (flags.instances) config.instancesPerPoint = Number(flags.instances);
if (flags.seed) config.seed = flags.seed;
if (flags.time) config.timeLimitMs = Number(flags.time);
config.name = autoName(config);
const errors = validateConfig(config);
if (errors.length) die(errors.join('\n'));

const jobs = planJobs(config);
const exp: Experiment = {
  id: `cli-${Date.now().toString(36)}`,
  createdAt: Date.now(),
  finishedAt: null,
  status: 'running',
  config,
  points: experimentPoints(config),
  records: [],
  totalJobs: jobs.length,
  env: { cores: 1, userAgent: `node ${process.version}` },
};

warmUp(config.solverSettings);
const start = Date.now();
jobs.forEach((job, i) => {
  exp.records.push(...executeJob(job));
  if (process.stderr.isTTY) process.stderr.write(`\r${i + 1}/${jobs.length} instances`);
});
if (process.stderr.isTTY) process.stderr.write('\n');
exp.status = 'done';
exp.finishedAt = Date.now();

const summary = summarize(exp.records, exp.points, config.solvers, true);
const out = flags.out ?? join('results', preset.id);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'runs.csv'), runsCsv(exp));
writeFileSync(join(out, 'summary.csv'), summaryCsv(exp, summary));
writeFileSync(join(out, 'experiment.json'), experimentJson(exp));

console.log(`${config.name}`);
console.log(`${jobs.length} instances, ${exp.records.length} runs in ${((Date.now() - start) / 1000).toFixed(1)} s → ${out}/`);
const sat = satCurve(exp.points, instanceTruth(exp.records));
for (const p of sat) {
  const rows = summary.filter((s) => s.point === p.point);
  const cells = rows.map((s) => `${s.solver} ${s.time.median.toFixed(3)} ms (${s.solved}/${s.runs})`).join('  ');
  console.log(`${String(p.x ?? '-').padStart(6)}  P(SAT) ${(p.pSat * 100).toFixed(0).padStart(3)}%  ${cells}`);
}
