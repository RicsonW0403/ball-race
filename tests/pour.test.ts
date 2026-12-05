// The ramp start: while bets are placed the marbles wait in a row at the top of a ramp behind the start board's pen,
// in number order, held by a steel bar; once bets close and the result is known, the bar drops into a slot and each
// marble rolls down the ramp, across it to where its own slot was poured, flies off its lip onto the board and rolls
// on to its slot in the line-up (Course.pileSlots), every marble clear of every other all the way. It is only a
// picture: no physics bodies, no draws from the course's stream, and the race is the same with or without it.

import { expect, it } from 'vitest'
// @ts-expect-error no types for three
import * as THREE from 'three'
// @ts-expect-error no types for three
import { OBB } from 'three/examples/jsm/math/OBB.js'
import { TRACKS } from '../server/courses.ts'
import { ROLL_SECONDS as SERVER_ROLL } from '../server/engine.ts'
// @ts-expect-error plain JS module
import { drawCourse, F, RaceSim } from '../src/sim/core.js'
// @ts-expect-error plain JS module
import { Course, MARBLE_R, RAMP, SPREAD, TRACK_W } from '../src/track.js'
// @ts-expect-error plain JS module
import { rng } from '../src/rng.js'
// @ts-expect-error plain JS module
import { IN_PLACE, poseRamp, ROLL_SECONDS, rollPlan, rollPose, waitSpot } from '../src/scenes/pour.js'

const ON_BOARD = MARBLE_R + 0.01
const sim = (track: string, seed: number, n = 7) => new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track, n })

type Field = { track: string; seed: number; n: number; course: any; slots: any[] }
type Roll = Field & { slotOf: number[]; at: string }
let fieldCache: Field[] | null = null
/** Every track, seeds 1..10, fields of 2..7 (a course of its own for each: the line-up is drawn for its field). */
function fields(): Field[] {
  if (fieldCache) return fieldCache
  const out: Field[] = []
  for (const track of Object.keys(TRACKS)) for (let seed = 1; seed <= 10; seed++) for (let n = 2; n <= 7; n++) {
    const s = sim(track, seed, n)
    out.push({ track, seed, n, course: s.course, slots: s.slots })
  }
  return (fieldCache = out)
}
/** Which slot each marble (number order) goes to, for a field: the reversed one and 20 drawn ones. */
function results(f: Field) {
  const r = rng(f.seed * 1000 + f.n * 10 + f.track.length), out = [Array.from({ length: f.n }, (_, q) => f.n - 1 - q)]
  for (let k = 0; k < 20; k++) {
    const p = Array.from({ length: f.n }, (_, q) => q)
    for (let i = f.n - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]] }
    out.push(p)
  }
  return out
}
let rollCache: Roll[] | null = null
/** Every field with each of its results. */
function rolls(): Roll[] {
  if (rollCache) return rollCache
  return (rollCache = fields().flatMap((f) => results(f).map((slotOf) => ({ ...f, slotOf, at: `${f.track} ${f.seed} n ${f.n} [${slotOf}]` }))))
}
/** A few of them (the first three seeds, the reversed result and four drawn ones), for the slower checks. */
const someRolls = () => rolls().filter((r) => r.seed <= 3 && results(r).slice(0, 5).some((s) => s.join() === r.slotOf.join()))

