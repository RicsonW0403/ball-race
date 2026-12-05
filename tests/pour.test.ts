// The pour: while bets are placed, a tray hung over the start board's pen holds the marbles, one in each cup; near the
// close it tips and they roll off its lip one after another, fall onto the board and roll to their places in the
// line-up (Course.pileSlots). It is only a picture: no physics bodies, no draws from the course's stream, and the
// race is the same with or without it.

import { expect, it } from 'vitest'
// @ts-expect-error no types for three
import * as THREE from 'three'
// @ts-expect-error no types for three
import { OBB } from 'three/examples/jsm/math/OBB.js'
import { TRACKS } from '../server/courses.ts'
// @ts-expect-error plain JS module
import { drawCourse, F, RaceSim } from '../src/sim/core.js'
// @ts-expect-error plain JS module
import { Course, MARBLE_R } from '../src/track.js'
// @ts-expect-error plain JS module
import { rng } from '../src/rng.js'
// @ts-expect-error plain JS module
import { holdTilt, pourPose, pourTimes, tiltTray, trayTilt } from '../src/scenes/pour.js'

const WINDOWS = [5, 15, 60, 120]
const sim = (track: string, seed: number, n = 7) => new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track, n })

type Field = { track: string; seed: number; n: number; course: any; slots: any[] }
let fieldCache: Field[] | null = null
/** Every track, seeds 1..5, fields of 2..7 (a course of its own for each: the line-up is drawn for its field). */
function fields(): Field[] {
  if (fieldCache) return fieldCache
  const out: Field[] = []
  for (const track of Object.keys(TRACKS)) for (let seed = 1; seed <= 5; seed++) for (let n = 2; n <= 7; n++) {
    const s = sim(track, seed, n)
    out.push({ track, seed, n, course: s.course, slots: s.slots })
  }
  return (fieldCache = out)
}

