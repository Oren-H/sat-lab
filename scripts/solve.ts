/**
 * Solve a DIMACS file with one or all of the three solvers.
 *
 *   npm run solve -- instance.cnf
 *   npm run solve -- instance.cnf --solver walksat --time 5000 --noise 0.5
 *
 * Prints a summary per solver. With a single solver the exit code follows the
 * SAT-competition convention: 10 = SAT, 20 = UNSAT, 0 = unknown.
 */

import { readFileSync } from 'node:fs';
import { instanceStats, parseDimacs } from '../src/lib/cnf';
import { DEFAULT_SOLVER_SETTINGS, runSolver, SOLVER_ORDER, SOLVERS, type SolverId } from '../src/lib/solvers';
import { die, parseArgs } from './args';

const { flags, positional } = parseArgs(process.argv.slice(2));
const file = positional[0];
if (!file || flags.help) die('usage: npm run solve -- FILE.cnf [--solver cdcl|walksat|bruteforce|all] [--time MS] [--noise P] [--flips N] [--tries N] [--model]');

const cnf = parseDimacs(readFileSync(file, 'utf8'));
const s = instanceStats(cnf);
console.log(`c ${file}: ${s.numVars} variables, ${s.numClauses} clauses (m/n = ${s.ratio.toFixed(3)}, width ${s.minWidth}–${s.maxWidth})`);

const which = (flags.solver ?? 'all') as SolverId | 'all';
if (which !== 'all' && !SOLVER_ORDER.includes(which)) die(`unknown solver "${which}"`);
const solvers = which === 'all' ? SOLVER_ORDER : [which];
const settings = {
  walksat: {
    noise: Number(flags.noise ?? DEFAULT_SOLVER_SETTINGS.walksat.noise),
    maxFlips: Number(flags.flips ?? DEFAULT_SOLVER_SETTINGS.walksat.maxFlips),
    maxTries: Number(flags.tries ?? DEFAULT_SOLVER_SETTINGS.walksat.maxTries),
  },
};
const time = Number(flags.time ?? 10_000);

let last = 0;
for (const id of solvers) {
  const r = runSolver(id, cnf, time, settings, flags.seed ?? file);
  const stats = Object.entries(SOLVERS[id].statLabels)
    .map(([k, label]) => `${label.toLowerCase()} ${Number(r.stats[k].toPrecision(6))}`)
    .join(', ');
  console.log(`c ${SOLVERS[id].name.padEnd(12)} ${r.outcome.padEnd(8)} ${r.timeMs.toFixed(2).padStart(10)} ms${r.stopReason ? ` (${r.stopReason})` : ''}${r.verified ? ' [model verified]' : ''}`);
  console.log(`c ${''.padEnd(12)} ${stats}`);
  if (solvers.length === 1) {
    console.log(`s ${r.outcome === 'SAT' ? 'SATISFIABLE' : r.outcome === 'UNSAT' ? 'UNSATISFIABLE' : 'UNKNOWN'}`);
    if (r.model && flags.model) console.log(`v ${Array.from(r.model, (v, i) => (v ? i + 1 : -(i + 1))).join(' ')} 0`);
    last = r.outcome === 'SAT' ? 10 : r.outcome === 'UNSAT' ? 20 : 0;
  }
}
process.exit(last);
