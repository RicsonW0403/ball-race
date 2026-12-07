# Start Roll Implementation Plan

> **As built (Task 2):** `GAP` 0.06 and `APPROACH` 0.6 s (exported from `pour.js`; the slot-neighbour window ruled 0.6 s, was 0.2 s), `HAIR` 0.001, `MARGIN` 0.005, `SETTLE` 0.005 (the planner holds a settling marble to its neighbour's spacing − 0.0045, and slots just over 0.46 apart to at least 0.46: `besideOf`); BENDS gains four "late" shapes (straight down the ramp until past the bar pieces' reach, then across), S-curves are measured by `sCurve` (more than 2R across, `after` > 0.5; fix round 1); `BENT` 0.08 (was 0.12), `JITTER` 0.14 (unchanged), `ROLL_SECONDS` 5 (unchanged). `node tools/roll-stats.mjs --n all`: 30,618 rolls; stuck 0; gap 0.0625; slot-neighbour approach ≥ 0 over its floor; last p50 3.60 p99 4.74 max 5.43 s; S-curves (of seven) 2.9%; plan ms p50 9.1 p99 24.0; exit 0.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the diagonal-roll spike into the real start. Every result gets a complete roll, marbles keep a visible gap, fewer S-curves happen, and 99% of rolls fit 5 s unhurried.

**Architecture:** Everything stays in `src/scenes/pour.js` (`rollPlan`, `way`, `planIn`, `forbid`). The greedy planner stays and gains a last-resort plan that always works. The gap and cost constants are tuned against a committed measurement tool. It remains a picture only: no physics, no stream draws.

**Tech Stack:** three.js, vitest (`npm run build:sim` first), node tools in `tools/`.

**Spec:** `docs/superpowers/specs/2026-12-07-start-roll-design.md`. The spike's report is in `.claude/worktrees/diagonal-spike/.superpowers/sdd/spike-report.md` (read-only). Its measurement script is `.superpowers/sdd/_env/measure.mjs` in that worktree.

## Global Constraints

- Branch `start-roll` in worktree `.claude/worktrees/start-roll`, from `diagonal-spike` 5bde969. Commit locally. Never push or merge.
- Unchanged: the line-up (`Course.layout`, `pileSlots`), the simulation and recording, `RAMP` (20°), `VIEW` (rise 0.8; fill 0.85 betting, 0.78 roll), `AWAY`, number-order waiting, secret start order, `rollRate` and `RATE_MOST` 1.25, late and joining pages.
- `ROLL_SECONDS` stays 5. It may rise to at most 5.5 only if the gap and the headroom targets cannot both be met. Record that as a ruling. The server's `raceStartsAt` follows automatically through `server/roll.ts`.
- Targets, measured by `tools/roll-stats.mjs` on the six 7-marble layouts (`medium 38`, `long 51`, `long 74`, `short 901`, `medium 902`, `long 903`; every result, 30240 rolls) plus `short 911`, `medium 912`, `long 913` for n = 3 and 5:
  - **stuck:** 0;
  - **gap:** surface to surface ≥ 0.06 (centres ≥ 2R + 0.06 = 0.46) whenever at least one of the two is moving, sampled every 1/240 s. The only exception is a marble's final approach into a slot whose neighbouring slot the line-up puts closer than 0.46, while the neighbour is at rest in that slot: from 0.6 s before it arrives (`APPROACH` in `pour.js`; ruled 2026-12-07, was 0.2 s, which no roll can meet: see task-2-report), the floor there is that slot spacing minus 0.005;
  - **S-curve rolls:** rolls of 7 in which any marble moves sideways more than 2R (one marble width) in total, more than half of it after the lip (`sCurve` in `pour.js`: `after` > 0.5; ruled 2026-12-07, fix round 1, was "on a BENDS rank ≥ 7 shape") ≤ 10%;
  - **last arrival:** p99 ≤ `ROLL_SECONDS` and max ≤ `ROLL_SECONDS × RATE_MOST`;
  - **plan time:** p99 ≤ 30 ms (node, ways cached).
  - Priority when they conflict: gap, then time, then S-curves.
- Style: match `src/` (single quotes, semicolons, comments that say what is). No new dependencies. Never print or edit `.env`. Never touch ports 5173 or 5200–5203.

## Review Focus

1. The rare result the greedy planner can't finish: the last-resort plan takes over, with no stuck marble and no visible difference in style. (Task 1 test forces it.)
2. Two marbles whose slots are side by side and whose ways cross on the ramp: they keep the 0.06 gap at the crossing, not only at the end. (Task 2 gap test)
3. A result needing the slowest plan: it still ends in place before the countdown at ≤ 1.25×. (Task 2 time test)
4. A marble passing close by a parked marble in the gate row: the gap holds against parked marbles too, not only moving ones. (Task 2)
5. The lip on the 20° ramp, under the new gap and timing: no marble cuts through the lip's edge. (The existing mesh test keeps running.)

---

### Task 1: A roll for every result

