# Ramp Start Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the tipping tray with a ramp: during betting the marbles wait in a row at the top of a sloped ramp behind the start board, held by a bar; the bar lifts and they roll down together, over the ramp's lip onto the board, and spread to their places in the line-up.

**Architecture:** Visual only, as the tray was: the line-up (`Course.layout(n)`, `pileSlots`) is unchanged and still drawn from the course stream; the ramp is plain meshes with no colliders and no draws, and every pose is a pure function of the betting window's clock. The ramp reuses the pour's schedule (`src/scenes/pour.js`): over the lip, the fall, the collision-free roll on the board; only what comes before the lip changes (a roll down the ramp instead of a tipping tray), and the tray's tip/level becomes the bar's lift.

**Tech Stack:** three.js (`src/track.js`, `src/scenes/`), vitest, Playwright tools.

**Spec:** the user's messages of 2026-12-05. On the tray pour: "the elevator still looks weird and ugly" (their word for the start animation). Shown three options, they picked **B: a ramp** ("The marbles wait at the top of a wide slope behind the start board, held by a bar. The bar lifts, and they roll down and spread out across the board … Whichever you pick, the camera gets pulled back too."), asked for a quick throwaway version first (branch `ramp-spike`, commit 28ac84f, kept for reference), then said "build it properly". Known faults of the spike, to fix here: the camera looks straight down so the ramp reads as an upright board; marbles small on a phone; the ramp is a plain wooden plank; short windows unhandled; tests not updated.

## Global Constraints

