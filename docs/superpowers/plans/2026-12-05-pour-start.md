# Pour Start Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the staircase elevator with a tray above the start board that pours the marbles out across the whole board while players bet, so the race starts from a spread-out, irregular line-up instead of one tight clump.

**Architecture:** The start line-up stays a pure function of the course's seeded stream (`Course.pileSlots(n)`), now laid by pouring: each marble lands under its own tray cup (with a seeded drift) and settles with the existing `settle()`, so the server's simulation and every screen agree. The tray and the pour are visual only (no physics bodies, no stream draws): pure functions of the betting clock give the tray's tilt and each marble's position, like the elevator they replace.

**Tech Stack:** three.js + cannon-es simulation (`src/track.js`, `src/sim/core.js`), plain-JS client (`src/scenes/`), vitest, Playwright tools.

**Spec:** the user's request of 2026-12-05, after testing the elevator: "the elevator animation looks weird. Maybe we can do something like pour the marbles down from a tray, to make them spread wider and avoid weird staircase animation"; asked what the start should look like just before the gate opens, they picked **spread across the board** (a sketch of marbles scattered rail to rail behind the gate, mostly on the gate, a few a row back) and said "just go". This replaces the 2026-12-04 decision "one tight clump, fans out" (plan `2026-12-04-elevator-start.md`, spec point 4). Still binding from the original request: "不要固定7个位子" (no 7 fixed seats). Unchanged from that plan: the 2× launch, every course starts with an obstacle, the time windows.

## Global Constraints

