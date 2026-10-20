/** Tiny argument parsing shared by the CLI scripts. */

import type { ClauseParam, CountParam } from '../src/lib/generator';

export function parseArgs(argv: string[]): { flags: Record<string, string>; positional: string[] } {
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [key, inline] = a.slice(2).split('=', 2);
      if (inline !== undefined) flags[key] = inline;
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) flags[key] = argv[++i];
      else flags[key] = 'true';
    } else positional.push(a);
  }
  return { flags, positional };
}

/** "20" → exactly 20; "30" with max=true or "..30" → 0…30; "10..30" → 10…30. */
export function parseCount(spec: string, name: string): CountParam {
  const range = spec.match(/^(\d*)\.\.(\d+)$/);
  if (range) return { mode: 'max', min: range[1] ? Number(range[1]) : 0, value: Number(range[2]) };
  if (/^\d+$/.test(spec)) return { mode: 'fixed', value: Number(spec), min: 1 };
  throw new Error(`--${name}: expected N, MIN..MAX or ..MAX, got "${spec}"`);
}

/** Like parseCount, plus "4.26n" for m = round(4.26 · n). */
export function parseClauses(spec: string): ClauseParam {
  const ratio = spec.match(/^(\d+(?:\.\d+)?)n$/);
  if (ratio) return { mode: 'ratio', ratio: Number(ratio[1]), value: 0, min: 0 };
  return { ...parseCount(spec, 'clauses'), ratio: 0 };
}

export function die(message: string): never {
  console.error(message);
  process.exit(1);
}
