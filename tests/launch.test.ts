// The launch: off the gate the marbles roll down the start board at twice the track's pace, easing back to the pace
// over its last LAUNCH_TAPER units, and the pace governor holds the track's pace once they leave the board.

import { expect, it } from 'vitest'
// @ts-expect-error plain JS module
import { LAUNCH, RaceSim, REC_DT } from '../src/sim/core.js'
// @ts-expect-error plain JS module
import { MARBLE_R } from '../src/track.js'
// @ts-expect-error no types
import * as THREE from 'three'

const SEEDS = Array.from({ length: 10 }, (_, i) => i + 1)

// These tests measure marbles' own speed off the gate, so they run a zone-first course (no longer a course a room
// can have: an obstacle right after the run-up would slow them) rather than one drawn for the track.
const PLAIN_START = ['boost', 'wedges', 'slow', 'blocks', 'boost']

/** A Medium race from the gate, run until `until(sim, t)`, with the launch given (none = the game's own). */
async function race(seed: number, until: (sim: any, t: number) => boolean, launch?: number) {
  const sim = new RaceSim({ seed, order: PLAIN_START, track: 'medium', ...(launch === undefined ? {} : { launch }) })
  const keep = setInterval(() => {}, 1000) // (the sim yields through a MessageChannel that doesn't hold the process open)
  await sim.run({ sliceMs: 0, shouldStop: () => until(sim, sim.sim.frames.length * REC_DT) })
  clearInterval(keep)
  return sim
}

/** Mean speed along the track over the first second after the gate: distance along the course from each marble's
 *  own spot behind the gate, averaged over the field. */
async function launchSpeed(seed: number, launch?: number) {
  let at1: number[] | null = null
  const sim = await race(seed, (sim, t) => {
    if (t >= 1 - 1e-9) at1 = (sim.bodies as any[]).map((b) => sim.course.progress(b.position))
    return !!at1
  }, launch)
  const from = (sim.slots as any[]).map((p) => sim.course.progress(p))
  return at1!.reduce((a, d, i) => a + d - from[i], 0) / at1!.length
}

it('marbles launch twice as fast', async () => {
  expect(LAUNCH).toBe(2)
  for (const seed of SEEDS) {
    const fast = await launchSpeed(seed), plain = await launchSpeed(seed, 1)
    expect(fast, `seed ${seed}: ${fast.toFixed(2)} u/s against ${plain.toFixed(2)} at launch 1`).toBeGreaterThanOrEqual(1.8 * plain)
  }
}, 120000)

it('they settle back to the track\'s pace', async () => {
  for (const seed of SEEDS) {
    // 2 s after a marble leaves the start board, its speed along the track, over the half second around it (so one
    // knock at a rail or a board joint isn't read as its pace). A slow zone or boost pad on the way is a push of its
    // own: then 2 s after it leaves the last one.
    const free: (number | null)[] = Array(7).fill(null), speed: (number | null)[] = Array(7).fill(null)
    const sum = Array(7).fill(0), count = Array(7).fill(0)
    const sim = await race(seed, (sim, t) => {
      const c = sim.course;
      (sim.bodies as any[]).forEach((b, i) => {
        if (speed[i] !== null) return
        const l = c.locate(b.position)
        if (free[i] === null && l.kind !== 'start') free[i] = t
        if (free[i] === null) return
        if (c.paceAt(b.position) !== 1) { free[i] = t; sum[i] = count[i] = 0 }
        if (t < free[i]! + 1.75 - 1e-9) return
        sum[i] += b.velocity.x * l.fwd.x + b.velocity.z * l.fwd.z; count[i]++
        if (t >= free[i]! + 2.25 - 1e-9) speed[i] = sum[i] / count[i]
      })
      return speed.every((v) => v !== null)
    })
    // None is still launched (more than 25% over the pace; the drift is ±12%), and the field as a whole is back at the
    // pace. One marble can be slower than that for reasons of its own, rolling along a rail say (the rail knocks it
    // about, and the zones' strips stop short of it), so the slow side is the field's median.
    const ratio = speed.map((v) => v! / sim.pace)
    ratio.forEach((r, i) => {
      expect(r, `seed ${seed} marble ${i}: ${speed[i]!.toFixed(2)} u/s at pace ${sim.pace} (free at ${free[i]!.toFixed(2)} s)`).toBeLessThanOrEqual(1.25)
    })
    const median = [...ratio].sort((a, b) => a - b)[3]
    expect(Math.abs(median - 1), `seed ${seed}: the field's median ${median.toFixed(2)} of the pace`).toBeLessThanOrEqual(0.25)
  }
}, 120000)

it('the launch ends at the end of the start board', async () => {
  // Up to 0.3 past its end the start board still counts as where a marble is (the tie with the first piece goes to
  // it), so a marble there, one knocked back off the first obstacle say, must not be launched again: one tick there,
  // from rest or rolling at the pace, it gets exactly the push a race without the launch gives it.
  const push = async (seed: number, past: number, speed: number, launch: number) => {
    const sim = new RaceSim({ seed, order: ['wedges', 'slow', 'blocks', 'boost', 'pegs', 'boost'], track: 'medium', n: 1, launch })
    const seg = sim.course.startSeg, b = sim.bodies[0]
    const at = new THREE.Vector3(0, MARBLE_R + 0.01, -(seg.L + past)).applyQuaternion(seg.quat).add(seg.origin)
    b.position.set(at.x, at.y, at.z)
    expect(sim.course.locate(b.position).kind, `${past} past the end`).toBe('start')
    const fan = sim.fanOut.bind(sim)
    sim.fanOut = () => { fan(); b.velocity.x += seg.fwd.x * speed; b.velocity.y += seg.fwd.y * speed; b.velocity.z += seg.fwd.z * speed }
    const keep = setInterval(() => {}, 1000)
    await sim.run({ sliceMs: 0, shouldStop: () => true })
    clearInterval(keep)
    return b.velocity.x * seg.fwd.x + b.velocity.z * seg.fwd.z
  }
  for (const seed of [1, 2, 3]) for (const past of [0, 0.1, 0.2, 0.29]) for (const speed of [0, 3.3]) {
    const fast = await push(seed, past, speed, LAUNCH), plain = await push(seed, past, speed, 1)
    expect(fast, `seed ${seed}, ${past} past the start board's end at ${speed} u/s`).toBeCloseTo(plain, 9)
  }
})
