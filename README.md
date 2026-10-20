# SAT Lab

Experiments with brute force, CDCL and WalkSAT on randomly generated CNF formulas, as an Astro site that runs entirely in the browser.

- **Generator.** Random CNF in the fixed clause-length model. The number of variables, number of clauses and clause width can each be an exact value or a maximum to sample from (clauses can also be a ratio to the variables). Instances are reproducible from a seed and download as DIMACS.
- **Three canonical solvers.** Brute force (all 2ⁿ assignments in counting order), pure CDCL (two watched literals, 1-UIP learning, backjumping; static variable order, no restarts, no VSIDS, no deletion) and WalkSAT/SKC.
- **Lab.** Configure an experiment (optionally sweeping one parameter), run it across parallel Web Workers and get its own charts and tables: satisfiability curve, runtimes, solved fractions, search effort, every run, outcomes, cactus plot, head-to-head and runtime against instance shape. Every chart downloads as SVG, PNG or CSV, and each experiment downloads as a zip with JSON, CSVs, charts and every instance as `.cnf`. Experiments are saved in the browser's IndexedDB.
- **Report.** [`/report`](src/pages/report.md) explains in depth how the generator and each solver work, with measurements.

## Develop

```bash
npm install
npm run dev        # http://localhost:4321
npm test           # vitest: generator, solvers (CDCL vs brute force on 600 random formulas), experiment pipeline
npm run typecheck
npm run build      # static site in dist/
npm start          # serve dist/ on $PORT (used in production)
```

## Command-line tools

```bash
# Generate DIMACS. Sizes accept N, MIN..MAX or ..MAX; clauses also accept a ratio like 4.26n.
npm run --silent generate -- --vars 50 --clauses 4.26n --width 3 --seed demo > demo.cnf
npm run --silent generate -- --vars 10..40 --clauses ..200 --width 2..5 --count 100 --out instances/

# Solve a DIMACS file with one or all solvers (exit code 10 = SAT, 20 = UNSAT with a single solver).
npm run --silent solve -- demo.cnf
npm run --silent solve -- demo.cnf --solver walksat --noise 0.5 --flips 100000 --tries 10 --time 5000

# Run a lab preset headlessly and write runs.csv, summary.csv and experiment.json.
npm run --silent experiment -- --preset phase-transition --out results/phase
```

Presets: `phase-transition`, `easy-hard-easy`, `brute-force-blowup`, `cdcl-vs-walksat`, `mixed-width`, `two-sat`, `width-sweep`.

## Layout

```
src/lib/rng.ts                  seeded PRNG (cyrb128 + sfc32, unbiased integers)
src/lib/cnf.ts                  CNF type, DIMACS I/O, model checking, instance statistics
src/lib/generator.ts            random instance generation (Floyd sampling)
src/lib/solvers/                bruteforce.ts, cdcl.ts, walksat.ts, runSolver with model verification
src/lib/experiment/             planning, Web Worker pool, statistics, exports, IndexedDB storage, presets
src/lib/charts/                 Observable Plot chart builders, theme, SVG/PNG export
src/components/                 React islands: LabApp, ResultsView, ConfigPanel, GeneratorApp
src/pages/                      index, lab, generator, report.md
scripts/                        generate / solve / experiment CLIs
tests/                          vitest suites
```

## Deployment

Railway builds with `npm run build` and starts with `npm start`, which serves `dist/` with [`serve`](https://github.com/vercel/serve) on `$PORT`. `public/serve.json` adds cross-origin isolation headers so Web Workers get a high-resolution clock.
