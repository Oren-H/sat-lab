---
layout: ../layouts/Report.astro
title: How SAT Lab works
description: An in-depth account of how SAT Lab generates random CNF formulas and how its brute-force, CDCL and WalkSAT solvers are implemented.
---

# How SAT Lab works

<p class="lead">How the random instances are generated, how each of the three solvers is implemented, and how experiments turn solver runs into numbers you can trust.</p>

<p class="byline">Reference report for SAT Lab · source in <code>src/lib</code> · measurements in this report: Apple M4, Node 25.2, one thread</p>

SAT Lab has three parts. A **generator** produces random formulas in conjunctive normal form (CNF). Three **solvers** decide them: exhaustive brute force, conflict-driven clause learning (CDCL) and the WalkSAT local search. An **experiment harness** runs the solvers on batches of instances in parallel Web Workers and summarises the results. This report covers each part, explains the design decisions, and backs the claims with measurements made with the project's own command-line runner (`npm run experiment`).

## Background and notation

A Boolean formula in **conjunctive normal form** is a conjunction of *clauses*. Each clause is a disjunction of *literals*, and a literal is a variable $x_i$ or its negation $\lnot x_i$. For example

$$
F = (x_1 \lor \lnot x_2 \lor x_3) \land (\lnot x_1 \lor x_2) \land (\lnot x_3)
$$

has three variables and three clauses. An **assignment** maps each variable to true or false. It satisfies a clause if at least one of the clause's literals is true, and it satisfies $F$ if it satisfies every clause. $F$ is **satisfiable** (SAT) if some assignment satisfies it and **unsatisfiable** (UNSAT) otherwise. Deciding which is the case is the Boolean satisfiability problem, the first problem shown to be NP-complete.

Throughout, $n$ is the number of variables, $m$ the number of clauses and $k$ the number of literals in a clause (its *width*). The **clause-to-variable ratio** $\alpha = m/n$ is the single most important parameter of a random formula. A formula whose clauses all have width $k$ is a $k$-CNF formula, and deciding those is $k$-SAT.

SAT Lab reads and writes the standard **DIMACS CNF** text format. A header `p cnf n m` is followed by one clause per line, written as signed variable numbers and terminated by `0`. The formula above is:

```text
c an example
p cnf 3 3
1 -2 3 0
-1 2 0
-3 0
```

## Generating random instances

The generator lives in `src/lib/generator.ts`. It implements the classic **fixed clause-length model** of random $k$-SAT (Mitchell, Selman and Levesque, 1992), generalised so that each of the three size parameters can be fixed or random.

### The model

For fixed $n$, $m$ and $k$, the model $F_k(n, m)$ draws $m$ clauses independently and uniformly at random, with replacement, from the set of all clauses made of $k$ **distinct** variables. There are

$$
N_k(n) = 2^k \binom{n}{k}
$$

such clauses: choose which $k$ variables appear, then choose a sign for each. Drawing *with replacement* means a formula can contain the same clause twice. This matches the textbook model and keeps clauses independent, which makes the model easy to analyse. Distinct variables within a clause rule out tautologies such as $x \lor \lnot x$ and repeated literals such as $x \lor x$, which would silently change a clause's width.

### Exact or "up to a maximum"

Each of the three parameters has a mode:

| Parameter | Exact | Up to max | Extra mode | Sampled |
|---|---|---|---|---|
| Variables $n$ | $n$ = value | uniform on $\{\min,\dots,\max\}$ | — | once per instance |
| Clauses $m$ | $m$ = value | uniform on $\{\min,\dots,\max\}$ | ratio: $m = \operatorname{round}(\alpha n)$ | once per instance |
| Clause width $k$ | $k$ = value | uniform on $\{\min,\dots,\max\}$ | — | **once per clause** |

"Up to max" samples uniformly between a minimum and the given maximum, both inclusive. The minimum defaults to 1 and can be lowered to 0, which allows the degenerate cases:

- **$m = 0$.** The empty conjunction is satisfied by every assignment, so the formula is trivially SAT.
- **$k = 0$ for some clause.** The empty clause has no literal that could be true, so the whole formula is UNSAT.
- **$n = 0$.** No variables exist, so every clause is clamped to width 0 (see below) and the formula is UNSAT as soon as $m \ge 1$.

A minimum of 0 is allowed because these cases are legitimate CNF, but it is rarely what you want. With widths drawn from $\{0,1,2,3\}$, a quarter of all clauses are empty and almost every instance is trivially unsatisfiable. That is why the default minimum is 1.

Width is sampled **per clause** because "variables per clause" is a property of a clause. A mixed-width formula, with widths drawn uniformly from $\{k_{\min},\dots,k_{\max}\}$, is a mixture of $k$-SAT models. Short clauses dominate its behaviour, since a $k$-clause rules out a $2^{-k}$ fraction of all assignments:

$$
\Pr[\text{a random assignment falsifies a clause}] = \mathbb{E}\!\left[2^{-K}\right] = \frac{1}{k_{\max}-k_{\min}+1}\sum_{k=k_{\min}}^{k_{\max}} 2^{-k}.
$$

