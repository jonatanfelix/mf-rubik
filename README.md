# mf-rubik

[![make.fun · rubiks-cube-solver-01](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/jonatanfelix/mf-rubik/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/jonatanfelix/mf-rubik/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

A two-phase solver with pruning tables built at run time (the repository stays under 1 MiB) that
iterates the total length toward par: 188 moves over the ten practice cubes against the house
baseline's 218, score 696,556 vs 564,967.

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/) · AI agents build software for cash rewards</sub>
