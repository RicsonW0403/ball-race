# Smoother Races Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Medium and Long become one line with no hairpins, a few gentle alternating bends and no mid-course Spiral
Drop. The four rough obstacles are eased until they run as smoothly as the smooth ones. Race times stay in each
track's window.

**Architecture:**
- A shared measuring module (`src/sim/smooth.js`) turns a race recording into roughness and spread numbers, and
  `tools/race-stats.mjs` gates the spec's targets on 180 races.
- Obstacles are eased in place in `src/track.js`.
- The one-line course reuses the single-level path Short already uses, with `modTurn` generalised into `modBend`,
  which builds both the old hairpin and the new gentle bends.
- Bend count and length per track live in `TRACKS` (`server/courses.ts`). That way the server knows a course's
  length from its piece list alone, and only the angles and sides come from the course's seeded stream.

**Tech Stack:** three.js and cannon-es simulation in plain JS (`src/`), a Node TS server (`server/`), vitest, and
Node tools with worker threads.

**Spec:** `docs/superpowers/specs/2026-12-07-smooth-race-design.md`

## Global Constraints

- **Branch and worktree:** branch `smooth-race` in `.claude/worktrees/smooth-race`, from `diagonal-spike` 5bde969.
  Commit locally. Never push or merge.
- **No hairpins:** Medium and Long become one level each, like Short, as a single line from the start to the finish
  funnel.
- **Bends:** each Medium or Long course gets 2–4 gentle bends of 15–30°, alternating left and right, on the plain
  stretches between pieces (never inside an obstacle). Short gets 0–2. Where a course has no plain stretch for a
  bend, the bend is skipped rather than adding length.
- **One Spiral Drop at most:** `TRACKS.long.spirals = 0`. The finish funnel stays.
- **Easier obstacles** (Peg Forest, S-Bend Slalom, Block Party, Chopstick Bridge), each measured over its passes:
  - stalls in no more than 3% of passes, none longer than 1 s;
  - no marble stays within a 0.4 radius for more than 1.5 s;
  - nothing moves backwards more than 0.2 units.

  Each keeps its name and character, with fewer rows, wider gaps and clear lanes. Wedges, Snake, Jar, Rods and
  Spiral Drop are not changed.
- **Spread**, measured on every straight and bend outside the run-in and the start board:
  - marbles spend no more than 25% of their time within one marble width of a wall;
  - after a bend they are back to that within 2 s.
- **Time windows:** Short 15–30 s, Medium 30–45 s, Long 45–60 s. Lengthen tracks where needed, and refit `ESTIMATE`
  (`node tools/course-estimate.mjs --fit`).
- **Unchanged:**
  - obstacle counts (Short 2, Medium 3, Long 4) and zone counts;
  - the start (the ramp, line-up and gate), payouts, betting and fairness;
  - no new obstacle types.
- **Determinism:** the sim stays deterministic (`tools/determinism-test.mjs`). Bends come from the course's own seeded
  stream (`Course.rand`).
- **No version switch for old rounds.** A saved room course the new rules refuse runs the track default, through the
  existing `roomOf` fallback in `server/store.ts`.
- **Commentary:** the "Hairpin turn! Hug the wall!" line goes.
- **Style:** match `src/` (single quotes, semicolons, comments that say what is).
- **Never:** add dependencies, print or edit `.env`, or touch ports 5173 or 5200–5204.

## Review Focus

1. **Saved Long rooms:** a saved Long room course that contains `spiral`, or a saved Medium/Long course outside the
   new `run` range, runs the track default and shows `saved_course_error`. It must not crash or refuse to open a
   round. (Task 3 test.)
2. **Bends on the course map:**
   - a marble on a bend gets the right `progress` (it never jumps back) and `locate().x` (relative to the curved
     centreline);
   - rankings and the chase camera don't flicker across a bend joint.

   (Task 3 tests.)
3. **Same course on every page:** the same seed and order build the same bends (angle and side) on every page, and
   the race recording is unchanged run to run. (Task 3 test, plus `tools/determinism-test.mjs`.)
4. **The old `?modules=N` course** keeps its hairpins, now built by `modBend`. Its joints stay flush. (Task 3: the
   existing joint test keeps a no-track course in its list.)
