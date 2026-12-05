// The elevator: while bets are placed, a step lift on a stand behind the start board carries the marbles up from a
// tray at its foot, one per step, and tips them into the pen, where each rolls to its place in the clump. It is
// only a picture: no physics bodies, no draws from the course's stream, and the race is the same with or without it.

import { expect, it } from 'vitest'
// @ts-expect-error no types for three
import * as THREE from 'three'
import { TRACKS } from '../server/courses.ts'
// @ts-expect-error plain JS module
import { drawCourse, F, RaceSim } from '../src/sim/core.js'
// @ts-expect-error plain JS module
import { Course, MARBLE_R } from '../src/track.js'
// @ts-expect-error plain JS module
import { rng } from '../src/rng.js'
// @ts-expect-error plain JS module
import { elevatorPose, HOP, liftTimes, rideMouth, rideTimes } from '../src/scenes/elevator.js'

const WINDOWS = [5, 15, 60]
const sim = (track: string, seed: number, n = 7) => new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track, n })

type Field = { track: string; seed: number; n: number; course: any; slots: any[] }
let fieldCache: Field[] | null = null
/** Every track, seeds 1..2, fields of 2..7. */
function fields(): Field[] {
  if (fieldCache) return fieldCache
  const out: Field[] = []
  for (const track of Object.keys(TRACKS)) for (const seed of [1, 2]) for (let n = 2; n <= 7; n++) {
    const s = sim(track, seed, n)
    out.push({ track, seed, n, course: s.course, slots: s.slots })
  }
  return (fieldCache = out)
}

/** Every marble's position at t. */
const poses = (f: Field, t: number, bet: number) => f.slots.map((_, i) => elevatorPose(f.course, f.slots, i, t, bet))

/** Distance from p to the segment a-b. */
function toSegment(p: any, a: any, b: any) {
  const ab = b.clone().sub(a), k = THREE.MathUtils.clamp(p.clone().sub(a).dot(ab) / ab.lengthSq(), 0, 1)
  return p.distanceTo(a.clone().addScaledVector(ab, k))
}
/** The lift's step pitch: the distance between two steps' marbles. */
const pitch = (E: any) => E.bottom.distanceTo(E.top) / (E.steps - 1)
/** Whether p is riding the lift: in the upright plane of its steps, by their line (lifted at most a little off it
 *  between steps, by up to HOP). (The tray comes in from the side, and the chute leaves the top step sideways.) */
function riding(E: any, p: any) {
  const up = E.top.clone().sub(E.bottom), across = new THREE.Vector3(0, 1, 0).cross(up).normalize()
  return Math.abs(p.clone().sub(E.bottom).dot(across)) < 1e-6 && toSegment(p, E.bottom, E.top) < HOP + 0.01
}
/** Sample times from 0 to the close of bets. */
const times = (bet: number, dt: number) => Array.from({ length: Math.floor(bet / dt) + 1 }, (_, k) => k * dt)

it('the lift runs to a time: done 1.5 s before bets close, at most 12 s long, never before the window opens', () => {
  expect(liftTimes(15, 7)).toEqual({ start: 1.5, end: 13.5 })
  expect(liftTimes(60, 7)).toEqual({ start: 46.5, end: 58.5 })
  expect(liftTimes(60, 2).end - liftTimes(60, 2).start).toBeCloseTo(1.6 * 2 + 4, 9)
  expect(liftTimes(5, 7)).toEqual({ start: 0, end: 3.5 })
  for (let n = 2; n <= 7; n++) for (const bet of WINDOWS) {
    const { start, end } = liftTimes(bet, n)
    expect(end).toBe(bet - 1.5)
    expect(start).toBe(Math.max(0, end - Math.min(12, 1.6 * n + 4)))
  }
})

it('every course has a lift: about 60° steep, its top above the start board and its foot below it', () => {
  for (const track of Object.keys(TRACKS)) for (const seed of [1, 2]) {
    const c = sim(track, seed).course, E = c.elevator, seg = c.startSeg
    expect(E.steps).toBeGreaterThanOrEqual(8)
    expect(E.steps).toBeLessThanOrEqual(11)
    const rise = E.top.y - E.bottom.y, run = Math.hypot(E.top.x - E.bottom.x, E.top.z - E.bottom.z)
    expect(THREE.MathUtils.radToDeg(Math.atan2(rise, run))).toBeCloseTo(60, 0)
    expect(E.top.y).toBeGreaterThan(seg.origin.y + 0.5)
    expect(E.bottom.y).toBeLessThan(seg.origin.y - 1)
    expect(E.bottom.y).toBeGreaterThan(c.floorY)
    // behind the start board's uphill end
    const back = seg.fwd.clone().negate()
    for (const p of [E.top, E.bottom]) expect(p.clone().sub(seg.origin).dot(back)).toBeGreaterThan(0.3)
  }
})

