// The result is cast once bets are closed (src/scenes/race.js cast()): until then the marbles wait behind the ramp's
// bar in number order (stand-ins: which marble is which body is not known yet), and each stand-in then becomes its own
// marble where it is, so the cast moves nobody. The roll into the slots (src/scenes/pour.js) plays on the clock from
// bets closing, as much faster as fits it in the roll slot. A page that was there as bets closed but got the result
// late plays it from the bar, faster, to be over when the others' is (if that is no faster than RATE_MOST), or by the
// end of the slot, however fast; a result after the slot puts the marbles in their slots at once. A page that first
// sees the round after bets closed shows no stand-ins, and once it has the result shows the marbles where the clock
// has them. The ramp is lifted from when the last marble leaves its lip, and is away by GO, even with a countdown of
// a second. Local mode, whose race can be ready after bets close, opens the roll slot then (rollSlot), so its page is
// there and on time and the roll plays in full from the bar. The countdown after the slot keeps to the clock.

import { afterEach, beforeAll, expect, it, vi } from 'vitest'
// @ts-expect-error no types for three
import * as THREE from 'three'
import { ROLL_SECONDS, rollSlot } from '../server/roll.ts'
// @ts-expect-error plain JS module
import { drawCourse, F } from '../src/sim/core.js'
// @ts-expect-error plain JS module
import { FIELD } from '../src/data.js'
// @ts-expect-error plain JS module
import { rng } from '../src/rng.js'
// @ts-expect-error plain JS module
import { RATE_MOST, rollPlan, rollPose, waitSpot } from '../src/scenes/pour.js'
// @ts-expect-error plain JS module
import { updateTweens } from '../src/anim.js'

