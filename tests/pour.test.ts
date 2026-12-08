// The ramp start: while bets are placed the marbles wait in a row at the top of a ramp behind the start board's pen,
// in number order, held by a steel bar; once bets close and the result is known, each marble's piece of the bar drops
// and it rolls in one smooth line (seen from above) down the ramp, over the lip and across the pen into its slot in the
// line-up (Course.pileSlots), every marble clear of every other all the way. The roll is built, not searched for: these
// tests check it for every result of seven marbles on several line-ups (among them three of the five seen in 300
// drawn per track with two marbles behind the gate row), for every result of fewer, and for results on line-ups drawn from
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
import { APPROACH, barPieces, GAP, lastResortOrder, poseRamp, RATE_MOST, rollLocal, rollPlan, rollPose, rollRate, sCurve, waitSpot } from '../src/scenes/pour.js'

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

/** The plan step clearance is sampled on: played RATE_MOST times as fast, two steps are 1/120 s. */
const H = RATE_MOST / 240
// ms: the longest a roll may take to work out (node); the first in a process (the JIT cold) has longer
const PLAN_MOST = 100, FIRST_PLAN_MOST = 200
let planned = 0
/** A result this late (seconds after bets close) is played inside the no-snap bound: checked for every roll at the
 *  rate rollRate gives it. (Later still, the longest rolls are played faster than the bound allows: see the report.) */
const LATE = 0.25
let fastest = { rate: 0, at: '' }

/** The most marble q's velocity changes from one 1/120 s to the next with the roll played rate times as fast (square
 *  to the board it may stop at once, as a marble lands), from the bar dropping to its slot. */
function snapOf(P: any, q: number, rate: number) {
  const h = rate / 240, K = Math.ceil(P.last / h) + 2, xs: number[][] = []
  for (let k = 0; k < K; k++) xs.push(rollLocal(P, q, k * h).toArray())
  let worst = 0, at = 0
  for (let k = 0; k + 4 < K; k += 2) {
    const v = (j: number, c: number) => (xs[j + 2][c] - xs[j][c]) * 120
    const down = (j: number) => Math.abs(xs[j][1] - ON_BOARD) < 1e-9, landing = down(k) !== down(k + 4)
    const d = Math.hypot(v(k + 2, 0) - v(k, 0), landing ? 0 : v(k + 2, 1) - v(k, 1), v(k + 2, 2) - v(k, 2))
    if (d > worst) { worst = d; at = k * h }
  }
  return { worst, at }
}

/** Every marble's centre in the roll P of n every dt from the bar starting to drop until a step past P.last (start-board
 *  coordinates): marble q's at sample k from xs[(k * n + q) * 3]. */
function centres(P: any, n: number, dt: number) {
  const K = Math.ceil(P.last / dt) + 2, xs = new Float64Array(K * n * 3), p = new THREE.Vector3()
  for (let k = 0; k < K; k++) for (let q = 0; q < n; q++) { rollLocal(P, q, k * dt, p); xs.set([p.x, p.y, p.z], (k * n + q) * 3) }
  return { xs, K }
}
/** As centres(), at the given times (sample k at times[k]). */
function centresAt(P: any, n: number, times: number[]) {
  const K = times.length, xs = new Float64Array(K * n * 3), p = new THREE.Vector3()
  for (let k = 0; k < K; k++) for (let q = 0; q < n; q++) { rollLocal(P, q, times[k], p); xs.set([p.x, p.y, p.z], (k * n + q) * 3) }
  return { xs, K }
}
/** The closest two marbles' centres come in centres()'s samples: how far apart, which two, and the sample. */
function closestOf(xs: Float64Array, K: number, n: number) {
  let best = { d: Infinity, i: -1, j: -1, k: -1 }
  for (let k = 0; k < K; k++) for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const a = (k * n + i) * 3, b = (k * n + j) * 3, d = Math.hypot(xs[a] - xs[b], xs[a + 1] - xs[b + 1], xs[a + 2] - xs[b + 2])
    if (d < best.d) best = { d, i, j, k }
  }
  return best
}
/** How far below its floor two marbles of the roll P of n come while at least one of them moves, in centres()'s
 *  samples (xs, K: dt apart, or at the times dt lists, centresAt()'s; tol: how much below 2R + GAP is let pass, for
 *  samples off the plan's grid), and where
 *  (short > 0: too close). The floor is 2R + GAP: a gap of GAP between their surfaces, whether the other is moving, waiting at its
 *  spot or in its slot. But a marble in its last APPROACH s before it is in its slot, beside a neighbour at rest in its
 *  own slot that the line-up puts closer than 2R + GAP, settles beside it: there the floor is their slots' spacing
 *  less 0.005. */