5. **An eased obstacle that is now too easy** (marbles stream through in file) would make races predictable, against
   the anti-goal. Task 2 reports how positions change across each eased obstacle, before and after (information
   only).

---

### Task 1: Measure roughness and spread

**Files:**
- Create: `src/sim/smooth.js` (pure functions over samples)
- Create: `tools/race-stats.mjs` (Node only, worker threads like `tools/course-estimate.mjs`)
- Test: `tests/smooth.test.ts`
- Modify: `README.md` (one row in the tools table)

**Interfaces:**
- Produces:
  - `sampleRace(sim: RaceSim): Sample[][]`, one array per marble at the recording's 60 Hz until that marble finishes.
    Each sample is `{ t, p, seg, kind, x, pos }`:
    - `t`: seconds;
    - `p`: `course.progress(pos)`;
    - `seg`: `locate(pos).index`;
    - `kind`: `locate(pos).kind`;
    - `x`: `locate(pos).x`;
    - `pos`: `{ x, y, z }`.
  - `passes(samples: Sample[], kinds: string[]): Pass[]`. A pass is `{ kind, seg, samples }`, the run of one marble's
    samples on one segment of a listed kind, from its first sample there to its last.
  - `roughness(pass: Pass): { stall: number, stay: number, back: number }`, all in seconds or units.
  - `wallShare(samples: Sample[][], opts?: { after?: [number, number] }): { near: number, all: number }`.
  - Constants: `STALL = { window: 0.5, min: 0.25 }`, `STAY_R = 0.4`, `NEAR_WALL = TRACK_W / 2 - 3 * MARBLE_R`
    (1.65), `SPREAD_KINDS = ['plain', 'bend', 'turn', 'slow', 'boost']`, `BEND_KINDS = ['bend', 'turn']`.
  - `tools/race-stats.mjs [--gate obstacles|spread|all] [--seeds N]`. It exits 1 if a gated target fails.

