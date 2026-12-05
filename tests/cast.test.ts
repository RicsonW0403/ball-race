// The result is cast once bets are closed: until then the marbles wait behind the ramp's bar in number order (stand-ins:
// which marble is which body is not known yet), and each stand-in then becomes its own marble where it is, so the
// cast moves nobody (src/scenes/race.js). The roll into the slots then plays on the clock from bets closing; a result
// that comes late plays it from the bar, faster (rollRate), but never so fast that a marble moves more than 0.6 in a
// 20th of a second (tools/bet-test.mjs and tools/remote-test.mjs check it in the browser).

import { expect, it } from 'vitest'
import { TRACKS } from '../server/courses.ts'
// @ts-expect-error plain JS module
import { drawCourse, RaceSim } from '../src/sim/core.js'
// @ts-expect-error plain JS module
import { rng } from '../src/rng.js'
// @ts-expect-error plain JS module
import { IN_PLACE, ROLL_SECONDS, rollPlan, rollPose, rollRate, waitSpot } from '../src/scenes/pour.js'

/** Fields of 2..7 on every track, seeds 1..3, each with the reversed result and five drawn ones. */
function rolls() {
  const out: { at: string; course: any; n: number; slotOf: number[] }[] = []
  for (const track of Object.keys(TRACKS)) for (let seed = 1; seed <= 3; seed++) for (let n = 2; n <= 7; n++) {
    const { course } = new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track, n }), r = rng(seed * 77 + n)
    const results = [Array.from({ length: n }, (_, q) => n - 1 - q)]
    for (let k = 0; k < 5; k++) {
      const p = Array.from({ length: n }, (_, q) => q)
      for (let i = n - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]] }
      results.push(p)
    }
    for (const slotOf of results) out.push({ at: `${track} ${seed} n ${n} [${slotOf}]`, course, n, slotOf })
  }
  return out
}

it('the cast moves nobody: as bets close, each marble is where its stand-in waits', () => {
  for (const { at, course, n, slotOf } of rolls()) for (let q = 0; q < n; q++) {
    for (const s of [-Infinity, 0]) expect(rollPose(course, n, slotOf, q, s).distanceTo(waitSpot(course, n, q)), `${at} at ${s}: marble ${q}`).toBeLessThan(1e-9)
  }
}, 600_000)

it('a late roll is over when it would have been, or by the end of the roll slot, and as fast as it may go no marble moves more than 0.6 in a 20th of a second', () => {
  let worst = { d: 0, at: '' }
  for (const { at, course, n, slotOf } of rolls()) {
    const P = rollPlan(course, n, slotOf)
    // on time: on the clock; a moment late, a little faster, over as the others are; a second late (the most the
    // network may hold the result back), over by the end of the slot; after the slot, at once
    expect(rollRate(P, 0, ROLL_SECONDS)).toBe(1)
    expect(0.05 + P.last / rollRate(P, 0.05, ROLL_SECONDS - 0.05), at).toBeLessThanOrEqual(P.last + 0.01)
    expect(P.last / rollRate(P, 1, ROLL_SECONDS - 1), at).toBeLessThanOrEqual(ROLL_SECONDS - 1)
    expect(rollRate(P, ROLL_SECONDS, 0)).toBe(Infinity)
    for (const late of [0.05, 0.5, 1, 1.5, 2, 2.5, 2.9]) {
      const rate = rollRate(P, late, ROLL_SECONDS - late)
      expect(rate, `${at} ${late} s late`).toBeGreaterThanOrEqual(1)
      // as fast as it goes
      let prev = slotOf.map((_, q) => rollPose(course, n, slotOf, q, 0))
      for (let t = 0.05; t * rate <= P.last + 0.05; t += 0.05) {
        const now = slotOf.map((_, q) => rollPose(course, n, slotOf, q, t * rate))
        now.forEach((p, q) => { const d = p.distanceTo(prev[q]); if (d > worst.d) worst = { d, at: `${at}, ${late} s late: marble ${q} at ${(t * rate).toFixed(3)}` } })
        prev = now
      }
    }
  }
  console.log(`a late roll as fast as it goes: the largest move in a 20th of a second ${worst.d.toFixed(3)} (${worst.at})`)
  expect(worst.d, worst.at).toBeLessThanOrEqual(0.6)
  expect(IN_PLACE).toBeLessThan(ROLL_SECONDS)
}, 600_000)
