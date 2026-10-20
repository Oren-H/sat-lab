/**
 * Conflict-Driven Clause Learning, with no heuristics.
 *
 * This is the core CDCL loop of GRASP/Chaff/MiniSat and nothing else:
 *
 *   loop:
 *     propagate all unit clauses (two-watched-literal scheme)
 *     if a clause became false:
 *       if at decision level 0: return UNSAT
 *       analyse the conflict → learn a 1-UIP clause
 *       backjump to the second-highest decision level in that clause
 *       add the clause; it is now unit and propagates its first literal
 *     else:
 *       if every variable is assigned: return SAT
 *       decide: the lowest-numbered unassigned variable, set to false
 *
 * Deliberately *absent*: VSIDS/activity-based branching, phase saving,
 * restarts, learned-clause deletion, conflict-clause minimisation and any
 * preprocessing. The decision rule is a fixed static order, so every choice the
 * solver makes is determined by the formula alone.
 *
 * Internal literal encoding: variable v (0-based) gives literals 2v (positive)
 * and 2v + 1 (negative); `lit ^ 1` negates and `lit >> 1` is the variable.
 */

import type { CNF } from '../cnf';
import type { CommonOptions, SolveResult } from './types';

const TIME_CHECK_MASK = 255; // check the clock every 256 loop iterations