function gapOf(P: any, n: number, xs: Float64Array, K: number, dt: number | number[], tol: number) {
  let worst = { short: -Infinity, i: -1, j: -1, t: 0 }
  for (let k = 0; k < K; k++) for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const t = typeof dt === 'number' ? k * dt : dt[k], a = P.of[i], b = P.of[j], ma = t >= a.start && t < a.arrive, mb = t >= b.start && t < b.arrive
    if (!ma && !mb) continue
    const s = Math.hypot(a.slot.x - b.slot.x, a.slot.z - b.slot.z)
    const settles = s < 2 * MARBLE_R + GAP && ((ma && !mb && t >= b.arrive && t >= a.arrive - APPROACH) || (mb && !ma && t >= a.arrive && t >= b.arrive - APPROACH))
    const u = (k * n + i) * 3, v = (k * n + j) * 3, d = Math.hypot(xs[u] - xs[v], xs[u + 1] - xs[v + 1], xs[u + 2] - xs[v + 2])
    const short = (settles ? s - 0.005 : 2 * MARBLE_R + GAP - tol) - d
    if (short > worst.short) worst = { short, i, j, t }
  }
  return worst
}

/** Work out the roll of n marbles to slotOf on course and check it all through. Returns what it found worst. */
function check(course: any, n: number, slotOf: number[], at: string) {
  const t0 = performance.now(), P = rollPlan(course, n, slotOf), ms = performance.now() - t0
  const fail = (what: string) => { throw new Error(`${at}: ${what}`) }
  if (P.stuck) fail('a way that never clears')
  if (ms > (planned++ ? PLAN_MOST : FIRST_PLAN_MOST)) fail(`took ${ms.toFixed(1)} ms to work out`)
  // it fits the slot played at most RATE_MOST times as fast
  if (P.last / ROLL_SECONDS > RATE_MOST + 1e-9) fail(`over in ${P.last.toFixed(3)} s: ${(P.last / ROLL_SECONDS).toFixed(3)} times as fast as the clock`)
  // every marble's centre every H (start-board coordinates), how close two come, and the gap they keep (gapOf)
  const { xs, K } = centres(P, n, H), X = (k: number, q: number) => (k * n + q) * 3
  const { d: closest } = closestOf(xs, K, n), g = gapOf(P, n, xs, K, H, 0.002)
  if (g.short > 0) fail(`marbles ${g.i} and ${g.j} ${g.short.toFixed(4)} closer than they may be at ${g.t.toFixed(3)} s`)
  // in its slot at the end
  for (let q = 0; q < n; q++) {
    const m = P.of[q], end = xs.subarray(X(K - 1, q), X(K - 1, q) + 3)
    if (Math.hypot(end[0] - m.slot.x, end[1] - ON_BOARD, end[2] - m.slot.z) > 1e-9) fail(`marble ${q} not in its slot at the end`)
  }
  // no snaps: played as fast as any page plays it, on time (to fit the slot) or with its result LATE s late
  const rates = [Math.max(RATE_MOST, rollRate(P, 0, 0)), rollRate(P, LATE, ROLL_SECONDS - LATE)]
  if (rates[1] > fastest.rate) fastest = { rate: rates[1], at }
  let snap = 0
  for (const rate of rates) for (let q = 0; q < n; q++) {
    const w = snapOf(P, q, rate)
    snap = Math.max(snap, w.worst)
    if (w.worst > 0.5) fail(`marble ${q} snaps by ${w.worst.toFixed(3)} u/s at ${w.at.toFixed(3)} s, played ${rate.toFixed(3)} times as fast`)
  }
  // off the lip it flies like a throw: along the board it never slows by more than 0.5 u/s from one 1/120 s to the
  // next, nor below the slower of its speeds off the lip and on landing, and it falls faster at every moment
  for (let q = 0; q < n; q++) {
    const m = P.of[q], dt = 1 / 120, pts = span(m.release - dt, m.land + dt, dt).map((t) => rollLocal(P, q, t))
    const vel = (k: number) => pts[k + 1].clone().sub(pts[k]).divideScalar(dt), along = (k: number) => Math.hypot(vel(k).x, vel(k).z)
    const off = along(0), on = along(pts.length - 3), least = Math.min(off, on)
    for (let k = 1; k + 3 < pts.length; k++) {
      if (along(k) < along(k - 1) - 0.5) fail(`marble ${q} slows sharply in the air at ${(m.release + k * dt).toFixed(3)}`)
      if (along(k) < least - 0.02) fail(`marble ${q} goes slower in the air than off the lip or landing at ${(m.release + k * dt).toFixed(3)}`)
      if (-vel(k).y <= -vel(k - 1).y) fail(`marble ${q} stops falling faster at ${(m.release + k * dt).toFixed(3)}`)
    }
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
  return { ms, last: P.last, closest, snap, safe: P.safe }
}

/** Check every result for n marbles on a line-up; the worst found. */
function everyResult(track: string, seed: number, n: number, results = perms(n)) {
  const course = sim(track, seed, n).course
  let ms = 0, last = 0, closest = Infinity, snap = 0, safe = 0
  for (const slotOf of results) {
    const w = check(course, n, slotOf, `${track} ${seed} n ${n} [${slotOf}]`)
    ms = Math.max(ms, w.ms); last = Math.max(last, w.last); closest = Math.min(closest, w.closest); snap = Math.max(snap, w.snap); if (w.safe) safe++
  }
  console.log(`${track} ${seed} n ${n}: ${results.length} results; plans up to ${ms.toFixed(1)} ms, over by ${last.toFixed(2)} s, closest ${closest.toFixed(3)}, snap ${snap.toFixed(3)}, ${safe} to the last resort; fastest ${LATE} s late so far ${fastest.rate.toFixed(3)} (${fastest.at})`)
  return { ms, last }
}

it('the roll slot is the server\'s, and the most a roll is played faster to fit it', () => {
  expect(ROLL_SECONDS).toBe(5)
  expect(RATE_MOST).toBe(1.25)
})

it('every course has the ramp: 20° up from its lip over the back of the pen, a piece of the track with its rails, a steel bar and legs, and no START on it', () => {
  expect(THREE.MathUtils.radToDeg(RAMP.tilt)).toBeCloseTo(20, 9)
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
    // its parts: the board's own floor and rail materials, a steel bar and legs
    const meshes: any[] = []
    T.group.traverse((o: any) => o.isMesh && meshes.push(o))
    expect(meshes.some((o) => o.material.map?.image === c.matBoard.map.image), 'a floor of the track board').toBe(true)
    expect(meshes.filter((o) => o.material === c.matRail).length, 'a rail along each side').toBeGreaterThanOrEqual(2)
    expect(T.bar.isMesh && T.bar.material === c.matSteel, 'the steel bar').toBe(true)
    expect(meshes).toContain(T.bar)
    // nothing painted on it: START stays on its own block behind the pen
    expect(meshes.find((o) => o.name === 'ramp sign'), 'no START painted on the ramp').toBeUndefined()
    c.root.updateMatrixWorld(true)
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

it('the bar, whole (no roll), drops into its slot as the roll starts, and stays down', () => {
  for (const f of [...fields()].slice(0, 6)) {
    const T = f.course.ramp, y = (s: number) => (poseRamp(f.course, s), T.bar.position.y)
    expect(y(-Infinity)).toBe(T.barY)
    expect(y(0)).toBe(T.barY)
    let prev = y(0)
    for (const s of span(0.01, 0.2, 0.01)) { expect(y(s)).toBeLessThan(prev); prev = y(s) }
    for (const s of [0.2, 1, ROLL_SECONDS, Infinity]) expect(y(s)).toBeCloseTo(T.barDown, 12)
  }
})

it('the bar is in a piece for each lane, edge to edge, the same steel: all up, it is the whole bar', () => {
  for (const f of [...fields()].filter((f) => f.seed === 1)) {
    const T = f.course.ramp, pieces = barPieces(f.course, f.n), half = T.bar.geometry.parameters.height / 2
    expect(pieces.length).toBe(f.n)
    let x = -half
    pieces.forEach((piece: any, q: number) => {
      const w = piece.geometry.parameters.height, at = `${f.track} n ${f.n}: piece ${q}`
      expect(piece.position.x - w / 2, at).toBeCloseTo(x, 12) // (meeting the one before)
      expect(piece.material, at).toBe(T.bar.material)
      expect(piece.geometry.parameters.radiusTop, at).toBe(T.bar.geometry.parameters.radiusTop)
      expect([piece.position.z, piece.rotation.z], at).toEqual([T.bar.position.z, T.bar.rotation.z])
      // its marble's lane, a marble wide, in it
      const lane = onRamp(f.course, waitSpot(f.course, f.n, q)).x
      expect(lane - MARBLE_R, at).toBeGreaterThan(x)
      expect(lane + MARBLE_R, at).toBeLessThan(x + w)
      x += w
    })
    expect(x).toBeCloseTo(half, 12)
  }
})

it('every marble not yet let go has its piece of the bar up in front of it, and a piece drops only as its marble is let go (the brief\'s rolls, every 0.05 s)', () => {
  for (const f of fields()) {
    const T = f.course.ramp, pieces = barPieces(f.course, f.n)
    for (const slotOf of results(f)) {
      const P = rollPlan(f.course, f.n, slotOf)
      for (const s of span(0, P.last, 0.05)) {
        poseRamp(f.course, s, P)
        for (let q = 0; q < f.n; q++) {
          const m = P.of[q], at = `${f.track} ${f.seed} n ${f.n} [${slotOf}] at ${s.toFixed(2)}: marble ${q}`, up = pieces[q].position.y === T.barY
          const waiting = rollPose(f.course, f.n, slotOf, q, s).distanceTo(waitSpot(f.course, f.n, q)) < 1e-12
          if (s < m.drop) expect(up && waiting && pieces[q].visible && !T.bar.visible, at).toBe(true) // (held: piece up, it at its spot)
          if (!up) expect(s, at).toBeGreaterThanOrEqual(m.drop) // (a piece drops only once its marble is let go)
          if (waiting) expect(s, at).toBeLessThanOrEqual(m.drop + 0.05 + 1e-9) // (and it goes as its piece drops)
        }
      }
    }
    poseRamp(f.course, -Infinity)
  }
}, 900_000)

// Every result of seven marbles, on line-ups with two marbles behind the gate row (the first three of the five seen in
// 300 drawn per track: the case where one may have to pass the other's slot) and on three drawn from seeds not
// looked at.
for (const [track, seed] of [['medium', 48], ['long', 26], ['medium', 163], ['short', 901], ['medium', 902], ['long', 903]] as [string, number][]) {
  it(`every result of seven on ${track} ${seed}: clear all the way, in place, fits the slot, speeding up down the ramp, no snaps, worked out in ${PLAN_MOST} ms`, () => {
    if (seed < 900) expect(sim(track, seed).course.layout(7).slots.filter((p: any) => p.z > -0.9).length).toBe(2)
    everyResult(track, seed, 7)
  }, 600_000)
}

it('every result of two to six marbles, on a line-up of each track drawn from seeds not looked at', () => {
  for (const [track, seed] of [['short', 911], ['medium', 912], ['long', 913]] as [string, number][]) for (let n = 2; n <= 6; n++) everyResult(track, seed, n)
}, 600_000)

// The last resort (rollPlan's safe plan): each marble in turn in an order that keeps every way off the slots filled
// before it, bent as much as it takes to leave its spot straight down the ramp. It is what rollPlan falls back to when
// the greedy plan leaves a marble without a way, so it must work for every result.
/** Check a last-resort roll: marked so, no marble stuck, every one in its own slot by P.last, and the gap kept (gapOf,
 *  every 1/240 s). */
function checkSafe(course: any, n: number, slotOf: number[], P: any, at: string) {
  const fail = (what: string) => { throw new Error(`${at}: ${what}`) }
  if (!P.safe) fail('not the last resort')
  if (P.last > ROLL_SECONDS * RATE_MOST) fail(`over in ${P.last.toFixed(3)} s: more than ${RATE_MOST} times as fast as the clock`)
  if (P.stuck || !Number.isFinite(P.last)) fail('a way that never clears')
  const slots = course.layout(n).slots
  for (let q = 0; q < n; q++) {
    const m = P.of[q], p = rollLocal(P, q, P.last - 1e-9)
    if (m.slot !== slots[slotOf[q]]) fail(`marble ${q} goes to the wrong slot`)
    if (Math.hypot(p.x - m.slot.x, p.y - ON_BOARD, p.z - m.slot.z) > 1e-6) fail(`marble ${q} not in its slot at the end`)
  }
  const { xs, K } = centres(P, n, 1 / 240), g = gapOf(P, n, xs, K, 1 / 240, 0.002)
  if (g.short > 0) fail(`marbles ${g.i} and ${g.j} ${g.short.toFixed(5)} closer than they may be at ${g.t.toFixed(3)} s`)
  return closestOf(xs, K, n).d
}

// (on the three line-ups with two marbles behind the gate row above: the first three of the five seen in 300 drawn per
// track; the greedy plan is never the last resort for any result on them, so it is checked here on its own)
for (const [track, seed] of [['long', 26], ['medium', 48], ['medium', 163]] as [string, number][]) {
  it(`the last-resort roll works for every result of seven on ${track} ${seed}`, () => {
    const course = sim(track, seed).course
    let closest = Infinity, last = 0
    for (const slotOf of perms(7)) {
      const P = rollPlan(course, 7, slotOf, { safe: true })
      closest = Math.min(closest, checkSafe(course, 7, slotOf, P, `${track} ${seed} [${slotOf}]`))
      last = Math.max(last, P.last)
    }
    console.log(`last resort ${track} ${seed}: closest ${closest.toFixed(4)}, over by ${last.toFixed(2)} s`)
  }, 300_000)
}

it('the planner falls back to the last resort when the greedy plan is stuck', () => {
  // (two of the line-ups with two marbles behind the gate row; on them the full greedy plan never falls back, for
  // any result)
  for (const [track, seed] of [['long', 26], ['medium', 48]] as [string, number][]) {
    const course = sim(track, seed).course
    for (const slotOf of drawn(7, 40, seed)) {
      const P = rollPlan(course, 7, slotOf, { greedyTries: 0 })
      checkSafe(course, 7, slotOf, P, `${track} ${seed} [${slotOf}]`)
      // (the greedy plan of the same result is kept apart, and is not the last resort)
      expect(rollPlan(course, 7, slotOf).safe, `${track} ${seed} [${slotOf}]`).toBe(false)
    }
  }
}, 120_000)

it('the planner falls back to the last resort when greedy ran and still left a marble stuck (one try on long 26)', () => {
  const course = sim('long', 26).course, slotOf = [0, 1, 3, 4, 6, 5, 2]
  // (found by searching every result of seven on long 26 in perms() order with { greedyTries: 1 }: the first whose
  // single greedy plan leaves a marble without a way; 235 of the 5040 do, and none with the full greedy plan)
  checkSafe(course, 7, slotOf, rollPlan(course, 7, slotOf, { greedyTries: 1 }), `long 26 [${slotOf}]`)
}, 60_000)

it('the last resort\'s order exists for every result (every track, seeds 1..10, two to seven marbles): no way passes a slot filled before it', () => {
  let results = 0
  for (const f of fields()) for (const slotOf of perms(f.n)) {
    const o = lastResortOrder(f.course, f.n, slotOf)
    results++
    if (o.forced) throw new Error(`${f.track} ${f.seed} n ${f.n} [${slotOf}]: no order`)
    const q = o.ways.findIndex((w: any) => !w.clear)
    if (q >= 0) throw new Error(`${f.track} ${f.seed} n ${f.n} [${slotOf}]: marble ${q}'s way does not keep clear of the other spots and bar pieces`)
  }
  expect(results).toBe(Object.keys(TRACKS).length * 10 * (2 + 6 + 24 + 120 + 720 + 5040))
}, 300_000)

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

/** Every result of seven on the two line-ups with two marbles behind the gate row that the S-curves are counted on
 *  (medium 48 and long 26: the first of the five seen in 300 drawn per track on each of those tracks),
 *  planned once (the first time it is asked for) and kept: for each, its field, every roll's P.last, how many rolls
 *  have a marble on an S-curve (sCurve in src/scenes/pour.js: more than a marble's width across, most of it after the
 *  lip), and the
 *  first 60 results with a way bent the most (rank 5 or more: leaving straight down the ramp). */
let sevensKept: { f: Field; lasts: number[]; curves: number; bent: number[][] }[] | null = null
function sevens() {
  sevensKept ??= ([['medium', 48], ['long', 26]] as [string, number][]).map(([track, seed]) => {
    const sm = sim(track, seed), f = { track, seed, n: 7, course: sm.course, slots: sm.slots }, lasts: number[] = [], bent: number[][] = []
    let curves = 0
    for (const so of perms(7)) {
      const P = rollPlan(f.course, 7, so)
      lasts.push(P.last)
      if (P.marbles.some(sCurve)) curves++
      if (bent.length < 60 && P.marbles.some((m: any) => m.rank >= 5)) bent.push(so)
    }
    return { f, lasts, curves, bent }
  })
  return sevensKept
}
/** Fields with two marbles behind the gate row: the first 60 of their results with a way bent the most, and 10 drawn
 *  results forced to the last resort ({ greedyTries: 0 }). */
function* fallbacks(): Generator<[Field, number[][], any?]> {
  for (const { f, bent } of sevens()) { yield [f, bent]; yield [f, drawn(7, 10, f.seed), { greedyTries: 0 }] }
}

it('marbles keep a visible gap: GAP between their surfaces whenever one moves, but a marble settling beside its neighbour in the line-up (the brief\'s rolls and rolls with ways bent the most, every 1/240 s)', () => {
  expect([GAP, APPROACH]).toEqual([0.06, 0.6])
  let worst = -Infinity, where = '', rolls = 0
  const sets = function* (): Generator<[Field, number[][], any?]> { for (const f of fields()) yield [f, results(f)]; yield* fallbacks() }
  for (const [f, list, opts] of sets()) for (const slotOf of list) {
    const P = rollPlan(f.course, f.n, slotOf, opts), { xs, K } = centres(P, f.n, 1 / 240), g = gapOf(P, f.n, xs, K, 1 / 240, 0.002)
    rolls++
    if (g.short > worst) { worst = g.short; where = `${f.track} ${f.seed} n ${f.n} [${slotOf}]: ${g.i} and ${g.j} at ${g.t.toFixed(3)} s` }
  }
  console.log(`gap: ${rolls} rolls, closest to the floor ${(-worst).toFixed(4)} over it (${where})`)
  expect(worst, where).toBeLessThanOrEqual(0)
}, 300_000)

it('the gap holds right up to the edge of a marble\'s last APPROACH: every marble\'s last 1/120 s before it, every 1/3840 s (the brief\'s rolls; short 9 n 7 [1,0,6,3,5,4,2] and [0,6,5,3,4,1,2] came under it there)', () => {
  // The planner matches ways every 1/120 s, and the bound beside a neighbour at rest (the slots' spacing) may only
  // stand for a 1/120 s that is all inside the last APPROACH: the one just before its edge is held to 2R + GAP.
  const edge = (P: any) => P.of.flatMap((m: any) => span(0, 1, 1 / 32).map((u) => m.arrive - APPROACH - u / 120))
  const short9 = sim('short', 9, 7).course
  for (const slotOf of [[1, 0, 6, 3, 5, 4, 2], [0, 6, 5, 3, 4, 1, 2]]) {
    const P = rollPlan(short9, 7, slotOf), times = edge(P), { xs, K } = centresAt(P, 7, times), g = gapOf(P, 7, xs, K, times, 0.002)
    expect(g.short, `short 9 n 7 [${slotOf}]: ${g.i} and ${g.j} at ${g.t.toFixed(4)} s`).toBeLessThanOrEqual(0)
  }
  let worst = -Infinity, where = '', rolls = 0
  for (const f of fields()) for (const slotOf of results(f)) {
    const P = rollPlan(f.course, f.n, slotOf), times = edge(P), { xs, K } = centresAt(P, f.n, times), g = gapOf(P, f.n, xs, K, times, 0.002)
    rolls++
    if (g.short > worst) { worst = g.short; where = `${f.track} ${f.seed} n ${f.n} [${slotOf}]: ${g.i} and ${g.j} at ${g.t.toFixed(4)} s` }
  }
  console.log(`gap at the APPROACH edge: ${rolls} rolls, closest to the floor ${(-worst).toFixed(4)} over it (${where})`)
  expect(worst, where).toBeLessThanOrEqual(0)
}, 300_000)

it('few S-curves: at most 1 roll of seven in 10 has a marble going more than a marble\'s width across, most of it after the lip (sCurve; every result on medium 48 and long 26)', () => {
  const all = sevens(), share = all.reduce((s, x) => s + x.curves, 0) / all.reduce((s, x) => s + x.lasts.length, 0)
  console.log(`S-curves: ${all.map((x) => `${x.f.track} ${x.f.seed} ${(100 * x.curves / x.lasts.length).toFixed(1)}%`).join(', ')}; all ${(100 * share).toFixed(1)}%`)
  expect(share).toBeLessThanOrEqual(0.1)
}, 300_000)

it('rolls fit the slot: 99 in 100 are over inside ROLL_SECONDS unhurried, and none needs more than RATE_MOST (every result on medium 48 and long 26)', () => {
  const lasts = sevens().flatMap((x) => x.lasts).sort((a, b) => a - b)
  const p99 = lasts[Math.min(lasts.length - 1, Math.floor(0.99 * lasts.length))], max = lasts[lasts.length - 1]
  console.log(`last: p99 ${p99.toFixed(2)} s, max ${max.toFixed(2)} s`)
  expect(p99).toBeLessThanOrEqual(ROLL_SECONDS)
  expect(max).toBeLessThanOrEqual(ROLL_SECONDS * RATE_MOST)
}, 300_000)

it('no marble passes through the ramp, its rails, bar or legs, the board, its rails, the gate, the back rail or the START block (the brief\'s rolls, and rolls with ways bent the most)', () => {
  let worst = Infinity, where = '', near = 0
  const sets = function* (): Generator<[Field, number[][], any?]> { for (const f of fields()) yield [f, results(f)]; yield* fallbacks() }
  for (const [f, list, opts] of sets()) {
    barPieces(f.course, f.n)
    const { ramp, board } = startMeshes(f.course)
    expect(ramp.length).toBeGreaterThanOrEqual(8)
    expect(board.length).toBeGreaterThanOrEqual(6) // the floor, two rails, the back rail, the START block, the gate
    f.course.root.updateMatrixWorld(true)
    const placed = (list: any[]) => list.map(({ o, box }) => ({ o, box, inv: o.matrixWorld.clone().invert(), world: new THREE.Box3().setFromObject(o, true) }))
    const fixed: any[] = placed(board), p = new THREE.Vector3(), seg = f.course.startSeg
    for (const slotOf of list) {
      const P = rollPlan(f.course, f.n, slotOf, opts), cache = new Map<string, any[]>()
      for (const s of span(0, P.last, 1 / 120)) {
        // (the ramp's parts as they are posed then: the bar's pieces move only while they drop)
        poseRamp(f.course, s, P)
        const key = barPieces(f.course, f.n).map((b: any) => b.position.y).join()
        let rampParts = cache.get(key)
        if (!rampParts) { f.course.ramp.group.updateMatrixWorld(true); cache.set(key, rampParts = placed(ramp.filter(({ o }: any) => o.visible && (o.parent?.visible ?? true)))) }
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
    const c = sim(track, seed).course
    barPieces(c, 7)
    const { ramp } = startMeshes(c), mine = new Set(ramp.map((m) => m.o))
    // (the bar whole, or in its pieces, all let go together)
    const whole = (s: number) => poseRamp(c, s), inPieces = (s: number) => poseRamp(c, s, { of: Array.from({ length: 7 }, () => ({ drop: 0 })) })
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
    for (const pose of [whole, inPieces]) for (const s of [-Infinity, 0.1, 1, Infinity]) {
      pose(s)
      check(`${s} s into the roll`)
    }
    // its own parts: the bar (whole and in pieces) and its rods, up or dropped, clear of the ramp's floor and rails
    const bar: any[] = []
    c.ramp.bar.traverse((o: any) => o.isMesh && bar.push(o))
    for (const piece of barPieces(c, 7)) piece.traverse((o: any) => o.isMesh && bar.push(o))
    const parts = ramp.filter(({ o }) => !bar.includes(o) && c.ramp.group.getObjectById(o.id))
    for (const pose of [whole, inPieces]) for (const s of [-Infinity, 0.05, 0.15, 1]) {
      pose(s)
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
