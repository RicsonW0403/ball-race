// The three tracks: what a drawn course is made of, and that a short race really is short.

import { expect, it } from 'vitest'
// @ts-expect-error no types for three
import * as THREE from 'three'
import * as CANNON from 'cannon-es'
import { courseError, courseRun, DEFAULT_COURSES, OBSTACLES, TRACKS } from '../server/courses.ts'
import { TRACKS as SERVER_TRACKS } from '../server/rules.ts'
// @ts-expect-error plain JS module
import { drawCourse, raceFits, raceMiss, RaceSim, REC_DT } from '../src/sim/core.js'
// @ts-expect-error plain JS module
import { GATE_Z, MARBLE_R, START_RUN_UP, TRACK_W, ZONE_W } from '../src/track.js'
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

// Board joints: a marble rolls from one board onto the next with no step and no gap. Rays are cast straight
// down a hair before and a hair after every joint (hairpins included), at three points across the track clear
// of the bridge's chopsticks, and must land at the same height; for the next few tenths after a joint onto a
// straight board they must land on that board's own top. A ray stops at the highest collider below it: the
// surface a marble rolls on. The Chopstick Bridge and the Spiral Drop end over their catch floors, which is
// where their marbles roll on from, so it is that floor that has to meet the next board.
function jointSteps(order: string[], track: string | null, levels?: number) {
  const sim = new RaceSim({ seed: 11, order, track, ...(levels ? { levels } : {}) })
  const segs = sim.course.segments as any[], ray = new CANNON.RaycastResult()
  const surface = (p: any) => {
    ray.reset()
    sim.world.raycastClosest(new CANNON.Vec3(p.x, p.y + 0.6, p.z), new CANNON.Vec3(p.x, p.y - 1.6, p.z), { collisionFilterMask: 1 }, ray)
    return ray.hasHit ? ray.hitPointWorld.y : -Infinity
  }
  const steps: string[] = []
  for (let k = 0; k + 1 < segs.length; k++) {
    const a = segs[k], b = segs[k + 1]
    const start = b.turn ? b.S : b.origin, fwd = b.turn ? b.f : b.fwd
    for (const x of [-1.05, 0, 1.05]) {
      const at = (d: number) => start.clone().addScaledVector(b.right, x).addScaledVector(fwd, d)
      const step = surface(at(-0.0005)) - surface(at(0.0005))
      if (!(Math.abs(step) < 1e-3)) steps.push(`${a.kind} > ${b.kind} at x ${x}: ${step.toFixed(3)}`)
      if (b.turn) continue
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(b.quat)
      for (const d of [0.1, 0.2, 0.3, 0.4]) {
        const p = at(d), y = surface(p)
        const top = start.y - (up.x * (p.x - start.x) + up.z * (p.z - start.z)) / up.y   // b's top plane under p
        if (!(Math.abs(y - top) < 1e-3)) steps.push(`${a.kind} > ${b.kind} at x ${x}, ${d} on: ${(y - top).toFixed(3)} off the board`)
      }
    }
  }
  return steps
}

it('every board meets the next one flush: no step down, no gap', () => {
  const rand = rng(21)
  const courses: [string[], string | null, number?][] = []
  for (const [track, list] of Object.entries(DEFAULT_COURSES)) for (const c of list) courses.push([c, track])
  for (const track of Object.keys(TRACKS)) for (let i = 0; i < 3; i++) courses.push([drawCourse(rand, { track }), track])
  courses.push([[...OBSTACLES.filter((k) => k !== 'spiral'), 'spiral', 'slow', 'boost'], null, 3])
  courses.push([['spiral', 'bridge', 'snake', 'rods', 'bridge', 'spiral'], null, 3])
  for (const [order, track, levels] of courses) expect(jointSteps(order, track, levels), order.join()).toEqual([])
})