export function solveCDCL(cnf: CNF, opts: CommonOptions): SolveResult {
  const start = performance.now();
  const deadline = start + opts.timeLimitMs;
  const n = cnf.numVars;

  // --- Assignment state ---------------------------------------------------
  const value = new Int8Array(n); // 0 = unassigned, 1 = true, -1 = false
  const level = new Int32Array(n); // decision level of each assigned variable
  const reason = new Int32Array(n).fill(-1); // clause that implied it (-1 = decision / level-0 unit)
  const trail = new Int32Array(n); // assigned literals in chronological order
  let trailLen = 0;
  let qhead = 0; // trail[qhead…] still have to be propagated
  const trailLim: number[] = []; // trail index where each decision level starts

  // --- Clause database ----------------------------------------------------
  // clauses[ci][0] and clauses[ci][1] are the two watched literals.
  const clauses: Int32Array[] = [];
  // watches[lit] = clauses currently watching `lit`; visited when lit becomes false.
  const watches: number[][] = new Array(2 * n);
  for (let i = 0; i < 2 * n; i++) watches[i] = [];

  // --- Statistics -----------------------------------------------------------
  let decisions = 0;
  let propagations = 0;
  let conflicts = 0;
  let learnedClauses = 0;
  let learnedLiterals = 0;
  let maxDecisionLevel = 0;
  let levelsSkipped = 0;

  const finish = (outcome: SolveResult['outcome'], extra: Partial<SolveResult> = {}): SolveResult => ({
    outcome,
    ...extra,
    timeMs: performance.now() - start,
    stats: {
      decisions,
      propagations,
      conflicts,
      learnedClauses,
      meanLearnedLength: learnedClauses ? learnedLiterals / learnedClauses : 0,
      maxDecisionLevel,
      levelsSkipped,
    },
  });

  /** 1 if lit is true, -1 if false, 0 if unassigned. */
  const litValue = (lit: number): number => {
    const v = value[lit >> 1];
    return lit & 1 ? -v : v;
  };

  const enqueue = (lit: number, from: number): void => {
    const v = lit >> 1;
    value[v] = lit & 1 ? -1 : 1;
    level[v] = trailLim.length;
    reason[v] = from;
    trail[trailLen++] = lit;
  };

  const attach = (lits: Int32Array): number => {
    const ci = clauses.length;
    clauses.push(lits);
    watches[lits[0]].push(ci);
    watches[lits[1]].push(ci);
    return ci;
  };

  // --- Load the formula ---------------------------------------------------
  const units: number[] = [];
  for (const clause of cnf.clauses) {
    if (clause.length === 0) return finish('UNSAT');
    const lits = new Int32Array(clause.length);
    for (let i = 0; i < clause.length; i++) {
      const l = clause[i];
      lits[i] = l > 0 ? 2 * (l - 1) : 2 * (-l - 1) + 1;
    }
    if (lits.length === 1) units.push(lits[0]);
    else attach(lits);
  }
  for (const u of units) {
    const val = litValue(u);
    if (val === -1) return finish('UNSAT'); // both x and ¬x are unit clauses
    if (val === 0) enqueue(u, -1);
  }

  /**
   * Unit propagation with two watched literals. Returns the index of a
   * falsified (conflict) clause, or -1 when propagation reaches a fixpoint.
   */
  const propagate = (): number => {
    while (qhead < trailLen) {
      const falseLit = trail[qhead++] ^ 1; // this literal just became false
      const ws = watches[falseLit];
      const len = ws.length;
      let i = 0;
      let j = 0;
      while (i < len) {
        const ci = ws[i++];
        const c = clauses[ci];
        // Make sure the false literal is c[1].
        if (c[0] === falseLit) {
          c[0] = c[1];
          c[1] = falseLit;
        }
        const first = c[0];
        // If the other watch is already true the clause is satisfied: keep watching.
        if (litValue(first) === 1) {
          ws[j++] = ci;
          continue;
        }
        // Look for a replacement watch that is not false.
        let moved = false;
        for (let k = 2; k < c.length; k++) {
          if (litValue(c[k]) !== -1) {
            c[1] = c[k];
            c[k] = falseLit;
            watches[c[1]].push(ci);
            moved = true;
            break;
          }
        }
        if (moved) continue;
        // No replacement: the clause is unit (first is unassigned) or conflicting.
        ws[j++] = ci;
        if (litValue(first) === -1) {
          while (i < len) ws[j++] = ws[i++];
          ws.length = j;
          qhead = trailLen;
          return ci;
        }
        propagations++;
        enqueue(first, ci);
      }
      ws.length = j;
    }
    return -1;
  };

  const seen = new Uint8Array(n);

  /**
   * First-UIP conflict analysis. Walks the trail backwards from the conflict,
   * resolving away current-level literals until exactly one remains (the first
   * unique implication point). Returns the learned clause with the asserting
   * literal at index 0 and a literal of the backjump level at index 1.
   */
  const analyze = (conflict: number): { learnt: number[]; backjumpLevel: number } => {
    const currentLevel = trailLim.length;
    const learnt: number[] = [-1]; // slot 0 is filled with the UIP below
    const touched: number[] = [];
    let pathCount = 0; // current-level literals not yet resolved away
    let p = -1;
    let idx = trailLen - 1;
    let ci = conflict;
    do {
      const c = clauses[ci];
      for (let k = 0; k < c.length; k++) {
        const q = c[k];
        if (q === p) continue; // the literal this reason clause implied
        const v = q >> 1;
        if (!seen[v] && level[v] > 0) {
          seen[v] = 1;
          touched.push(v);
          if (level[v] >= currentLevel) pathCount++;
          else learnt.push(q);
        }
      }
      // Next literal to resolve on: the most recent marked one on the trail.
      while (!seen[trail[idx] >> 1]) idx--;
      p = trail[idx--];
      ci = reason[p >> 1];
      seen[p >> 1] = 0;
      pathCount--;
    } while (pathCount > 0);
    learnt[0] = p ^ 1;
    for (const v of touched) seen[v] = 0;

    let backjumpLevel = 0;
    if (learnt.length > 1) {
      let maxI = 1;
      for (let k = 2; k < learnt.length; k++) {
        if (level[learnt[k] >> 1] > level[learnt[maxI] >> 1]) maxI = k;
      }
      const tmp = learnt[1];
      learnt[1] = learnt[maxI];
      learnt[maxI] = tmp;
      backjumpLevel = level[learnt[1] >> 1];
    }
    return { learnt, backjumpLevel };
  };

  let nextVar = 0; // every variable below this index is assigned

  /** Undo all assignments above decision level `lvl`. */
  const backjump = (lvl: number): void => {
    if (trailLim.length <= lvl) return;
    const lim = trailLim[lvl];
    for (let t = trailLen - 1; t >= lim; t--) {
      const v = trail[t] >> 1;
      value[v] = 0;
      reason[v] = -1;
      if (v < nextVar) nextVar = v;
    }
    trailLen = lim;
    qhead = lim;
    trailLim.length = lvl;
  };

  // --- Main CDCL loop -----------------------------------------------------
  let iterations = 0;
  for (;;) {
    if ((++iterations & TIME_CHECK_MASK) === 0 && performance.now() > deadline) {
      return finish('UNKNOWN', { stopReason: 'timeout' });
    }

    const conflict = propagate();
    if (conflict !== -1) {
      conflicts++;
      if (trailLim.length === 0) return finish('UNSAT');
      const { learnt, backjumpLevel } = analyze(conflict);
      levelsSkipped += trailLim.length - 1 - backjumpLevel;
      backjump(backjumpLevel);
      learnedClauses++;
      learnedLiterals += learnt.length;
      if (learnt.length === 1) {
        enqueue(learnt[0], -1);
      } else {
        const ci = attach(Int32Array.from(learnt));
        enqueue(learnt[0], ci);
      }
      continue;
    }

    // Decide: lowest-numbered unassigned variable, negative polarity.
    while (nextVar < n && value[nextVar] !== 0) nextVar++;
    if (nextVar === n) {
      const model = new Uint8Array(n);
      for (let v = 0; v < n; v++) model[v] = value[v] === 1 ? 1 : 0;
      return finish('SAT', { model });
    }
    decisions++;
    trailLim.push(trailLen);
    if (trailLim.length > maxDecisionLevel) maxDecisionLevel = trailLim.length;
    enqueue(2 * nextVar + 1, -1);
  }
}
