# Smoother races: design

Status: draft for the user's approval (2026-12-07). A builder check has been done; its questions are answered inline.

## Intent and why

Races should run smoothly and spread the marbles evenly across the track. Players should not watch marbles stuck,
pinned against a wall or bouncing backwards, which the user expects to frustrate them. The user's words:

- "make it easier so that the marbles can run smoother, now some of it seems abit too complication, might cause
  frustration of users"
- "removing the hairpin turn, cuz its always leading the balls into hugging the wall. I'd rather the balls being
  distributed evenly"
- Of the two ways shown, they chose **one long straight** over keeping the tower and dropping between levels.
- "can have some slight turns to build some position change"
- Spiral Drop: "Don't need [it] to be as many, 1 is enuf per race, or even none"

This replaces the earlier idea of copying the photo of a real track (`.orca/drops/obstacles-ref.png`).

## How it works today

- **Medium and Long** are towers of 3 levels joined by two banked 180° hairpins (`Course.build`, `modTurn` in
  `src/track.js`; `TRACKS.*.levels` in `server/courses.ts`). Marbles come out of a hairpin pressed to the outer wall
  and run along it for a while.
- **Short** is already one level: a straight from the start, through its obstacles, to the run-in and the finish
  funnel.
- **Spirals:** Long draws exactly one mid-course Spiral Drop (`TRACKS.long.spirals = 1`). Short and Medium draw none.
  Every course ends in the final spiral funnel (`modFunnel`), which is the finish and is not the Spiral Drop
  obstacle.
- **Measured roughness**, from 180 simulated races (seeds 1–60 per track, 7 marbles;
  `/tmp/claude-1000/s/468549394260/scratchpad/obst/report.md`, scripts beside it):
  - **Peg Forest:** 25% of marble-passes stall, for up to 2.85 s. Marbles stay put for up to 7.3 s.
  - **S-Bend Slalom:** the slowest board and the only one with real backward motion (up to 0.58 units back). The whole
    field bunches in 87% of passes.
  - **Block Party:** 6% of passes stall. 4-marble clusters last up to 3.8 s.
  - **Chopstick Bridge:** 5% of passes stall. Marbles stay put for up to 5.4 s.
  - **Smooth:** Wedge Gauntlet, Snake Grooves, Marble Jar and Steel Rails. Plain boards never stall.

## Goals

1. **No hairpins.** Medium and Long become one level each, like Short: a single line from the start to the finish
   funnel.
2. **A few slight bends.** Each Medium or Long course gets 2–4 gentle bends of 15–30°, alternating left and right, on
   the plain stretches between pieces (never inside an obstacle). They make positions change without pinning anyone
   to a wall. Short gets 0–2.
3. **One Spiral Drop at most.** Long no longer has a mid-course Spiral Drop (`spirals: 0`). The finish funnel stays.
   That makes one spiral per race.
4. **Easier obstacles.** Rework Peg Forest, S-Bend Slalom, Block Party and Chopstick Bridge so that, measured the same
   way, each is about as smooth as the four smooth ones:
   - stalls in no more than 3% of passes, none longer than 1 s;
   - no marble stays within a 0.4 radius for more than 1.5 s;
   - nothing moves backwards more than 0.2 units.

   Each keeps its name and character (pegs are still pegs), with fewer rows, wider gaps and clear lanes. Wedges,
   Snake, Jar, Rods and Spiral Drop are not changed.
5. **Marbles spread across the track.** Measured on every straight and bend, outside the run-in (which funnels
   everyone into one lane on purpose):
   - marbles spend no more than 25% of their time within one marble width of a wall;
   - after a bend they are back to that within 2 s.
6. **Race times stay in their windows:** Short 15–30 s, Medium 30–45 s, Long 45–60 s. Make the tracks longer where
   needed; the user allowed this ("if time not enough, lengthen the track"). Refit the finish-time estimate
   (`ESTIMATE`, `tools/course-estimate.mjs --fit`).

## Non-goals and anti-goals

- No change to the start (that is the start-roll work, on its own branch), payouts, betting or fairness.
- Don't make races predictable. Bends and obstacles should still shuffle positions; smooth does not mean static.
- No new obstacle types from the photo.
- Anti-goal: a race that is a long, empty straight where nothing happens. Pieces, zones (slow and boost) and bends
  still punctuate it.

## Constraints

- **Old rounds** are never replayed once they end (the history shows bets and results, not races), so the new course
  needs no version switch. The one exception is a round still in flight while the new code deploys: it may show the new
  course for a moment, and that is accepted. *(Builder-check answer: settled from the code.)*
- **Course size:** there is no world-size limit beyond keeping the floor and room under the whole course. The number of
  obstacles per course is unchanged: Short 2, Medium 3, Long 4. The `run` ranges in `TRACKS` are refitted to one line.
  *(My call.)*
- **Determinism:** the sim must stay deterministic (`tools/determinism-test.mjs`). Courses and bends come from the
  course's own random draw, so every page builds the same course.
- **Camera:** the chase camera, the HUD and the commentary already follow any path, because Short works. The "Hairpin
  turn! Hug the wall!" line goes.
- **Stuck recovery:** the existing stall tools (`tools/stall-test.mjs`) and the cutoff stay in force.

## Approaches

- **One long straight with slight bends (chosen by the user).** Medium and Long are built as one level, like Short.
  It reuses the path Short already proves works.
- *Keep the tower, drop between levels:* rejected. Every drop adds a random bounce, against "smoother".
- *Keep the hairpins and add spreaders after them:* not offered. It adds an obstacle to fix a problem the user would
  rather remove.

## Left to the builder

- Exactly how each of the four obstacles is eased, within the targets.
- How bends are built (a gently curved, lightly banked board segment, or a yaw change between straights), within
  15–30° and the spread target.
- The camera, run-in and finish funnel follow the line wherever the bends take it. Bends alternate, so the course
  stays roughly on one heading. *(My call.)*
- Where a course has no plain stretch to put a bend on (Short especially), the bend is skipped rather than adding
  length. Bends sit on the plain stretches, so their length counts toward the time windows. *(My call.)*
- How old rounds are told apart.
- How course lengths are adjusted to keep the time windows.
