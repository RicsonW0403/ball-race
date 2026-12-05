// The result cast before the bar lifts, while the marbles roll down the ramp and onto the board, or after: every marble
// hops from its stand-in's place in the pour to its own (src/scenes/race.js, hopPose in src/scenes/pour.js). On a slow page (20 frames a second) no marble
// may move more than 0.6 between frames (tools/bet-test.mjs checks one field in the browser; this checks them all).

import { expect, it } from 'vitest'
// @ts-expect-error no types for three
import * as THREE from 'three'
import { TRACKS } from '../server/courses.ts'
// @ts-expect-error plain JS module
import { drawCourse, RaceSim } from '../src/sim/core.js'
// @ts-expect-error plain JS module
import { rng } from '../src/rng.js'
// @ts-expect-error plain JS module
import { hopPose, hopTime, pourPose, pourTimes } from '../src/scenes/pour.js'

const BOUND = 0.6, MARGIN = 0.1

it('a cast marble hops to its own place in the pour without a jump: every stand-in and slot, every moment of the pour, at 20 frames a second', () => {
  let worst = { d: 0, at: '' }
  for (const BET of [5, 15]) for (const track of Object.keys(TRACKS)) for (const seed of [1, 2, 3, 4, 5]) for (let n = 2; n <= 7; n++) {
    const { lift, end } = pourTimes(BET)
    const { course } = new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track, n })
    // where every slot's marble is at time t (memoised: the same instants come up for every pair)
    const memo = new Map<number, any[]>()
    const at = (t: number) => {
      const k = Math.round(t * 1e4)
      if (!memo.has(k)) memo.set(k, Array.from({ length: n }, (_, i) => pourPose(course, n, i, t, BET)))
      return memo.get(k)!
    }
    for (const fps of [20, 60]) {
      const dt = 1 / fps
      // casts (the hop's start) from before the bar lifts, down the ramp and through the pour, to after it, on a grid
      // finer than a frame
      for (let t0 = lift - 0.3; t0 <= end + 0.3; t0 += 0.025) {
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
          if (i === j) continue
          const T = hopTime(at(t0)[i].distanceTo(at(t0)[j])), frames = Math.ceil(T / dt) + 2
          let prev = null
          for (let k = -1; k <= frames; k++) { // (a frame before the hop, on its stand-in's place, and one after, on its own)
            const t = t0 + k * dt, u = Math.min(1, Math.max(0, (k * dt) / T))
            const p = k < 0 ? at(t)[i].clone() : hopPose(at(t)[i], at(t)[j], u)
            if (prev) {
              const d = p.distanceTo(prev) * Math.min(1, 0.05 / dt) // (per 0.05 s at most, as bet-test measures)
              if (d > worst.d) worst = { d, at: `${BET} s window, ${track} seed ${seed} n ${n} at ${fps} fps: ${i} -> ${j} cast ${(t0 - lift).toFixed(3)} s after the lift, frame ${k}` }
            }
            prev = p
          }
        }
      }
    }
  }
  console.log(`the largest move between frames: ${worst.d.toFixed(3)} (${worst.at})`)
  expect(worst.d, worst.at).toBeLessThanOrEqual(BOUND - MARGIN)
}, 600000)