// The start. The marbles wait in one tight clump behind the gate, as if tipped in from the lift one by one: each
// rolls down the start board and settles against the gate or into the hollow between two others, so the clump is
// two or three staggered rows deep. When the gate opens they fan out across the track like a pool break, and a
// plain run-up comes before the first piece.
type Pile = { track: string; seed: number; n: number; sim: any; slots: any[]; gateFace: number; pen: any }
let pileCache: Pile[] | null = null
const local = (seg: any, p: any) => p.clone().sub(seg.origin).applyQuaternion(seg.inv)
/** Every track, seeds 1..20, fields of 2..7: the slots and the pen in start-board coordinates (x across, z along). */
function piles(): Pile[] {
  if (pileCache) return pileCache
  const out: Pile[] = []
  for (const track of Object.keys(TRACKS)) for (let seed = 1; seed <= 20; seed++) for (let n = 2; n <= 7; n++) {
    const sim = new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track, n })
    const c = sim.course, seg = c.startSeg, gate = c.gate.body
    const pen = c.startPen()
    out.push({ track, seed, n, sim, slots: (sim.slots as any[]).map((p) => local(seg, p)), gateFace: gate.shapeOffsets[0].z + gate.shapes[0].halfExtents.z,
      pen: { ...pen, local: local(seg, pen.center), mouth: local(seg, pen.mouth) } })
  }
  return (pileCache = out)
}
const TOUCH = 2 * MARBLE_R + 0.02
const atGate = (p: any, gateFace: number) => p.z - gateFace <= MARBLE_R + 0.02

it('the clump sits behind the gate, inside the walls', () => {
  for (const { track, seed, n, slots, gateFace, pen } of piles()) {
    const at = `${track} seed ${seed} n ${n}`
    expect(slots, at).toHaveLength(n)
    // the pen, in start-board coordinates: from the gate's uphill face back to the rail at the top of the board
    const front = pen.local.z - pen.depth / 2, back = pen.local.z + pen.depth / 2
    expect(pen.halfWidth, at).toBeLessThanOrEqual(TRACK_W / 2)
    expect(front, at).toBeGreaterThanOrEqual(gateFace - 1e-9)
    expect(Math.abs(pen.mouth.x), at).toBeLessThanOrEqual(pen.halfWidth) // the lift tips them in inside the pen
    for (const p of slots) {
      expect(p.z, at).toBeLessThan(0) // on the start board (it begins at z = 0)
      expect(p.z - MARBLE_R, at).toBeGreaterThanOrEqual(front - 1e-9) // clear of the gate
      expect(p.z + MARBLE_R, at).toBeLessThanOrEqual(back + 1e-9) // inside the pen
      expect(p.y, at).toBeCloseTo(pen.local.y, 6) // all at one height, on the board
      expect(Math.abs(p.x) + MARBLE_R, at).toBeLessThanOrEqual(TRACK_W / 2) // inside the walls
    }
    expect(slots.some((p) => atGate(p, gateFace)), at).toBe(true) // the front ones rest on the gate
  }
})

it('no two marbles in the clump overlap', () => {
  for (const { track, seed, n, slots } of piles()) {
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      expect(slots[i].distanceTo(slots[j]), `${track} seed ${seed} n ${n}: ${i} and ${j}`).toBeGreaterThanOrEqual(2 * MARBLE_R - 0.005)
    }
  }
})

it('it is one tight clump like the video: all touching, narrow, two or three rows deep', () => {
  for (const { track, seed, n, slots, gateFace } of piles()) {
    const at = `${track} seed ${seed} n ${n}`
    // every marble touches another: the touching graph is one piece
    const seen = new Set([0]), todo = [0]
    while (todo.length) {
      const i = todo.pop()!
      slots.forEach((q, j) => { if (!seen.has(j) && slots[i].distanceTo(q) <= TOUCH) { seen.add(j); todo.push(j) } })
    }
    expect(seen.size, at).toBe(n)
    if (n < 7) continue
    const xs = slots.map((p) => p.x)
    expect(Math.max(...xs) - Math.min(...xs), at).toBeLessThanOrEqual(1.8) // well under half the track wide
    expect(slots.filter((p) => atGate(p, gateFace)).length, at).toBeLessThanOrEqual(4) // the rest lie behind them
  }
})

