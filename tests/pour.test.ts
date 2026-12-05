// The ramp start: while bets are placed the marbles wait in a row at the top of a ramp behind the start board's pen,
// held by a steel bar, one at each cup; the bar drops into a slot and they roll down it together, speeding up all the
// way, fly off its lip onto the board, and roll on to their places in the line-up (Course.pileSlots). It is only a picture: no physics
// bodies, no draws from the course's stream, and the race is the same with or without it.

import { expect, it } from 'vitest'
// @ts-expect-error no types for three
import * as THREE from 'three'
// @ts-expect-error no types for three
import { OBB } from 'three/examples/jsm/math/OBB.js'
import { TRACKS } from '../server/courses.ts'
// @ts-expect-error plain JS module
import { drawCourse, F, RaceSim } from '../src/sim/core.js'
// @ts-expect-error plain JS module
import { Course, MARBLE_R, RAMP, TRACK_W } from '../src/track.js'
// @ts-expect-error plain JS module
import { rng } from '../src/rng.js'
// @ts-expect-error plain JS module
import { poseRamp, pourPose, pourTimes, rampStarts } from '../src/scenes/pour.js'

const WINDOWS = [5, 15, 60, 120]
const ON_BOARD = MARBLE_R + 0.01
const sim = (track: string, seed: number, n = 7) => new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track, n })

type Field = { track: string; seed: number; n: number; course: any; slots: any[] }
let fieldCache: Field[] | null = null
// Fields of seven where the schedule holds a marble back (three poured into one lane: about 1 field in 90 in a 15 s
// window, more in a 5 s one); none among seeds 1..5.
const HELD: [string, number][] = [['short', 8], ['medium', 13], ['long', 47], ['short', 21]]
/** Every track, seeds 1..5, fields of 2..7 (a course of its own for each: the line-up is drawn for its field), and
 *  the HELD fields. */
function fields(): Field[] {
  if (fieldCache) return fieldCache
  const out: Field[] = []
  const add = (track: string, seed: number, n: number) => {
    const s = sim(track, seed, n)
    out.push({ track, seed, n, course: s.course, slots: s.slots })
  }
  for (const track of Object.keys(TRACKS)) for (let seed = 1; seed <= 5; seed++) for (let n = 2; n <= 7; n++) add(track, seed, n)
  for (const [track, seed] of HELD) add(track, seed, 7)
  return (fieldCache = out)
}