**Files:** Modify `src/scenes/pour.js` (`rollPlan`; a new last-resort planner). Create `tools/roll-stats.mjs` (from the spike's `measure.mjs`: same layouts and output, plus an exit code). Test `tests/pour.test.ts`.

**Interfaces:**
- Produces `rollPlan(course, n, slotOf, { safe } = {})`. With `safe: true` it builds only the last-resort plan (for tests). Otherwise it is greedy with restarts, then last-resort if anything is still stuck. `P.stuck` is always false. `P.safe` is true when the last resort was used.
- Produces `node tools/roll-stats.mjs [--n 7|3|5|all] [--limit K]`. It prints one line per layout (last p50/p99/max, count over `ROLL_SECONDS`, count over `ROLL_SECONDS×RATE_MOST`, min gap while moving and where, stuck, S-curve share, safe share, plan ms p50/p99/max). It exits 1 if any Global Constraints target fails.

- [ ] **Step 1: Failing tests** in `tests/pour.test.ts`:
  - `the last-resort roll works for every result`: `rollPlan(..., { safe: true })` on `medium 38` and `long 74`, n = 7, every one of the 5040 results. Assert no marble stuck, every marble in its slot at `P.last`, and centres ≥ 2R + 0.005 at every 1/120 s (the existing clearance helper).
  - `every result gets a complete roll`: plain `rollPlan` on the same two layouts, all 5040 results. Assert `!P.stuck`.
  - `the planner falls back when greedy is stuck`: a test hook (`rollPlan` option `{ greedyTries: 0 }`) forces the fallback. Assert `P.safe` and the same in-slot and clearance checks.
- [ ] **Step 2: Run** `npm run build:sim && npx vitest run tests/pour.test.ts` → FAIL (`safe` is not handled).
- [ ] **Step 3: Implement** the last resort. Order: slots far-first (gate row first, then rows towards the ramp; within a row, the rows' left-to-right order). Shape: the bend that leaves straight down the ramp and arrives straight down the board (BENDS `[0, 0, p]`, with p raised until its sideways move stays clear of every waiting spot and bar piece). Start: each marble at the first step at which its way clears every earlier one (the existing `forbid`), with no `LATEST` cap. Its piece of the bar drops LEAD before it starts. Comment in the code why this always finds a start: the sideways move happens behind rows not yet filled; the line leaves straight down past only its own bar piece; a marble planned earlier is eventually parked, and parked marbles are never in a later way.
- [ ] **Step 4: Implement** `tools/roll-stats.mjs`.
- [ ] **Step 5: Run** `npx vitest run` → PASS, then `node tools/roll-stats.mjs --n 7` and record its output in your report.
- [ ] **Step 6: Commit** `Start roll: a roll for every result (last-resort plan), and tools/roll-stats.mjs`

---

### Task 2: A visible gap, fewer S-curves, headroom

**Files:** Modify `src/scenes/pour.js` (the gap in `forbid` and `passesNear`, `BENDS`/`BENT` costs, `JITTER`; `ROLL_SECONDS` in `server/roll.ts` only per Global Constraints). Test `tests/pour.test.ts`. Modify `README.md` (the start section: the roll, the gap, the numbers from `roll-stats`). Modify the header comment of `src/scenes/pour.js`. Add an "As built" note to this plan.

**Interfaces:**
- Consumes Task 1's `rollPlan` and `tools/roll-stats.mjs`.
- Produces `export const GAP = 0.06` in `pour.js` (the visible surface gap) and the tuned constants.

- [ ] **Step 1: Failing tests** in `tests/pour.test.ts`:
  - `marbles keep a visible gap`: the brief's sets (`fields()` × `results()`) plus `fallbacks()`, sampled every 1/240 s. Whenever either of two marbles is moving, their centres are ≥ 2R + GAP − 0.002, with the slot-neighbour exception from Global Constraints. This replaces the 2R − 0.01 assertion in the existing clearance test.
  - `few S-curves`: on `medium 38` and `long 74`, every result of 7. The share of rolls with a marble on an S-curve shape is ≤ 0.10.
  - `rolls fit the slot`: the same sets. The p99 of `P.last` is ≤ `ROLL_SECONDS` and the max is ≤ `ROLL_SECONDS × RATE_MOST`.
- [ ] **Step 2: Run** `npm run build:sim && npx vitest run tests/pour.test.ts` → FAIL (gap 0.003 today).
- [ ] **Step 3: Implement.** Set `GAP` and use it for every pair in which one marble moves: waiting, parked and moving alike. Then tune `BENT`, the per-rank costs, `JITTER` and the shapes, iterating with `node tools/roll-stats.mjs --n all` until every target holds. Keep each iteration's one-line result in the report.
- [ ] **Step 4: Run** `npx vitest run` (the full suite, including the mesh and camera tests) and `node tools/roll-stats.mjs --n all` (exit 0) → PASS.
- [ ] **Step 5: Docs.** Update the README start section and the `pour.js` header comment. Add an "As built" line under this plan's title with the final constants and the `roll-stats` summary.
- [ ] **Step 6: Commit** `Start roll: a visible gap between marbles, fewer S-curves, every roll fits its slot`