it('no marble rests on just one neighbour', () => {
  for (const { track, seed, n, slots, gateFace } of piles()) {
    slots.forEach((p, i) => {
      if (atGate(p, gateFace)) return
      // what holds it up the slope: marbles below it that it touches, and a rail
      const below = slots.filter((q, j) => j !== i && q.z < p.z && p.distanceTo(q) <= 2 * MARBLE_R + 0.01)
      const wall = Math.abs(p.x) + MARBLE_R >= TRACK_W / 2 - 0.01 ? 1 : 0
      expect(below.length + wall, `${track} seed ${seed} n ${n}: marble ${i}`).toBeGreaterThanOrEqual(2)
    })
  }
})

it('the same seed gives the same clump, other seeds other clumps', () => {
  const key = (slots: any[]) => slots.map((p) => `${p.x.toFixed(4)},${p.z.toFixed(4)}`).join(' ')
  for (const track of Object.keys(TRACKS)) {
    const order = drawCourse(rng(3), { track })
    const a = new RaceSim({ seed: 3, order, track }), b = new RaceSim({ seed: 3, order, track })
    expect(key(a.slots)).toBe(key(b.slots))
    expect(key(a.course.pileSlots(7))).toBe(key(a.slots)) // asked again: the same slots
    const all = piles().filter((p) => p.track === track && p.n === 7).map((p) => key(p.slots))
    expect(new Set(all).size).toBe(all.length)
  }
})

it('a gentle release: nobody jumps on the run-up, and in the first half second nobody leaves the start board', async () => {
  for (const { track, seed, n, sim } of piles()) {
    const at = `${track} seed ${seed} n ${n}`, c = sim.course
    // speed off the board (square to its surface, not down the slope: rolling down at pace is 0.6 straight down),
    // all the way down the run-up, so the fan can't squeeze a marble up a rail (up to the last half unit of the board:
    // there the launched marbles meet the first piece at twice the pace, a spiral's entry wall say, and get knocked about)
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(c.startSeg.quat), end = -c.startSeg.L + 0.5
    let vy = 0, off = 0
    const keep = setInterval(() => {}, 1000)
    await sim.run({ sliceMs: 0, shouldStop: () => {
      const early = sim.sim.frames.length * REC_DT <= 0.5 + 1e-9
      let onBoard = 0
      for (const b of sim.bodies as any[]) {
        const l = c.locate(b.position)
        if (l.kind === 'start' && l.z > end) { onBoard++; vy = Math.max(vy, Math.abs(b.velocity.x * up.x + b.velocity.y * up.y + b.velocity.z * up.z)) }
        if (early && (l.kind !== 'start' || Math.abs(l.x) + MARBLE_R > TRACK_W / 2 + 0.05 || l.y > MARBLE_R + 0.1)) off++   // (a rail gives a little)
      }
      return !early && onBoard === 0
    } })
    clearInterval(keep)
    expect(vy, at).toBeLessThanOrEqual(0.6)
    expect(off, at).toBe(0)
  }
}, 120000)

// Race a drawn course until `until(sim)`: every marble's distance along the course, and across the track.
async function raceStart(track: string, seed: number, until: (sim: any) => boolean) {
  const order = drawCourse(rng(seed), { track })
  const sim = new RaceSim({ seed, order, track })
  const keep = setInterval(() => {}, 1000) // (the sim yields through a MessageChannel that doesn't hold the process open)
  await sim.run({ sliceMs: 0, shouldStop: () => until(sim) })
  clearInterval(keep)
  const c = sim.course
  return { sim, along: (sim.bodies as any[]).map((b) => c.progress(b.position)), across: (sim.bodies as any[]).map((b) => c.locate(b.position).x) }
}

