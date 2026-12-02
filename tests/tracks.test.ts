// The three tracks: what a drawn course is made of, and that a short race really is short.

import { expect, it } from 'vitest'
// @ts-expect-error no types for three
import * as THREE from 'three'
import { courseRun, OBSTACLES, TRACKS } from '../server/courses.ts'
import { TRACKS as SERVER_TRACKS } from '../server/rules.ts'
// @ts-expect-error plain JS module
import { drawCourse, raceFits, raceMiss, RaceSim } from '../src/sim/core.js'
// @ts-expect-error plain JS module
import { TRACK_W, ZONE_W } from '../src/track.js'
// @ts-expect-error plain JS module
import { rng } from '../src/rng.js'

it('the server and the simulation know the same tracks', () => {
  expect(Object.keys(TRACKS)).toEqual([...SERVER_TRACKS])
})

it('every course has its obstacles, one slow zone and its boost pads, never two zones in a row', () => {
  const rand = rng(7)
  for (const [id, T] of Object.entries(TRACKS)) {
    for (let i = 0; i < 200; i++) {
      const order: string[] = drawCourse(rand, { track: id })
      const zone = (k: string) => k === 'slow' || k === 'boost'
      expect(order.filter((k) => k === 'slow')).toHaveLength(1)
      expect(order.filter((k) => k === 'boost')).toHaveLength(T.boosts)
      expect(order.filter((k) => OBSTACLES.includes(k))).toHaveLength(T.obstacles)
      expect(order.filter((k) => k === 'spiral')).toHaveLength(T.spirals)
      order.forEach((k, j) => { if (j) expect(zone(k) && zone(order[j - 1])).toBe(false) })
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

const zonesOf = (seed: number) => new RaceSim({ seed, order: ['boost', 'pegs', 'slow'], track: 'short' }).course.paceZones as any[]
const worldAt = (z: any, x: number, along: number) =>
  new THREE.Vector3(x, 0.2, (z.z0 + z.z1) / 2 + along).applyQuaternion(z.seg.quat).add(z.seg.origin)

it('a zone is a third of the track wide, inside the walls', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const zones = zonesOf(seed)
    expect(zones).toHaveLength(2)
    for (const z of zones) {
      expect(z.w).toBeCloseTo(TRACK_W / 3)
      expect(ZONE_W).toBeCloseTo(TRACK_W / 3)
      expect(Math.abs(z.x) + z.w / 2).toBeLessThanOrEqual(TRACK_W / 2 + 1e-9)
    }
  }
})

it('it only acts on marbles over its strip', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const course = new RaceSim({ seed, order: ['boost', 'pegs', 'slow'], track: 'short' }).course
    for (const z of course.paceZones as any[]) {
      expect(Number.isFinite(z.x) && Number.isFinite(z.w)).toBe(true)
      expect(course.paceAt(worldAt(z, z.x, 0))).toBe(z.mult)
      const off = [z.x + z.w / 2 + 0.05, z.x - z.w / 2 - 0.05].filter((x) => Math.abs(x) < TRACK_W / 2)
      expect(off.length).toBeGreaterThan(0)
      for (const x of off) expect(course.paceAt(worldAt(z, x, 0))).toBe(1)
    }
  }
})

it('the strip moves from round to round, and the same seed puts it in the same place', () => {
  const xs = (seed: number) => zonesOf(seed).map((z) => z.x)
  expect(xs(5)).toEqual(xs(5))
  const seen = new Set<number>()
  for (let seed = 1; seed <= 20; seed++) xs(seed).forEach((x) => seen.add(Math.round(x * 100)))
  expect(seen.size).toBeGreaterThan(10)
})
