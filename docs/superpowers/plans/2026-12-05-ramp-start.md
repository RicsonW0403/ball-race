# Ramp Start Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **As built** (where it differs from the plan below): `ROLL_SECONDS` is 5, not 3 (the roll's 99th percentile over many line-ups and results is 4.8 s). The bar is a piece for each lane, and each piece drops into the floor as its marble is let go; it does not lift. Each marble rolls straight down its own lane of the ramp. The betting camera is a three-quarter view of the ramp that eases round to the roll's framing (straight down the ramp) when bets close. At 360×640 a waiting marble is at least 11 px across.

**Goal:** Replace the tipping tray with a ramp: during betting the marbles wait in a row at the top of a sloped ramp behind the start board, held by a bar; the bar lifts and they roll down together, over the ramp's lip onto the board, and spread to their places in the line-up.

**Architecture:** Visual only, as the tray was: the line-up (`Course.layout(n)`, `pileSlots`) is unchanged and still drawn from the course stream; the ramp is plain meshes with no colliders and no draws, and every pose is a pure function of the betting window's clock. The ramp reuses the pour's schedule (`src/scenes/pour.js`): over the lip, the fall, the collision-free roll on the board; only what comes before the lip changes (a roll down the ramp instead of a tipping tray), and the tray's tip/level becomes the bar's lift.

**Tech Stack:** three.js (`src/track.js`, `src/scenes/`), vitest, Playwright tools.

**Spec:** the user's messages of 2026-12-05. On the tray pour: "the elevator still looks weird and ugly" (their word for the start animation). Shown three options, they picked **B: a ramp** ("The marbles wait at the top of a wide slope behind the start board, held by a bar. The bar lifts, and they roll down and spread out across the board … Whichever you pick, the camera gets pulled back too."), asked for a quick throwaway version first (branch `ramp-spike`, commit 28ac84f, kept for reference), then said "build it properly". Later the same day: "remove the last second placement switch" — the hop at bets close where every marble moves from its stand-in spot to its real slot. Told that the real slots can't be shown before bets close (the client already has the seed and the recording, so a marble sitting in its real slot reveals the winner), they chose **roll after bets close**: during betting the marbles wait behind the bar in number order; when bets close the bar lifts and each rolls straight into its real slot; nothing ever switches; the round gets a little longer. Known faults of the spike, to fix here: the camera looks straight down so the ramp reads as an upright board; marbles small on a phone; the ramp is a plain wooden plank; short windows unhandled; tests not updated.

## Global Constraints

