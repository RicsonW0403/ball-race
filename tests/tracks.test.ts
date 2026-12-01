// The three tracks: what a drawn course is made of, and that a short race really is short.

import { expect, it } from 'vitest'
import { TRACKS as SERVER_TRACKS } from '../server/rules.ts'
// @ts-expect-error plain JS module
import { drawCourse, raceFits, raceMiss, RaceSim, TRACKS } from '../src/sim/core.js'
// @ts-expect-error plain JS module
import { courseRun, OBSTACLES } from '../src/track.js'
// @ts-expect-error plain JS module
import { rng } from '../src/rng.js'

it('the server and the simulation know the same tracks', () => {
  expect(Object.keys(TRACKS)).toEqual([...SERVER_TRACKS])
})

it('every course has its obstacles, one slow zone and its boost pads, and starts with an obstacle', () => {
  const rand = rng(7)
  for (const [id, T] of Object.entries(TRACKS) as [string, any][]) {
    for (let i = 0; i < 200; i++) {
      const order: string[] = drawCourse(rand, { track: id })
      const zone = (k: string) => k === 'slow' || k === 'boost'
      expect(order.filter((k) => k === 'slow')).toHaveLength(1)
      expect(order.filter((k) => k === 'boost')).toHaveLength(T.boosts)
      expect(order.filter((k) => OBSTACLES.includes(k))).toHaveLength(T.obstacles)
      expect(order.filter((k) => k === 'spiral')).toHaveLength(T.spirals)
      expect(zone(order[0])).toBe(false)
      // zones sit apart whenever there are enough obstacles to go between them
      if (T.obstacles > T.boosts) order.forEach((k, j) => { if (j) expect(zone(k) && zone(order[j - 1])).toBe(false) })
      if (T.run) {
        const run = courseRun(order, T.levels)
        expect(run).toBeGreaterThanOrEqual(T.run[0])
        expect(run).toBeLessThanOrEqual(T.run[1])
      }
    }
  }
})

it('a race fits its track only when every marble finishes inside the window', () => {
  expect(raceFits([16, 18, 20, 22, 24, 26, 29], 'short')).toBe(true)
  expect(raceFits([16, 18, 20, 22, 24, 26, null], 'short')).toBe(false) // one still running
  expect(raceFits([14, 18, 20, 22, 24, 26, 29], 'short')).toBe(false) // winner too fast
  expect(raceFits([16, 18, 20, 22, 24, 26, 31], 'short')).toBe(false) // last too slow
  expect(raceFits([10, 99, null], null)).toBe(true) // rounds from before tracks
  expect(raceMiss([16, 18, 31], 'short')).toBe(1)
  expect(raceMiss([16, 18, null], 'short')).toBe(30)
})

it('a short race finishes inside its window', async () => {
  const order = drawCourse(rng(3), { track: 'short' })
  const sim = await new RaceSim({ seed: 3, order, track: 'short' }).run({ sliceMs: Infinity })
  const times = sim.st.map((s: { time: number | null }) => s.time)
  expect(times.every((t: number | null) => t !== null)).toBe(true)
  expect(Math.min(...times)).toBeGreaterThanOrEqual(TRACKS.short.seconds[0] - 3)
  expect(Math.max(...times)).toBeLessThanOrEqual(TRACKS.short.seconds[1])
})