let RaceScene: any
beforeAll(async () => {
  // (race.js reads the page's address and sfx.js its settings as they load)
  const g = globalThis as any
  g.location ??= { search: '' }
  g.localStorage ??= { getItem: () => null, setItem: () => {} }
  // @ts-expect-error plain JS module
  ;({ RaceScene } = await import('../src/scenes/race.js'))
  // @ts-expect-error plain JS module
  const sfx = await import('../src/sfx.js')
  if (!sfx.isMuted()) sfx.toggleMute()   // (no sound here)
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
afterEach(() => { vi.restoreAllMocks() })
/** performance.now() reads t from here on (until the test ends). */
const clockAt = (t: number) => vi.spyOn(performance, 'now').mockReturnValue(t)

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

it('local mode: a race ready after bets closed rolls in full from the bar, on time, from when it is ready, the stand-ins becoming the marbles (also when the course was staged again after bets closed)', () => {
  for (const [track, seed] of [['short', 9], ['long', 10]] as [string, number][]) for (const slotOf of drawn(3, seed)) {
    for (const [ready, staged_] of [[3, -10], [7, -10], [3, 1], [7, 4]]) {
      // bets close at 100 s; the course was staged staged_ s from then (after, if the race was staged again), the
      // race is ready ready s after bets close: local.js casts it and then opens the roll slot (rollSlot)
      const closedAt = 100_000, readyAt = closedAt + ready * 1000, where = `${track} ${seed} [${slotOf}] ready ${ready} s after close, staged ${staged_} s`
      const { r, result } = staged(track, seed, slotOf, closedAt + staged_ * 1000)
      const meshes = r.preview.map((p: any) => p.mesh)
      clockAt(readyAt)
      r.cast(result)
      const { at, until, goAt } = rollSlot(closedAt, performance.now(), 2.5)
      r.close({ at, until, goAt })
      const R = r.roll, P = rollPlan(r.course, N, slotOf)
      expect(R.present, `${where}: there as the slot opens`).toBe(true)
      expect(R.placed, `${where}: not put in place at once`).toBe(false)
      expect(R.rate, `${where}: at its own pace`).toBe(Math.max(1, P.last / ROLL_SECONDS))
      expect(R.origin, `${where}: from the slot's start`).toBe(at)
      expect(at, where).toBe(readyAt)
      expect(until - at, where).toBe(ROLL_SECONDS * 1000)
      expect(goAt - until, where).toBe(2500)
      // the stand-ins shown become the marbles, where they wait, and roll into their slots by the end of the slot
      r.placeMarbles(at)
      r.marbles.forEach((m: any) => {
        expect(m.mesh, where).toBe(meshes[m.q])
        expect(m.mesh.visible, where).toBe(true)
        expect(m.mesh.position.distanceTo(waitSpot(r.course, N, m.q)), where).toBeLessThan(1e-9)
      })
      r.placeMarbles(until)
      r.marbles.forEach((m: any) => expect(m.mesh.position.distanceTo(r.raceSim.slots[m.bi]), where).toBeLessThan(1e-6))
      vi.restoreAllMocks()
    }
  }
}, 120_000)

// The count to GO, from bets closing: the roll slot (ROLL_SECONDS), then 3-2-1 and GO at the race's start (goAt), as
// the page's frames come: steadily at 60 a second; on a device that draws 5 a second (each frame's time capped at 0.1
// s, as src/app.js does); and with the frames stopped for a while (a hidden tab) before the count, or until the race
// is under way. Returns when each count and GO first showed (and the frames' times), and the scene.
async function countdown(frames: { dt: number, gap?: number }[]) {
  const slotOf = Array.from({ length: N }, (_, q) => q), T0 = 100_000, goAt = T0 + (ROLL_SECONDS + 2.5) * 1000
  let t = T0
  clockAt(t)
  const { r, result } = staged('short', 11, slotOf, T0 - 10_000)
  r.cast(result)
  r.close({ at: T0, until: T0 + ROLL_SECONDS * 1000, goAt })
  // what play() sets up, less the page
  Object.assign(r, { $count: { textContent: '', className: 'countdown' }, captionQ: [], evIdx: 0, finishOrder: [], start: { update: () => true },
    state: 'countdown', time: 0, goAt: null, targetGoAt: goAt })
  r.sim.events = []
  r.runCountdown()
  const shown: Record<string, number> = {}, flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve() }
  await flush()
  for (const f of frames) {
    t += (f.gap ?? f.dt) * 1000
    clockAt(t)
    updateTweens(Math.min(f.dt, 0.1))
    await flush()
    if (r.$count.className.includes('pop')) shown[r.$count.textContent] ??= t
    if (r.state === 'racing') { shown.racing ??= t; if (t > goAt + 1000) break }
  }
  return { r, goAt, shown }
}
const steady = (dt: number, s: number) => Array.from({ length: Math.ceil(s / dt) }, () => ({ dt }))

it('the count to GO keeps to the clock, not the frames: GO at the race\'s start on a slow device or after the frames stopped, and a page whose frames come back after it joins the race where the clock has it', async () => {
  for (const [what, frames, every] of [
    ['60 frames a second', steady(1 / 60, 10), 1 / 60],
    ['5 frames a second', steady(0.2, 10), 0.2],
    ['frames stopped for 3 s before the count', [...steady(1 / 60, 0.1), { dt: 0.1, gap: 3 }, ...steady(1 / 60, 7)], 1 / 60],
  ] as [string, { dt: number, gap?: number }[], number][]) {
    const { r, goAt, shown } = await countdown(frames)
    // each count on time (within a frame), in order, and GO at the race's start, the race timed from it
    ;['3', '2', '1', 'GO!'].forEach((n, i) => {
      const due = goAt - (3 - i) * 0.65 * 1000
      expect(shown[n] - due, `${what}: ${n}`).toBeGreaterThanOrEqual(0)
      expect(shown[n] - due, `${what}: ${n}`).toBeLessThanOrEqual(every * 1000 + 1e-6)
    })
    expect(shown.racing, what).toBe(shown['GO!'])
    expect(r.goAt, what).toBe(goAt)
    vi.restoreAllMocks()
  }
  // frames stopped from just after bets close until 4 s into the race, or from while the '2' shows until 2 s into it:
  // back, the page joins the race there (no further count, no GO), the race timed from its start
  for (const [stop, into] of [[0.1, 4], [ROLL_SECONDS + 2.5 - 1, 2]]) {
    const where = `frames stopped ${stop} s after bets close, until ${into} s into the race`
    const { r, goAt, shown } = await countdown([...steady(1 / 60, stop), { dt: 0.1, gap: (ROLL_SECONDS + 2.5 + into) - stop }, ...steady(1 / 60, 0.1)])
    expect(shown.racing - (goAt + into * 1000), `${where}: joined as the frames came back`).toBeCloseTo(0, 6)
    expect(r.goAt - goAt, where).toBeCloseTo(0, 6)
    expect(r.time, where).toBeCloseTo(into, 9)
    expect(Object.keys(shown).sort(), where).toEqual(into === 4 ? ['racing'] : ['2', '3', 'racing'])   // (the counts shown, and no GO)
    expect(r.$count.className, where).toBe('countdown')
    vi.restoreAllMocks()
  }
}, 120_000)
