# Start roll: design (proper build of the diagonal-roll spike)

Approved by the user on 2026-12-07 ("go ahead with the start build"). It replaces the throwaway `diagonal-spike`.

## Intent

The race starts with the marbles waiting at the top of the ramp in number order. Nobody can tell where any marble
will start from, so betting stays fair. When bets close, each marble rolls one smooth line into its real spot in the
line-up. The user's standing rule: "no weird shuffling, if you can do crossing naturally, try do that". The spike
showed the look works. This build makes it dependable and tidies the rough edges the spike left.

## Kept from the spike (the user saw and approved these)

- **Waiting:** marbles wait behind a steel bar in number order through betting. The start order stays secret until
  bets close.
- **Release:** each marble's piece of the bar drops as it is let go. Releases are staggered by a little
  deterministic jitter.
- **One smooth line:** each marble rolls one line, seen from above, from its spot to its slot. It is straight where
  possible, otherwise gently bent. It speeds up down the ramp, flies off the lip and eases to rest. It never stops,
  turns back or slides sideways after landing.
- **Ramp:** 20° (`RAMP.tilt`). A marble crossing the lip at a slant leaves fast enough to clear the edge.
- **Camera:** the betting and roll cameras look down from 46° (`VIEW.*.rise` 0.8). The betting camera is framed at
  fill 0.85 and the roll camera at 0.78.
- **Ramp exit:** after the last marble leaves the lip, the ramp slides back, down and fades away (`clearRamp`,
  `AWAY`).
- **Unchanged parts:** the 5 s roll slot (`ROLL_SECONDS`), the uniform speed-up to fit (`rollRate`, up to 1.25×), the
  server's race start time, and late or joining pages.

## Goals (the rough edges, as agreed)

1. **Never stuck.** Every result on every course gets a complete roll: no marble is ever left without a way. A
   fallback that always works (one marble after another in a fixed order) backs up the normal planner. Tests run
   every result of 7 marbles on several courses, and every result of fewer.
2. **A visible gap.** Marbles that pass, follow or cross each other keep a gap you can see: at least 0.06 between
   surfaces, about 15% of a marble's width. That holds whether the other marble is moving, waiting or already in its
   slot. The one exception is two slots the line-up itself puts closer than that: the arriving marble settles beside
   its neighbour at the line-up's own spacing.
3. **Fewer S-curves.** No more than 1 roll of 7 in 10 has a marble whose sideways move mostly happens after the lip
   (the spike had 1 in 5).
4. **Headroom.** 99% of rolls finish inside 5 s without being sped up. None needs more than the 1.25× speed-up.
5. **Docs and tools.** The README, the tests, and the measurement and screenshot tools match the build.

When goals pull against each other, they rank in this order: no touching, then fits the slot, then fewer S-curves.
If the gap and the 5 s together can't be met, raise `ROLL_SECONDS` by at most 0.5 s rather than shrink the gap. The
server's race start time follows it.

## Non-goals and anti-goals

- No change to the race, the simulation, the line-up (`Course.layout`, `pileSlots`), payouts or fairness.
- The start order must never be visible before bets close. Nothing about a marble's start may leak during betting.
- No hops, snaps or sideways slides in any case, including a slow page or a page that joins late.

## Approaches

- **Harden the spike's planner (chosen).** Keep the greedy planner with its bent-way fallback. Add a fallback that
  always works, raise the gap, and tune the costs, checking against measured targets. It has already been seen to
  look right.
- *Straight-only lines with a fixed order:* ruled out. 73–86% of results contain two marbles that each block the
  other.
- *A hidden mixer under the START block:* the earlier fallback idea. Not needed now the visible roll works.

## Left to the builder

The exact cost values, the fallback order and shape (it must be shown always to work), how the gap is measured, and
the names of the new tools, within the targets above.