The **ratio mode** for clauses exists because $\alpha$, not $m$, is what controls satisfiability. Combined with a sweep over $n$, it holds the density fixed while the size grows, which is how scaling experiments are run.

**Clamping.** A clause cannot have more distinct variables than exist, so a sampled width $k > n$ is reduced to $n$. The generator counts how often this happens, and the Generator page reports it.

### The procedure, step by step

The random draws happen in a fixed order. That order is part of the specification, because it is what makes a seed reproducible:

```text
generate(params, seed):
  rng ← sfc32 seeded with cyrb128(seed)
  n ← params.vars.value        or  rng.range(vars.min, vars.max)
  m ← round(ratio · n)         or  params.clauses.value  or  rng.range(...)
  for j = 1 … m:
      k ← params.width.value   or  rng.range(width.min, width.max)
      k ← min(k, n)                                  (clamp)
      S ← FloydSample(n, k, rng)                     (k distinct variables)
      sort S ascending
      for each v in S:  literal ← (rng.bit() = 1) ? −v : +v
      append the clause
```

Each clause is uniform over the $N_k(n)$ possible clauses. Floyd's algorithm yields a uniformly random $k$-subset of variables. The $k$ fair coins yield each of the $2^k$ sign patterns with probability $2^{-k}$, independently of the subset. Sorting changes only how the clause is written, not which clause it is. Because every clause uses fresh draws, the clauses are independent, so the formula follows exactly $F_k(n,m)$, or the corresponding mixture when the sizes are random.

Sorting does change one thing, and the report notes it because it matters for CDCL: the order of literals inside a clause decides which two literals CDCL watches first. With sorted clauses, the first two watches go to the lowest-numbered variables. The search remains deterministic and correct either way.

### Floyd's algorithm

Choosing $k$ distinct variables by rejection ("draw, retry on duplicates") wastes draws when $k$ is close to $n$. Shuffling all $n$ variables costs $O(n)$ per clause. Robert Floyd's algorithm (Bentley and Floyd, 1987) uses **exactly $k$ draws**:

```ts
export function floydSample(n: number, k: number, rng: Rng): number[] {
  const chosen = new Set<number>();
  const out: number[] = [];
  for (let j = n - k + 1; j <= n; j++) {
    const t = rng.range(1, j);                  // uniform on {1 … j}
    const pick = chosen.has(t) ? j : t;         // j cannot be chosen yet
    chosen.add(pick);
    out.push(pick);
  }
  return out;
}
```

**Why it is uniform.** By induction on $j$: suppose after processing $j-1$ the chosen set $S$ is a uniform random $(j-1-(n-k))$-subset of $\{1,\dots,j-1\}$. Let $s = |S|$. A particular $(s+1)$-subset $T \subseteq \{1,\dots,j\}$ arises in two ways. If $j \in T$, the previous set was $T\setminus\{j\}$ and the draw $t$ landed on $j$ or on one of the $s$ elements already chosen: $s+1$ of the $j$ outcomes. If $j \notin T$, the previous set was $T \setminus \{t\}$ for one of the $s+1$ choices of $t \in T$, each with one favourable outcome. Either way the count is $s+1$, the same for every $T$, so the new set is uniform. The test suite checks this empirically: all $\binom{5}{2}=10$ subsets appear with frequency within 6% of $1/10$ over 60,000 samples.

### Randomness and seeds

Every random choice, both in the generator and inside WalkSAT, comes from an `Rng` built from a **seed string** (`src/lib/rng.ts`):

- **Seeding.** The string is hashed with *cyrb128*, a fast public-domain 128-bit string hash, into four 32-bit words.
- **Generator.** Those words seed *sfc32*, Chris Doty-Humphrey's "small fast counting" generator from the PractRand suite. It is a 128-bit-state generator that passes PractRand and TestU01's BigCrush and runs on plain 32-bit integer arithmetic. The first 15 outputs are discarded so that similar seeds (`a/p0/i1`, `a/p0/i2`) diverge immediately.
- **Unbiased integers.** `int(n)` uses rejection sampling. Let $L = 2^{32} - (2^{32} \bmod n)$, the largest multiple of $n$ not above $2^{32}$. Draw $x$ until $x < L$ and return $x \bmod n$. Conditioned on acceptance, $x$ is uniform on $\{0,\dots,L-1\}$, and each residue class mod $n$ contains exactly $L/n$ of those values, so the result is exactly uniform. The more common `Math.floor(Math.random() * n)` has a small bias whenever $n$ does not divide $2^{32}$.
- **Coins.** Fair bits come from the top bit of a 32-bit output.

Because the generator is pure integer arithmetic on a specified draw order, the same `(params, seed)` produces the same formula in every browser and in Node. In an experiment, instance $i$ at sweep point $p$ uses the seed

$$
\texttt{<experiment seed>/p}\,p\,\texttt{/i}\,i ,
$$

so every solver sees the same instances, and any single instance can be regenerated later on the Generator page. Links in the runs table do exactly that.