it('the back rows are not left behind: once the front ones have come 4 units, each has come at least 70% as far', async () => {
  // (4 units down the run-up is where the front row was at 1.6 s before the launch; it is about 1.05 s now)
  for (const track of Object.keys(TRACKS)) for (const seed of [1, 2, 3]) {
    const fronts = (sim: any) => {
      const seg = sim.course.startSeg, z = (sim.slots as any[]).map((p) => local(seg, p).z), front = Math.min(...z)
      const moved = (sim.bodies as any[]).map((b, i) => sim.course.progress(b.position) - sim.course.progress(sim.slots[i]))
      const f = moved.filter((_, i) => z[i] < front + 0.02)
      return { moved, ref: f.reduce((a, b) => a + b, 0) / f.length }
    }
    const { sim, along } = await raceStart(track, seed, (sim) => fronts(sim).ref >= 4)
    const { moved, ref } = fronts(sim)
    expect(Math.max(...along), `${track} seed ${seed}`).toBeLessThan(sim.course.segments[1].startDist) // (still on the run-up)
    for (const [i, d] of moved.entries()) expect(d, `${track} seed ${seed} marble ${i}`).toBeGreaterThanOrEqual(0.7 * ref)
    expect(Math.min(...along)).toBeGreaterThan(2) // and they are all under way
  }
})

it('a plain run-up after the gate: no zone or obstacle until the pack is under way, spread across the track', async () => {
  expect(START_RUN_UP).toBeGreaterThanOrEqual(6)
  const rand = rng(5)
  for (const track of Object.keys(TRACKS)) {
    for (let i = 0; i < 20; i++) {
      const c = new RaceSim({ seed: i + 1, order: drawCourse(rand, { track }), track }).course
      const gate = c.startSeg.startDist - GATE_Z
      expect(c.segments[1].startDist - gate).toBeGreaterThanOrEqual(START_RUN_UP - 1e-9)
      for (const z of c.paceZones as any[]) expect(z.seg.startDist - z.z0 - gate).toBeGreaterThanOrEqual(START_RUN_UP)
    }
    // when the leader reaches the first piece, the marbles are spread over most of the track's width
    for (const seed of [1, 2]) {
      const lead = (sim: any) => Math.max(...sim.bodies.map((b: any) => sim.course.progress(b.position)))
      const { sim, across } = await raceStart(track, seed, (sim) => lead(sim) >= sim.course.segments[1].startDist)
      // (the run-up takes about 1.45-1.6 s at the launch speed)
      expect(sim.sim.frames.length / 60, `${track} seed ${seed}: reached the first piece`).toBeGreaterThan(1.25)
      expect(Math.max(...across) - Math.min(...across)).toBeGreaterThan(0.75 * (TRACK_W - 2 * MARBLE_R))
    }
  }
})

it('every drawn course starts with an obstacle and is allowed on its track', () => {
  for (const seed of [8, 9, 10, 11, 12]) {
    const rand = rng(seed)
    for (const track of Object.keys(TRACKS)) for (let i = 0; i < 20000; i++) {
      const c: string[] = drawCourse(rand, { track })
      if (courseError(c, track) !== null) throw new Error(`${track} seed ${seed} draw ${i}: ${c.join()}: ${courseError(c, track)}`)
    }
  }
})

it('a draw that finds no course within the limits gives the track\'s default course', () => {
  const run = TRACKS.medium.run
  TRACKS.medium.run = [0, 1]
  try {
    const rand = rng(3)
    for (let i = 0; i < 20; i++) expect(DEFAULT_COURSES.medium).toContainEqual(drawCourse(rand, { track: 'medium' }))
  } finally { TRACKS.medium.run = run }
})
