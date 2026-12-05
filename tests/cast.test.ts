// The result is cast once bets are closed (src/scenes/race.js cast()): until then the marbles wait behind the ramp's
// bar in number order (stand-ins: which marble is which body is not known yet), and each stand-in then becomes its own
// marble where it is, so the cast moves nobody. The roll into the slots (src/scenes/pour.js) plays on the clock from
// bets closing, as much faster as fits it in the roll slot. A page that was there as bets closed but got the result
// late plays it from the bar, faster, to be over when the others' is (if that is no faster than RATE_MOST), or by the
// end of the slot, however fast; a result after the slot puts the marbles in their slots at once. A page that first
// sees the round after bets closed shows no stand-ins, and once it has the result shows the marbles where the clock
// has them. The ramp is lifted from when the last marble leaves its lip, and is away by GO, even with a countdown of
// a second.

import { beforeAll, expect, it } from 'vitest'
// @ts-expect-error no types for three
import * as THREE from 'three'
import { ROLL_SECONDS } from '../server/roll.ts'
// @ts-expect-error plain JS module
import { drawCourse, F } from '../src/sim/core.js'
// @ts-expect-error plain JS module
import { FIELD } from '../src/data.js'
// @ts-expect-error plain JS module
import { rng } from '../src/rng.js'
// @ts-expect-error plain JS module
import { RATE_MOST, rollPlan, rollPose, waitSpot } from '../src/scenes/pour.js'

let RaceScene: any
beforeAll(async () => {
  // (race.js reads the page's address and sfx.js its settings as they load)
  const g = globalThis as any
  g.location ??= { search: '' }
  g.localStorage ??= { getItem: () => null, setItem: () => {} }
  // @ts-expect-error plain JS module
  ;({ RaceScene } = await import('../src/scenes/race.js'))
})

const N = FIELD.length
/** A race scene staged on a track's course for seed, its recording stood in for (every body still at its slot,
 *  finishing in body order), staged at stagedAt. The finishing order that sends marble q (number order) to slot
 *  slotOf[q]. */
function staged(track: string, seed: number, slotOf: number[], stagedAt: number) {
  const r = Object.create(RaceScene.prototype)
  Object.assign(r, { scene: new THREE.Scene(), camFwd: new THREE.Vector3(), particles: [] })
  r.stage({ lineup: FIELD, seed, order: drawCourse(rng(seed), { track }), track })
  r.stagedAt = stagedAt
  const f0 = new Float32Array(N * F)
  r.raceSim.slots.forEach((p: any, i: number) => f0.set([p.x, p.y, p.z, 0, 0, 0, 1], i * F))
  r.sim = { frames: [f0], st: FIELD.map((_: any, i: number) => ({ time: 10 + i })), rank: FIELD.map((_: any, i: number) => i) }
  const result: string[] = []
  slotOf.forEach((bi, q) => { result[bi] = FIELD[q].id })
  return { r, result }
}
/** count drawn orders of 0..N-1 (the reversed one first). */
function drawn(count: number, seed: number) {
  const g = rng(seed), out = [Array.from({ length: N }, (_, q) => N - 1 - q)]
  while (out.length < count) {
    const p = Array.from({ length: N }, (_, q) => q)
    for (let i = N - 1; i > 0; i--) { const j = Math.floor(g() * (i + 1)); [p[i], p[j]] = [p[j], p[i]] }
    out.push(p)
  }
  return out
}
const positions = (meshes: any[]) => meshes.map((m) => m.position.clone())

it('the cast moves nobody: each stand-in becomes its marble where it is, as bets close', () => {
  for (const [track, seed] of [['short', 2], ['medium', 3], ['long', 4]] as [string, number][]) for (const slotOf of drawn(8, seed)) {
    const now = performance.now(), { r, result } = staged(track, seed, slotOf, now - 10_000)
    r.close({ at: now, until: now + ROLL_SECONDS * 1000, goAt: now + (ROLL_SECONDS + 3) * 1000 })
    const meshes = r.preview.map((p: any) => p.mesh), before = positions(meshes)
    r.cast(result)
    meshes.forEach((m: any, q: number) => {
      const at = `${track} ${seed} [${slotOf}]: marble ${q}`
      expect(r.marbles.find((x: any) => x.q === q).mesh, at).toBe(m) // (the same mesh)
      expect(m.position.distanceTo(before[q]), at).toBeLessThan(1e-9)
      expect(m.position.distanceTo(waitSpot(r.course, N, q)), at).toBeLessThan(1e-9)
      expect(m.visible, at).toBe(true)
    })
    expect(r.slotOf).toEqual(slotOf)
  }
}, 120_000)

