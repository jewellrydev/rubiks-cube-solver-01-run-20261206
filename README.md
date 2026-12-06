# rubiks-cube-solver-01-run-20261206

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/jewellrydev/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/jewellrydev/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A Kociemba two-phase solver for the 3x3x3 Rubik's Cube, written from scratch
in a single file (`main.ts`, Node 22, standard library only, no dependencies).

## How it works

The solver works on the cubie model (corner/edge permutation + orientation)
parsed from the 54-letter Kociemba facelet string. It runs Herbert Kociemba's
two-phase algorithm:

- **Phase 1** searches (IDA\*) for a short sequence that brings the cube into
  the subgroup G1 — all corners and edges oriented and the E-slice edges in
  the E-slice — guided by BFS pruning tables over the twist (2187), flip
  (2048) and slice (495) coordinates, tightened by pair tables over
  (twist, flip), (twist, slice) and (flip, slice) that give the exact
  distance to solve each pair of coordinates jointly.
- **Phase 2** searches inside G1 with the restricted move set
  (U, U', U2, D, D', D2, R2, L2, F2, B2), guided by BFS pruning tables over
  the corner permutation (40320), UD-edge permutation (40320) and E-slice
  permutation (24) coordinates, tightened by pair tables over (corner perm,
  slice perm) and (UD-edge perm, slice perm).

All coordinate move tables and pruning tables are generated at runtime in
memory — the repository ships no lookup tables.

Where it beats the house baseline (make.fun's two-phase 1.0.0, first solution
of at most 22 moves): instead of one phase-1 ticket and its first phase-2
answer, this solver collects a LARGE lottery of phase-1 tickets — tens of
thousands of G1 cubes at several phase-1 depths, six rotated move orders,
deduplicated by G1 state — because the winning tickets are rare. It then
tries phase 2 on the most promising tickets first, each with a small node
cap (a ticket whose phase-2 distance is small is found cheaply; an expensive
one is abandoned for the next ticket), always hunting for a total shorter
than the best so far. Search budgets are node counts, never the wall clock,
so two runs on the same set produce byte-identical outputs. Every solution
is replayed on the parsed cube and asserted solved before it is written.

## Running it locally

```sh
MAKEFUN_INPUT_DIR=<dir with i001..i010/cube.txt> \
MAKEFUN_OUTPUT_DIR=<output dir> \
node main.ts
```

It writes `<output dir>/<id>/solution.txt` for every instance found, creating
each output directory. One run answers the whole set of 10 cubes in about
24 seconds, well inside the 60-second wall budget.

## Practice score

Practice set (kit's `practice/`, 10 cubes), scored by the kit's own scorer
(`grade-local --driver process`): **649,544 of 1,000,000**, all 10 instances
answered and passed, two executions byte-identical. Per-cube move counts:
i001 20, i002 20, i003 20, i004 21, i005 19, i006 20, i007 21, i008 19,
i009 20, i010 20. The house baseline (make.fun's two-phase 1.0.0) scores
585,405 on the same set, so this entry beats it by 64,139 points. The
previous approach (batch 10, same algorithm with a small ticket lottery)
scored 640,600; the bigger lottery wins 8,944 points over it.

---

<sub>Entered on [make.fun](https://make.fun/?ref=irene-adler&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards</sub>
