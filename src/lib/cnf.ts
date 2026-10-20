/**
 * CNF formulas: representation, DIMACS I/O, model checking and statistics.
 *
 * Literals use the DIMACS convention: variable v (1-based) appears as `v`
 * (positive) or `-v` (negated). A clause is an `Int32Array` of literals and a
 * formula is a list of clauses over `numVars` variables.
 *
 * A *model* is a `Uint8Array` of length `numVars` where `model[v - 1]` is 1 if
 * variable v is true and 0 if it is false.
 */

export interface CNF {
  numVars: number;
  clauses: Int32Array[];
}

/** Does `model` satisfy `clause`? */
export function clauseSatisfied(clause: Int32Array, model: Uint8Array): boolean {
  for (let i = 0; i < clause.length; i++) {
    const lit = clause[i];
    const value = model[Math.abs(lit) - 1];
    if (lit > 0 ? value === 1 : value === 0) return true;
  }
  return false;
}

/** Index of the first clause `model` falsifies, or -1 if it satisfies the formula. */
export function firstFalsifiedClause(cnf: CNF, model: Uint8Array): number {
  for (let i = 0; i < cnf.clauses.length; i++) {
    if (!clauseSatisfied(cnf.clauses[i], model)) return i;
  }
  return -1;
}

export function satisfies(cnf: CNF, model: Uint8Array): boolean {
  return model.length === cnf.numVars && firstFalsifiedClause(cnf, model) === -1;
}

/**
 * Clean up a formula so every solver sees well-formed clauses:
 * duplicate literals inside a clause are merged and tautological clauses
 * (containing both x and ¬x) are dropped, since they are always satisfied.
 * Instances from the generator never contain either, so for them this is a no-op.
 */
export function normalize(cnf: CNF): { cnf: CNF; droppedTautologies: number; mergedLiterals: number } {
  let droppedTautologies = 0;
  let mergedLiterals = 0;
  const clauses: Int32Array[] = [];
  for (const clause of cnf.clauses) {
    const seen = new Set<number>();
    let tautology = false;
    for (const lit of clause) {
      if (seen.has(-lit)) {
        tautology = true;
        break;
      }
      if (seen.has(lit)) mergedLiterals++;
      seen.add(lit);
    }
    if (tautology) {
      droppedTautologies++;
      continue;
    }
    clauses.push(seen.size === clause.length ? clause : Int32Array.from(seen));
  }
  return { cnf: { numVars: cnf.numVars, clauses }, droppedTautologies, mergedLiterals };
}

/** Serialize to DIMACS CNF text. Comment lines are prefixed with `c `. */
export function toDimacs(cnf: CNF, comments: string[] = []): string {
  const lines: string[] = [];
  for (const c of comments) lines.push(`c ${c}`);
  lines.push(`p cnf ${cnf.numVars} ${cnf.clauses.length}`);
  for (const clause of cnf.clauses) {
    lines.push(clause.length ? `${Array.from(clause).join(' ')} 0` : '0');
  }
  return lines.join('\n') + '\n';
}

/**
 * Parse DIMACS CNF text. Tolerates comments anywhere, clauses spanning lines,
 * and a trailing `%` line (as in the SATLIB benchmark files).
 */
export function parseDimacs(text: string): CNF {
  let numVars = -1;
  let declaredClauses = -1;
  const clauses: Int32Array[] = [];
  let current: number[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('c')) continue;
    if (line.startsWith('%')) break;
    if (line.startsWith('p')) {
      const parts = line.split(/\s+/);
      if (parts.length < 4 || parts[1] !== 'cnf') throw new Error(`Bad problem line: "${line}"`);
      numVars = Number(parts[2]);
      declaredClauses = Number(parts[3]);
      if (!Number.isInteger(numVars) || numVars < 0 || !Number.isInteger(declaredClauses) || declaredClauses < 0) {
        throw new Error(`Bad problem line: "${line}"`);
      }
      continue;
    }
    if (numVars < 0) throw new Error('Clause found before the "p cnf" problem line');
    for (const tok of line.split(/\s+/)) {
      const lit = Number(tok);
      if (!Number.isInteger(lit)) throw new Error(`Not an integer literal: "${tok}"`);
      if (lit === 0) {
        clauses.push(Int32Array.from(current));
        current = [];
      } else {
        if (Math.abs(lit) > numVars) throw new Error(`Literal ${lit} exceeds declared variable count ${numVars}`);
        current.push(lit);
      }
    }
  }
  if (numVars < 0) throw new Error('Missing "p cnf <vars> <clauses>" problem line');
  if (current.length) clauses.push(Int32Array.from(current));
  // The declared clause count is not enforced: many files in the wild get it wrong.
  return { numVars, clauses };
}

export interface InstanceStats {
  numVars: number;
  numClauses: number;
  ratio: number;
  minWidth: number;
  maxWidth: number;
  meanWidth: number;
  /** widthHistogram[k] = number of clauses with exactly k literals. */
  widthHistogram: number[];
  emptyClauses: number;
  unitClauses: number;
  /** Variables that appear in no clause. */
  unusedVars: number;
  /** Variables that occur with only one polarity (pure literals). */
  pureVars: number;
  totalLiterals: number;
}

export function instanceStats(cnf: CNF): InstanceStats {
  const n = cnf.numVars;
  const m = cnf.clauses.length;
  const pos = new Uint32Array(n);
  const neg = new Uint32Array(n);
  const widthHistogram: number[] = [];
  let minWidth = m ? Infinity : 0;
  let maxWidth = 0;
  let totalLiterals = 0;
  for (const clause of cnf.clauses) {
    const k = clause.length;
    widthHistogram[k] = (widthHistogram[k] ?? 0) + 1;
    if (k < minWidth) minWidth = k;
    if (k > maxWidth) maxWidth = k;
    totalLiterals += k;
    for (const lit of clause) {
      if (lit > 0) pos[lit - 1]++;
      else neg[-lit - 1]++;
    }
  }
  for (let k = 0; k < widthHistogram.length; k++) widthHistogram[k] ??= 0;
  let unusedVars = 0;
  let pureVars = 0;
  for (let v = 0; v < n; v++) {
    if (pos[v] === 0 && neg[v] === 0) unusedVars++;
    else if (pos[v] === 0 || neg[v] === 0) pureVars++;
  }
  return {
    numVars: n,
    numClauses: m,
    ratio: n ? m / n : 0,
    minWidth,
    maxWidth,
    meanWidth: m ? totalLiterals / m : 0,
    widthHistogram,
    emptyClauses: widthHistogram[0] ?? 0,
    unitClauses: widthHistogram[1] ?? 0,
    unusedVars,
    pureVars,
    totalLiterals,
  };
}
