/**
 * Generate random CNF instances as DIMACS files.
 *
 *   npm run generate -- --vars 50 --clauses 4.26n --width 3 --seed demo
 *   npm run generate -- --vars 10..40 --clauses ..200 --width 1..5 --count 100 --out instances/
 *
 * Each size accepts N (exact), MIN..MAX or ..MAX (uniform range); clauses also
 * accept a ratio such as 4.26n. With --count > 1, instance i uses the seed
 * "<seed>/i<i>", exactly like the Generator page's batch download.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { toDimacs } from '../src/lib/cnf';
import { generate, provenanceComments, validateParams, type GeneratorParams } from '../src/lib/generator';
import { die, parseArgs, parseClauses, parseCount } from './args';

const { flags } = parseArgs(process.argv.slice(2));
if (flags.help) {
  console.log('usage: npm run generate -- --vars SPEC --clauses SPEC --width SPEC [--seed S] [--count K] [--out DIR]');
  process.exit(0);
}

let params: GeneratorParams;
try {
  params = {
    vars: parseCount(flags.vars ?? '20', 'vars'),
    clauses: parseClauses(flags.clauses ?? '4.26n'),
    width: parseCount(flags.width ?? '3', 'width'),
  };
} catch (e) {
  die((e as Error).message);
}
const errors = validateParams(params);
if (errors.length) die(errors.join('\n'));

const seed = flags.seed ?? 'cli';
const count = Number(flags.count ?? 1);
if (!Number.isInteger(count) || count < 1) die('--count must be a positive integer');

if (count === 1 && !flags.out) {
  process.stdout.write(toDimacs(generate(params, seed).cnf, provenanceComments(params, seed)));
} else {
  const out = flags.out ?? 'instances';
  mkdirSync(out, { recursive: true });
  for (let i = 0; i < count; i++) {
    const s = count === 1 ? seed : `${seed}/i${i}`;
    const file = join(out, `instance_${String(i).padStart(4, '0')}.cnf`);
    writeFileSync(file, toDimacs(generate(params, s).cnf, provenanceComments(params, s)));
  }
  console.error(`wrote ${count} instance${count > 1 ? 's' : ''} to ${out}/`);
}