- Branch `elevator-start` in its worktree; commit locally; never push or merge. `ramp-spike` is reference only: read it, don't merge it.
- Unchanged: the line-up (`Course.layout`, `pileSlots`, SPREAD, DRIFT, RAIL_ROOM, NEST), the simulation and recording, `LAUNCH`, race-time windows. The ramp, the bar and every pose: no physics bodies, no stream draws.
- (Task 1 as built: every marble in its slot 1.5 s before bets close.) **From Task 2:** the marbles wait behind the bar in number order for the whole betting window; the roll starts at bets close and every marble reaches its own real slot (the slot its body starts from in the simulation, known from the cast) by the end of the roll slot. No marble ever changes place in a hop or a jump: the cast hop and `hopPose`'s use at cast go. The roll slot is `ROLL_SECONDS = 3` seconds long, between bets closing and the countdown: the server's `raceStartsAt = max(now, closesAt) + ROLL_SECONDS * 1000 + countdown_seconds * 1000`, and local mode the same. The ramp is put away during the roll slot's last part or the countdown, before GO.
- Ramp: slope 32° (`RAMP.tilt`), the marbles wait `RAMP.travel = 1.8` up it behind the bar; the ramp's lip is over the back of the pen, about 0.8 above the board (as in the spike). It looks like a piece of the track: the track's own board and rail materials, a rail along each side, a steel bar across the top, and legs to the floor (or posts outside the rails) under both ends. The START sign stays readable from the betting view (on the ramp's front, or wherever it is visible).
- Timing: the bar lifts at `lift`, every marble starts down the ramp within 0.6 s of it (a short stagger, slot order), and the pour ends at `end`. `lift = max(0.5, end - 6)`: a long window waits with the marbles behind the bar; a short one compresses the ramp roll and the rest (5 s window: bar lifts at 0.5, all in slots by 3.5). **From Task 2** this timing is replaced: the bar lifts at bets close.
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
5. A phone in portrait: the ramp reads as a slope, marbles at least 16 px, and nothing of the ramp hides a marble. (Task 3)
6. The result reaches a player late (slow network, or they join during the roll slot): the marbles stay behind the bar until it does, then roll from where the clock says, compressed to still be in place before the countdown — never a hop; if it arrives after the roll slot, they are placed before the countdown starts. (Task 2)
7. Marbles whose number-order waiting spots and real slots cross (marble 1 waiting on the left, its slot on the right): their ways down the ramp and across the board never pass through each other. (Task 2)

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

### Task 2: The roll after bets close

**Files:** Modify `src/scenes/pour.js` (waiting spots in number order; the roll from close; the crossing schedule), `src/scenes/race.js` (stand-ins wait behind the bar in number order through betting; at cast each stand-in becomes its marble in place — the same spot, so nothing moves; the roll plays between close and the countdown; `play()` runs the roll slot, then the countdown), `src/local.js` (the roll slot before the countdown), `server/engine.ts` (`ROLL_SECONDS` in `raceStartsAt`), `src/scenes/start.js` (only what the roll slot's camera needs to keep the ramp and the pen in view — the angled betting view is Task 3); Test `tests/pour.test.ts`, `tests/cast.test.ts` (rewrite: no hop), `tests/engine.test.ts` (race start), `tools/bet-test.mjs`, `tools/remote-test.mjs`

**Interfaces:** `export const ROLL_SECONDS = 3` (shared: server and client import it from one place, e.g. `src/sim/core.js` or a small shared module the server already imports); `waitSpot(course, n, q)`: marble number q's spot behind the bar (number order, evenly spaced across the ramp; no draws); `rollPose(course, n, slotOf, q, s)`: marble q, s seconds after the roll starts, rolling from `waitSpot` to `pileSlots(n)[slotOf[q]]` (a new vector); `rollPlan(course, n, slotOf)`: the schedule for that assignment (cached per course and assignment), finishing within `ROLL_SECONDS - 0.5` so the ramp can be put away; the bar's pose from the roll clock.

Approach (the tests don't fix it): marbles cross the ramp diagonally from their waiting spots toward their slots' drops; the schedule releases them in an order and with gaps that keep every pair ≥ 2R − 0.01 apart (one crossing another's line goes when it's a ball's width or more further down the ramp), then the existing fall and board roll; it speeds up down the ramp and never stops on it.

- [ ] **Step 1: Failing tests:** `tests/pour.test.ts` (every track, n = 2..7, seeds 1..10, 20 random assignments `slotOf` each, including the reversed one): `during betting every marble waits behind the bar in number order`; `nobody is in a real slot before close`; `at the end of the roll every marble is in its own slot` (sample just before `ROLL_SECONDS - 0.5` too); `no two marbles pass through each other` (every 1/120 s); `nothing stops on the slope`; `no snaps`; `no marble passes through the ramp, bar, legs or the track`. `tests/cast.test.ts`: `the cast moves nobody` (at close, each marble's position before and after the cast is the same). `tests/engine.test.ts`: `the race starts ROLL_SECONDS + countdown after bets close`. `tools/bet-test.mjs` (`bettime=15`): through betting all behind the bar in number order; no marble moves more than 0.6 between frames from close to GO; at the countdown's start every marble in its real slot (`race.raceSim.slots`); reload during the roll slot → the marbles where the clock puts them. `tools/remote-test.mjs`: a player whose result arrives 1 s late sees no hop, and is in place before the countdown; a late joiner during the countdown sees the marbles in their slots.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `npx vitest run`, `npx tsc --noEmit`, `npm run build`, both tools (own 5199 server; throwaway Postgres for remote-test) → PASS. Screenshots at close, mid-roll and the countdown's start; look at them.
- [ ] **Step 5: Commit** `The marbles roll into their places after bets close`

---

### Task 3: The betting view looks at the ramp

**Files:** Modify `src/scenes/start.js` (`pourView`/`framed`: the angled view), `src/scenes/race.js` (calls `poseRamp`/`clearRamp`), `tools/bet-test.mjs`, `tools/remote-test.mjs`, `tests/start.test.ts`, `README.md`

- [ ] **Step 1: Failing checks:** `tests/start.test.ts`: `the betting view shows the ramp as a slope` (the camera's view direction makes at least 25° with the ramp's surface normal, from the side or from above the gate, at 390×844, 360×640, 844×390, 1280×800); `waiting marbles are at least 16 px on a 390×844 phone`; keep the occlusion and GO-camera checks (ramp in place during betting and the roll; put away before GO). The roll slot's camera (after close) also shows the ramp as a slope and keeps every marble on screen. Keep Task 2's browser checks passing.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** README: the ramp replaces the tray wherever the start is described; the roll slot after bets close (ROLL_SECONDS) and why there is no last-second switch; release note line updated.
- [ ] **Step 4: Run** both tools against your own 5199 server, `npx vitest run`, `npm run build` → PASS. Screenshots at 390×844, 844×390, 1280×800 during betting, at close, mid-roll and the countdown's start, 7 marbles and 3; look at them; the ramp must read as a slope.
- [ ] **Step 5: Commit** `Betting view: the marbles roll down the ramp`