it('everyone is in the pile 1 s before bets close', () => {
  for (const f of fields()) for (const bet of WINDOWS) {
    poses(f, bet - 1, bet).forEach((p, i) => expect(p.distanceTo(f.slots[i]), `${f.track} ${f.seed} n ${f.n} bet ${bet}: ${i}`).toBeLessThan(1e-9))
  }
})

it('nobody starts in the pile: when the window opens every marble is in the tray at the foot of the lift', () => {
  for (const f of fields()) for (const bet of WINDOWS) {
    const E = f.course.elevator, trayEnd = E.bottom.clone().addScaledVector(E.trayStep, f.n - 1)
    const at0 = poses(f, 0, bet)
    at0.forEach((p, i) => {
      const at = `${f.track} ${f.seed} n ${f.n} bet ${bet}: ${i}`
      expect(toSegment(p, E.bottom, trayEnd), at).toBeLessThan(1e-9)
      expect(Math.min(...f.slots.map((s) => s.distanceTo(p))), at).toBeGreaterThan(1)
    })
    // in a row, not on top of each other
    for (let i = 0; i < f.n; i++) for (let j = i + 1; j < f.n; j++) expect(at0[i].distanceTo(at0[j])).toBeGreaterThanOrEqual(2 * MARBLE_R)
  }
})

it('they arrive one at a time, in order', () => {
  for (const f of fields()) for (const bet of WINDOWS) {
    const dt = 0.01, ts = times(bet, dt)
    const arrival = f.slots.map((slot, i) => {
      // the first moment from which it stays in its place
      let k = ts.length
      while (k > 0 && elevatorPose(f.course, f.slots, i, ts[k - 1], bet).distanceTo(slot) < 1e-9) k--
      return ts[k]
    })
    const at = `${f.track} ${f.seed} n ${f.n} bet ${bet}: ${arrival.map((a) => a.toFixed(2))}`
    for (let i = 1; i < f.n; i++) expect(arrival[i], at).toBeGreaterThan(arrival[i - 1])
    expect(arrival[f.n - 1], at).toBeLessThanOrEqual(liftTimes(bet, f.n).end + dt)
  }
})

it('the motion has no jumps', () => {
  for (const f of fields()) for (const bet of WINDOWS) {
    const dt = 0.05
    let prev = poses(f, 0, bet), worst = 0
    for (const t of times(bet, dt).slice(1)) {
      const now = poses(f, t, bet)
      now.forEach((p, i) => { worst = Math.max(worst, p.distanceTo(prev[i])) })
      prev = now
    }
    expect(worst, `${f.track} ${f.seed} n ${f.n} bet ${bet}`).toBeLessThan(0.8)
  }
})

it('no two marbles share a step: the ones riding are at least a step apart', () => {
  for (const f of fields()) for (const bet of WINDOWS) {
    const E = f.course.elevator, step = pitch(E)
    let seen = 0
    for (const t of times(bet, 0.02)) {
      const on = poses(f, t, bet).filter((p) => riding(E, p))
      if (on.length > 1) seen++
      for (let a = 0; a < on.length; a++) for (let b = a + 1; b < on.length; b++) {
        expect(on[a].distanceTo(on[b]), `${f.track} ${f.seed} n ${f.n} bet ${bet} at ${t.toFixed(2)}`).toBeGreaterThanOrEqual(step - 1e-6)
      }
    }
    expect(seen, `${f.track} ${f.seed} n ${f.n} bet ${bet}`).toBeGreaterThan(0) // (they do ride together)
  }
})

/** Sample times over the part of the window where the lift is running (and a little either side). */
const running = (bet: number, n: number, dt: number) => {
  const { start, end } = liftTimes(bet, n)
  return times(bet, dt).filter((t) => t >= start - 0.1 && t <= end + 0.1)
}

