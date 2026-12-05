// The ramp start: while bets are placed the marbles wait in a row at the top of a ramp behind the start board's pen,
// in number order, held by a steel bar; once bets close and the result is known, the bar drops and each marble rolls
// straight down its lane, over the lip into the back of the pen, across it and down into its slot in the line-up
// (Course.pileSlots), every marble clear of every other all the way. The roll is built, not searched for: these
// tests check it for every result of seven marbles on several line-ups (among them every one of seven seen in
// 300 drawn with two marbles behind the gate row), for every result of fewer, and for results on line-ups drawn from
// seeds never looked at while it was built. It is only a picture: no physics bodies, no draws from the course's
// stream, and the race is the same with or without it.

import { expect, it } from 'vitest'
// @ts-expect-error no types for three
import * as THREE from 'three'
// @ts-expect-error no types for three
import { OBB } from 'three/examples/jsm/math/OBB.js'
import { TRACKS } from '../server/courses.ts'
import { ROLL_SECONDS } from '../server/roll.ts'
// @ts-expect-error plain JS module
import { drawCourse, F, RaceSim } from '../src/sim/core.js'
// @ts-expect-error plain JS module
import { Course, MARBLE_R, RAMP, SPREAD, TRACK_W } from '../src/track.js'
// @ts-expect-error plain JS module
import { rng } from '../src/rng.js'
// @ts-expect-error plain JS module
import { poseRamp, RATE_MOST, rollLocal, rollPlan, rollPose, waitSpot } from '../src/scenes/pour.js'

const ON_BOARD = MARBLE_R + 0.01
const sim = (track: string, seed: number, n = 7) => new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track, n })
/** Every order of 0..n-1. */
function perms(n: number) {
  const out: number[][] = [], a = Array.from({ length: n }, (_, i) => i)
  const go = (k: number) => {
    if (k === n) { out.push([...a]); return }
    for (let i = k; i < n; i++) { [a[k], a[i]] = [a[i], a[k]]; go(k + 1); [a[k], a[i]] = [a[i], a[k]] }
  }
  go(0)
  return out
}
/** count drawn orders of 0..n-1 (the reversed one first). */
function drawn(n: number, count: number, seed: number) {
  const r = rng(seed), out = [Array.from({ length: n }, (_, q) => n - 1 - q)]
  while (out.length < count) {
    const p = Array.from({ length: n }, (_, q) => q)
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]] }
    out.push(p)
  }
  return out
}

type Field = { track: string; seed: number; n: number; course: any; slots: any[] }
/** The brief's set: every track, seeds 1..10, fields of 2..7 (a course of its own for each; built one at a time, so
 *  that no more of them are kept than are in use). */
function* fields(): Generator<Field> {
  for (const track of Object.keys(TRACKS)) for (let seed = 1; seed <= 10; seed++) for (let n = 2; n <= 7; n++) {
    const s = sim(track, seed, n)
    yield { track, seed, n, course: s.course, slots: s.slots }
  }
}
/** Each of them with the reversed result and 20 drawn ones. */
const results = (f: Field) => drawn(f.n, 21, f.seed * 1000 + f.n * 10 + f.track.length)