/** Every marble's position (number order) s seconds into the roll. */
const poses = (r: Roll, s: number) => r.slotOf.map((_, q) => rollPose(r.course, r.n, r.slotOf, q, s))
/** Sample times from a to b, dt apart (b included). */
const span = (a: number, b: number, dt: number) => Array.from({ length: Math.floor((b - a) / dt + 1e-9) + 1 }, (_, k) => a + k * dt)
/** Start-board coordinates to world. */
const world = (c: any, x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(c.startSeg.quat).add(c.startSeg.origin)
/** Start-board coordinates of a world point. */
const local = (c: any, p: any) => p.clone().sub(c.startSeg.origin).applyQuaternion(c.startSeg.inv)
/** The ramp's own coordinates of a world point: x across, y square to its floor (0 on it), z up it from the lip. */
const onRamp = (c: any, p: any) => local(c, p).sub(c.ramp.hinge).applyAxisAngle(new THREE.Vector3(1, 0, 0), RAMP.tilt)
/** A waiting marble's centre above the ramp's floor. */
const RC = MARBLE_R + RAMP.clear
/** The latest a marble starts down the ramp after the bar starts to drop. */
const START_MOST = 0.6

it('the roll slot is as long here as on the server, and every marble is in its slot half a second before it ends', () => {
  expect(ROLL_SECONDS).toBe(3)
  expect(SERVER_ROLL).toBe(ROLL_SECONDS)
  expect(IN_PLACE).toBe(ROLL_SECONDS - 0.5)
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

it('during betting every marble waits behind the bar in number order, against it, whatever the result', () => {
  for (const f of fields()) {
    const T = f.course.ramp, rb = T.bar.geometry.parameters.radiusTop
    poseRamp(f.course, -Infinity)
    f.course.root.updateMatrixWorld(true)
    const bar = onRamp(f.course, T.bar.getWorldPosition(new THREE.Vector3()))
    for (let q = 0; q < f.n; q++) {
      const at = `${f.track} ${f.seed} n ${f.n}: marble ${q}`, p = waitSpot(f.course, f.n, q), r = onRamp(f.course, p)
      // in a row across the ramp, evenly from -SPREAD to SPREAD in number order, at the height of the cups
      expect(r.x, at).toBeCloseTo(f.n > 1 ? -SPREAD + (q * 2 * SPREAD) / (f.n - 1) : 0, 9)
      expect(p.distanceTo(world(f.course, r.x, T.cupY, T.cupZ)), at).toBeLessThan(1e-9)
      expect(bar.z, at).toBeLessThan(r.z) // downhill of it, touching it
      expect(Math.abs(Math.hypot(r.y - bar.y, r.z - bar.z) - (MARBLE_R + rb)), at).toBeLessThan(0.01)
    }
    // the same spots whatever the result, until bets close (the roll's clock is -Infinity before, 0 as they close)
    for (const slotOf of results(f).slice(0, 4)) for (const s of [-Infinity, -1, 0]) poses({ ...f, slotOf, at: '' }, s).forEach((p, q) => {
      expect(p.distanceTo(waitSpot(f.course, f.n, q)), `${f.track} ${f.seed} n ${f.n} [${slotOf}] at ${s}: marble ${q}`).toBeLessThan(1e-9)
    })
  }
}, 120_000)

it('nobody is in a real slot before close', () => {
  for (const f of fields()) for (let q = 0; q < f.n; q++) for (const slot of f.slots) {
    expect(waitSpot(f.course, f.n, q).distanceTo(slot), `${f.track} ${f.seed} n ${f.n}: marble ${q}`).toBeGreaterThan(1)
  }
})

it('the bar drops into its slot as the roll starts, and stays down', () => {
  for (const f of fields().slice(0, 6)) {
    const T = f.course.ramp, y = (s: number) => (poseRamp(f.course, s), T.bar.position.y)
    expect(y(-Infinity)).toBe(T.barY)
    expect(y(0)).toBe(T.barY)
    let prev = y(0)
    for (const s of span(0.01, 0.2, 0.01)) { expect(y(s)).toBeLessThan(prev); prev = y(s) }
    for (const s of [0.2, 1, IN_PLACE, Infinity]) expect(y(s)).toBeCloseTo(T.barDown, 12)
  }
})

it('at the end of the roll every marble is in its own slot (already just before IN_PLACE), and stays there', () => {
  let longest = 0
  for (const r of rolls()) {
    const P = rollPlan(r.course, r.n, r.slotOf)
    expect(P.found, r.at).toBe(true)
    longest = Math.max(longest, P.last)
    for (const s of [IN_PLACE - 1e-3, IN_PLACE, ROLL_SECONDS, Infinity]) poses(r, s).forEach((p, q) => {
      expect(p.distanceTo(r.slots[r.slotOf[q]]), `${r.at} at ${s}: marble ${q}`).toBeLessThan(1e-6)
    })
  }
  console.log(`${rolls().length} rolls; the longest is over ${longest.toFixed(3)} s after the bar drops`)
}, 1_800_000)

it('no two marbles pass through each other', () => {
  for (const r of rolls()) for (const s of span(0, IN_PLACE, 1 / 120)) {
    const p = poses(r, s)
    for (let i = 0; i < r.n; i++) for (let j = i + 1; j < r.n; j++) {
      expect(p[i].distanceTo(p[j]), `${r.at} at ${s.toFixed(3)}: ${i} and ${j}`).toBeGreaterThanOrEqual(2 * MARBLE_R - 0.01)
    }
  }
}, 600_000)

it('nothing stops on the slope: each marble starts down the ramp soon after the bar drops, and speeds up along it all the way to the lip', () => {
  const dt = 1 / 480
  for (const r of rolls()) for (let q = 0; q < r.n; q++) {
    const at = `${r.at}: marble ${q}`, spot = waitSpot(r.course, r.n, q)
    let start = Infinity // (the first moment it is off its spot)
    for (const s of span(0, START_MOST + 0.01, dt)) if (rollPose(r.course, r.n, r.slotOf, q, s).distanceTo(spot) > 1e-9) { start = s; break }
    expect(start, at).toBeGreaterThan(0.04) // (the bar is out of its way by then)
    expect(start, at).toBeLessThanOrEqual(START_MOST + dt)
    let prev = -Infinity, z0 = onRamp(r.course, rollPose(r.course, r.n, r.slotOf, q, start - dt)).z, steps = 0
    for (let s = start; ; s += dt) {
      const p = onRamp(r.course, rollPose(r.course, r.n, r.slotOf, q, s))
      if (p.z < 0 || Math.abs(p.y - RC) > 1e-6) break // over the lip
      const v = (z0 - p.z) / dt
      expect(v, `${at} at ${s.toFixed(4)}`).toBeGreaterThan(0)
      expect(v, `${at} at ${s.toFixed(4)}`).toBeGreaterThanOrEqual(prev - 1e-6)
      prev = v; z0 = p.z; steps++
    }
    expect(steps, at).toBeGreaterThan(0.4 / dt) // (it rolled down the ramp)
  }
}, 1_200_000)

it('off the lip it flies like a throw: along the board it never slows by more than 0.5 u/s per 1/120 s nor below the slower of its speeds off the lip and on landing, and it falls faster every moment until it lands', () => {
  const dt = 1 / 120
  for (const r of rolls()) for (let q = 0; q < r.n; q++) {
    const at = `${r.at}: marble ${q}`
    // its centre every dt, and which of those are in the air (off the ramp, not yet down)
    const ts = span(0, IN_PLACE, dt), p = ts.map((s) => local(r.course, rollPose(r.course, r.n, r.slotOf, q, s)))
    const air = p.map((x) => {
      const o = onRamp(r.course, world(r.course, x.x, x.y, x.z))
      return !(Math.abs(o.y - RC) < 1e-6 && o.z > -0.05) && Math.abs(x.y - ON_BOARD) > 1e-6
    })
    const a = air.indexOf(true), b = air.indexOf(false, a) // (the first air sample; the first down)
    expect(a, at).toBeGreaterThan(0)
    expect(b - a, at).toBeGreaterThan(5)
    const v = (k: number) => p[k + 1].clone().sub(p[k]).divideScalar(dt)
    const along = (k: number) => Math.hypot(v(k).x, v(k).z)
    const off = along(a - 1), on = along(b - 2), least = Math.min(off, on) // (b - 1 spans the touchdown)
    for (let k = a; k + 1 < b; k++) {
      const where = `${at} at ${ts[k].toFixed(3)}`
      expect(along(k), where).toBeGreaterThanOrEqual(along(k - 1) - 0.5)
      expect(along(k), where).toBeGreaterThanOrEqual(least - 0.02)
      expect(-v(k).y, where).toBeGreaterThan(-v(k - 1).y)
    }
  }
}, 1_200_000)

it('the motion has no jumps: none at 60 fps, and none as a marble lands', () => {
  for (const r of rolls()) {
    let prev = poses(r, 0), worst = 0
    for (const s of span(1 / 60, ROLL_SECONDS, 1 / 60)) {
      const now = poses(r, s)
      now.forEach((p, i) => { worst = Math.max(worst, p.distanceTo(prev[i])) })
      prev = now
    }
    expect(worst, r.at).toBeLessThan(0.2)
    // touching down: just before and just after it lands, a marble is where its speed then takes it
    const P = rollPlan(r.course, r.n, r.slotOf)
    for (let q = 0; q < r.n; q++) {
      const m = P.of[q], t2 = m.release + m.fallT, e = 1e-6
      const a = rollPose(r.course, r.n, r.slotOf, q, t2 - e), b = rollPose(r.course, r.n, r.slotOf, q, t2 + e)
      expect(a.distanceTo(b), `${r.at}: marble ${q} landing at ${t2.toFixed(3)}`).toBeLessThan(10 * 2 * e)
    }
  }
}, 600_000)

it('the motion has no snaps: the velocity changes by at most 0.5 u/s from one 1/120 s to the next (square to the board it may stop at once, as a marble lands)', () => {
  for (const r of rolls()) {
    const ts = span(0, IN_PLACE + 0.1, 1 / 120), at = ts.map((s) => poses(r, s).map((p) => local(r.course, p)))
    const v = (k: number, i: number) => at[k + 1][i].clone().sub(at[k][i]).multiplyScalar(120)
    const down = (k: number, i: number) => Math.abs(at[k][i].y - ON_BOARD) < 1e-6
    let worst = 0, where = ''
    for (let k = 0; k + 2 < ts.length; k++) for (let i = 0; i < r.n; i++) {
      const a = v(k, i), b = v(k + 1, i), landing = down(k, i) !== down(k + 2, i)
      const d = landing ? Math.hypot(b.x - a.x, b.z - a.z) : b.distanceTo(a)
      if (d > worst) { worst = d; where = `marble ${i} at ${ts[k + 1].toFixed(3)}` }
    }
    expect(worst, `${r.at}: ${where}`).toBeLessThanOrEqual(0.5)
  }
}, 600_000)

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
  for (const f of someRolls()) {
    const { ramp, board } = startMeshes(f.course)
    expect(ramp.length).toBeGreaterThanOrEqual(8)
    expect(board.length).toBeGreaterThanOrEqual(6) // the floor, two rails, the back rail, the START block, the gate
    f.course.root.updateMatrixWorld(true)
    const placed = (list: any[]) => list.map(({ o, box }) => ({ o, box, inv: o.matrixWorld.clone().invert(), world: new THREE.Box3().setFromObject(o, true) }))
    const fixed = placed(board)
    let near = 0
    for (const s of span(0, IN_PLACE, 1 / 120)) {
      poseRamp(f.course, s)
      f.course.ramp.group.updateMatrixWorld(true)
      const rampParts = placed(ramp), parts = [...rampParts, ...fixed]
      poses(f, s).forEach((p, i) => {
        for (const { o, box, inv, world } of parts) {
          if (world.distanceToPoint(p) > MARBLE_R) continue // (well clear)
          if (rampParts.some((q) => q.o === o)) near++
          const d = box.distanceToPoint(p.clone().applyMatrix4(inv))
          expect(d, `${f.at} at ${s.toFixed(3)}: ${i} in ${o.name || o.geometry.type}`).toBeGreaterThanOrEqual(MARBLE_R - 2e-3)
        }
      })
    }
    expect(near, f.at).toBeGreaterThan(30) // (the marbles do roll on the ramp)
    poseRamp(f.course, -Infinity)
  }
}, 900_000)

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
    for (const s of [-Infinity, 0.1, 1, Infinity]) {
      poseRamp(c, s)
      check(`${s} s into the roll`)
    }
    // its own parts: the bar and its rods, up or dropped, clear of the ramp's floor and rails
    const bar: any[] = []
    c.ramp.bar.traverse((o: any) => o.isMesh && bar.push(o))
    const parts = ramp.filter(({ o }) => !bar.includes(o) && c.ramp.group.getObjectById(o.id) && o.name !== 'ramp sign')
    for (const s of [-Infinity, 0.05, 0.15, 1]) {
      poseRamp(c, s)
      c.root.updateMatrixWorld(true)
      for (const a of bar) for (const { o } of parts) expect(obb(a).intersectsOBB(obb(o)), `${track} seed ${seed} at ${s}: the ${a.name} in ${o.name}`).toBe(false)
    }
    poseRamp(c, -Infinity)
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
        // pose the field through a whole roll, for the reversed result
        const slotOf = Array.from({ length: n }, (_, q) => n - 1 - q)
        for (let s = -0.5; s <= ROLL_SECONDS; s += 0.05) {
          poseRamp(b.course, s)
          for (let q = 0; q < n; q++) rollPose(b.course, n, slotOf, q, s)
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
