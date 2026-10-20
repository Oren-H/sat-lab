/**
 * WalkSAT (Selman, Kautz & Cohen, 1994) with the original "SKC" pick rule.
 *
 *   for try = 1 … maxTries:
 *     σ ← a uniformly random assignment
 *     for flip = 1 … maxFlips:
 *       if σ satisfies F: return SAT
 *       C ← a uniformly random clause falsified by σ
 *       for each variable x in C: break(x) = #clauses that are satisfied only
 *         by x's current literal (they would become false if x were flipped)
 *       if some x in C has break(x) = 0:  flip such an x        (free move)
 *       else with probability p:          flip a random x in C  (random walk)
 *       else:                             flip an x minimising break(x) (greedy)
 *   return UNKNOWN
 *
 * Ties are broken uniformly at random. WalkSAT is incomplete: it can find a
 * model, but it can never prove that none exists.
 *
 * Bookkeeping makes each step cheap: `numTrue[c]` counts the true literals of
 * clause c, and the falsified clauses live in an array with a position index
 * for O(1) insertion, removal and uniform sampling.
 */

import type { CNF } from '../cnf';
import { createRng } from '../rng';
import type { SolveResult, WalkSatOptions } from './types';

const TIME_CHECK_MASK = 1023; // check the clock every 1024 flips

export function solveWalkSAT(cnf: CNF, opts: WalkSatOptions): SolveResult {
  const start = performance.now();
  const deadline = start + opts.timeLimitMs;
  const rng = createRng(opts.seed);
  const n = cnf.numVars;
  const m = cnf.clauses.length;

  let flips = 0;
  let tries = 0;
  let freebieMoves = 0;
  let randomMoves = 0;
  let greedyMoves = 0;
  let bestUnsat = m;

  const finish = (outcome: SolveResult['outcome'], extra: Partial<SolveResult> = {}): SolveResult => ({
    outcome,
    ...extra,
    timeMs: performance.now() - start,
    stats: { flips, tries, freebieMoves, randomMoves, greedyMoves, bestUnsat },
  });

  // An empty clause can never be satisfied, and there is nothing in it to flip.
  for (const c of cnf.clauses) if (c.length === 0) return finish('UNKNOWN', { stopReason: 'empty-clause' });

  // Literal encoding as in CDCL: 2v is x_{v+1}, 2v+1 is ¬x_{v+1}.
  const clauseStart = new Int32Array(m + 1);
  let total = 0;
  for (let j = 0; j < m; j++) {
    clauseStart[j] = total;
    total += cnf.clauses[j].length;
  }
  clauseStart[m] = total;
  const lits = new Int32Array(total);
  const occCount = new Int32Array(2 * n + 1);
  for (let j = 0, p = 0; j < m; j++) {
    for (const l of cnf.clauses[j]) {
      const lit = l > 0 ? 2 * (l - 1) : 2 * (-l - 1) + 1;
      lits[p++] = lit;
      occCount[lit + 1]++;
    }
  }
  // Occurrence lists in compressed form: clauses containing lit are occ[occStart[lit] … occStart[lit+1]).
  const occStart = new Int32Array(2 * n + 1);
  for (let l = 0; l < 2 * n; l++) occStart[l + 1] = occStart[l] + occCount[l + 1];
  const occ = new Int32Array(total);
  const fill = occStart.slice(0, 2 * n);
  for (let j = 0; j < m; j++) {
    for (let p = clauseStart[j]; p < clauseStart[j + 1]; p++) occ[fill[lits[p]]++] = j;
  }

  const value = new Uint8Array(n); // 1 = true
  const numTrue = new Int32Array(m);
  const unsat = new Int32Array(m); // falsified clauses
  const unsatPos = new Int32Array(m); // position of clause in `unsat`, or -1
  let unsatCount = 0;

  const addUnsat = (c: number) => {
    unsatPos[c] = unsatCount;
    unsat[unsatCount++] = c;
  };
  const removeUnsat = (c: number) => {
    const pos = unsatPos[c];
    const last = unsat[--unsatCount];
    unsat[pos] = last;
    unsatPos[last] = pos;
    unsatPos[c] = -1;
  };
  /** The literal of variable v that is currently true. */
  const trueLit = (v: number) => (value[v] ? 2 * v : 2 * v + 1);

  const breakCount = (v: number): number => {
    const t = trueLit(v);
    let b = 0;
    for (let q = occStart[t], end = occStart[t + 1]; q < end; q++) if (numTrue[occ[q]] === 1) b++;
    return b;
  };

  const flip = (v: number): void => {
    const wasTrue = trueLit(v);
    const nowTrue = wasTrue ^ 1;
    value[v] ^= 1;
    for (let q = occStart[nowTrue], end = occStart[nowTrue + 1]; q < end; q++) {
      const c = occ[q];
      if (numTrue[c]++ === 0) removeUnsat(c);
    }
    for (let q = occStart[wasTrue], end = occStart[wasTrue + 1]; q < end; q++) {
      const c = occ[q];
      if (--numTrue[c] === 0) addUnsat(c);
    }
    flips++;
  };

  const candidates: number[] = [];
  const timedOut = () => (flips & TIME_CHECK_MASK) === 0 && performance.now() > deadline;

  for (tries = 1; tries <= opts.maxTries; tries++) {
    // Fresh uniformly random assignment.
    for (let v = 0; v < n; v++) value[v] = rng.bit();
    unsatCount = 0;
    for (let j = 0; j < m; j++) {
      let t = 0;
      for (let p = clauseStart[j]; p < clauseStart[j + 1]; p++) {
        const lit = lits[p];
        if ((value[lit >> 1] === 1) !== ((lit & 1) === 1)) t++;
      }
      numTrue[j] = t;
      unsatPos[j] = -1;
      if (t === 0) addUnsat(j);
    }

    for (let f = 0; f < opts.maxFlips; f++) {
      if (unsatCount < bestUnsat) bestUnsat = unsatCount;
      if (unsatCount === 0) return finish('SAT', { model: value.slice() });
      if (timedOut()) return finish('UNKNOWN', { stopReason: 'timeout' });

      const c = unsat[rng.int(unsatCount)];
      const from = clauseStart[c];
      const width = clauseStart[c + 1] - from;

      // Score every variable of the clause by its break count.
      let minBreak = Infinity;
      candidates.length = 0;
      for (let p = from; p < from + width; p++) {
        const v = lits[p] >> 1;
        const b = breakCount(v);
        if (b < minBreak) {
          minBreak = b;
          candidates.length = 0;
        }
        if (b === minBreak) candidates.push(v);
      }

      let v: number;
      if (minBreak === 0) {
        v = candidates[rng.int(candidates.length)];
        freebieMoves++;
      } else if (rng.next() < opts.noise) {
        v = lits[from + rng.int(width)] >> 1;
        randomMoves++;
      } else {
        v = candidates[rng.int(candidates.length)];
        greedyMoves++;
      }
      flip(v);
    }
    if (unsatCount === 0) return finish('SAT', { model: value.slice() });
  }
  tries = opts.maxTries;
  return finish('UNKNOWN', { stopReason: 'flip-limit' });
}