/** Start-board coordinates to world. */
const world = (c: any, x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(c.startSeg.quat).add(c.startSeg.origin)
/** Start-board coordinates of a world point. */
const local = (c: any, p: any) => p.clone().sub(c.startSeg.origin).applyQuaternion(c.startSeg.inv)
/** The ramp's own coordinates of a world point: x across, y square to its floor (0 on it), z up it from the lip. */
const onRamp = (c: any, p: any) => local(c, p).sub(c.ramp.hinge).applyAxisAngle(new THREE.Vector3(1, 0, 0), RAMP.tilt)
/** A waiting marble's centre above the ramp's floor. */
const RC = MARBLE_R + RAMP.clear
/** Sample times from a to b, dt apart (b included). */
const span = (a: number, b: number, dt: number) => Array.from({ length: Math.floor((b - a) / dt + 1e-9) + 1 }, (_, k) => a + k * dt)

/** The plan step everything is sampled on: played RATE_MOST times as fast, two steps are 1/120 s. */
const H = RATE_MOST / 240
const PLAN_MOST = 20 // ms: the longest a roll may take to work out (node)

/** Work out the roll of n marbles to slotOf on course and check it all through. Returns what it found worst. */
function check(course: any, n: number, slotOf: number[], at: string) {
  const t0 = performance.now(), P = rollPlan(course, n, slotOf), ms = performance.now() - t0
  const fail = (what: string) => { throw new Error(`${at}: ${what}`) }
  if (P.stuck) fail('a way that never clears')
  if (ms > PLAN_MOST) fail(`took ${ms.toFixed(1)} ms to work out`)
  // it fits the slot played at most RATE_MOST times as fast
  if (P.last / ROLL_SECONDS > RATE_MOST + 1e-9) fail(`over in ${P.last.toFixed(3)} s: ${(P.last / ROLL_SECONDS).toFixed(3)} times as fast as the clock`)
  // every marble's centre every H (start-board coordinates), and how close two come
  const K = Math.ceil(P.last / H) + 2, xs = new Float64Array(K * n * 3), p = new THREE.Vector3()
  for (let k = 0; k < K; k++) for (let q = 0; q < n; q++) { rollLocal(P, q, k * H, p); xs.set([p.x, p.y, p.z], (k * n + q) * 3) }
  const X = (k: number, q: number) => (k * n + q) * 3
  let closest = Infinity
  for (let k = 0; k < K; k++) for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const a = X(k, i), b = X(k, j), d = Math.hypot(xs[a] - xs[b], xs[a + 1] - xs[b + 1], xs[a + 2] - xs[b + 2])
    if (d < closest) closest = d
    if (d < 2 * MARBLE_R - 0.01) fail(`marbles ${i} and ${j} ${d.toFixed(4)} apart at ${(k * H).toFixed(3)} s`)
  }
  // in its slot at the end
  for (let q = 0; q < n; q++) {
    const m = P.of[q], end = xs.subarray(X(K - 1, q), X(K - 1, q) + 3)
    if (Math.hypot(end[0] - m.slot.x, end[1] - ON_BOARD, end[2] - m.slot.z) > 1e-9) fail(`marble ${q} not in its slot at the end`)
  }
  // no snaps, played RATE_MOST times as fast: the velocity changes by at most 0.5 u/s from one 1/120 s to the next
  // (square to the board it may stop at once, as a marble lands); every other step is 1/120 s
  let snap = 0
  for (let q = 0; q < n; q++) for (let k = 0; k + 4 < K; k += 2) {
    const v = (j: number, c: number) => (xs[X(j + 2, q) + c] - xs[X(j, q) + c]) * 120
    const down = (j: number) => Math.abs(xs[X(j, q) + 1] - ON_BOARD) < 1e-9
    const landing = down(k) !== down(k + 4)
    const d = Math.hypot(v(k + 2, 0) - v(k, 0), landing ? 0 : v(k + 2, 1) - v(k, 1), v(k + 2, 2) - v(k, 2))
    snap = Math.max(snap, d)
    if (d > 0.5) fail(`marble ${q} snaps by ${d.toFixed(3)} u/s at ${(k * H).toFixed(3)} s, played ${RATE_MOST} times as fast`)
  }
  // nothing slows on the slope: from leaving its spot to leaving the ramp's line, its speed (3D) only rises
  for (let q = 0; q < n; q++) {
    const m = P.of[q], dt = 1 / 480, a = new THREE.Vector3(), b = new THREE.Vector3()
    let prev = 0
    rollLocal(P, q, m.start, a)
    for (let s = m.start + dt; s <= m.release + 1e-9; s += dt) {
      rollLocal(P, q, s, b)
      const v = b.distanceTo(a) / dt
      if (v < prev - 1e-6) fail(`marble ${q} slows on the ramp at ${s.toFixed(4)} s: ${v.toFixed(4)} after ${prev.toFixed(4)}`)
      prev = v; a.copy(b)
    }
    if (prev < 1) fail(`marble ${q} hardly rolled down the ramp`)
    // touching down: just before and just after it lands it is where its speed then takes it
    const t2 = m.land, e = 1e-6, A = rollLocal(P, q, t2 - e), B = rollLocal(P, q, t2 + e)
    if (A.distanceTo(B) > 20 * e) fail(`marble ${q} jumps as it lands at ${t2.toFixed(3)}`)
  }
  return { ms, last: P.last, closest, snap }
}

/** Check every result for n marbles on a line-up; the worst found. */
function everyResult(track: string, seed: number, n: number, results = perms(n)) {
  const course = sim(track, seed, n).course
  let ms = 0, last = 0, closest = Infinity, snap = 0
  for (const slotOf of results) {
    const w = check(course, n, slotOf, `${track} ${seed} n ${n} [${slotOf}]`)
    ms = Math.max(ms, w.ms); last = Math.max(last, w.last); closest = Math.min(closest, w.closest); snap = Math.max(snap, w.snap)
  }
  console.log(`${track} ${seed} n ${n}: ${results.length} results; plans up to ${ms.toFixed(1)} ms, over by ${last.toFixed(2)} s, closest ${closest.toFixed(3)}, snap ${snap.toFixed(3)}`)
  return { ms, last }
}

it('the roll slot is the server\'s, and the most a roll is played faster to fit it', () => {
  expect(ROLL_SECONDS).toBe(5)
  expect(RATE_MOST).toBe(1.25)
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
    for (const slotOf of drawn(f.n, 4, f.seed)) for (const s of [-Infinity, -1, 0]) slotOf.map((_, q) => rollPose(f.course, f.n, slotOf, q, s)).forEach((p, q) => {
      expect(p.distanceTo(waitSpot(f.course, f.n, q)), `${f.track} ${f.seed} n ${f.n} [${slotOf}] at ${s}: marble ${q}`).toBeLessThan(1e-9)
    })
  }
}, 120_000)