/** Every marble's position at t. */
const poses = (f: Field, t: number, bet: number) => f.slots.map((_, i) => pourPose(f.course, f.n, i, t, bet))
/** Sample times from a to b, dt apart (b included). */
const span = (a: number, b: number, dt: number) => Array.from({ length: Math.floor((b - a) / dt + 1e-9) + 1 }, (_, k) => a + k * dt)
/** Sample times over the pour (from just before the tray tips to just after it is level again), dt apart. */
const pouring = (bet: number, dt: number) => {
  const { tip, end } = pourTimes(bet)
  return span(Math.max(0, tip - 0.1), Math.min(bet, end + 0.7), dt)
}
/** Start-board coordinates to world. */
const world = (c: any, x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(c.startSeg.quat).add(c.startSeg.origin)

it('pourTimes: the tray tips 4.5 s before the pour ends (3 s in a 5 s window), and it ends 1.5 s before bets close', () => {
  expect(pourTimes(5)).toEqual({ tip: 0.5, end: 3.5 })
  expect(pourTimes(15)).toEqual({ tip: 9, end: 13.5 })
  expect(pourTimes(60)).toEqual({ tip: 54, end: 58.5 })
  expect(pourTimes(120)).toEqual({ tip: 114, end: 118.5 })
})

it('the tray is level until it tips, about 50° from 0.8 s after that until the pour ends, and level again 0.6 s later', () => {
  for (const bet of WINDOWS) {
    const { tip, end } = pourTimes(bet), deg = (t: number) => THREE.MathUtils.radToDeg(trayTilt(t, bet))
    for (const t of [0, tip / 2, tip, end + 0.6, end + 1, bet]) expect(deg(t), `${bet} at ${t}`).toBe(0)
    for (const t of [tip + 0.8, (tip + end) / 2, end]) expect(deg(t), `${bet} at ${t}`).toBeCloseTo(50, 6)
    expect(deg(tip + 0.4)).toBeGreaterThan(5)
    expect(deg(tip + 0.4)).toBeLessThan(45)
    let prev = 0
    for (const t of span(0, bet, 1 / 60)) {
      expect(Math.abs(deg(t) - prev), `${bet} at ${t}`).toBeLessThan(2.5) // smooth, no jumps
      prev = deg(t)
    }
  }
})

it('every course has the tray: across the pen, its cups about 1.2 above the board, its posts outside the rails', () => {
  for (const track of Object.keys(TRACKS)) for (let seed = 1; seed <= 5; seed++) {
    const c = sim(track, seed).course, T = c.tray
    expect(T.group).toBeInstanceOf(THREE.Group)
    expect(T.cupY).toBeGreaterThan(1)
    expect(T.cupY).toBeLessThan(1.5)
    expect(T.hinge.z).toBeLessThan(0.025) // its lip over the pen (behind the gate, in front of the back rail)
    expect(T.hinge.z).toBeGreaterThan(-1.14)
    c.root.updateMatrixWorld(true)
    const inv = c.startSeg.group.matrixWorld.clone().invert()
    let posts = 0
    T.stand.traverse((o: any) => {
      if (!o.isMesh || !/post/.test(o.name)) return
      posts++
      const box = new THREE.Box3().setFromObject(o, true).applyMatrix4(inv)
      expect(Math.min(Math.abs(box.min.x), Math.abs(box.max.x)), o.name).toBeGreaterThan(4.5 / 2 + 0.15) // outside the rails
    })
    expect(posts).toBe(2)
  }
})

it('when the window opens every marble is in the tray, each at its cup, and stays there until the tray tips', () => {
  for (const f of fields()) for (const bet of WINDOWS) {
    const L = f.course.layout(f.n), T = f.course.tray, { tip } = pourTimes(bet)
    for (const t of [0, tip / 2, tip]) poses(f, t, bet).forEach((p, i) => {
      const at = `${f.track} ${f.seed} n ${f.n} bet ${bet} at ${t}: ${i}`
      expect(p.distanceTo(world(f.course, L.cups[i], T.cupY, T.cupZ)), at).toBeLessThan(1e-6)
    })
  }
})

it('everyone is in their slot 1.5 s before close, and stays there', () => {
  for (const f of fields()) for (const bet of WINDOWS) {
    const slots = f.course.pileSlots(f.n)
    for (const t of [bet - 1.5, bet - 1, bet - 0.5, bet]) poses(f, t, bet).forEach((p, i) => {
      expect(p.distanceTo(slots[i]), `${f.track} ${f.seed} n ${f.n} bet ${bet} at ${t}: ${i}`).toBeLessThan(1e-6)
    })
  }
})

it('the motion has no jumps', () => {
  for (const f of fields()) for (const bet of WINDOWS) {
    let prev = poses(f, 0, bet), worst = 0
    for (const t of span(0, bet, 1 / 60).slice(1)) {
      const now = poses(f, t, bet)
      now.forEach((p, i) => { worst = Math.max(worst, p.distanceTo(prev[i])) })
      prev = now
    }
    expect(worst, `${f.track} ${f.seed} n ${f.n} bet ${bet}`).toBeLessThan(0.15)
  }
})

/** Start-board coordinates of a world point. */
const local = (c: any, p: any) => p.clone().sub(c.startSeg.origin).applyQuaternion(c.startSeg.inv)
/** Where slot i's marble waits in the tray with the tray tipped by tilt (world): at its cup, against the lip. */
const waiting = (f: Field, i: number, tilt: number) => {
  const T = f.course.tray, L = f.course.layout(f.n)
  const q = new THREE.Vector3(L.cups[i], T.cupY - T.hinge.y, T.cupZ - T.hinge.z).applyAxisAngle(new THREE.Vector3(1, 0, 0), -tilt).add(T.hinge)
  return world(f.course, q.x, q.y, q.z)
}
/** A world point in the tray's frame (about its hinge, as if the tray hung level), with the tray tipped by tilt. */
const inTray = (f: Field, p: any, tilt: number) => local(f.course, p).sub(f.course.tray.hinge).applyAxisAngle(new THREE.Vector3(1, 0, 0), tilt)

it('the motion has no snaps: across and along the board the velocity changes by at most 0.5 u/s from one 1/120 s to the next', () => {
  // (square to the board it may stop at once, as a marble lands)
  for (const f of fields()) for (const bet of WINDOWS) {
    const ts = pouring(bet, 1 / 120), at = ts.map((t) => poses(f, t, bet).map((p) => local(f.course, p)))
    const v = (k: number, i: number) => at[k + 1][i].clone().sub(at[k][i]).multiplyScalar(120)
    let worst = 0, where = ''
    for (let k = 0; k + 2 < ts.length; k++) for (let i = 0; i < f.n; i++) {
      const a = v(k, i), b = v(k + 1, i), d = Math.max(Math.abs(b.x - a.x), Math.abs(b.z - a.z))
      if (d > worst) { worst = d; where = `marble ${i} at ${ts[k + 1].toFixed(3)}` }
    }
    expect(worst, `${f.track} ${f.seed} n ${f.n} bet ${bet}: ${where}`).toBeLessThanOrEqual(0.5)
  }
})

it('it is a pour, not a queue: with seven marbles, at some moment three or more are out of the tray and not yet in their slots', () => {
  for (const f of fields().filter((f) => f.n === 7)) {
    let most = 0
    for (const t of pouring(15, 1 / 120)) {
      const tilt = trayTilt(t, 15), p = poses(f, t, 15)
      most = Math.max(most, p.filter((q, i) => q.distanceTo(waiting(f, i, tilt)) > 1e-6 && q.distanceTo(f.slots[i]) > 1e-6).length)
    }
    expect(most, `${f.track} ${f.seed}`).toBeGreaterThanOrEqual(3)
  }
})

it('nothing waits on a slope: once the tray is tipped past what its lip can hold, a marble in it is against the lip or on its way', () => {
  for (const f of fields()) for (const bet of WINDOWS) {
    const T = f.course.tray, r = T.cupY - (T.hinge.y - T.lip.height), hold = holdTilt(f.course)
    expect(THREE.MathUtils.radToDeg(hold)).toBeGreaterThan(10)
    expect(THREE.MathUtils.radToDeg(hold)).toBeLessThan(45)
    let checked = 0
    for (const t of pouring(bet, 1 / 120)) {
      const tilt = trayTilt(t, bet)
      if (tilt <= hold) continue
      const before = poses(f, t - 1 / 120, bet), was = trayTilt(t - 1 / 120, bet)
      poses(f, t, bet).forEach((p, i) => {
        const q = inTray(f, p, tilt)
        if (q.z <= 0 || q.y > 0.3) return // (over the lip, or out of the tray)
        checked++
        const against = Math.abs(Math.hypot(q.y, q.z - T.lip.thickness) - r) < 1e-3
        const moving = q.distanceTo(inTray(f, before[i], was)) > 1e-4
        expect(against || moving, `${f.track} ${f.seed} n ${f.n} bet ${bet} at ${t.toFixed(3)}: ${i}`).toBe(true)
      })
    }
    expect(checked).toBeGreaterThan(0)
  }
})

it('no two marbles pass through each other', () => {
  for (const f of fields()) for (const bet of WINDOWS) {
    for (const t of pouring(bet, 1 / 120)) {
      const p = poses(f, t, bet)
      for (let i = 0; i < f.n; i++) for (let j = i + 1; j < f.n; j++) {
        expect(p[i].distanceTo(p[j]), `${f.track} ${f.seed} n ${f.n} bet ${bet} at ${t.toFixed(3)}: ${i} and ${j}`).toBeGreaterThanOrEqual(2 * MARBLE_R - 0.01)
      }
    }
  }
})

/** The meshes of the tray (the trough that tips and the stand it hangs from) and of the start board (its floor,
 *  rails, back rail, START block and gate), each with the box of its geometry. */
function startMeshes(c: any) {
  const tray: any[] = [], board: any[] = []
  const add = (list: any[]) => (o: any) => {
    if (!o.isMesh) return
    o.geometry.computeBoundingBox()
    list.push({ o, box: o.geometry.boundingBox })
  }
  c.tray.group.traverse(add(tray))
  c.tray.stand.traverse(add(tray))
  const mine = new Set(tray.map((m) => m.o))
  c.startSeg.group.traverse((o: any) => !mine.has(o) && add(board)(o))
  return { tray, board }
}

it('no marble passes through the tray, the board, its rails, the gate, the back rail or the START block', () => {
  for (const f of fields()) {
    const { tray, board } = startMeshes(f.course)
    expect(tray.length).toBeGreaterThanOrEqual(5)
    expect(board.length).toBeGreaterThanOrEqual(6) // the floor, two rails, the back rail, the START block, the gate
    f.course.root.updateMatrixWorld(true)
    const placed = (list: any[]) => list.map(({ o, box }) => ({ o, box, inv: o.matrixWorld.clone().invert(), world: new THREE.Box3().setFromObject(o, true) }))
    const fixed = placed(board)
    let near = 0
    for (const bet of WINDOWS) for (const t of pouring(bet, 1 / 120)) {
      tiltTray(f.course, t, bet)
      f.course.tray.group.updateMatrixWorld(true)
      const trayParts = placed(tray), parts = [...trayParts, ...fixed]
      poses(f, t, bet).forEach((p, i) => {
        for (const { o, box, inv, world } of parts) {
          if (world.distanceToPoint(p) > MARBLE_R) continue // (well clear)
          if (trayParts.some((q) => q.o === o)) near++
          const d = box.distanceToPoint(p.clone().applyMatrix4(inv))
          expect(d, `${f.track} ${f.seed} n ${f.n} bet ${bet} at ${t.toFixed(3)}: ${i} in ${o.name || o.geometry.type}`).toBeGreaterThanOrEqual(MARBLE_R - 2e-3)
        }
      })
    }
    expect(near, `${f.track} ${f.seed} n ${f.n}`).toBeGreaterThan(100) // (the marbles do pass close by the tray)
    tiltTray(f.course, 0, 15)
  }
}, 120_000)

/** A mesh's oriented box in world coordinates. */
const obb = (o: any) => {
  o.geometry.computeBoundingBox()
  return new OBB().fromBox3(o.geometry.boundingBox).applyMatrix4(o.matrixWorld)
}

it('the tray passes through nothing of the track at any tilt, nor the gate as it lifts', () => {
  for (const track of Object.keys(TRACKS)) for (let seed = 1; seed <= 30; seed++) {
    const c = sim(track, seed).course, { tray } = startMeshes(c), mine = new Set(tray.map((m) => m.o))
    const course: any[] = []
    c.root.traverse((o: any) => o.isMesh && !mine.has(o) && o.geometry.type !== 'PlaneGeometry' && course.push(o))
    const check = (what: string) => {
      c.root.updateMatrixWorld(true)
      const others = course.map((o) => ({ o, box: new THREE.Box3().setFromObject(o, true), obb: obb(o) }))
      for (const { o: a } of tray) {
        const box = new THREE.Box3().setFromObject(a, true), A = obb(a)
        for (const b of others) {
          if (!box.intersectsBox(b.box)) continue
          expect(A.intersectsOBB(b.obb), `${track} seed ${seed} ${what}: ${a.name} hits ${b.o.name || b.o.geometry.type} of ${b.o.parent?.userData?.seg ?? b.o.userData.seg}`).toBe(false)
        }
      }
    }
    for (let deg = 0; deg <= 50; deg++) {
      c.tray.group.rotation.x = -THREE.MathUtils.degToRad(deg) // (as tiltTray tips it)
      check(`tilted ${deg}°`)
    }
    c.tray.group.rotation.x = 0
    // the gate lifts and turns as the race starts (Course.update), under the level tray
    const gate = c.gate.mesh
    for (let g = 0; g <= 1 + 1e-9; g += 0.05) {
      gate.position.y = 0.2 + g * 1.2
      gate.rotation.y = g * 0.5
      check(`gate ${g.toFixed(2)} open`)
    }
  }
})

it('the pour is only a picture: no physics, no draws from the course stream, the same race with or without the tray', async () => {
  const keep = setInterval(() => {}, 1000)
  const proto = Course.prototype as any, build = proto.modTray
  try {
    for (const [track, seed] of [['short', 4], ['medium', 5], ['long', 6]] as [string, number][]) {
      const order = drawCourse(rng(seed), { track })
      proto.modTray = function () {} // without it
      const plain = Array.from({ length: 6 }, (_, k) => new RaceSim({ seed, order, track, n: k + 2 }))
      proto.modTray = build
      const poured = Array.from({ length: 6 }, (_, k) => new RaceSim({ seed, order, track, n: k + 2 }))
      for (let k = 0; k < 6; k++) {
        const a = plain[k], b = poured[k], n = k + 2
        expect(a.course.tray).toBeUndefined()
        expect(b.course.tray).toBeDefined()
        // pose the poured field through a whole window
        for (let t = 0; t <= 15; t += 0.05) {
          tiltTray(b.course, t, 15)
          for (let i = 0; i < n; i++) pourPose(b.course, n, i, t, 15)
        }
        // the same bodies and shapes
        const shapes = (w: any) => w.bodies.reduce((s: number, body: any) => s + body.shapes.length, 0)
        expect(b.world.bodies.length).toBe(a.world.bodies.length)
        expect(shapes(b.world)).toBe(shapes(a.world))
        // the same line-up, and the stream where it was
        expect(b.slots.map((p: any) => p.toArray())).toEqual(a.slots.map((p: any) => p.toArray()))
        expect(b.course.rand()).toBe(a.course.rand())
      }
      // race both: the same recording
      const a = plain[5], b = poured[5]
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
    proto.modTray = build
    clearInterval(keep)
  }
}, 120_000)