- Branch `elevator-start` in its worktree; commit locally; never push or merge. `ramp-spike` is reference only: read it, don't merge it.
- Unchanged: the line-up (`Course.layout`, `pileSlots`, SPREAD, DRIFT, RAIL_ROOM, NEST), the simulation and recording, `LAUNCH`, race-time windows. The ramp, the bar and every pose: no physics bodies, no stream draws.
- Every marble is in its slot 1.5 s before bets close (`pourTimes(betSeconds).end = betSeconds - 1.5`), for every window from 5 s to 120 s.
- Ramp: slope 32° (`RAMP.tilt`), the marbles wait `RAMP.travel = 1.8` up it behind the bar; the ramp's lip is over the back of the pen, about 0.8 above the board (as in the spike). It looks like a piece of the track: the track's own board and rail materials, a rail along each side, a steel bar across the top, and legs to the floor (or posts outside the rails) under both ends. The START sign stays readable from the betting view (on the ramp's front, or wherever it is visible).
- Timing: the bar lifts at `lift`, every marble starts down the ramp within 0.6 s of it (a short stagger, slot order), and the pour ends at `end`. `lift = max(0.5, end - 6)`: a long window waits with the marbles behind the bar; a short one compresses the ramp roll and the rest (5 s window: bar lifts at 0.5, all in slots by 3.5).
- Motion: a marble on the ramp speeds up the whole way down (it never slows or stops on the slope) and reaches the lip at the speed it goes over it (no snap, as the pour's existing ≤ 0.5 u/s per 1/120 s bound, now applied to the full 3D velocity except the vertical stop at touchdown).
- After bets close the ramp and its legs are put away as the tray was (`clearRamp`, the tray's rise-out-of-picture), so the race camera never looks through them.
- Betting camera: from an angle that shows the ramp as a slope (not face-on), the ramp, the marbles on it, the pen and some run-up past the gate in the space the betting panel leaves; on a 390×844 phone every waiting marble is at least 16 px across.
- Style: match the surrounding code (single quotes; `src/` uses semicolons). Comments describe what is. Names: `Course.tray` → `Course.ramp`, `tiltTray` → `poseRamp(course, t, betSeconds)` (the bar), `clearTray` → `clearRamp`; `trayTilt` and `holdTilt` go.
- Never print or edit `.env`; never touch ports 5173 or 5200 (the user's servers; 5200 serves this worktree). Browser checks: `. .superpowers/sdd/_env/env.sh`, own server `npx vite --port 5199 --strictPort --bypass-lock`, throwaway Postgres `node .superpowers/sdd/_env/pg.mjs`.

## Review Focus

1. A 5 s window: the bar lifts at 0.5 s, the roll is quick but still speeds up down the ramp, and everyone is in place at 3.5 s. (Task 1 tests)
2. A player who reloads or joins while the marbles are on the ramp sees them where everyone else does, not back behind the bar. (Task 2 bet-test, remote-test)
3. The result is cast while marbles are on the ramp: each glides to its own slot's place on the ramp without a jump. (Task 2, tests/cast.test.ts)
4. The rare late marble (three pouring into one lane): it starts down the ramp late, as if caught on the bar, but never stops once rolling. (Task 1)
5. A phone in portrait: the ramp reads as a slope, marbles at least 16 px, and nothing of the ramp hides a marble. (Task 2)

---

### Task 1: The ramp and the roll down it

**Files:** Modify `src/track.js` (`modTray` → `modRamp`, `TRAY` → `RAMP`, `Course.ramp`; the START sign), `src/scenes/pour.js` (the waiting pose and the ramp roll before the lip; `poseRamp`, `clearRamp`; remove the tilt), callers in `src/scenes/race.js` and `src/scenes/start.js` (renames only; the camera is Task 2); Test `tests/pour.test.ts`, `tests/cast.test.ts`

**Interfaces:**
- Produces `Course.ramp: { group, legs, bar, hinge, cupY, cupZ, lip }` (start-board coordinates as the tray's were; `group` fixed at `RAMP.tilt`; `bar` lifts), `pourTimes(betSeconds): { lift, tip, end }` (`tip`: the first marble reaches the lip), `poseRamp(course, t, betSeconds)` (sets the bar), `clearRamp(course, s)`, `pourPose(course, n, i, t, betSeconds)` (same signature; before `lift` each marble waits behind the bar at its cup).

- [ ] **Step 1: Failing tests** in `tests/pour.test.ts` (every track, n = 2..7, betSeconds 5, 15, 60, 120, seeds 1..5): `pourTimes` (`lift` 0.5 for 5 s, 7.5 for 15 s, 52.5 for 60 s, 112.5 for 120 s; `end` = betSeconds − 1.5); `every marble waits behind the bar until it lifts` (at t < lift, each at its cup, touching the bar's downhill side within 1 cm); `they all start down within 0.6 s of the lift` (except the late-marble case: at most one marble per field, flagged by the schedule); `nothing stops on the slope` (between leaving the bar and reaching the lip, a marble's speed along the ramp never decreases); `no snaps` (full velocity at 1/120 s changes by ≤ 0.5 u/s per sample, vertical excepted at touchdown); keep: in slots by end, spacing ≥ 2R − 0.01 at every 1/120 s, no marble passes through the ramp, its rails, bar, legs, the board, rails, gate, back rail or START block, the ramp passes through nothing of the track (seeds 1..30), only a picture. `tests/cast.test.ts` keeps its sweep with the new times.
- [ ] **Step 2: Run** `npm run build:sim && npx vitest run tests/pour.test.ts tests/cast.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run` and `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `A ramp: the marbles roll down it onto the start board`

---

### Task 2: The betting view looks at the ramp

**Files:** Modify `src/scenes/start.js` (`pourView`/`framed`: the angled view), `src/scenes/race.js` (calls `poseRamp`/`clearRamp`), `tools/bet-test.mjs`, `tools/remote-test.mjs`, `tests/start.test.ts`, `README.md`

- [ ] **Step 1: Failing checks:** `tests/start.test.ts`: `the betting view shows the ramp as a slope` (the camera's view direction makes at least 25° with the ramp's surface normal, from the side or from above the gate, at 390×844, 360×640, 844×390, 1280×800); `waiting marbles are at least 16 px on a 390×844 phone`; keep the occlusion and GO-camera checks (ramp in place during betting; put away after close). `tools/bet-test.mjs` (`bettime=15`): at 2 s all behind the bar; at 9 s (mid-roll) none behind the bar and none in its slot yet, and after a reload at 9 s the same; 1 s before close all in their slots; no jump > 0.6 across the cast. `tools/remote-test.mjs`: a late joiner before the lift, mid-roll and after the end sees what a player there from the start sees (within 0.3).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** README: the ramp replaces the tray wherever the start is described; release note line updated.
- [ ] **Step 4: Run** both tools against your own 5199 server, `npx vitest run`, `npm run build` → PASS. Screenshots at 390×844, 844×390, 1280×800 at 2 s, the lift, mid-roll and 1 s before close, 7 marbles and 3; look at them; the ramp must read as a slope.
- [ ] **Step 5: Commit** `Betting view: the marbles roll down the ramp`