/** Every marble's position at t. */
const poses = (f: Field, t: number, bet: number) => f.slots.map((_, i) => pourPose(f.course, f.n, i, t, bet))
/** Sample times from a to b, dt apart (b included). */
const span = (a: number, b: number, dt: number) => Array.from({ length: Math.floor((b - a) / dt + 1e-9) + 1 }, (_, k) => a + k * dt)
/** Sample times over the start (from just before the bar drops to after the pour is over), dt apart. */
const pouring = (bet: number, dt: number) => {
  const { lift, end } = pourTimes(bet)
  return span(Math.max(0, lift - 0.1), Math.min(bet, end + 0.7), dt)
}
/** Start-board coordinates to world. */
const world = (c: any, x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(c.startSeg.quat).add(c.startSeg.origin)
/** Start-board coordinates of a world point. */
const local = (c: any, p: any) => p.clone().sub(c.startSeg.origin).applyQuaternion(c.startSeg.inv)
/** The ramp's own coordinates of a world point: x across, y square to its floor (0 on it), z up it from the lip. */
const onRamp = (c: any, p: any) => local(c, p).sub(c.ramp.hinge).applyAxisAngle(new THREE.Vector3(1, 0, 0), RAMP.tilt)
/** A waiting marble's centre above the ramp's floor. */
const RC = MARBLE_R + RAMP.clear

it('pourTimes: the bar drops 6 s before the pour ends (never in the first half second), and it ends 1.5 s before bets close', () => {
  expect(pourTimes(5)).toMatchObject({ lift: 0.5, end: 3.5 })
  expect(pourTimes(15)).toMatchObject({ lift: 7.5, end: 13.5 })
  expect(pourTimes(60)).toMatchObject({ lift: 52.5, end: 58.5 })
  expect(pourTimes(120)).toMatchObject({ lift: 112.5, end: 118.5 })
  for (const bet of [5, 6, 7.5, 8, 10, 15, 60, 120]) {
    const { lift, tip, end } = pourTimes(bet)
    expect(end).toBe(bet - 1.5)
    expect(lift).toBe(Math.max(0.5, end - 6))
    expect(tip, `${bet}`).toBeGreaterThan(lift + 0.5) // (a roll down the ramp, not a drop)
    expect(tip, `${bet}`).toBeLessThan(lift + (end - lift) / 2)
  }
})

it('every course has the ramp: 32° up from its lip over the back of the pen, a piece of the track with its rails, a steel bar and legs, and START on it', () => {
  expect(THREE.MathUtils.radToDeg(RAMP.tilt)).toBeCloseTo(32, 9)
  expect(RAMP.travel).toBe(1.8)
  for (const track of Object.keys(TRACKS)) for (let seed = 1; seed <= 5; seed++) {
    const c = sim(track, seed).course, T = c.ramp
    expect(T.group).toBeInstanceOf(THREE.Group)
    expect(T.group.rotation.x).toBeCloseTo(-RAMP.tilt, 12)
    expect(T.hinge.y).toBeGreaterThan(0.75) // the lip about 0.8 above the board
    expect(T.hinge.y).toBeLessThan(0.85)
    expect(T.hinge.z).toBeLessThan(0.025) // over the pen (behind the gate, in front of the back rail)
    expect(T.hinge.z).toBeGreaterThan(-1.14)
    // the marbles wait RAMP.travel up it, on its floor
    const cup = new THREE.Vector3(0, T.cupY, T.cupZ).sub(T.hinge).applyAxisAngle(new THREE.Vector3(1, 0, 0), RAMP.tilt)
    expect(cup.y).toBeCloseTo(RC, 9)
    expect(cup.z).toBeCloseTo(RAMP.travel, 9)
    // its parts: the board's own floor and rail materials, a steel bar, legs and the START sign
    const meshes: any[] = []
    T.group.traverse((o: any) => o.isMesh && meshes.push(o))
    expect(meshes.some((o) => o.material.map?.image === c.matBoard.map.image), 'a floor of the track board').toBe(true)
    expect(meshes.filter((o) => o.material === c.matRail).length, 'a rail along each side').toBeGreaterThanOrEqual(2)
    expect(T.bar.isMesh && T.bar.material === c.matSteel, 'the steel bar').toBe(true)
    expect(meshes).toContain(T.bar)
    // START on it, facing up the board's slope toward the pen (where the betting view looks from)
    const sign = meshes.find((o) => o.name === 'ramp sign')
    expect(sign, 'the START sign').toBeDefined()
    c.root.updateMatrixWorld(true)
    const normal = new THREE.Vector3(0, 0, 1).transformDirection(sign.matrixWorld)
    expect(normal.y).toBeGreaterThan(0.5)
    expect(normal.dot(c.startSeg.fwd)).toBeGreaterThan(0.3)
    // legs under both ends, outside the start board's rails where they stand beside them
    const inv = c.startSeg.group.matrixWorld.clone().invert()
    const legs: any[] = []
    T.legs.traverse((o: any) => {
      if (!o.isMesh || !/leg/.test(o.name)) return
      o.geometry.computeBoundingBox()
      legs.push(o.geometry.boundingBox.clone().applyMatrix4(inv.clone().multiply(o.matrixWorld)))
    })
    expect(legs.length).toBeGreaterThanOrEqual(4)
    for (const box of legs) expect(Math.min(Math.abs(box.min.x), Math.abs(box.max.x))).toBeGreaterThan(TRACK_W / 2 + 0.15)
    expect(legs.some((b) => b.min.z < T.hinge.z + 0.2 && b.max.z > T.hinge.z - 0.2), 'a leg under the lip').toBe(true)
    expect(legs.some((b) => b.min.z > T.cupZ), 'a leg under the top').toBe(true)
  }
})

it('every marble waits behind the bar, at its cup and against it, until the bar drops', () => {
  for (const f of fields()) for (const bet of WINDOWS) {
    const L = f.course.layout(f.n), T = f.course.ramp, { lift } = pourTimes(bet), rb = T.bar.geometry.parameters.radiusTop
    for (const t of [0, lift / 2, lift - 1e-3, lift]) {
      poseRamp(f.course, t, bet)
      f.course.root.updateMatrixWorld(true)
      const bar = onRamp(f.course, T.bar.getWorldPosition(new THREE.Vector3()))
      poses(f, t, bet).forEach((p, i) => {
        const at = `${f.track} ${f.seed} n ${f.n} bet ${bet} at ${t}: ${i}`
        expect(p.distanceTo(world(f.course, L.cups[i], T.cupY, T.cupZ)), at).toBeLessThan(1e-6)
        const q = onRamp(f.course, p)
        expect(bar.z, at).toBeLessThan(q.z) // downhill of it
        expect(Math.abs(Math.hypot(q.y - bar.y, q.z - bar.z) - (MARBLE_R + rb)), at).toBeLessThan(0.01) // touching it
      })
    }
  }
})

it('they all start down the ramp within 0.6 s of the bar dropping, in slot order; only a marble the schedule holds back (at most one a field) goes later', () => {
  let late = 0, held = 0
  for (const f of fields()) for (const bet of WINDOWS) {
    const { lift, end } = pourTimes(bet), starts = rampStarts(f.course, f.n, bet), L = f.course.layout(f.n), T = f.course.ramp
    expect(starts.length).toBe(f.n)
    expect(starts.filter((s: any) => s.late).length, `${f.track} ${f.seed} n ${f.n} bet ${bet}`).toBeLessThanOrEqual(1)
    if (bet === 15) late += starts.filter((s: any) => s.late).length
    held += starts.filter((s: any) => s.late && s.start > lift + 0.6).length
    for (let i = 0; i < f.n; i++) {
      const at = `${f.track} ${f.seed} n ${f.n} bet ${bet}: marble ${i}`, cup = world(f.course, L.cups[i], T.cupY, T.cupZ)
      let left = Infinity // the first moment it is off its cup
      for (const t of span(lift, end, 1 / 480)) if (pourPose(f.course, f.n, i, t, bet).distanceTo(cup) > 1e-6) { left = t; break }
      expect(Math.abs(left - starts[i].start), at).toBeLessThanOrEqual(1 / 240)
      expect(left, at).toBeGreaterThanOrEqual(lift)
      if (!starts[i].late) expect(left, at).toBeLessThanOrEqual(lift + 0.6 + 1 / 240)
      if (i > 0 && !starts[i].late && !starts[i - 1].late) expect(starts[i].start, at).toBeGreaterThan(starts[i - 1].start)
    }
  }
  console.log(`marbles held back in 15 s windows: ${late}`)
  expect(held).toBeGreaterThanOrEqual(HELD.length) // (the HELD fields have one, starting after the others)
})

it('nothing stops on the slope: from leaving the bar to the lip a marble speeds up along the ramp, never slowing', () => {
  for (const f of fields()) for (const bet of WINDOWS) {
    const starts = rampStarts(f.course, f.n, bet), dt = 1 / 480
    for (let i = 0; i < f.n; i++) {
      const at = `${f.track} ${f.seed} n ${f.n} bet ${bet}: marble ${i}`
      let prev = -Infinity, z0 = onRamp(f.course, pourPose(f.course, f.n, i, starts[i].start, bet)).z, steps = 0
      for (let t = starts[i].start + dt; ; t += dt) {
        const q = onRamp(f.course, pourPose(f.course, f.n, i, t, bet))
        if (q.z < 0 || Math.abs(q.y - RC) > 1e-6) break // over the lip
        const v = (z0 - q.z) / dt
        expect(v, `${at} at ${t.toFixed(4)}`).toBeGreaterThan(0)
        expect(v, `${at} at ${t.toFixed(4)}`).toBeGreaterThanOrEqual(prev - 1e-6)
        prev = v; z0 = q.z; steps++
      }
      expect(steps, at).toBeGreaterThan(0.4 / dt) // (it rolled down the ramp)
    }
  }
})

it('off the lip it flies like a throw: along the board it never slows by more than 0.5 u/s per 1/120 s nor below the slower of its speeds off the lip and on landing, and it falls faster every moment until it lands', () => {
  for (const f of fields()) for (const bet of [5, 15, 60]) {
    const starts = rampStarts(f.course, f.n, bet), { end } = pourTimes(bet), dt = 1 / 120
    for (let i = 0; i < f.n; i++) {
      const at = `${f.track} ${f.seed} n ${f.n} bet ${bet}: marble ${i}`
      // its centre every dt from leaving its cup, and which of those are in the air (off the ramp, not yet down)
      const ts = span(starts[i].start, end, dt), q = ts.map((t) => local(f.course, pourPose(f.course, f.n, i, t, bet)))
      const air = q.map((p) => {
        const r = onRamp(f.course, world(f.course, p.x, p.y, p.z))
        return !(Math.abs(r.y - RC) < 1e-6 && r.z > -0.05) && Math.abs(p.y - ON_BOARD) > 1e-6
      })
      const a = air.indexOf(true), b = air.indexOf(false, a) // (the first air sample; the first down)
      expect(a, at).toBeGreaterThan(0)
      expect(b - a, at).toBeGreaterThan(5)
      const v = (k: number) => q[k + 1].clone().sub(q[k]).divideScalar(dt)
      const across = (k: number) => Math.hypot(v(k).x, v(k).z)
      const off = across(a - 1), on = across(b - 1), least = Math.min(off, on)
      for (let k = a; k + 1 < b; k++) {
        const where = `${at} at ${ts[k].toFixed(3)}`
        expect(across(k), where).toBeGreaterThanOrEqual(across(k - 1) - 0.5)
        expect(across(k), where).toBeGreaterThanOrEqual(least - 0.02) // (its speeds there straddle the lip and the landing)
        expect(-v(k).y, where).toBeGreaterThan(-v(k - 1).y)
      }
    }
  }
})

it('everyone is in their slot by 1.5 s before close (already just before it), and stays there', () => {
  for (const f of fields()) for (const bet of WINDOWS) {
    const slots = f.course.pileSlots(f.n)
    for (const t of [bet - 1.5 - 1e-3, bet - 1.5, bet - 1, bet - 0.5, bet]) poses(f, t, bet).forEach((p, i) => {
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

it('the motion has no snaps: the velocity changes by at most 0.5 u/s from one 1/120 s to the next (square to the board it may stop at once, as a marble lands)', () => {
  for (const f of fields()) for (const bet of WINDOWS) {
    const ts = pouring(bet, 1 / 120), at = ts.map((t) => poses(f, t, bet).map((p) => local(f.course, p)))
    const v = (k: number, i: number) => at[k + 1][i].clone().sub(at[k][i]).multiplyScalar(120)
    const down = (k: number, i: number) => Math.abs(at[k][i].y - ON_BOARD) < 1e-6
    let worst = 0, where = ''
    for (let k = 0; k + 2 < ts.length; k++) for (let i = 0; i < f.n; i++) {
      const a = v(k, i), b = v(k + 1, i), landing = down(k, i) !== down(k + 2, i)
      const d = landing ? Math.hypot(b.x - a.x, b.z - a.z) : b.distanceTo(a)
      if (d > worst) { worst = d; where = `marble ${i} at ${ts[k + 1].toFixed(3)}` }
    }
    expect(worst, `${f.track} ${f.seed} n ${f.n} bet ${bet}: ${where}`).toBeLessThanOrEqual(0.5)
  }
})

it('they roll down together: with seven marbles, at some moment all seven (all but one held back) are off their cups and not yet over the lip, and three roll on the board together', () => {
  for (const f of fields().filter((f) => f.n === 7)) {
    let onSlope = 0, rolling = 0
    const L = f.course.layout(f.n), T = f.course.ramp
    for (const t of pouring(15, 1 / 120)) {
      const p = poses(f, t, 15), moving = p.map((q, i) => q.distanceTo(f.slots[i]) > 1e-6)
      onSlope = Math.max(onSlope, p.filter((q, i) => q.distanceTo(world(f.course, L.cups[i], T.cupY, T.cupZ)) > 1e-6 && onRamp(f.course, q).z >= 0).length)
      rolling = Math.max(rolling, p.filter((q, i) => moving[i] && Math.abs(local(f.course, q).y - ON_BOARD) < 1e-6).length)
    }
    const held = rampStarts(f.course, f.n, 15).filter((s: any) => s.late).length
    expect(onSlope, `${f.track} ${f.seed}`).toBeGreaterThanOrEqual(7 - held)
    expect(rolling, `${f.track} ${f.seed}`).toBeGreaterThanOrEqual(3)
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

/** The meshes of the ramp (with its rails, bar and sign, and the legs it stands on) and of the start board (its
 *  floor, rails, back rail, START block and gate), each with the box of its geometry. */
function startMeshes(c: any) {
  const ramp: any[] = [], board: any[] = []
  const add = (list: any[]) => (o: any) => {
    if (!o.isMesh) return
    o.geometry.computeBoundingBox()
    list.push({ o, box: o.geometry.boundingBox })
  }
  c.ramp.group.traverse(add(ramp))
  c.ramp.legs.traverse(add(ramp))
  const mine = new Set(ramp.map((m) => m.o))
  c.startSeg.group.traverse((o: any) => !mine.has(o) && add(board)(o))
  return { ramp, board }
}

it('no marble passes through the ramp, its rails, bar or legs, the board, its rails, the gate, the back rail or the START block', () => {
  for (const f of fields()) {
    const { ramp, board } = startMeshes(f.course)
    expect(ramp.length).toBeGreaterThanOrEqual(8)
    expect(board.length).toBeGreaterThanOrEqual(6) // the floor, two rails, the back rail, the START block, the gate
    f.course.root.updateMatrixWorld(true)
    const placed = (list: any[]) => list.map(({ o, box }) => ({ o, box, inv: o.matrixWorld.clone().invert(), world: new THREE.Box3().setFromObject(o, true) }))
    const fixed = placed(board)
    let near = 0
    for (const bet of WINDOWS) for (const t of pouring(bet, 1 / 120)) {
      poseRamp(f.course, t, bet)
      f.course.ramp.group.updateMatrixWorld(true)
      const rampParts = placed(ramp), parts = [...rampParts, ...fixed]
      poses(f, t, bet).forEach((p, i) => {
        for (const { o, box, inv, world } of parts) {
          if (world.distanceToPoint(p) > MARBLE_R) continue // (well clear)
          if (rampParts.some((q) => q.o === o)) near++
          const d = box.distanceToPoint(p.clone().applyMatrix4(inv))
          expect(d, `${f.track} ${f.seed} n ${f.n} bet ${bet} at ${t.toFixed(3)}: ${i} in ${o.name || o.geometry.type}`).toBeGreaterThanOrEqual(MARBLE_R - 2e-3)
        }
      })
    }
    expect(near, `${f.track} ${f.seed} n ${f.n}`).toBeGreaterThan(100) // (the marbles do roll on the ramp)
    poseRamp(f.course, 0, 15)
  }
}, 240_000)

/** A mesh's oriented box in world coordinates. */
const obb = (o: any) => {
  o.geometry.computeBoundingBox()
  return new OBB().fromBox3(o.geometry.boundingBox).applyMatrix4(o.matrixWorld)
}

it('the ramp passes through nothing of the track, its bar up or down, nor the gate as it lifts, and stands on legs that stand on something', () => {
  for (const track of Object.keys(TRACKS)) for (let seed = 1; seed <= 30; seed++) {
    const c = sim(track, seed).course, { ramp } = startMeshes(c), mine = new Set(ramp.map((m) => m.o))
    const course: any[] = []
    c.root.traverse((o: any) => o.isMesh && !mine.has(o) && o.geometry.type !== 'PlaneGeometry' && course.push(o))
    const check = (what: string) => {
      c.root.updateMatrixWorld(true)
      const others = course.map((o) => ({ o, box: new THREE.Box3().setFromObject(o, true), obb: obb(o) }))
      for (const { o: a } of ramp) {
        const box = new THREE.Box3().setFromObject(a, true), A = obb(a)
        for (const b of others) {
          if (!box.intersectsBox(b.box)) continue
          expect(A.intersectsOBB(b.obb), `${track} seed ${seed} ${what}: ${a.name} hits ${b.o.name || b.o.geometry.type} of ${b.o.parent?.userData?.seg ?? b.o.userData.seg}`).toBe(false)
        }
      }
    }
    const { lift, end } = pourTimes(15)
    for (const t of [0, lift + 0.1, (lift + end) / 2, end + 0.3, 15]) {
      poseRamp(c, t, 15)
      check(`at ${t} s`)
    }
    // its own parts: the bar and its rods, up or dropped, clear of the ramp's floor and rails
    const bar: any[] = []
    c.ramp.bar.traverse((o: any) => o.isMesh && bar.push(o))
    const parts = ramp.filter(({ o }) => !bar.includes(o) && c.ramp.group.getObjectById(o.id) && o.name !== 'ramp sign')
    for (const t of [0, lift + 0.05, lift + 0.15, (lift + end) / 2]) {
      poseRamp(c, t, 15)
      c.root.updateMatrixWorld(true)
      for (const a of bar) for (const { o } of parts) expect(obb(a).intersectsOBB(obb(o)), `${track} seed ${seed} at ${t}: the ${a.name} in ${o.name}`).toBe(false)
    }
    poseRamp(c, 0, 15)
    // what it stands on: every leg, sill and brace has its foot (its lowest end) on something, another of them or
    // the course itself, and the lowest rest on the course
    c.root.updateMatrixWorld(true)
    const solid = [...course.filter((o) => !mine.has(o)), ...ramp.map(({ o }) => o)]
    let onCourse = 0
    c.ramp.legs.traverse((o: any) => {
      if (!o.isMesh || !/leg|sill|brace/.test(o.name)) return
      o.geometry.computeBoundingBox()
      const { min, max } = o.geometry.boundingBox, corners: any[] = []
      for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) corners.push(new THREE.Vector3(x, y, z).applyMatrix4(o.matrixWorld))
      const foot = corners.sort((p, q) => p.y - q.y).slice(0, 4) // (the end it stands on)
      let best = Infinity, by: any = null
      for (const s of solid) {
        if (s === o) continue
        s.geometry.computeBoundingBox()
        const inv = s.matrixWorld.clone().invert()
        for (const p of foot) {
          const d = s.geometry.boundingBox.distanceToPoint(p.clone().applyMatrix4(inv))
          if (d < best) { best = d; by = s }
        }
      }
      expect(best, `${track} seed ${seed}: the foot of ${o.name} stands on nothing`).toBeLessThan(0.05)
      if (!mine.has(by)) onCourse++
    })
    expect(onCourse, `${track} seed ${seed}: legs resting on the course`).toBeGreaterThanOrEqual(2)
    // the gate lifts and turns as the race starts (Course.update)
    const gate = c.gate.mesh
    for (let g = 0; g <= 1 + 1e-9; g += 0.05) {
      gate.position.y = 0.2 + g * 1.2
      gate.rotation.y = g * 0.5
      check(`gate ${g.toFixed(2)} open`)
    }
  }
})

it('the start is only a picture: no physics, no draws from the course stream, the same race with or without the ramp', async () => {
  const keep = setInterval(() => {}, 1000)
  const proto = Course.prototype as any, build = proto.modRamp
  try {
    for (const [track, seed] of [['short', 4], ['medium', 5], ['long', 6]] as [string, number][]) {
      const order = drawCourse(rng(seed), { track })
      proto.modRamp = function () {} // without it
      const plain = Array.from({ length: 6 }, (_, k) => new RaceSim({ seed, order, track, n: k + 2 }))
      proto.modRamp = build
      const poured = Array.from({ length: 6 }, (_, k) => new RaceSim({ seed, order, track, n: k + 2 }))
      for (let k = 0; k < 6; k++) {
        const a = plain[k], b = poured[k], n = k + 2
        expect(a.course.ramp).toBeUndefined()
        expect(b.course.ramp).toBeDefined()
        // pose the poured field through a whole window
        for (let t = 0; t <= 15; t += 0.05) {
          poseRamp(b.course, t, 15)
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
    proto.modRamp = build
    clearInterval(keep)
  }
}, 120_000)
