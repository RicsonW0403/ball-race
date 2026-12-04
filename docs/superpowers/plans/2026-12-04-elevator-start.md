# Elevator Start Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** While players bet, an elevator carries every marble up to the start, where they gather in a loose pile behind the gate; when the gate opens they launch at twice the speed they do today.

**Architecture:** The pile is generated from the course's seeded random stream (`Course.pileSlots`), so the server's simulation and every player's screen agree without sending positions. The elevator is visual only (no physics bodies): a pure function gives each marble's position for a moment of the betting window, and the race scene animates the preview marbles with it. The launch is a pace-governor rule in the simulation (twice the track's pace while a marble is on the start board).

**Tech Stack:** three.js + cannon-es simulation (`src/track.js`, `src/sim/core.js`), plain-JS client (`src/scenes/`), vitest, Playwright tools.

**Spec:** the user's request of 2026-12-04, restated (this plan is the first of three; obstacles and the galaxy theme follow as their own plans):
1. "speed up the initial speed of the marbles by 2 times": decided: the launch off the gate only; race times stay in their windows.
2. "玩家下注的时候加一个电梯给全部球上去初始跑道": while players bet, an elevator takes all the marbles up to the starting track. Reference video `.orca/drops/elevator.mp4`: an inclined stair-step lift, one ball per step, tipping the balls into the start area.
3. "给全部球开始前的位子是像视频这样的，不要固定7个位子": before the start, the marbles sit as in the video, a loose cluster crowded behind the barrier, not 7 fixed spots.
4. (Decided 2026-12-04 after Task 1's review) The pile is one tight clump as in the video (every marble touching another, 2–3 rows, well under half the track wide), and it fans out as the gate opens, like a pool break, so the pack is still spread across the track by the first piece.
5. (Decided 2026-12-04) "slow and boost pad cannot be the first course": on every track a course starts with an obstacle. Short becomes 2 obstacles + 1 slow zone + 1 boost pad, Medium 3 obstacles + 1 slow zone + 2 boost pads (Long unchanged: 4 obstacles, one a Spiral Drop, + 1 slow + 2 boosts).

## Global Constraints

- Branch `elevator-start` from `neon-rooms-auth` (which has 9 commits not yet on GitHub: the camera fix, the fair start and the drift). Commit locally; never push or merge.
- Server and client must build the same pile from the same seed: every random draw comes from the course's seeded streams, never `Math.random`.
- The elevator has no physics bodies and doesn't change the recording; the race recording still starts at the gate opening.
- Race-time windows unchanged: Short 15–30 s, Medium 30–45 s, Long 45–60 s. Every allowed course fits at least 4 of 8 seeds; every default at least 16 of 24; estimate average error at most 1.5 s per track.
- Unchanged: the run-up (`START_RUN_UP`), drift `PACE_DRIFT = 0.12` fading in over `DRIFT_IN = [3.5, 6]`, lead calls from 6 s, zones, joints; course rules except Task 3's.
- Copy, verbatim: `A course starts with an obstacle` (replaces `Long courses start with an obstacle`).
- Style: match the surrounding code (single quotes; `src/` uses semicolons, `server/` doesn't).
- Never print or edit `.env`; never touch port 5173 (the user's dev server); browser checks use the throwaway setup the earlier plans used (`tools/bet-test.mjs` on port 5199, Chromium via `LD_LIBRARY_PATH`/`CHROME_PATH`).

## Review Focus

1. A player joins or reloads in the middle of the betting window: the elevator is at the right point for the clock (marbles already delivered stay in the pile), not restarted from the bottom. (Task 5)
2. A 5 s betting window and a 60 s one: every marble is in the pile at least 1 s before bets close, and in a long window the lift doesn't sit empty for most of it. (Task 5)
3. The result arrives (marbles are cast) while marbles are still riding: they finish the ride and then take their places; nothing jumps. (Task 6)
4. A room with fewer than 7 marbles in its field (2–6): the pile and the lift work. (Tasks 1, 5)
5. A landscape phone and a desktop: the betting view shows the lift and the pile together, beside the betting panel. (Task 6)

---

### Task 1: The clump behind the gate, fanning out at GO

**Files:** Modify `src/track.js` (`startSlots` → `pileSlots`, `startPen`), `src/sim/core.js` (uses it; the fan-out at the gate), `src/scenes/start.js`, `src/scenes/race.js`; Test `tests/tracks.test.ts`, `tests/start.test.ts`

**Interfaces:** Produces `Course.pileSlots(n: number): THREE.Vector3[]` (replaces `startSlots`; computed once per course and cached, so repeated calls return the same slots; `RaceSim.slots` keeps its name) and `Course.startPen(): { center: THREE.Vector3, halfWidth: number, depth: number, mouth: THREE.Vector3 }` (`mouth`: where the elevator tips marbles in; the clump forms around it).

Algorithm (the tests don't determine it): pick the clump's centre across the track from the seeded stream (anywhere it fits inside the walls); drop each marble in a band about three marble widths wide around it; each one slides down the start board toward the gate and, on meeting a marble, rolls round it downhill until it rests against two marbles, or a marble and the gate or a wall (a hexagonally packed clump; no marble resting on a single neighbour; 0.005 clearance; one rest height). The pen fits about three staggered rows. At the gate opening each marble gets its share of a fan: a sideways velocity proportional to its offset from the clump's centre plus a small seeded spread, so the pack opens out across the track during the run-up (a pool break), deterministic from the seed.

- [ ] **Step 1: Failing tests** (`tests/tracks.test.ts`, n = 2..7, seeds 1..20, every track): `the clump sits behind the gate, inside the walls`; `no two marbles overlap` (distance ≥ `2 * MARBLE_R - 0.005`); `it is one tight clump like the video` (for n = 7: the touching graph, edges at distance ≤ `2 * MARBLE_R + 0.02`, has one component; the across-track span between centres ≤ 1.8; at most 4 marbles against the gate); `no marble rests on just one neighbour`; `the same seed gives the same clump, other seeds other clumps`, and `pileSlots` returns the same slots when called twice; `a gentle release` (first 0.5 s after the gate: max |vertical speed| ≤ 0.6, nothing leaves the board); `the pack fans out by the first piece` (keep the existing across-track spread test: spread ≥ 3.075 when the leader reaches the first piece); `the back rows aren't left behind` (at 1.6 s every marble has covered at least 70% of the distance the front marbles have covered from their own slots). `tests/start.test.ts`: the standings hold gate order (marble numbers) under the same condition as the camera's start hold (before 6 s and while the leader is on the run-up), the test's `commentary()` uses the scene's `standings()`, and an assertion that fails if the hold is removed. Remove the one-row tests and the "pile, not a row" test from the first attempt.
- [ ] **Step 2: Run** `npx vitest run tests/tracks.test.ts tests/start.test.ts` → FAIL. **Step 3: Implement.** **Step 4: Run** the suite and `node tools/determinism-test.mjs` → PASS. **Step 5: Commit** `Marbles wait in a clump behind the gate and fan out at GO`

---

### Task 2: Launch at twice the speed

**Files:** Modify `src/sim/core.js` (pace governor); Test `tests/tracks.test.ts` (or a new `tests/launch.test.ts`)

**Interfaces:** Produces `export const LAUNCH = 2` in `src/sim/core.js`: while a marble is on the start board (its `course.locate(...).kind === 'start'`), its pace target is `LAUNCH × pace` and its per-tick speed cap is `LAUNCH × PACE_MAX_DV`; after it leaves the board, the normal governor brings it back to the track's pace.

- [ ] **Step 1: Failing test** `marbles launch twice as fast` (Medium, seeds 1..10, against the same races with `LAUNCH = 1` built by passing an option `new RaceSim({ ..., launch: 1 })`): the mean speed along the track over the first second after the gate is at least 1.8× the `launch: 1` mean; and `they settle back to the track's pace` (2 s after a marble leaves the start board, its speed is within ±25% of the pace, drift included).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** (`RaceSim` option `launch = LAUNCH`, for the test only). **Step 4: Run** the suite → PASS. **Step 5: Commit** `Marbles launch off the gate at twice the speed`

---

### Task 3: Every course starts with an obstacle

**Files:** Modify `server/courses.ts` (`TRACKS` counts, `courseError`, `DEFAULT_COURSES`), `src/sim/core.js` (`drawCourse`/`trackCourse` for random courses in single-player mode), `README.md`; Test `tests/courses.test.ts`, `tests/tracks.test.ts`

**Interfaces:** `TRACKS.short.obstacles = 2`, `TRACKS.medium.obstacles = 3` (zones unchanged). `courseError` refuses a course whose first piece is a zone with `A course starts with an obstacle` (after the counts check), on every track. `drawCourse` draws only such courses.

- [ ] **Step 1: Failing tests:** every default accepted by its own track and refused by the others; `courseError(['slow','pegs','boost','jar'], 'short')` is `A course starts with an obstacle`; `['pegs','slow','jar','boost']` on Short is accepted (length permitting); the counts message for Short reads `Short takes 2 obstacles, none of them a Spiral Drop, 1 slow zone and 1 boost pad`; 2000 `drawCourse` draws per track start with an obstacle and pass `courseError`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement**; pick provisional defaults (three per track, obstacle first, zones apart); Task 4 measures them and replaces any that don't fit. Rooms whose saved course becomes invalid run their track's default (existing `roomOf` fallback) and lose their Best Run record once at engine start (existing check): confirm with a test in `tests/admin.test.ts`. **Step 4: Run** the suite → PASS. **Step 5: Commit** `Every course starts with an obstacle; Short and Medium gain one`

---

### Task 4: Race times back in their windows

**Files:** Create `tools/course-fits.mjs` (committed version of the scratch fit checker the earlier re-measurements used: worker pool, `--track`, `--seeds`, prints per-course fits and the share of races that fit); Modify `server/courses.ts` (`ESTIMATE` weights; `run` limits, track `pace` or `DEFAULT_COURSES` only if the numbers require it), `README.md`

- [ ] **Step 1:** Measure with Tasks 1–3 in: every allowed Short course, Medium ≥ 160 sampled (or all, if fewer), Long ≥ 128 sampled, 8 seeds each; defaults with 24 seeds; stalls on the same races as the last report (baseline 33 / 130 / 137 stall nudges, 18 / 66 / 77 races with one).
- [ ] **Step 2:** If anything is out of its window, change as little as possible (the `run` limits first, including a Short limit if Short now needs one, then pace), keeping every obstacle usable on every track; replace any default that fits fewer than 16 of 24; re-measure.
- [ ] **Step 3:** `node tools/course-estimate.mjs --fit`, put the weights in; default mode error ≤ 1.5 s per track.
- [ ] **Step 4:** `npx vitest run`, `npx tsc --noEmit`, `npm run build` → PASS. README: the pile, the launch, any changed numbers. **Step 5: Commit** `Race times measured with the pile and the launch`

---

### Task 5: The elevator

**Files:** Modify `src/track.js` (the lift's model, built in `modStart` or a new `modElevator`, visual only); Create `src/scenes/elevator.js`; Test `tests/elevator.test.ts`

**Interfaces:**
- Consumes `Course.startPen().mouth` (Task 1).
- Produces `Course.elevator: { bottom: THREE.Vector3, top: THREE.Vector3, steps: number }` (the lift's path) and, in `src/scenes/elevator.js`:
  - `liftTimes(betSeconds: number, n: number): { start: number, end: number }`: when, in seconds from the window opening, the first marble starts riding and the last one reaches the pile. `end = betSeconds - 1.5` (at least 1 s before the countdown), `start = max(0, end - min(12, 1.6 * n + 4))`, never below 0; a 5 s window simply runs faster.
  - `elevatorPose(course: Course, slots: THREE.Vector3[], i: number, t: number, betSeconds: number): THREE.Vector3`: marble i's position t seconds into the window. Before its turn it waits at the bottom (a tray at floor level beside the lift); it rides up on its own step (marble i boards i-th, so they arrive one by one); at the top it tips into the pen and rolls to `slots[i]`; after arriving it stays there.
- Placement: behind the start board's uphill end, inclined like the video (about 60°), from the floor to the start board, visible from the betting camera; nothing passes through the track, its rails or the start sign.

- [ ] **Step 1: Failing tests** (`tests/elevator.test.ts`, every track, n = 2..7, betSeconds 5, 15, 60): `everyone is in the pile 1 s before bets close` (`elevatorPose(..., betSeconds - 1)` equals `slots[i]`); `nobody starts in the pile` (at t = 0 every marble is at the lift's bottom tray); `they arrive one at a time` (arrival times strictly increase with i); `the motion has no jumps` (positions 0.05 s apart are less than 0.6 apart); `no two marbles share a step` (at any t, riding marbles are at least a step apart); `a 60 s window doesn't leave the lift idle` (the first marble starts no earlier than `end - 16` s).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** the model and the pose. **Step 4: Run** → PASS. **Step 5: Commit** `An elevator carries the marbles up to the start`

---

### Task 6: The betting view shows the ride

**Files:** Modify `src/scenes/race.js` (`stage`, the intro loop, `cast`), `src/scenes/start.js` (`introView` frames the lift and the pile), `src/remote.js` and `src/local.js` (pass the window: `betSeconds` and when it opened); Test `tools/bet-test.mjs`, `tools/remote-test.mjs`

**Interfaces:** `race.stage({ lineup, seed, order, track, betSeconds, openedAt })` (`openedAt`: `performance.now()` time the betting window opened; remote derives it from the round's `closes_at` minus `bet_seconds` and the server clock offset; local from when the round started). While `state === 'intro'`, each preview marble is at `elevatorPose(..., now - openedAt, betSeconds)`. When the race is cast during the ride, a marble still riding keeps riding and goes to its cast slot on arrival; marbles already in the pile hop to their cast slots as today.

- [ ] **Step 1: Failing checks** in `tools/bet-test.mjs` (local, `bettime=15`): at 2 s no marble is in the pile and at least one is on the lift; 1 s before close all are in the pile, matching `race.raceSim.slots`; after a reload 8 s into the window the marbles already delivered are in the pile at once (Review Focus 1); in `tools/remote-test.mjs`: a player joining mid-window sees the same progress as one who was there from the start (positions within 0.3).
- [ ] **Step 2: Run** against `npm run dev -- --port 5199` (no database for bet-test; the throwaway database for remote-test) → FAIL.
- [ ] **Step 3: Implement.** The betting camera shows the lift and the pile together: portrait above the betting sheet, landscape beside the panel, desktop (Review Focus 5); the countdown camera looks at the pile as today.
- [ ] **Step 4: Run** both tools, `npx vitest run`, `npm run build` → PASS. Look at screenshots at 390×844, 844×390 and 1280×800 at 2 s, the middle and 1 s before close, with 7 marbles and with a 3-marble field (Review Focus 4). **Step 5: Commit** `Betting view: the marbles ride the elevator to the start`

---

### Task 7: Docs

**Files:** Modify `README.md` (start: elevator, clump and fan-out, launch; course rules; tools: `tools/course-fits.mjs`); in the admin repo `/home/pc/orca/projects/games-admin` (branch `elevator-start` from `master`), `apps/backend/src/admin/routes/game/courses/page.tsx`: add the rule line `A course starts with an obstacle`, and its README

- [ ] **Step 1:** Update the text. **Step 2:** `npx vitest run`, `npm run build` → PASS. **Step 3: Commit** `Docs: elevator start`