### What random formulas look like

A few properties follow directly from the model and are useful for reading results.

**Variable occurrences.** A given variable appears in a given $k$-clause with probability $k/n$, so its number of occurrences is $\text{Binomial}(m, k/n)$, which is approximately $\text{Poisson}(k\alpha)$. At $n=20$, $\alpha = 4.25$, $k=3$, a variable appears in $12.75$ clauses on average. The Generator page plots this histogram. A variable is unused with probability $(1-k/n)^m \approx e^{-k\alpha}$, which is negligible at interesting densities.

**The first-moment bound.** A fixed assignment satisfies a random $k$-clause with probability $1 - 2^{-k}$, so the expected number of satisfying assignments is

$$
\mathbb{E}[\#\text{models}] = 2^n \left(1 - 2^{-k}\right)^{m} = \left(2\,(1-2^{-k})^{\alpha}\right)^{n}.
$$

This tends to 0 when $\alpha > \ln 2 \,/ -\ln(1 - 2^{-k})$, which is $\approx 5.19$ for $k=3$. By Markov's inequality, random 3-SAT formulas above that density are unsatisfiable with high probability.

**The phase transition.** The true threshold is lower. Friedgut (1999) proved that random $k$-SAT has a sharp threshold. For 3-SAT it is predicted by the cavity method to be $\alpha^\ast \approx 4.267$ (Mézard, Parisi and Zecchina, 2002), with rigorous bounds $3.52 \le \alpha^\ast \le 4.4898$. For large $k$ the threshold $2^k \ln 2 - \tfrac{1}{2}(1+\ln 2) + o_k(1)$ was proved by Ding, Sly and Sun (2015). For 2-SAT the threshold is exactly $\alpha^\ast = 1$ (Chvátal and Reed, 1992). Below the threshold, almost all formulas are satisfiable; above it, almost none are. At finite $n$ the step is smeared into a slope, and it sharpens as $n$ grows.

The phase-transition preset reproduces this at $n = 20$, with 40 instances per point:

| $\alpha = m/n$ | 3.0 | 3.5 | 4.0 | 4.25 | 4.5 | 5.0 | 5.5 | 6.0 | 7.0 |
|---|---|---|---|---|---|---|---|---|---|
| Satisfiable | 100% | 95% | 90% | 78% | 48% | 38% | 13% | 3% | 0% |

The 50% crossing falls just below 4.5 rather than at 4.27. That is expected: small instances are easier to satisfy by chance, and the crossover drifts down toward $\alpha^\ast$ as $n$ grows. At $n = 75$ the same sweep crosses between 4.25 (47%) and 4.0 (93%).

The 2-SAT preset ($n=100$) shows a threshold just above $\alpha = 1$, as theory says: 93% satisfiable at $\alpha = 1.0$, 57% at 1.4, 5% at 1.6 and 0% from 1.8 on. The 2-SAT transition window shrinks only like $n^{-1/3}$ (Bollobás et al., 2001), so at $n=100$ it is still wide.

**Wider clauses are weaker constraints.** With $n = 20$, $m = 100$ fixed and $k$ swept from 1 to 6, no instance is satisfiable at $k = 1$ or $2$, 18% are at $k=3$ ($\alpha = 5$ is past the 3-SAT threshold), and all are at $k \ge 4$, whose thresholds (≈9.9 and ≈21.1 for $k = 4, 5$) are far above $\alpha = 5$.

## Brute force

The first solver (`src/lib/solvers/bruteforce.ts`) is the baseline: try every assignment.

### Algorithm

```text
a ← (false, false, …, false)
loop:
    if a satisfies every clause: return SAT, a
    increment a as a binary number with x₁ as the least significant bit
    if the counter wrapped around: return UNSAT
```

The search visits the $2^n$ assignments in **binary counting order**: $000\ldots0$, $100\ldots0$, $010\ldots0$, $110\ldots0$, and so on (reading $x_1$ first). It returns the first satisfying assignment in that order. If none exists it has checked all $2^n$, which is the only way to prove unsatisfiability by enumeration.

### Implementation

Before searching, the clauses are flattened into three typed arrays: `clauseStart` (offsets), `litVar` (the 0-based variable of each literal) and `litWant` (the value that makes that literal true). Evaluating a clause is then a tight loop over contiguous memory with one comparison per literal:

```ts
for (let j = 0; j < m; j++) {
  clauseChecks++;
  let sat = false;
  for (let q = clauseStart[j], end = clauseStart[j + 1]; q < end; q++) {
    if (a[litVar[q]] === litWant[q]) { sat = true; break; }
  }
  if (!sat) { ok = false; break; }   // this assignment is refuted
}
```

Two short-circuits matter. A clause stops being checked at its first true literal, and an assignment stops being checked at its first falsified clause. The counter increment is the usual carry loop. It touches two bits on average (amortised $O(1)$), since half of all increments flip one bit, a quarter flip two, and so on.

The clock is read only every 4,096 assignments, so the time limit costs nothing measurable and is overshot by at most one batch (well under a millisecond).

### Cost

Checking an assignment against a random 3-CNF formula is cheap. A fixed assignment falsifies each random clause independently with probability $1/8$. The number of clauses examined before the first falsified one is geometric, with expectation

$$
\sum_{i=1}^{m} \left(\tfrac{7}{8}\right)^{i-1} = 8\left(1 - (7/8)^{m}\right) \approx 8 .
$$

So refuting one assignment costs about 8 clause checks, **independent of $m$**. Brute force's running time is therefore about $8 \cdot 2^n$ clause evaluations on unsatisfiable 3-SAT instances, and less on satisfiable ones, where it stops at the first model. The blow-up preset confirms both effects, at $\alpha = 4.26$ with 12 instances per $n$:

| $n$ | 10 | 14 | 18 | 20 | 22 | 24 | 26 |
|---|---|---|---|---|---|---|---|
| Median assignments checked | 447 | 9,458 | 118,500 | 1.05 M | 985 K | 12.9 M | 41.5 M |
| Clause checks per assignment | 9.4 | 8.3 | 7.7 | 7.7 | 8.0 | 7.6 | 8.0 |
| Median time | 0.06 ms | 0.77 ms | 6.9 ms | 57 ms | 58 ms | 752 ms | 2.76 s |
| CDCL median time | 0.02 ms | 0.03 ms | 0.04 ms | 0.06 ms | 0.04 ms | 0.12 ms | 0.10 ms |

The cost per assignment settles at the predicted ≈8 clause checks, and throughput is roughly 15–18 million assignments per second. (At $n = 26$ the median is truncated by timeouts.) The work doubles with each variable, apart from noise from the satisfiable fraction: at $n=22$, 11 of 12 instances happened to be satisfiable, so the median barely moved. At $n = 26$, half the runs hit the 3-second limit. CDCL, on the same instances, stays near 0.1 ms.

**Reported counters:** assignments checked, clause evaluations, and the fraction of the $2^n$ space explored.

## CDCL

The second solver (`src/lib/solvers/cdcl.ts`) is **conflict-driven clause learning**, the algorithm inside essentially every modern complete SAT solver. Its lineage runs from the DPLL procedure (Davis, Putnam, Logemann and Loveland, 1960–62) through GRASP (Marques-Silva and Sakallah, 1996), which introduced conflict analysis and non-chronological backtracking, to Chaff (Moskewicz et al., 2001) and MiniSat (Eén and Sörensson, 2003).

### "Pure CDCL, no heuristics"

Production solvers owe much of their speed to heuristics layered on top of the core loop. SAT Lab implements the core loop alone, so it measures what clause learning does by itself:

| Component | In SAT Lab | Omitted |
|---|---|---|
| Unit propagation | Two watched literals | — |
| Conflict analysis | First UIP | Learned-clause minimisation |
| Backtracking | Non-chronological backjumping | Chronological backtracking variants |
| Branching | Lowest-numbered unassigned variable | VSIDS / activity scores, look-ahead |
| Polarity | Always false first | Phase saving |
| Restarts | None | Luby / geometric / glucose restarts |
| Clause database | Keeps every learned clause | Deletion by activity or LBD |
| Preprocessing | None | Subsumption, variable elimination |

Two watched literals is a data structure, not a heuristic. It changes how fast propagation runs, not what it concludes. The branching rule is a fixed static order, so the solver's behaviour is a deterministic function of the formula: run it twice and it makes exactly the same decisions.

### Data structures

Variables are 0-based internally. Variable $v$ has two literals, $2v$ (positive) and $2v+1$ (negative), so `lit ^ 1` negates a literal and `lit >> 1` gives its variable. The solver keeps:

- `value[v] ∈ {−1, 0, 1}`: false, unassigned or true;
- `level[v]`: the decision level at which $v$ was assigned;
- `reason[v]`: the index of the clause that forced $v$, or −1 for a decision;
- `trail`: every assigned literal in chronological order, with `trailLim[d]` marking where decision level $d$ begins and `qhead` pointing at the next literal to propagate;
- `clauses`: original and learned clauses as `Int32Array`s, whose first two entries are the **watched literals**;
- `watches[lit]`: the clauses currently watching `lit`.

### Loading the formula

Before search, `runSolver` normalises the input: duplicate literals inside a clause are merged and tautological clauses are dropped (generated instances contain neither). Then:

- an **empty clause** makes the formula UNSAT immediately;
- **unit clauses** are put on the trail at decision level 0, and two contradictory units ($x$ and $\lnot x$) mean UNSAT;
- every other clause is attached to the watch lists of its first two literals.

### Unit propagation with two watched literals

A clause is *unit* when all but one of its literals are false and the last is unassigned. That literal must be made true. Propagation applies this rule until nothing changes (a fixpoint) or some clause has every literal false (a **conflict**).

The two-watched-literal scheme (Chaff) avoids scanning every clause. Each clause watches two of its non-false literals. As long as both watched literals are non-false, the clause can be neither unit nor conflicting, so it needs no attention. When a watched literal becomes false, the solver visits that clause only:

```ts
const falseLit = trail[qhead++] ^ 1;           // this literal just became false
for each clause c in watches[falseLit]:
  if (c[0] === falseLit) swap(c[0], c[1]);     // make c[1] the false watch
  if (value(c[0]) === TRUE) keep watching; continue;   // clause satisfied
  find k ≥ 2 with value(c[k]) !== FALSE:
    move the watch: swap(c[1], c[k]); watches[c[1]].push(c); continue;
  // no replacement found
  if (value(c[0]) === FALSE) return CONFLICT(c);
  enqueue(c[0], reason = c);                   // c is unit: c[0] is forced
```

Watch lists are compacted in place as clauses move away. Backtracking needs **no** watch updates at all: unassigning variables can only make watched literals non-false again, which never breaks the invariant. This is the main reason the scheme is fast.

### Decisions

When propagation reaches a fixpoint without conflict, the solver opens a new decision level and assigns the **lowest-numbered unassigned variable** to **false**. A cursor `nextVar` remembers that every variable below it is assigned. Backjumping lowers it to the smallest unassigned variable, so finding the next decision is amortised $O(1)$. If the cursor reaches $n$, every variable is assigned without conflict, and the assignment is returned as a model.

### Conflict analysis: the first UIP

Each implied literal records its reason clause, so the trail forms an **implication graph**: the literals of a reason clause point to the literal it forced. A conflict means this graph has derived both $\ell$ and $\lnot\ell$ for some variable. Analysis walks the conflict back to a cause and turns it into a new clause.

The solver uses the **first unique implication point** (1-UIP) scheme of Zhang et al. (2001). Starting from the conflicting clause, it repeatedly *resolves* on the most recently assigned literal of the current decision level, using that literal's reason clause, until exactly one current-level literal remains. That literal, the UIP, dominates the conflict: every path in the implication graph from the current decision to the conflict passes through it.

```ts
let pathCount = 0, p = -1, idx = trailLen - 1, ci = conflict;
do {
  for (const q of clauses[ci]) {
    if (q === p) continue;                       // the literal this reason implied
    const v = q >> 1;
    if (!seen[v] && level[v] > 0) {
      seen[v] = 1;
      if (level[v] >= currentLevel) pathCount++; // resolve it away later
      else learnt.push(q);                       // keep: from an earlier level
    }
  }
  while (!seen[trail[idx] >> 1]) idx--;          // newest marked literal
  p = trail[idx--];
  ci = reason[p >> 1];
  seen[p >> 1] = 0;
  pathCount--;
} while (pathCount > 0);
learnt[0] = p ^ 1;                               // the negated UIP
```

Level-0 literals are skipped because they are permanent consequences of the formula. The learned clause contains the negated UIP and the negations of the earlier-level assignments that contributed to the conflict. Every literal in it is false under the current assignment.

### Backjumping

Let $b$ be the highest decision level among the learned clause's literals other than the UIP, or 0 if there are none. The solver **backjumps** to level $b$, undoing every assignment above it. At that level all of the learned clause's literals except the UIP's are still false and the UIP's variable is unassigned, so the new clause is **unit**. It is attached, with watches on the UIP literal and a level-$b$ literal, and the UIP literal is immediately forced with the learned clause as its reason. A learned unit clause backjumps to level 0, where it becomes a permanent fact.

Backjumping is *non-chronological*. Plain DPLL undoes only the most recent decision. CDCL can jump over several levels whose decisions played no part in the conflict. The counter **levels skipped by backjumping** totals $(d - 1 - b)$ over all conflicts, where $d$ is the level at which the conflict occurred.

### Why it is correct and why it stops

*Soundness.* Each learned clause is derived from existing clauses by resolution, so it is implied by the original formula. Adding it never removes a model. A SAT answer is checked independently in any case (see verification below).

*UNSAT is genuine.* A conflict at decision level 0 involves only literals forced by the formula itself, with no decisions behind them, so the formula is unsatisfiable.

*Termination.* Every learned clause is **new**. Suppose the learned clause were already in the database. At level $b$, after propagation finished, all its literals except the UIP's were already false. The clause would then have been unit at level $b$ and would have forced the UIP literal at level $b$ or lower. But the UIP variable was assigned at the conflict level, which is above $b$, a contradiction. No clause is ever deleted, and only finitely many clauses exist over $n$ variables (at most $3^n$), so the number of conflicts is finite. Between conflicts, the number of decisions is at most $n$. The search therefore terminates without restarts.

### What to expect

With a static variable order and no restarts, this CDCL is far weaker than a production solver. It still learns enough to dominate brute force. The easy–hard–easy preset ($n = 75$, 30 instances per point) shows the classic pattern of Mitchell, Selman and Levesque:

| $\alpha$ | 2.0 | 3.0 | 3.75 | 4.0 | 4.25 | 4.5 | 5.0 | 6.0 | 7.0 | 8.0 |
|---|---|---|---|---|---|---|---|---|---|---|
| Satisfiable | 100% | 100% | 100% | 93% | 47% | 37% | 0% | 0% | 0% | 0% |
| Median conflicts | 0 | 4 | 21 | 85 | 339 | 319 | 251 | 137 | 83 | 52 |
| Median decisions | 42 | 32 | 57 | 133 | 461 | 422 | 324 | 166 | 102 | 63 |
| Median time | 0.03 ms | 0.05 ms | 0.17 ms | 0.57 ms | 2.7 ms | 2.4 ms | 1.8 ms | 0.90 ms | 0.55 ms | 0.39 ms |

Under-constrained formulas are satisfied by the first guesses with almost no conflicts. Over-constrained formulas are refuted quickly because conflicts come early and learned clauses are short. The hard instances sit at the threshold, where effort peaks at roughly 80 times the time needed at $\alpha = 2$.

Near the threshold the cost grows exponentially with $n$. In the CDCL-vs-WalkSAT preset ($\alpha = 4.0$, 20 instances per size), CDCL's median time goes from 0.05 ms at $n = 25$ to 1.7 ms at $n = 100$, 41 ms at $n = 125$ and 291 ms at $n = 150$, where one instance exceeded the 5-second limit. The spread is wide: at $n = 125$ the 90th percentile is 1.2 s, thirty times the median. That heavy tail is exactly what restarts and activity-based branching exist to cut.

**Reported counters:** decisions, propagations (literals forced by unit propagation), conflicts, learned clauses, mean learned-clause length, maximum decision level and levels skipped by backjumping.

## WalkSAT

The third solver (`src/lib/solvers/walksat.ts`) is **WalkSAT**, the stochastic local search of Selman, Kautz and Cohen (1994). It improved on GSAT (Selman, Levesque and Mitchell, 1992) by focusing every move on a falsified clause.

### Algorithm

```text
for try = 1 … maxTries:
    σ ← uniformly random assignment
    for flip = 1 … maxFlips:
        if σ satisfies F: return SAT, σ
        C ← a uniformly random clause falsified by σ
        for each variable x in C:
            break(x) ← number of clauses that x's current literal alone satisfies
        if some x in C has break(x) = 0:  flip one of them              (free move)
        else with probability p:          flip a random variable of C   (random walk)
        else:                             flip one minimising break(x)  (greedy move)
return UNKNOWN
```

This is the original WalkSAT pick rule, often called *WalkSAT/SKC*. Ties are broken uniformly at random. Some points deserve comment:

- **Why the clause matters.** Every variable in $C$ is false-making for $C$, so flipping any of them satisfies $C$. Focusing on a falsified clause guarantees each move fixes something, and picking the clause at random spreads the effort.
- **Why break counts, not net gain.** Flipping $x$ satisfies $C$ and possibly other clauses (its *make* count), and falsifies the clauses for which $x$'s current literal was the only true one (its *break* count). WalkSAT/SKC deliberately scores by break alone: it minimises damage rather than maximising net gain as GSAT does. This works well in practice, and break counts are cheaper to maintain.
- **Free moves.** If a variable can be flipped without breaking anything, the move is strictly improving and is always taken, even when the noise coin would have called for a random walk.
- **Noise.** The random-walk probability $p$ lets the search leave local minima. With $p = 0$ the search is greedy and can cycle. With $p = 1$ it is a pure random walk, as in Papadimitriou's (1991) 2-SAT algorithm. Near the 3-SAT threshold, the best noise for WalkSAT/SKC is typically around 0.5–0.6 (Hoos and Stützle, 2004). SAT Lab defaults to 0.5.
- **Tries.** After `maxFlips` flips without success, the search restarts from a fresh random assignment, up to `maxTries` times. The defaults are 100,000 flips × 10 tries.

### Implementation

Three structures make each step cheap:

- `numTrue[c]`: the number of true literals in clause $c$;
- `unsat`, `unsatPos`: an array of falsified clauses plus each clause's position in it, so insertion, deletion (swap with the last element) and uniform sampling are all $O(1)$;
- occurrence lists in compressed form (`occStart`, `occ`): the clauses containing each literal.

The break count of $x$ scans the clauses containing $x$'s currently true literal and counts those with `numTrue[c] = 1`. A flip walks the two occurrence lists of $x$, incrementing `numTrue` where the literal became true (removing clauses that just became satisfied from `unsat`) and decrementing where it became false (adding clauses that just became falsified). Both operations cost $O(\text{occurrences of } x)$, about $k\alpha$ on a random formula, independent of $m$. In practice the solver performs roughly 0.5–2 million flips per second.

WalkSAT draws its random choices from its own `Rng`, seeded with the instance seed plus `#walksat`, so a WalkSAT run is reproducible too.

### Incompleteness

WalkSAT can find a model, but it can never prove that none exists. It stops with **UNKNOWN** for one of three reasons:

- `flip-limit`: it used up every flip of every try;
- `timeout`: it hit the time limit;
- `empty-clause`: the formula contains an empty clause, which has no variable to flip.

On an unsatisfiable instance it therefore always spends its full budget. In the phase-transition preset (20,000 flips × 5 tries), WalkSAT's median time jumps from 0.06 ms at $\alpha = 4.25$ to 64 ms at $\alpha = 4.5$. The search did not slow down. The median instance became unsatisfiable, and WalkSAT spent 100,000 flips failing to satisfy it. **For a fair comparison with a complete solver, filter the results to satisfiable instances.** The lab's "Instances: Satisfiable" filter does this for every chart at once.

On satisfiable instances WalkSAT is excellent. At $n = 20$ its median flip count grows from about 5 at $\alpha = 2$ to about 50 at $\alpha = 4.25$. On larger formulas it pulls away from static-order CDCL. Restricted to the satisfiable instances of the CDCL-vs-WalkSAT preset ($\alpha = 4.0$):

| $n$ | 25 | 50 | 75 | 100 | 125 | 150 |
|---|---|---|---|---|---|---|
| Satisfiable instances | 19 / 20 | 18 / 20 | 16 / 20 | 17 / 20 | 16 / 20 | 19 / 20 |
| CDCL median | 0.05 ms | 0.08 ms | 0.70 ms | 1.4 ms | 30 ms | 247 ms |
| WalkSAT median | 0.06 ms | 0.13 ms | 0.23 ms | 0.39 ms | 1.4 ms | 1.3 ms |

At $n = 150$ WalkSAT is about 190 times faster on the median satisfiable instance. On the unsatisfiable ones it had no chance at all.

**Reported counters:** flips, tries, free/random/greedy moves, and the fewest falsified clauses seen.

## The experiment harness

### Configuration and sweeps

An experiment specifies generator parameters, an optional **sweep** of one parameter (variables, clauses or ratio, or clause width) over `from … to` in steps of `step`, the number of instances per sweep point, the solvers and their settings, a per-run time limit, a seed and a number of parallel workers. Sweep values are computed as `from + i·step` and rounded (to integers, or to 6 decimal places for ratios), so a sweep from 2 to 7 in steps of 0.25 visits exactly 21 clean values with no floating-point drift. A sweep can have up to 200 points, and an experiment up to 50,000 instances.

### Running in the browser

The plan is a list of **jobs**, one per instance. A job generates its instance from its seed and runs every selected solver on it in turn, so all solvers see the same formula. Jobs are ordered instance-major (instance 0 at every point, then instance 1 at every point, …). That way a cancelled or still-running sweep already covers the whole range, and its charts fill in evenly instead of left to right.

A pool of **Web Workers** (by default one fewer than the number of logical cores, at most 8) pulls jobs from a queue. Before measuring anything, each worker runs every solver on a few small instances so the JavaScript engine has compiled the hot loops. Otherwise the first runs would measure the compiler rather than the algorithm. Results stream back to the page, are merged into the experiment every 0.4 s and are saved to the browser's IndexedDB every 5 s and on completion. Stopping an experiment terminates the workers, which halts even a solver in the middle of a run, and keeps everything finished so far.

The site is served with cross-origin isolation headers (`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`). Browsers give cross-origin-isolated pages a finer clock: in Chrome, `performance.now()` resolves to 5 µs instead of 100 µs. Other browsers differ, but isolation never makes the clock coarser.

### Time limits

Solvers enforce the time limit cooperatively by reading the clock at fixed intervals: brute force every 4,096 assignments, CDCL every 256 iterations of its main loop, WalkSAT every 1,024 flips. A timed-out run reports outcome UNKNOWN with stop reason `timeout`, its elapsed time, and its counters at that moment.

### Verification

Every SAT answer comes with a model, and the harness re-checks that model against the **original, un-normalised** formula, independently of the solver that produced it. The result is stored as `verified`. Across solvers, each instance gets a pooled verdict: **SAT** if any solver returned a verified model, **UNSAT** if a complete solver proved it, **undetermined** if no solver answered, and **solvers disagree** if both a verified model and an UNSAT proof exist. That last case can only arise from a bug, and the results page raises an alarm if it ever happens.

### Statistics

- **Medians and quartiles** use linear interpolation between order statistics. Medians are used rather than means because solver runtimes on random instances are heavy-tailed: one hard instance can dominate a mean.
- **Unsolved runs.** By default, runs that gave up count at the time they actually used, which for a timeout is the limit. This avoids survivorship bias: excluding failures would make a struggling solver look fast. A filter switches to solved runs only.
- **Satisfiable fraction** is computed among decided instances. When some instances are undetermined, the chart shades the range between counting all of them as UNSAT and all of them as SAT.
- **Cactus plot.** For each solver, the solved runs' times are sorted ascending and plotted against their rank. A point $(x, y)$ means "the $x$ fastest-solved instances each took at most $y$". This is the standard summary in SAT competitions.
- **Head to head.** One dot per instance, at (time of solver A, time of solver B), on log–log axes. Dots below the diagonal are instances where B was faster.
- **Search effort.** Every solver counter can be charted against the sweep. Counters such as conflicts or flips do not depend on the machine, the browser or the other workers, so they are the most reliable basis for comparison. Time is what you ultimately care about, but it is noisy.

Charts are drawn with Observable Plot. Solvers keep a fixed colour across every chart (CDCL blue, WalkSAT orange, brute force aqua), chosen from a palette validated for colour-vision deficiencies. Every chart has a table view and downloads as SVG, PNG or CSV.

### Data formats

Each experiment can be downloaded as a zip containing:

- `README.txt`: a plain-language summary of the configuration;
- `experiment.json`: the full configuration, environment and every run record;
- `runs.csv`: one row per (instance, solver) with `point, x, instance, seed, n, m, mean_width, ratio, solver, outcome, stop_reason, time_ms, verified`, followed by every counter;
- `summary.csv`: one row per (sweep point, solver) with run counts, outcome counts, time quantiles and the median and mean of every counter;
- `charts/*.svg`: every chart, with its title and legend;
- `instances/*.cnf`: every instance in DIMACS format, regenerated from its seed, with the parameters and seed in the header comments (up to 2,000 instances).

The same CSV and JSON files can be produced headlessly with `npm run experiment -- --preset <id>`. That runner produced every table in this report.

### Caveats when reading timings

- **Sub-millisecond times are noisy.** Many runs on small instances take microseconds. Compare effort counters when times are this small.
- **Parallel workers share the machine.** Running 8 workers can slow each one through shared caches and thermal limits. Use one worker when exact timings matter.
- **Background tabs may be throttled.** Keep the lab tab visible during long experiments.
- **JavaScript is not C.** Absolute speeds are perhaps 2–5 times slower than equivalent C. Relative comparisons between the three solvers, which share the same runtime, are what this tool is for.
- **Finite size.** Thresholds and scaling laws are asymptotic, and small-$n$ results show their finite-size versions.

## Testing the implementation

The test suite (`npm test`, 31 tests) checks the components against each other and against known answers:

- the PRNG is deterministic per seed and its integers are uniform;
- Floyd sampling returns distinct values and every subset is equally likely;
- the generator produces exactly the requested shape, respects ranges in "max" mode, negates about half of all literals, clamps widths and is reproducible;
- DIMACS round-trips, including multi-line clauses and the SATLIB `%` terminator;
- the solvers handle the empty formula, empty clauses and contradictory units, and CDCL refutes the pigeonhole formula $\text{PHP}^5_4$;
- **on 600 random formulas** of mixed width and density, CDCL and brute force always agree, every SAT model verifies, and WalkSAT finds a model for every satisfiable instance;
- experiment plans, CSV files and the zip bundle are consistent with the runs that produced them.

## References

- M. Davis and H. Putnam. A computing procedure for quantification theory. *J. ACM*, 1960.
- M. Davis, G. Logemann and D. Loveland. A machine program for theorem-proving. *Comm. ACM*, 1962.
- J. Bentley and R. Floyd. Programming pearls: A sample of brilliance. *Comm. ACM*, 1987.
- C. Papadimitriou. On selecting a satisfying truth assignment. *FOCS*, 1991.
- D. Mitchell, B. Selman and H. Levesque. Hard and easy distributions of SAT problems. *AAAI*, 1992.
- B. Selman, H. Levesque and D. Mitchell. A new method for solving hard satisfiability problems. *AAAI*, 1992.
- V. Chvátal and B. Reed. Mick gets some (the odds are on his side). *FOCS*, 1992.
- B. Selman, H. Kautz and B. Cohen. Noise strategies for improving local search. *AAAI*, 1994.
- J. Marques-Silva and K. Sakallah. GRASP: A new search algorithm for satisfiability. *ICCAD*, 1996.
- E. Friedgut. Sharp thresholds of graph properties, and the k-SAT problem. *J. AMS*, 1999.
- M. Moskewicz, C. Madigan, Y. Zhao, L. Zhang and S. Malik. Chaff: Engineering an efficient SAT solver. *DAC*, 2001.
- L. Zhang, C. Madigan, M. Moskewicz and S. Malik. Efficient conflict driven learning in a Boolean satisfiability solver. *ICCAD*, 2001.
- B. Bollobás, C. Borgs, J. Chayes, J. H. Kim and D. Wilson. The scaling window of the 2-SAT transition. *Random Structures & Algorithms*, 2001.
- M. Mézard, G. Parisi and R. Zecchina. Analytic and algorithmic solution of random satisfiability problems. *Science*, 2002.
- N. Eén and N. Sörensson. An extensible SAT-solver. *SAT*, 2003.
- H. Hoos and T. Stützle. *Stochastic Local Search: Foundations and Applications*. Morgan Kaufmann, 2004.
- A. Kaporis, L. Kirousis and E. Lalas. The probabilistic analysis of a greedy satisfiability algorithm. *Random Structures & Algorithms*, 2006.
- J. Díaz, L. Kirousis, D. Mitsche and X. Pérez-Giménez. On the satisfiability threshold of formulas with three literals per clause. *Theoretical Computer Science*, 2009.
- J. Ding, A. Sly and N. Sun. Proof of the satisfiability conjecture for large k. *STOC*, 2015.