- Work on branch `elevator-start` in its worktree (`.claude/worktrees/elevator-start`); commit locally; never push or merge.
- Server and client build the same line-up from the same seed: every random draw comes from the course's seeded stream, only `+ - * /`, `sqrt`, `floor` in the layout, never `Math.random`.
- The tray and the pour have no physics bodies, draw nothing from any stream, and don't change the recording (which still starts at the gate opening).
- Race-time windows unchanged: Short 15–30 s, Medium 30–45 s, Long 45–60 s. Bars (as accepted on 2026-12-04): every allowed course fits at least 4 of 8 seeds; every default at least 16 of 24; estimate average error at most 1.5 s per track.
- Unchanged: `LAUNCH = 2`, `LAUNCH_TAPER`, the run-up (`START_RUN_UP`), drift, zones, course rules, `FIELD` (7 marbles; rooms may run 2–7).
- All marbles are in their slots 1.5 s before bets close (as the elevator was).
- Style: match the surrounding code (single quotes; `src/` uses semicolons, `server/` doesn't). Comments describe what is, not history.
- Never print or edit `.env`; never touch port 5173 (the user's dev server) or 5200 (the user's test server, serving this worktree: it reloads by itself); browser checks run their own server on port 5199 with Chromium via `LD_LIBRARY_PATH`/`CHROME_PATH` as the earlier plans did.

## Review Focus

1. A player joins or reloads mid-window, before, during and after the pour: the tray and the marbles are where everyone else sees them (marbles in the tray before the tip, in their slots after). (Task 3, bet-test reload check; Task 3 remote-test)
2. A 5 s window and a 120 s one: the pour fits a 5 s window and still ends 1.5 s before close; in a 120 s window the marbles sit in the tray and pour near the end. (Task 2 `pourTimes` tests)
3. The result is cast while marbles are still in the tray or mid-pour: each marble moves to its own slot's place in the pour without a jump. (Task 3)
4. A room with 2–6 marbles: the line-up still spans the board and the tray's cups spread across it. (Task 1, Task 2 tests run n = 2..7)
5. Seven fixed seats sneaking back: line-ups differ between seeds and some have a second row. (Task 1 `not seven fixed seats` test)

---

### Task 1: The marbles start spread across the board

**Files:** Modify `src/track.js` (`clump()` → `layout()`, `pileSlots`, `startPen`), `src/sim/core.js` (`fanOut` comment; keep its rule), `src/scenes/race.js` / `src/scenes/elevator.js` only if they read `startPen().mouth`; Test `tests/tracks.test.ts` (replace the clump tests), `tests/launch.test.ts`, `tests/start.test.ts` as needed; Measure with `tools/course-fits.mjs`; Modify `server/courses.ts` (`ESTIMATE`, paces/limits) and `README.md` numbers only if the measurement requires it.

**Interfaces:**
- Produces `Course.layout(n: number): { cups: number[], drops: number[], slots: { x: number, z: number }[] }` in start-board coordinates, cached per `n`, computed from the course stream the first time it is asked (RaceSim asks right after build, through `pileSlots`). `cups[i]`: across-track x of the tray cup slot i's marble pours from; `drops[i]`: where it lands; `slots[i]`: where it settles. Slot i is the i-th marble poured.
- `Course.pileSlots(n)` keeps its name and return type (world `THREE.Vector3[]`, fresh vectors).
- `Course.startPen()` loses `mouth` (and its `n` argument): `{ center, halfWidth, depth }`. No draws.

Layout rule (the tests don't fix it): `n` cups evenly spaced from end to end of `[-SPREAD, SPREAD]` with `SPREAD = 1.75` (cup k at `-SPREAD + k * 2 * SPREAD / (n - 1)`; the end cups sit at ±SPREAD); which slot takes which cup is a seeded shuffle; slot i's marble lands at `cups[i] + rnd(-DRIFT, DRIFT)`, `DRIFT = 0.5`, clamped `RAIL_ROOM` (0.1) inside the rails; a marble that settles off the gate row but less than `NEST` (0.2) behind it is pinched, so such a line-up is poured again (`TRACK_W / 2 - MARBLE_R - 0.005`); it settles with the existing `settle()` (slides to the gate, rolls round marbles below it), in order i. A line-up that doesn't fit the pen is poured again (as `clump` did, at most 10 tries). `fanOut()` stays as it is: it scales the pack to ±`FAN.reach`, so a spread pack is barely changed; update its comment to say so.

- [ ] **Step 1: Failing tests** in `tests/tracks.test.ts` (every track, n = 2..7, seeds 1..20), replacing the clump tests (`it is one tight clump like the video…`, `no marble rests on just one neighbour` stays): `the line-up sits behind the gate, inside the rails`; `no two marbles overlap` (≥ `2 * MARBLE_R - 0.005`); `it spans the board` (n = 2..7: outermost centres at least `2 * SPREAD - 2 * DRIFT - 0.1` apart); `not seven fixed seats` (n = 7, per track over seeds 1..20: at most 2% of seed pairs alike, where alike = every marble's sorted x within `MARBLE_R`; over all tracks' line-ups, between 10% and 50% have a marble more than `MARBLE_R` behind the gate row); `same seed, same line-up` (and `pileSlots` twice gives equal slots); `startPen draws nothing` (calling it before `pileSlots` leaves the line-up the same). Keep `a gentle release`, `the back rows are not left behind`, `a plain run-up … spread across the track`. In `tests/launch.test.ts` keep every test.
- [ ] **Step 2: Run** `npm run build:sim && npx vitest run tests/tracks.test.ts` → FAIL (the clump is narrow).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run` and `node tools/determinism-test.mjs` → PASS. Fairness: over 400 seeds on Medium (`tools/course-fits.mjs` or a scratch script), each marble number wins between 10% and 19%.
- [ ] **Step 5: Measure** with `node tools/course-fits.mjs` as on 2026-12-04 (every allowed Short course, ≥160 Medium, ≥128 Long, 8 seeds; defaults 24 seeds) and `node tools/course-estimate.mjs`. If every bar in Global Constraints holds, change nothing and write the numbers in the report. If one fails, change as little as possible (run limits, then pace), refit `ESTIMATE` with `node tools/course-estimate.mjs --fit`, and update README numbers.
- [ ] **Step 6: Commit** `The marbles start spread across the board`

---

### Task 2: The tray and the pour

**Files:** Modify `src/track.js` (remove `modElevator`, `LIFT`, `Course.elevator`; add `modTray`, `Course.tray`); Create `src/scenes/pour.js`; Delete `src/scenes/elevator.js`, `tests/elevator.test.ts`; Create `tests/pour.test.ts`

**Interfaces:**
- Consumes `Course.layout(n)` (Task 1).
- Produces `Course.tray: { group: THREE.Group, hinge: THREE.Vector3, cupY: number, cupZ: number }` (start-board coordinates where the cups sit: `cupY` above the board, `cupZ` along it) and in `src/scenes/pour.js`:
  - `pourTimes(betSeconds: number): { tip: number, end: number }`: `end = betSeconds - 1.5`; `tip = max(0.5, end - 4.5)` (a 4.5 s pour; the shortest window, 5 s, gets 3 s). Seconds from the window opening.
  - `trayTilt(t: number, betSeconds: number): number`: the tray's tilt in radians about its hinge: 0 until `tip`, easing to its pour angle (about 50°) over the first 0.8 s, held until `end`, then easing back to 0 over 0.6 s.
  - `pourPose(course: Course, n: number, i: number, t: number, betSeconds: number): THREE.Vector3`: slot i's marble, t seconds into the window (world coordinates, a new vector). Before `tip` it sits in cup `layout(n).cups[i]`; as the tray tips it rolls down the trough to rest against the lip (nothing waits motionless on a slope steeper than the lip can hold); once the tilt passes the lip's holding angle the marbles roll over the lip nearly together, slot i a short stagger after slot i - 1 (a pour, not a queue); each falls onto the board at `drops[i]` and rolls on, without a speed snap at touchdown, to `slots[i]` (around the marbles already there, as `settle` did). Marbles roll on the board at the same time whenever their paths stay clear of each other (a schedule worked out when the pose is first asked, no draws); a marble whose path meets one still moving waits for it. The last is in its slot by `end`; from then on each stays there.
- The tray: a plain shallow trough spanning the track (built with the course, so it doesn't depend on the field size; the marbles sit in it at their cup positions), hung across the pen from two posts outside the rails, its pouring lip over the pen, about 1.2 above the board. Nothing of it passes through the board, rails, gate, back rail or START block; it hides no marble from the betting camera. No colliders, no draws.

- [ ] **Step 1: Failing tests** `tests/pour.test.ts` (every track, n = 2..7, betSeconds 5, 15, 60, 120, seeds 1..5), porting the elevator's: `when the window opens every marble is in the tray` (at t = 0, each at its cup); `everyone is in their slot 1.5 s before close` (`pourPose(…, betSeconds - 1.5)` equals `pileSlots(n)[i]` within 1e-6, and stays there); `pourTimes` values for 5, 15, 60, 120 (`{tip: 0.5, end: 3.5}` for 5, `{tip: 9, end: 13.5}` for 15, `{tip: 54, end: 58.5}` for 60, `{tip: 114, end: 118.5}` for 120); `the motion has no snaps` (the across- and along-board velocity, sampled every 1/120 s, changes by at most 0.5 u/s between samples; the vertical velocity may stop at touchdown); `it is a pour, not a queue` (n = 7, betSeconds 15: at some moment at least 3 marbles are off the tray and not yet in their slots); `nothing waits on a slope` (while the tray is tilted past the lip's holding angle, every marble still in the tray is against the lip or moving); `the motion has no jumps` (positions 1/60 s apart differ by less than 0.15); `no two marbles pass through each other` (centres ≥ `2 * MARBLE_R - 0.01` at every 1/120 s); `no marble passes through the tray, the board, its rails, the gate, the back rail or the START block` (the all-mesh clearance check the elevator test used, with the tray at `trayTilt(t)`); `the tray passes through nothing of the track at any tilt`; `the pour is only a picture` (the same race recording with the tray module stubbed; no draws from the course stream).
- [ ] **Step 2: Run** `npm run build:sim && npx vitest run tests/pour.test.ts` → FAIL.
- [ ] **Step 3: Implement** the tray model and `pour.js`; remove the elevator and its test.
- [ ] **Step 4: Run** `npx vitest run` → PASS (other tests that import `elevator.js` are Task 3's: if they fail only on that import, note it in the report and make the smallest change that compiles; Task 3 rewrites them).
- [ ] **Step 5: Commit** `A tray pours the marbles onto the start board`

---

### Task 3: The betting view shows the pour

**Files:** Modify `src/scenes/race.js` (stand-ins, `cast`, the intro loop), `src/scenes/start.js` (`introView`/`rideView` frame the tray and the board), `src/local.js`/`src/remote.js` comments; Test `tests/start.test.ts` (rewrite the two betting-view tests), `tools/bet-test.mjs`, `tools/remote-test.mjs`

**Interfaces:** Consumes `pourTimes`, `trayTilt`, `pourPose` (Task 2). `race.stage(...)` keeps its signature. Each frame in `intro`: the tray group rotates to `trayTilt(t)`; stand-in k (number order) is at `pourPose(course, n, k, t, betSeconds)`. On `cast(result)`: every marble takes over its own slot j (the slot its body started from in the simulation) and from then on follows `pourPose(course, n, j, t, betSeconds)`; the switch is the existing hop (from where its stand-in was to its own slot's pose, 0.3–0.5 s, eased), aimed at the moving pose, so a cast during the pour or before it never jumps. The `m.ride` / `rideTimes` special case goes.

- [ ] **Step 1: Failing checks:** `tests/start.test.ts`: `the betting view shows the tray and the whole board in the part of the screen the panel leaves free` (390×844, 360×640, 844×390, 1280×800; every marble in the tray and in its slot is on screen); `nothing of the course hides a marble from the betting view during the pour`. `tools/bet-test.mjs` (local, `bettime=15`): at 2 s every marble is in the tray; 1 s before close all are in their slots, matching `race.raceSim.slots`; after a reload at 12 s (mid-pour) the marbles are mid-pour, not back in the tray; no marble moves more than 0.6 between frames across the cast. `tools/remote-test.mjs`: a late joiner before the tip sees all in the tray, one after the end sees all in their slots, and mid-pour positions match a player who was there from the start (within 0.3).
- [ ] **Step 2: Run** them (bet-test against `npm run dev -- --port 5199`; remote-test with the throwaway database as before) → FAIL.
- [ ] **Step 3: Implement.** Camera: the tray and the whole start board, beside/above the betting panel; in portrait the marbles may be larger than with the lift (the tray sits over the board); the countdown camera as today.
- [ ] **Step 4: Run** both tools, `npx vitest run`, `npm run build` → PASS. Screenshots at 390×844, 844×390, 1280×800 at 2 s, mid-pour and 1 s before close, 7 marbles and a 3-marble field; look at them.
- [ ] **Step 5: Commit** `Betting view: the marbles pour onto the start board`

---

### Task 4: Docs

**Files:** Modify `README.md` (the start: tray, pour, spread line-up; remove the elevator; release note); in `/home/pc/orca/projects/games-admin` on branch `elevator-start` (check it out, commit, switch back to `master`), its README's start description if it mentions the elevator.

- [ ] **Step 1:** Update the text (grep both repos for `elevator`, `lift`, `clump`). **Step 2:** `npx vitest run`, `npm run build` → PASS. **Step 3: Commit** `Docs: the pour start`