it('no marble ever passes through the lift: its steps, sides, chute, tray or stand', () => {
  for (const f of fields().filter((f) => f.seed === 1 && (f.n === 3 || f.n === 7))) {
    const E = f.course.elevator, parts: { o: any; inv: any; box: any; world: any }[] = []
    f.course.root.updateMatrixWorld(true)
    E.group.traverse((o: any) => {
      if (!o.isMesh) return
      o.geometry.computeBoundingBox()
      parts.push({ o, inv: o.matrixWorld.clone().invert(), box: o.geometry.boundingBox, world: new THREE.Box3().setFromObject(o, true) })
    })
    expect(parts.filter((q) => /chute/.test(q.o.name)).length).toBeGreaterThanOrEqual(2)
    let moving = 0
    for (const bet of WINDOWS) for (const t of running(bet, f.n, 0.01)) {
      const before = poses(f, t - 0.01, bet)
      poses(f, t, bet).forEach((p, i) => {
        if (p.distanceTo(before[i]) > 1e-9) moving++
        for (const { o, inv, box, world } of parts) {
          if (world.distanceToPoint(p) > MARBLE_R) continue // (well clear)
          expect(box.distanceToPoint(p.clone().applyMatrix4(inv)), `${f.track} n ${f.n} bet ${bet} at ${t.toFixed(2)}: ${i} in ${o.name}`).toBeGreaterThanOrEqual(MARBLE_R - 2e-3)
        }
      })
    }
    expect(moving).toBeGreaterThan(1000)
  }
})

it('no two marbles ever pass through each other: on the lift, down the chute or in the pen', () => {
  const TOL = 0.01 // 1 cm
  for (const f of fields()) for (const bet of WINDOWS) {
    for (const t of running(bet, f.n, bet === 5 ? 0.005 : 0.01)) {
      const p = poses(f, t, bet)
      for (let i = 0; i < f.n; i++) for (let j = i + 1; j < f.n; j++) {
        expect(p[i].distanceTo(p[j]), `${f.track} ${f.seed} n ${f.n} bet ${bet} at ${t.toFixed(3)}: ${i} and ${j}`).toBeGreaterThanOrEqual(2 * MARBLE_R - TOL)
      }
    }
  }
})

it("a 60 s window doesn't leave the lift idle: nobody moves until 16 s before the lift is done", () => {
  for (const f of fields()) {
    const { start, end } = liftTimes(60, f.n)
    expect(start).toBeGreaterThanOrEqual(end - 16)
    const at0 = poses(f, 0, 60), late = poses(f, end - 16, 60)
    late.forEach((p, i) => expect(p.distanceTo(at0[i])).toBeLessThan(1e-9))
  }
})

it('the marbles keep clear of the start board: its rails, the back rail and the START sign', () => {
  for (const f of fields()) {
    const c = f.course, boxes: { mesh: any; box: any }[] = []
    c.startSeg.group.updateMatrixWorld(true)
    c.startSeg.group.traverse((o: any) => {
      if (!o.isMesh || !o.geometry.parameters?.depth) return // the boxes: the floor, the rails and the sign
      o.geometry.computeBoundingBox()
      boxes.push({ mesh: o, box: o.geometry.boundingBox })
    })
    expect(boxes.length).toBeGreaterThanOrEqual(5)
    const inv = new Map(boxes.map(({ mesh }) => [mesh, mesh.matrixWorld.clone().invert()]))
    for (const bet of [5, 15]) for (const t of times(bet, 0.02)) for (const p of poses(f, t, bet)) {
      for (const { mesh, box } of boxes) {
        // (the meshes are unscaled, so local distances are world distances)
        const d = box.distanceToPoint(p.clone().applyMatrix4(inv.get(mesh)))
        expect(d, `${f.track} ${f.seed} n ${f.n} bet ${bet} at ${t.toFixed(2)}`).toBeGreaterThanOrEqual(MARBLE_R - 1e-3)
      }
    }
  }
})

/** The course's meshes (not the lift's, not the room's floor) and the lift's, with their world boxes. */
function meshes(c: any) {
  c.root.updateMatrixWorld(true)
  const lift = new Set<any>(), course: any[] = []
  c.elevator.group.traverse((o: any) => o.isMesh && lift.add(o))
  c.root.traverse((o: any) => {
    if (!o.isMesh || lift.has(o) || o.geometry.type === 'PlaneGeometry') return
    course.push({ o, box: new THREE.Box3().setFromObject(o, true) })
  })
  return { lift: [...lift].map((o) => ({ o, box: new THREE.Box3().setFromObject(o, true) })), course }
}