it('the bar drops into its slot as the roll starts, and stays down', () => {
  for (const f of [...fields()].slice(0, 6)) {
    const T = f.course.ramp, y = (s: number) => (poseRamp(f.course, s), T.bar.position.y)
    expect(y(-Infinity)).toBe(T.barY)
    expect(y(0)).toBe(T.barY)
    let prev = y(0)
    for (const s of span(0.01, 0.2, 0.01)) { expect(y(s)).toBeLessThan(prev); prev = y(s) }
    for (const s of [0.2, 1, ROLL_SECONDS, Infinity]) expect(y(s)).toBeCloseTo(T.barDown, 12)
  }
})

// Every result of seven marbles, on line-ups with two marbles behind the gate row (each of the three seen in 300
// drawn: the case where one may have to pass the other's slot) and on three drawn from seeds not looked at.
for (const [track, seed] of [['medium', 38], ['long', 51], ['long', 74], ['short', 901], ['medium', 902], ['long', 903]] as [string, number][]) {
  it(`every result of seven on ${track} ${seed}: clear all the way, in place, fits the slot, speeding up down the ramp, no snaps, worked out in ${PLAN_MOST} ms`, () => {
    if (seed < 100) expect(sim(track, seed).course.layout(7).slots.filter((p: any) => p.z > -0.9).length).toBe(2)
    everyResult(track, seed, 7)
  }, 600_000)
}

it('every result of two to six marbles, on a line-up of each track drawn from seeds not looked at', () => {
  for (const [track, seed] of [['short', 911], ['medium', 912], ['long', 913]] as [string, number][]) for (let n = 2; n <= 6; n++) everyResult(track, seed, n)
}, 600_000)

it('results of seven on line-ups drawn from seeds not looked at (1001..1040, every track; the reversed result and nine drawn)', () => {
  for (const track of Object.keys(TRACKS)) for (let seed = 1001; seed <= 1040; seed++) everyResult(track, seed, 7, drawn(7, 10, seed))
}, 600_000)

it('the brief\'s rolls: every track, seeds 1..10, two to seven marbles, the reversed result and 20 drawn', () => {
  for (const f of fields()) everyResult(f.track, f.seed, f.n, results(f))
}, 900_000)

it('nobody is in a real slot before close', () => {
  for (const f of fields()) for (let q = 0; q < f.n; q++) for (const slot of f.slots) {
    expect(waitSpot(f.course, f.n, q).distanceTo(slot), `${f.track} ${f.seed} n ${f.n}: marble ${q}`).toBeGreaterThan(1)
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

it('no marble passes through the ramp, its rails, bar or legs, the board, its rails, the gate, the back rail or the START block (the brief\'s rolls)', () => {
  let worst = Infinity, where = '', near = 0
  for (const f of fields()) {
    const { ramp, board } = startMeshes(f.course)
    expect(ramp.length).toBeGreaterThanOrEqual(8)
    expect(board.length).toBeGreaterThanOrEqual(6) // the floor, two rails, the back rail, the START block, the gate
    f.course.root.updateMatrixWorld(true)
    const placed = (list: any[]) => list.map(({ o, box }) => ({ o, box, inv: o.matrixWorld.clone().invert(), world: new THREE.Box3().setFromObject(o, true) }))
    const fixed: any[] = placed(board), p = new THREE.Vector3(), seg = f.course.startSeg
    poseRamp(f.course, Infinity)
    f.course.root.updateMatrixWorld(true)
    const barDown: any[] = placed(ramp)
    for (const slotOf of results(f)) {
      const P = rollPlan(f.course, f.n, slotOf)
      for (const s of span(0, P.last, 1 / 120)) {
        let rampParts: any[] | null = s < 0.2 ? null : barDown
        if (!rampParts) { poseRamp(f.course, s); f.course.ramp.group.updateMatrixWorld(true); rampParts = placed(ramp) }
        for (let q = 0; q < f.n; q++) {
          rollLocal(P, q, s, p).applyQuaternion(seg.quat).add(seg.origin)
          const lists: any[][] = [rampParts, fixed]
          for (let l = 0; l < 2; l++) for (const { o, box, inv, world } of lists[l]) {
            if (world.distanceToPoint(p) > MARBLE_R) continue // (well clear)
            if (l === 0) near++
            const d = box.distanceToPoint(p.clone().applyMatrix4(inv))
            if (d < worst) { worst = d; where = `${f.track} ${f.seed} n ${f.n} [${slotOf}] at ${s.toFixed(3)}: ${q} in ${o.name || o.geometry.type}` }
          }
        }
      }
    }
    poseRamp(f.course, -Infinity)
  }
  expect(worst, where).toBeGreaterThanOrEqual(MARBLE_R - 2e-3)
  expect(near).toBeGreaterThan(1000) // (the marbles do roll on the ramp)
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
        for (let s = -0.5; s <= rollPlan(b.course, n, slotOf).last + 0.1; s += 0.05) {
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