it('a page there as bets closed whose result comes late rolls from the bar and is in place by the end of the slot (or ends with the others), however late in the slot; only after the slot are the marbles put in place at once', () => {
  let rolled = 0, placed = 0
  for (const [track, seed] of [['short', 5], ['long', 6]] as [string, number][]) for (const slotOf of drawn(4, seed)) {
    for (const late of [0.02, 0.3, 1, 2, 3, 4, 4.5, 4.9, 6]) {
      const now = performance.now(), at = now - late * 1000, until = at + ROLL_SECONDS * 1000, goAt = until + 1000
      const { r, result } = staged(track, seed, slotOf, at - 10_000)
      r.close({ at, until, goAt })
      r.cast(result)
      const R = r.roll, P = rollPlan(r.course, N, slotOf), where = `${track} ${seed} [${slotOf}] ${late} s late`
      if (R.placed) {
        placed++
        // put in place at once: the result came after the slot
        expect(R.castAt, where).toBeGreaterThanOrEqual(until)
        r.marbles.forEach((m: any) => expect(m.mesh.position.distanceTo(r.raceSim.slots[m.bi]), where).toBeLessThan(1e-9))
      } else {
        rolled++
        expect(late, where).toBeLessThan(ROLL_SECONDS)
        // from the bar as it was cast, and in place by the end of the slot: when the others' is, if it can be
        r.marbles.forEach((m: any) => expect(m.mesh.position.distanceTo(waitSpot(r.course, N, m.q)), where).toBeLessThan(1e-9))
        const end = R.origin + P.last / R.rate * 1000, own = Math.max(1, P.last / ROLL_SECONDS)
        expect(end, where).toBeLessThanOrEqual(until + 1e-6)
        const onTime = P.last / own, catchUp = late < onTime ? P.last / (onTime - late) : Infinity
        if (catchUp <= Math.max(RATE_MOST, own)) expect(Math.abs(end - (at + onTime * 1000)), `${where}: over when the others' is`).toBeLessThan(1e-6)
        r.placeMarbles(until)
        r.marbles.forEach((m: any) => expect(m.mesh.position.distanceTo(r.raceSim.slots[m.bi]), where).toBeLessThan(1e-6))
      }
      // the ramp is away by GO (a countdown of a second; a result after GO finds the race under way)
      if (R.castAt < goAt) {
        r.placeMarbles(goAt)
        expect(r.course.ramp.group.visible, `${where}: the ramp at GO`).toBe(false)
      }
      // once settled, a later end of the slot changes nothing
      const s = r.rollClock(now + 500)
      r.close({ at, until: until + 3000, goAt: goAt + 3000 })
      expect(r.rollClock(now + 500), where).toBe(s)
    }
  }
  expect(rolled).toBeGreaterThan(0)
  expect(placed).toBeGreaterThan(0)
}, 120_000)

it('a page that first sees the round after bets closed shows no stand-ins, and once it has the result the marbles where the clock has them', () => {
  for (const [track, seed] of [['medium', 7], ['long', 8]] as [string, number][]) for (const slotOf of drawn(4, seed)) for (const since of [0.5, 2, 4, 7]) {
    const now = performance.now(), at = now - since * 1000, where = `${track} ${seed} [${slotOf}] ${since} s after close`
    const { r, result } = staged(track, seed, slotOf, now)
    r.close({ at, until: at + ROLL_SECONDS * 1000, goAt: at + (ROLL_SECONDS + 3) * 1000 })
    expect(r.preview.every((p: any) => !p.mesh.visible), where).toBe(true)
    r.cast(result)
    const P = rollPlan(r.course, N, slotOf), rate = Math.max(1, P.last / ROLL_SECONDS), t = performance.now()
    r.placeMarbles(t)
    const s = (t - at) / 1000 * rate
    r.marbles.forEach((m: any) => {
      expect(m.mesh.visible, where).toBe(true)
      expect(m.mesh.position.distanceTo(rollPose(r.course, N, slotOf, m.q, s)), where).toBeLessThan(1e-9)
    })
  }
}, 120_000)