it('nothing of the lift passes through the track: the start board, its rails and sign, or the turns below', () => {
  for (const track of Object.keys(TRACKS)) for (let seed = 1; seed <= 30; seed++) {
    const c = sim(track, seed).course, { lift, course } = meshes(c)
    expect(lift.length).toBeGreaterThan(20)
    for (const a of lift) {
      // the stand reaches the floor and no further
      expect(a.box.min.y, `${track} ${seed}`).toBeGreaterThanOrEqual(c.floorY - 1e-6)
      for (const b of course) {
        const gap = a.box.clone().intersect(b.box)
        const hit = !gap.isEmpty() && Math.min(gap.max.x - gap.min.x, gap.max.y - gap.min.y, gap.max.z - gap.min.z) > 1e-6
        expect(hit, `${track} seed ${seed}: lift ${a.o.name} hits ${b.o.parent?.userData?.seg ?? b.o.userData.seg}`).toBe(false)
      }
    }
  }
})

it('the lift is only a picture: no physics, no draws from the course stream, the same race with or without it', async () => {
  const keep = setInterval(() => {}, 1000)
  const proto = Course.prototype as any, build = proto.modElevator
  try {
    for (const [track, seed] of [['short', 4], ['medium', 5], ['long', 6]] as [string, number][]) {
      const order = drawCourse(rng(seed), { track })
      proto.modElevator = function () {} // without it
      const plain = Array.from({ length: 6 }, (_, k) => new RaceSim({ seed, order, track, n: k + 2 }))
      proto.modElevator = build
      const lifted = Array.from({ length: 6 }, (_, k) => new RaceSim({ seed, order, track, n: k + 2 }))
      for (let k = 0; k < 6; k++) {
        const a = plain[k], b = lifted[k]
        expect(a.course.elevator).toBeUndefined()
        expect(b.course.elevator).toBeDefined()
        // the same bodies and shapes
        const shapes = (w: any) => w.bodies.reduce((s: number, body: any) => s + body.shapes.length, 0)
        expect(b.world.bodies.length).toBe(a.world.bodies.length)
        expect(shapes(b.world)).toBe(shapes(a.world))
        // the same clump, and the stream where it was
        expect(b.slots.map((p: any) => p.toArray())).toEqual(a.slots.map((p: any) => p.toArray()))
        expect(b.course.rand()).toBe(a.course.rand())
      }
      // pose the lifted field through a whole window, then race both: the same recording
      const a = plain[5], b = lifted[5]
      for (let t = 0; t <= 15; t += 0.1) b.slots.forEach((_: any, i: number) => elevatorPose(b.course, b.slots, i, t, 15))
      await a.run({ sliceMs: Infinity })
      await b.run({ sliceMs: Infinity })
      expect(b.sim.frames.length, track).toBe(a.sim.frames.length)
      for (let f = 0; f < a.sim.frames.length; f += 1) {
        if (Buffer.compare(Buffer.from(a.sim.frames[f].buffer), Buffer.from(b.sim.frames[f].buffer))) throw new Error(`${track}: frame ${f} differs`)
      }
      expect(b.sim.frames[0].length).toBe(7 * F)
      expect(b.sim.events).toEqual(a.sim.events)
    }
  } finally {
    proto.modElevator = build
    clearInterval(keep)
  }
}, 120_000)

it('rideTimes says when each marble drops in at the mouth and when it is in its slot', () => {
  for (const n of [2, 3, 7]) for (const bet of [5, 15, 60]) {
    const sim = new RaceSim({ seed: 1, order: drawCourse(rng(1), { track: 'medium' }), track: 'medium', n })
    const c = sim.course, mouth = rideMouth(c)
    for (let i = 0; i < n; i++) {
      const { mouth: tm, slot: ts } = rideTimes(c, n, i, bet)
      expect(ts).toBeGreaterThan(tm)
      expect(elevatorPose(c, sim.slots, i, ts, bet).distanceTo(sim.slots[i])).toBeLessThan(1e-9)
      expect(elevatorPose(c, sim.slots, i, ts - 0.02, bet).distanceTo(sim.slots[i])).toBeGreaterThan(1e-4)
      // at the mouth: above it (square to the board), off the back rail's edge
      const local = (v: any) => v.clone().sub(c.startSeg.origin).applyQuaternion(c.startSeg.inv)
      const p = local(elevatorPose(c, sim.slots, i, tm, bet)), m = local(mouth)
      expect(Math.hypot(p.x - m.x, p.z - m.z), `n ${n} bet ${bet} marble ${i}`).toBeLessThan(1e-9)
    }
  }
})