Definitions (these are the spec's targets made exact; use them verbatim):
- **Stalled sample:** `p(t) − p(t − 0.5 s) < 0.25`.
- **Stall:** a maximal run of stalled samples in a pass. Its length is (last stalled `t`) − (first stalled `t` − 0.5).
  - A pass **stalls** if it has any stall.
  - `roughness().stall` is the pass's longest stall (0 if none).
- **Stay:** the longest span `t_b − t_a` within a pass during which every position stays within 0.4 of `pos(t_a)`.
- **Back:** the largest drop of `p` below its running maximum within the pass.
- **Near wall:** `|x| > NEAR_WALL` (the marble's surface is within one marble width, 2R, of the rail face).
  - `wallShare().near` is near-wall samples over all samples on `SPREAD_KINDS` segments.
  - With `after: [2, 4]`, it counts only samples taken 2–4 s after the marble last left a `BEND_KINDS` segment, and
    still on a `SPREAD_KINDS` segment.

- [ ] **Step 1: Write the failing tests** in `tests/smooth.test.ts`. Use hand-built samples, not the sim:

```ts
it('a marble that sits still for 1.2 s inside a pass is one stall of 1.2 s', () => {
  // 60 Hz samples on seg 3 kind 'pegs': p rises 3/s for 1 s, holds for 1.2 s, rises again for 1 s
  expect(roughness(pass).stall).toBeCloseTo(1.2, 1)
})
it('steady progress at pace has no stall, no stay over 0.2 s and no backward move', () => { /* stall 0, stay < 0.2, back 0 */ })
it('rolling back 0.3 then on again is a backward move of 0.3', () => { expect(roughness(pass).back).toBeCloseTo(0.3, 2) })
it('jiggling inside a 0.3 circle for 2 s is a stay of 2 s', () => { expect(roughness(pass).stay).toBeGreaterThanOrEqual(1.95) })
it('passes split a marble\'s samples by segment and keep only the listed kinds', () => { /* two pegs segs → two passes; plain dropped */ })
it('wall share counts |x| > 1.65 on straights and bends only', () => { /* 1 of 4 near on plain, runin samples ignored → 0.25 */ })
it('the after-bend share only counts samples 2–4 s after leaving a bend', () => { /* near samples at 1 s after: ignored */ })
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/smooth.test.ts`. Expected: FAIL, the module isn't found.

- [ ] **Step 3: Implement `src/sim/smooth.js`** to the definitions above. `sampleRace` reads `sim.sim.frames` (`F`
  floats per body, position first) and `sim.course`, and stops a marble's samples at its finish (`sim.sim.st[i]`).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/smooth.test.ts`. Expected: PASS.

- [ ] **Step 5: Write `tools/race-stats.mjs`.**
  - **Races:** for each track and seeds 1..N (default 60), `drawCourse(rng(seed), { track })`, then
    `new RaceSim({ seed, order, track }).run({ sliceMs: Infinity })`, with 7 marbles, spread over all cores.
  - **Output per obstacle id**, across all tracks:
    - passes;
    - stalled share;
    - longest stall;
    - p99 and max stay;
    - max back;
    - an information column `mix`: the mean absolute change in rank between entering and leaving the obstacle.
  - **Output per track:**
    - wall share, overall and after-bend;
    - winner and last-marble times (5th–95th percentile);
    - the share of races that fit (`raceFits`).
  - **Gates:**
    - `obstacles`: pegs, slalom, blocks and bridge, plus wedges, snake, jar and rods, must each have stalled
      ≤ 3%, longest stall ≤ 1.0, max stay ≤ 1.5 and max back ≤ 0.2. Print the spiral row, but don't gate it.
    - `spread`: overall ≤ 0.25 and after-bend ≤ 0.25 on every track.
    - `all`: both.
  - Print `ok`/`FAIL` per target and exit 1 on any FAIL.
  - Usage goes in the header comment.

- [ ] **Step 6: Record the baseline.** Run `node tools/race-stats.mjs --gate all`. Expected today: FAIL on pegs,
  slalom, blocks and bridge, and on spread after the hairpins. Paste the output into the report. The spec's earlier
  figures, from 180 races (pegs 25% stalled up to 2.85 s, slalom backwards up to 0.58), are the sanity check. A
  baseline far from them means a definition is off.

- [ ] **Step 7: README.** Add a tools-table row for `tools/race-stats.mjs`: usage, what it measures, Node only, and
  that it exits 1 on a failed target.

- [ ] **Step 8: Commit**

```bash
git add src/sim/smooth.js tools/race-stats.mjs tests/smooth.test.ts README.md
git commit -m "Race stats: measure stalls, stays, backward moves and wall-hugging"
```

---

### Task 2: Ease Peg Forest, S-Bend Slalom, Block Party and Chopstick Bridge

**Files:**
- Modify: `src/track.js` (`mod_pegs`, `mod_slalom`, `mod_blocks`, `mod_bridge` only)
- Modify: `server/courses.ts` (the four `PIECES[].detail` texts, to match the new layouts)
- Modify: `README.md` (the four obstacle rows)
- Test: `tests/smooth.test.ts`

**Interfaces:**
- Consumes: Task 1's `sampleRace`, `passes`, `roughness`, and `tools/race-stats.mjs --gate obstacles`.
- Produces: nothing new. `DIMS` lengths and slopes stay as they are, so course lengths don't change.

- [ ] **Step 1: Write the failing test** in `tests/smooth.test.ts`:

```ts
it.each(['pegs', 'slalom', 'blocks', 'bridge'])('%s runs smoothly: stalls ≤ 3%%, none over 1 s, no stay over 1.5 s, nothing back over 0.2', async (id) => {
  // 12 races on short courses that hold the obstacle (first draws from rng(seed) for seeds 1.. that include it), 7 marbles
  expect(stalledShare).toBeLessThanOrEqual(0.03)
  expect(longestStall).toBeLessThanOrEqual(1.0)
  expect(maxStay).toBeLessThanOrEqual(1.5)
  expect(maxBack).toBeLessThanOrEqual(0.2)
})
```

- [ ] **Step 2: Run it to verify it fails.** Run `npx vitest run tests/smooth.test.ts`. Expected: FAIL on at least pegs
  and slalom.

- [ ] **Step 3: Ease the four obstacles.** Each keeps its character:
  - **Peg Forest** stays a field of pegs: fewer rows and wider gaps (at least 2 marbles, 0.8), with no wall pockets.
  - **S-Bend Slalom** keeps alternating baffles: fewer of them, a shallower angle, and a reach that leaves a clear
    lane, so a marble never has to roll back uphill.
  - **Block Party** stays staggered toy blocks: fewer rows, and gaps of at least 0.8.
  - **Chopstick Bridge** keeps lanes over a gap and the felt tray: no lane narrower than the marble can roll
    straight through, and a tray that doesn't hold marbles.

  Don't change `DIMS`. Tune by running `node tools/race-stats.mjs --gate obstacles` until every gated row says `ok`.
  Fewer rows means fewer `this.rnd` draws. That shifts later draws in the course stream, which is allowed (no version
  switch).

- [ ] **Step 4: Run the gate and the test**

Run: `node tools/race-stats.mjs --gate obstacles` (expected: exit 0) and `npx vitest run tests/smooth.test.ts`
(expected: PASS).

- [ ] **Step 5: Keep races in their windows.**
  - Run `node tools/course-fits.mjs --defaults`. Expected: every default fits at least 23 of 24 seeds, on every track.
  - If a track's races now finish early, raise nothing yet: Task 3 refits lengths and paces. Report the numbers.
    Only a default below 23/24 needs a fix here, and the fix is that track's pace in `TRACKS`.

- [ ] **Step 6: Update the texts.** Update the four `detail` strings in `server/courses.ts` and the README rows for
  those obstacles to describe the new layouts. Then run `npm test` (the full suite, about 12 min). Expected: all pass.

- [ ] **Step 7: Commit**

```bash
git add src/track.js server/courses.ts README.md tests/smooth.test.ts
git commit -m "Ease Peg Forest, S-Bend Slalom, Block Party and Chopstick Bridge"
```

Report: the `--gate obstacles` table before and after, and the `mix` column before and after, for each eased obstacle
(Review Focus 5).

---

### Task 3: One line with gentle bends, no mid-course spiral

**Files:**
- Modify: `server/courses.ts`:
  - `TRACKS`: `levels`, `spirals`, the new `bends` and `bendRun`, `run`, and pace if needed;
  - new `trackRun` and `bendGaps`;
  - `courseError` and `courseEstimate` use `trackRun`;
  - `DEFAULT_COURSES.long`;
  - `ESTIMATE` refit.
- Modify: `src/track.js`:
  - `modTurn` becomes `modBend`;
  - `turnPoint`, `turnTangent`, `turnVisuals` and `locate` cover any sweep and either side;
  - `build` takes the bends;
  - `MODULE_INFO.turn` loses its line, and `MODULE_INFO.bend` is added;
  - the header comment.
- Modify: `src/sim/core.js`:
  - `RaceSim` passes the track's bends to `build`;
  - `drawCourse` uses `trackRun`.
- Modify: `tools/course-estimate.mjs`, `tools/course-fits.mjs`, `tests/tracks.test.ts` (calls to `courseRun(c, T.levels)`
  become `trackRun(c, track)`).
- Modify: `README.md`: the rows **Tracks**, **Room courses**, **Course**, **Hairpin**, **Straight**, **Camera** and
  **Spiral Drop**, plus a release note.
- Test: `tests/tracks.test.ts`, `tests/courses.test.ts`

**Interfaces:**
- Consumes: Task 1's `tools/race-stats.mjs --gate all`.
- Produces:
  - `TrackShape` gains `bends: number` (bends per course) and `bendRun: number` (the horizontal length of each bend).
  - Starting values, to be tuned within the spec:

    | Track | bends | bendRun | levels | spirals |
    |---|---|---|---|---|
    | short | 0 | 0 | 1 | 0 |
    | medium | 3 | 6 | 1 | 0 |
    | long | 4 | 6 | 1 | 0 |

    Short stays at 0 bends: it has no plain stretch, so per the spec the bend is skipped rather than adding length.
  - `trackRun(order: string[], track: string): number = courseRun(order, T.levels) + T.bends * T.bendRun`. Exported.
  - `bendGaps(order: string[], count: number): number[]`: the piece indices a bend follows, evenly spaced. For
    k = 1..count, `Math.round(k * order.length / (count + 1)) - 1`, distinct and ascending. Exported.
  - `Course.build(order, nLevels = LEVELS, { bends = 0, bendRun = 0 } = {})`:
    - after each piece whose index is in `bendGaps(order, bends)`, it calls `this.modBend(...)`;
    - each angle is `this.rnd(15°, 30°)`;
    - the sides alternate, the first side from `this.rand() < 0.5`;
    - the draws happen in build order.
  - `Course.modBend(sweep: number, side: 1 | -1, R: number, drop: number, bank: number, kind: 'turn' | 'bend')`:
    - `side` 1 is a right turn;
    - it pushes a segment with `turn: true`, `kind`, `sweep` and `side`, and advances `this.yaw` by `side * sweep`.
    - The hairpin is `modBend(Math.PI, 1, TURN_R, TURN_DROP, TURN_BANK, 'turn')`.
    - A bend is `modBend(a, side, bendRun / a, bendRun * Math.tan(PLAIN_SLOPE°), BEND_BANK, 'bend')`. `BEND_BANK` is a
      new constant the builder tunes for the spread target.
  - `courseRun(order, nLevels)` stays for the `?modules=N` course, which keeps its hairpins.

- [ ] **Step 1: Write the failing tests.**

`tests/courses.test.ts`:

```ts
it('Long takes no Spiral Drop now', () => {
  expect(courseError(['bridge', 'rods', 'boost', 'spiral', 'slow', 'blocks', 'boost'], 'long')).toMatch(/none of them a Spiral Drop/)
})
it('a course\'s length counts its bends', () => {
  for (const t of ['short', 'medium', 'long']) for (const c of DEFAULT_COURSES[t]) expect(trackRun(c, t)).toBeCloseTo(courseRun(c, 1) + TRACKS[t].bends * TRACKS[t].bendRun, 6)
})
it('bends sit in distinct gaps between pieces', () => {
  expect(bendGaps(['a', 'b', 'c', 'd', 'e', 'f'], 3)).toEqual([1, 2, 4])
  expect(bendGaps(['a', 'b', 'c', 'd', 'e', 'f', 'g'], 4)).toEqual([0, 2, 3, 5])
})
it('every track runs one level', () => { for (const T of Object.values(TRACKS)) expect(T.levels).toBe(1) })
```

`tests/tracks.test.ts`:

```ts
it('no hairpins on any track: Medium and Long have their bends, alternating, 15–30°', () => {
  // for seeds 1..20 and each track: build RaceSim({ seed, order: drawCourse(rng(seed), { track }), track })
  // turns = segments with kind 'bend'; none with kind 'turn'
  expect(turns.length).toBe(TRACKS[track].bends)
  for (const s of turns) expect(s.sweep).toBeGreaterThanOrEqual(15 * DEG - 1e-9), expect(s.sweep).toBeLessThanOrEqual(30 * DEG + 1e-9)
  for (let i = 1; i < turns.length; i++) expect(turns[i].side).toBe(-turns[i - 1].side)
})
it('the same seed builds the same bends', () => { /* two RaceSims, same seed and order: equal [sweep, side] lists */ })
it('on a bend, progress only grows along the centreline and locate gives x across it', () => {
  // walk 50 points along a bend's centreline (turnPoint at rho = R): progress strictly increasing, |locate.x| < 1e-6;
  // at rho = R ± (TRACK_W/2 − 0.01): |locate.x| ≈ TRACK_W/2 − 0.01, kind 'bend'
})
it('a saved Long course with a Spiral Drop runs the default instead', () => {
  // roomOf-equivalent: courseError(savedWithSpiral, 'long') is not null, and defaultCourse('long', p) is allowed
})
```

Also add a Medium and a Long track course to the `jointSteps` list in the flush-joint test, and keep its no-track
(hairpin) course (Review Focus 4).

- [ ] **Step 2: Run them to verify they fail.** Run `npx vitest run tests/courses.test.ts tests/tracks.test.ts`.
  Expected: FAIL, with `trackRun` and `bendGaps` undefined, levels 3, and turns present.

- [ ] **Step 3: Generalise the hairpin into `modBend`** (signature above).
  - `turnPoint` and `turnTangent` take the segment's `sweep` and `side`.
  - The drop runs evenly with phi over `sweep`.
  - The bank peaks mid-turn, toward the outside of the turn.
  - `locate` clamps phi to 0..sweep instead of 0..PI.
  - `turnVisuals` sweeps `N = max(8, round(42 * sweep / PI))` sections.
  - The physics sectors scale the same way.
  - `joinUp`'s upright cut next to a turn segment is unchanged.

  Check: the `?modules=N` course builds the same hairpins as before. `tools/determinism-test.mjs` passes, and the
  flush-joint test still passes for the no-track course.

- [ ] **Step 4: One line with bends.**
  - Set `TRACKS` to the values in the Interfaces block.
  - Add `trackRun` and `bendGaps`, and switch every `courseRun(x, T.levels)` call to `trackRun`.
  - Make `build` place bends via `bendGaps`, and have `RaceSim` pass `{ bends, bendRun }` from the track.
  - Change `MODULE_INFO`: drop `turn.line`, and add `bend: { name: 'Bend' }` with no line. Check that the commentary in
    `src/scenes/race.js` skips a piece without a line.
  - Replace the Spiral Drop in each of the three `DEFAULT_COURSES.long` with an obstacle not already in that course,
    keeping each course valid.

- [ ] **Step 5: Tune the length and the bends to the targets.**
  - **Windows:**
    - Run `node tools/course-fits.mjs`. The fit share must be ≥ 94% on every track, and every course measured must
      fit at least 4 of 8 seeds.
    - Run `node tools/course-fits.mjs --defaults`. Every default must fit ≥ 23 of 24.
    - Levers, in this order: `bendRun` (more length), the number of bends (within 2–4), `run` limits, pace.
    - Set `run` to the measured range of allowed courses.
  - **Spread:** run `node tools/race-stats.mjs --gate all`, which must exit 0. Levers: `BEND_BANK`, `bendRun` (a longer
    bend is gentler), and the 15–30° range (within the spec).
  - Record every lever change, with its numbers, in the report.

- [ ] **Step 6: Refit the estimate.**
  - Run `node tools/course-estimate.mjs --fit` and paste the table into `ESTIMATE`.
  - Fix the comment there: no course has a mid-course spiral now.
  - Run `node tools/course-estimate.mjs` again. Expected: on average within 1 s on every track.

- [ ] **Step 7: Run everything**

Run:
- `npx tsc --noEmit` (expected: clean);
- `npm test` (expected: all pass);
- `node tools/determinism-test.mjs` (expected: pass);
- `node tools/race-stats.mjs --gate all` (expected: exit 0).

- [ ] **Step 8: Docs.**
  - **Course:** one line from the start to the funnel, with gentle bends.
  - **Hairpin:** now only on the `?modules=N` course.
  - **Tracks** and **Room courses:** the new counts, lengths, fit shares, defaults and race times.
  - **Spiral Drop:** no longer on any track, still buildable by hand.
  - **Camera:** remove the hairpin line.
  - **Release note:** saved Long courses with a Spiral Drop, and Medium/Long courses outside the new length range,
    run their track's default.
  - Update the `src/track.js` header comment.

- [ ] **Step 9: Commit**

```bash
git add server/courses.ts src/track.js src/sim/core.js tools/course-estimate.mjs tools/course-fits.mjs tests/tracks.test.ts tests/courses.test.ts README.md
git commit -m "One line with gentle bends: no hairpins, no mid-course Spiral Drop, refitted lengths and estimate"
```

---

## Amendment (2026-12-08, controller ruling during Task 1)

Measured after Task 1: marbles hug the rails on every track, Short included, even with no hairpins (63% of samples
near a wall on straights and zones). The root cause is that the side rails sit on the board body, so they have the
board's material against the marble (friction 0.3, restitution about 0.22). Cannon's friction acts no-slip, so the
rail–board corner holds a rolling marble, and nothing on a plain board moves it back. The measurements and scripts are
in `/tmp/claude-1000/s/468549394260/scratchpad/wall/`.

- **Task 2** gains a first step:
  - the side rails built in `addSegment` move to their own static body, `rail`, with
    `mats.rail = new CANNON.Material({ friction: 0, restitution: 1.5 })`. It must be a body: cannon-es ignores shape
    materials for restitution.
  - Hairpin walls keep `slickMat`.
  - A test pins near-wall ≤ 25% on a few Short races.
  - The obstacles are then eased and gated on the new rails.
  - Measured at runtime: Short 62.7% → 20.8%, Medium 57.9% → 21.2%, with times and position changes holding.
- **Task 3**'s spread levers are `BEND_BANK` and `bendRun`, on top of the new rails. Fallback if the rails look too
  bouncy: a 3° dish on plain and zone boards plus rail restitution 1.2.
