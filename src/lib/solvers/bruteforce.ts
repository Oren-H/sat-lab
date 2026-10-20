/**
 * Brute force: try every one of the 2ⁿ assignments in counting order.
 *
 * The assignment is a binary counter whose least-significant bit is x₁, starting
 * from all-false. Each assignment is checked clause by clause; checking stops at
 * the first falsified clause, and the search stops at the first assignment that
 * satisfies every clause. If the counter wraps around, every assignment has
 * been refuted and the formula is UNSAT.
 */

import type { CNF } from '../cnf';
import type { CommonOptions, SolveResult } from './types';

const TIME_CHECK_MASK = 4095; // check the clock every 4096 assignments

export function solveBruteForce(cnf: CNF, opts: CommonOptions): SolveResult {
  const start = performance.now();
  const deadline = start + opts.timeLimitMs;
  const n = cnf.numVars;
  const m = cnf.clauses.length;

  // Flatten clauses: literal i refers to variable litVar[i] and is satisfied
  // when that variable equals litWant[i].
  let total = 0;
  for (const c of cnf.clauses) total += c.length;
  const clauseStart = new Int32Array(m + 1);
  const litVar = new Int32Array(total);
  const litWant = new Uint8Array(total);
  let p = 0;
  for (let j = 0; j < m; j++) {
    clauseStart[j] = p;
    for (const lit of cnf.clauses[j]) {
      litVar[p] = Math.abs(lit) - 1;
      litWant[p] = lit > 0 ? 1 : 0;
      p++;
    }
  }
  clauseStart[m] = p;

  const a = new Uint8Array(n); // current assignment, all false
  let assignments = 0;
  let clauseChecks = 0;

  const finish = (outcome: SolveResult['outcome'], extra: Partial<SolveResult> = {}): SolveResult => ({
    outcome,
    ...extra,
    timeMs: performance.now() - start,
    stats: {
      assignments,
      clauseChecks,
      fractionExplored: n <= 1023 ? assignments / 2 ** n : 0,
    },
  });

  for (;;) {
    assignments++;

    // Evaluate the formula under `a`.
    let ok = true;
    for (let j = 0; j < m; j++) {
      clauseChecks++;
      let sat = false;
      for (let q = clauseStart[j], end = clauseStart[j + 1]; q < end; q++) {
        if (a[litVar[q]] === litWant[q]) {
          sat = true;
          break;
        }
      }
      if (!sat) {
        ok = false;
        break;
      }
    }
    if (ok) return finish('SAT', { model: a.slice() });

    // Advance the binary counter.
    let i = 0;
    while (i < n && a[i] === 1) a[i++] = 0;
    if (i === n) return finish('UNSAT');
    a[i] = 1;

    if ((assignments & TIME_CHECK_MASK) === 0 && performance.now() > deadline) {
      return finish('UNKNOWN', { stopReason: 'timeout' });
    }
  }
}
