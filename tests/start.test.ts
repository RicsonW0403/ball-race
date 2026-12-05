// How the start is shown: off the gate, while the pack is on the run-up, the chase camera frames the whole pack on
// a phone, the standings hold the gate order, and nobody is called the new leader over a few millimetres.

import { expect, it } from 'vitest'
// @ts-expect-error no types for three
import * as THREE from 'three'
import { TRACKS } from '../server/courses.ts'
// @ts-expect-error plain JS module
import { drawCourse, F, RaceSim, REC_DT } from '../src/sim/core.js'
// @ts-expect-error plain JS module
import { MARBLE_R } from '../src/track.js'
// @ts-expect-error plain JS module
import { rng } from '../src/rng.js'
// @ts-expect-error plain JS module
import { barPieces, clearRamp, poseRamp, rollPlan, rollPose, waitSpot } from '../src/scenes/pour.js'
// @ts-expect-error plain JS module
import { chaseOffset, followCamera, introView, LEAD_CALLS_FROM, LeadCalls, StartPhase, standings, startView } from '../src/scenes/start.js'

/** Race a drawn course for `seconds` (or to the end) and return the course and the recorded frames. */
async function race(track: string, seed: number, seconds = Infinity) {
  const sim = new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track })
  const keep = setInterval(() => {}, 1000) // (the sim yields through a MessageChannel that doesn't hold the process open)
  await sim.run({ sliceMs: 0, shouldStop: () => sim.sim.frames.length * REC_DT > seconds })
  clearInterval(keep)
  const at = (f: Float32Array) => Array.from({ length: f.length / F }, (_, i) => new THREE.Vector3(f[i * F], f[i * F + 1], f[i * F + 2]))
  return { course: sim.course, frames: (sim.sim.frames as Float32Array[]).map(at) }
}

/** Where every marble's sides land on screen (NDC x), seen from pos looking at target. */
function onScreen(camera: any, pos: any, target: any, marbles: any[], right: any) {
  camera.position.copy(pos)
  camera.lookAt(target)
  camera.updateMatrixWorld()
  return marbles.flatMap((p) => [-1, 1].map((s) => p.clone().addScaledVector(right, s * MARBLE_R).project(camera)))
}

it('the chase camera shows the whole pack from GO to the first piece: the countdown view swings round to it without losing a marble', async () => {
  for (const [w, h, fov] of [[390, 844, 62], [360, 640, 62], [844, 390, 48], [1280, 800, 48]]) {
    const camera = new THREE.PerspectiveCamera(fov, w / h, 0.05, 200) // the race camera (portrait: 62°, landscape: 48°)
    for (const track of Object.keys(TRACKS)) for (const seed of [1, 2]) for (const sway of [0, 2.5, 4.5]) {
      const { course, frames } = await race(track, seed, 2)
      const fwd = course.startSeg.fwd, right = course.startSeg.right, runUp = course.segments[1].startDist
      // the countdown view at GO, then eased toward the start view every frame, as the scene does
      const intro = introView(course, camera, false, sway)
      const cam = { target: intro.target.clone(), pos: intro.target.clone().add(intro.offset) }
      const k = 1 - Math.exp(-REC_DT * 3.2)
      let f = 1, checked = 0
      for (; f < frames.length; f++) {
        const marbles = frames[f]
        const v = startView(course, marbles, fwd, camera)
        followCamera(cam, v.target, v.offset, k, true)
        for (const p of onScreen(camera, cam.pos, cam.target, marbles, right)) {
          const at = `${w}x${h} ${track} seed ${seed} sway ${sway} at ${(f * REC_DT).toFixed(2)} s`
          expect(Math.abs(p.x), at).toBeLessThan(1)
          expect(Math.abs(p.y), at).toBeLessThan(1)
          expect(p.z, at).toBeLessThan(1)
        }
        checked++
        if (Math.max(...marbles.map((p: any) => course.progress(p))) >= runUp) break
      }
      expect(checked, `${w}x${h} ${track} seed ${seed}`).toBeGreaterThan(60) // (the run-up lasts past 1 s)
      if (w > h) continue
      // on a phone, at the first piece, where the fan has spread the pack, the plain chase framing aimed at its centre does not fit it
      const marbles = frames[f]
      const plain = onScreen(camera, v0(marbles, course, fwd).add(chaseOffset(fwd, camera.aspect)), v0(marbles, course, fwd), marbles, right)
      expect(plain.some((p: any) => Math.abs(p.x) > 1), `${w}x${h} ${track} seed ${seed}`).toBe(true)
    }
  }
})
const v0 = (marbles: any[], course: any, fwd: any) => startView(course, marbles, fwd, new THREE.PerspectiveCamera(62, 0.5, 0.05, 200)).target.clone()

it('in landscape the start view is the plain chase view: the pack already fits', async () => {
  const { course, frames } = await race('short', 3, 1.1)
  for (const [w, h] of [[844, 390], [1280, 800]]) {
    const v = startView(course, frames[60], course.startSeg.fwd, new THREE.PerspectiveCamera(48, w / h, 0.05, 200))
    expect(v.zoom).toBe(1)
  }
})

/** Replay a race at 60 Hz as the scene does: progress per marble, the start phase, the standings and lead calls. */
function commentary(course: any, frames: any[][]) {
  const start = new StartPhase(course.segments[1].startDist), calls = new LeadCalls()
  const out: { t: number; hold: boolean; order: number[]; byProgress: number[]; lead: number; call: boolean }[] = []
  frames.forEach((ps, f) => {
    const t = f * REC_DT
    const marbles = ps.map((p, i) => ({ def: { no: i + 1 }, place: i + 1, progress: course.progress(p), finished: false }))
    const hold = start.update(marbles, t)
    const order = standings(marbles, hold).map((m: any) => m.def.no)
    out.push({ t, hold, order, byProgress: standings(marbles, false).map((m: any) => m.def.no), lead: Math.max(...marbles.map((m) => m.progress)), call: calls.update(t, order[0], start.callsOpen(t)) })
  })
  return out
}

it('off the gate the standings hold the gate order until the leader reaches the first piece, and nobody is called the new leader', async () => {
  let reordered = 0
  for (const track of Object.keys(TRACKS)) for (const seed of [1, 2, 3]) {
    const at = `${track} seed ${seed}`
    const { course, frames } = await race(track, seed, 6)
    const log = commentary(course, frames), runUp = course.segments[1].startDist
    expect(log.filter((e) => e.call && e.t < LEAD_CALLS_FROM), at).toEqual([])
    // the same condition as the camera's start view: before the drift is in and while the leader is on the run-up
    for (const e of log) expect(e.hold, `${at} at ${e.t.toFixed(2)} s`).toBe(e.t < LEAD_CALLS_FROM && log.slice(0, log.indexOf(e) + 1).every((x) => x.lead < runUp))
    for (const e of log.filter((e) => e.hold)) expect(e.order, at).toEqual([1, 2, 3, 4, 5, 6, 7])
    // at 1 s (over halfway down the run-up at the launch speed) the hold still keeps the gate order, which by
    // progress some fields have already lost (a marble a row back, or the pace knocked about off the gate)
    const e1 = log[Math.round(1 / REC_DT)]
    expect(e1.lead, at).toBeLessThan(runUp)
    expect(e1.hold, at).toBe(true)
    if (e1.byProgress.join() !== '1,2,3,4,5,6,7') reordered++
    expect(log.at(-1)!.hold, at).toBe(false) // over by 6 s
  }
  expect(reordered).toBeGreaterThan(0)
})

// The race lists its marbles in finishing order, and a pile's front row leaves the gate exactly level: a tie must
// not fall back to that order, or the standings would give the result away.
it('marbles exactly level are listed by number, never in finishing order', () => {
  const m = (no: number, place: number, progress: number, finished = false) => ({ def: { no }, place, progress, finished })
  const field = [m(5, 1, 3), m(2, 2, 3), m(7, 3, 3.5), m(4, 4, 3), m(1, 5, 2)] // in finishing order
  expect(standings(field, false).map((x: any) => x.def.no)).toEqual([7, 2, 4, 5, 1])
  expect(standings(field, true).map((x: any) => x.def.no)).toEqual([1, 2, 4, 5, 7]) // level: gate order
  const done = [m(5, 1, 0, true), m(2, 2, 9), m(7, 3, 0, true)]
  expect(standings(done, false).map((x: any) => x.def.no)).toEqual([5, 7, 2]) // finishers first, by place
})

it('lead changes are still called once the race has opened up', async () => {
  const { course, frames } = await race('short', 4)
  expect(commentary(course, frames).filter((e) => e.call).length).toBeGreaterThan(0)
})

// Where the betting panel leaves the screen free (free, px: left, right, top, bottom; measured in the browser): above
// the sheet on a phone (it is taller with Correct result picked), beside the panel in landscape, below the top bar.
// Once bets close the panel is put away and the roll has all of the screen below the top bar and above the strip along
// the bottom that captions keep to over the roll (rollFree; CAPTION_STRIP in src/scenes/race.js). The least a marble's
// width on screen may be (px): waiting behind the bar while bets are open (wait), and rolling down the ramp into its
// slot after (roll).
const BETTING = [
  { w: 390, h: 844, fov: 62, free: [0, 390, 54, 344], wait: 16, roll: 22 },
  { w: 390, h: 844, fov: 62, free: [0, 390, 54, 279], wait: 16, roll: 22 }, // (Correct result)
  // (the pen and all of the ramp behind it, seen three-quarters, fill the 151 px between the top bar and the sheet:
  // 11.5; on so small a screen betting goes through the list on the sheet, which names every marble)
  { w: 360, h: 640, fov: 62, free: [0, 360, 54, 205], wait: 11, roll: 15 },
  { w: 844, h: 390, fov: 48, free: [0, 506, 54, 390], wait: 27, roll: 27 },
  { w: 1280, h: 800, fov: 48, free: [0, 860, 54, 800], wait: 47, roll: 47 },
]
const CAPTION_STRIP = 30
const rollFree = (w: number, h: number) => [0, w, 54, h - CAPTION_STRIP]
/** What of the race HUD is up (px: left, right, top, bottom; measured in the browser): while bets are open, none of it;
 *  over the roll, the caption in its strip ("Bets are closed!": 26 px high, 4 px up, sliding 8 px as it shows); the
 *  standings, the timer and the name tags only from the countdown. */
const hudUp = (w: number, h: number, phase: 'wait' | 'roll') => (phase === 'roll' ? [[0, w, h - CAPTION_STRIP, h + 4]] : [])
const ndc = (w: number, h: number, [l, r, t, b]: number[]) => ({ left: (l / w) * 2 - 1, right: (r / w) * 2 - 1, top: 1 - (t / h) * 2, bottom: 1 - (b / h) * 2 })
const BET = 15
/** One sway of the betting view (its clock t, s), a quarter second apart: it swings sin(0.35 t). */
const SWAY = Array.from({ length: Math.ceil((2 * Math.PI) / 0.35 / 0.25) }, (_, k) => k * 0.25)

/** The betting window and the roll after it, every dt: the view's sway (its clock starts as the round is staged),
 *  the roll's clock (-Infinity while bets are open) and where every marble is (number order), for the result slotOf. */
function betAndRoll(course: any, n: number, slotOf: number[], dt: number) {
  const out: { t: number; s: number; at: any[] }[] = [], last = rollPlan(course, n, slotOf).last
  for (let t = 0; t <= BET + last + 0.3 + 1e-9; t += dt) {
    const s = t < BET ? -Infinity : t - BET
    out.push({ t, s, at: slotOf.map((_, q) => (s === -Infinity ? waitSpot(course, n, q) : rollPose(course, n, slotOf, q, s))) })
  }
  return out
}
/** The reversed result, and one drawn. */
const resultsOf = (n: number, seed: number) => {
  const p = Array.from({ length: n }, (_, q) => q), r = rng(seed * 13 + n)
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]] }
  return [Array.from({ length: n }, (_, q) => n - 1 - q), p]
}

/** Whether o and everything it hangs from are shown. */
const shown = (o: any) => { for (; o; o = o.parent) if (!o.visible) return false; return true }

/** The corners of every mesh under obj (its geometry's box, posed as it is now), in world coordinates. */
function corners(obj: any) {
  obj.updateMatrixWorld(true)
  const out: any[] = []
  obj.traverse((o: any) => {
    if (!o.isMesh) return
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox()
    const b = o.geometry.boundingBox
    for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) out.push(new THREE.Vector3(x, y, z).applyMatrix4(o.matrixWorld))
  })
  return out
}

/** The pen's corners on the start board: rail to rail, from the gate to the back rail. */
function penCorners(course: any) {
  const P = course.startPen(), s = course.startSeg, inv = s.quat.clone().invert()
  const c = P.center.clone().sub(s.origin).applyQuaternion(inv)
  const out: any[] = []
  for (const x of [-P.halfWidth, P.halfWidth]) for (const z of [c.z - P.depth / 2, c.z + P.depth / 2]) out.push(new THREE.Vector3(x, 0, z).applyQuaternion(s.quat).add(s.origin))
  return out
}

/** Pose the camera as the view v has it; its right and up. */
function look(camera: any, v: any) {
  camera.position.copy(v.target).add(v.offset)
  camera.lookAt(v.target)
  camera.updateMatrixWorld()
  return { right: new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0), up: new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1) }
}

/** The ramp's surface normal (square to its floor, up out of it), in world coordinates. */
const rampNormal = (course: any) => new THREE.Vector3(0, 1, 0).applyQuaternion(course.ramp.group.getWorldQuaternion(new THREE.Quaternion()))

// Face-on, a ramp reads as an upright board (the spike's fault): the betting view, and the roll's after it, look at
// it from well off its normal (from above the gate), and from its top side, where the marbles are. While bets are open
// the view is also turned three-quarters, 20° or more off the ramp's centre line (seen from above, its way down the
// board), so one side rail and the frame under its top show the slope.
it('the betting view shows the ramp as a slope', () => {
  for (const { w, h, fov, free } of BETTING) {
    const camera = new THREE.PerspectiveCamera(fov, w / h, 0.05, 200)
    for (const track of Object.keys(TRACKS)) for (const seed of [1, 2]) for (const n of [2, 3, 7]) {
      const sim = new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track, n })
      const normal = rampNormal(sim.course), line = sim.course.startSeg.fwd.clone().setY(0).normalize()
      for (const [phase, rect] of [['betting', free], ['the roll', rollFree(w, h)]] as const) for (const t of SWAY) {
        const v = introView(sim.course, camera, true, t, sim.slots, ndc(w, h, rect), phase === 'the roll')
        const deg = THREE.MathUtils.radToDeg(v.offset.clone().normalize().angleTo(normal))
        const at = `${w}x${h} (free ${rect}) ${track} seed ${seed} n ${n}, ${phase}, sway at ${t} s`
        expect(deg, `${at}: the view off the ramp's normal, degrees`).toBeGreaterThanOrEqual(25)
        expect(deg, `${at}: the view off the ramp's normal, degrees`).toBeLessThan(90)
        if (phase === 'betting') expect(THREE.MathUtils.radToDeg(v.offset.clone().setY(0).normalize().angleTo(line)), `${at}: the view off the ramp's centre line, degrees`).toBeGreaterThanOrEqual(20)
      }
    }
  }
})

it('waiting marbles are at least 16 px on a 390×844 phone', () => {
  for (const { w, h, fov, free } of BETTING.filter((b) => b.w === 390 && b.h === 844)) {
    const camera = new THREE.PerspectiveCamera(fov, w / h, 0.05, 200)
    for (const track of Object.keys(TRACKS)) for (const seed of [1, 2]) for (const n of [2, 3, 7]) {
      const sim = new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track, n })
      for (const t of SWAY) {
        const { right } = look(camera, introView(sim.course, camera, true, t, sim.slots, ndc(w, h, free)))
        for (let q = 0; q < n; q++) {
          const p = waitSpot(sim.course, n, q)
          const a = p.clone().addScaledVector(right, -MARBLE_R).project(camera), b = p.clone().addScaledVector(right, MARBLE_R).project(camera)
          expect(((b.x - a.x) / 2) * w, `(free ${free}) ${track} seed ${seed} n ${n} sway at ${t} s: marble ${q}'s width, px`).toBeGreaterThanOrEqual(16)
        }
      }
    }
  }
})

it('the betting view shows the ramp, its legs and the pen (rail to rail, gate to back rail) in the part of the screen the panel leaves free, through betting; and the roll\'s, every marble on screen', () => {
  for (const { w, h, fov, free, wait, roll } of BETTING) {
    const camera = new THREE.PerspectiveCamera(fov, w / h, 0.05, 200)
    const inside = (q: any, rect: any, where: string) => {
      expect(q.x, where).toBeGreaterThanOrEqual(rect.left)
      expect(q.x, where).toBeLessThanOrEqual(rect.right)
      expect(q.y, where).toBeGreaterThanOrEqual(rect.bottom)
      expect(q.y, where).toBeLessThanOrEqual(rect.top)
      expect(q.z, where).toBeLessThan(1)
    }
    for (const track of Object.keys(TRACKS)) for (const seed of [1, 2]) for (const n of [2, 3, 7]) {
      const sim = new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track, n })
      const at = `${w}x${h} (free ${free}) ${track} seed ${seed} n ${n}`
      const pen = penCorners(sim.course)
      const smallest = { wait: Infinity, roll: Infinity }
      for (const slotOf of resultsOf(n, seed)) for (const { t, s, at: marbles } of betAndRoll(sim.course, n, slotOf, 0.25)) {
        const phase = s === -Infinity ? 'wait' : 'roll', rect = ndc(w, h, phase === 'wait' ? free : rollFree(w, h))
        const { right, up } = look(camera, introView(sim.course, camera, true, t, sim.slots, rect, phase === 'roll'))
        // the ramp, its bar as it is then, and its legs
        poseRamp(sim.course, s, s === -Infinity ? null : rollPlan(sim.course, n, slotOf)) // (the whole bar, or its pieces in the roll)
        for (const g of [sim.course.ramp.group, sim.course.ramp.legs]) for (const p of corners(g)) inside(p.clone().project(camera), rect, `${at} at ${t} s: the ramp (${g.name})`)
        for (const p of pen) inside(p.clone().project(camera), rect, `${at} at ${t} s: the pen`)
        for (let i = 0; i < n; i++) {
          const p = marbles[i]
          for (const [sx, sy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const q = p.clone().addScaledVector(right, sx * MARBLE_R).addScaledVector(up, sy * MARBLE_R).project(camera)
            inside(q, rect, `${at} marble ${i} at ${t} s: (${q.x.toFixed(3)}, ${q.y.toFixed(3)})`)
          }
          const a = p.clone().addScaledVector(right, -MARBLE_R).project(camera), b = p.clone().addScaledVector(right, MARBLE_R).project(camera)
          smallest[phase] = Math.min(smallest[phase], ((b.x - a.x) / 2) * w)
          // and none of the HUD up then is over it (its box on screen, px)
          const c = p.clone().project(camera), cx = ((c.x + 1) / 2) * w, cy = ((1 - c.y) / 2) * h, r = ((b.x - a.x) / 2) * w / 2
          for (const [left, rgt, top, bot] of hudUp(w, h, phase)) {
            expect(cx + r <= left || cx - r >= rgt || cy + r <= top || cy - r >= bot, `${at} marble ${i} at ${t} s: (${cx.toFixed(0)}, ${cy.toFixed(0)}) under the HUD's [${left}, ${rgt}, ${top}, ${bot}]`).toBe(true)
          }
        }
      }
      // and big enough to tell the marbles apart
      expect(smallest.wait, `${at}: a waiting marble's width on screen, px`).toBeGreaterThanOrEqual(wait)
      expect(smallest.roll, `${at}: a rolling marble's width on screen, px`).toBeGreaterThanOrEqual(roll)
    }
  }
}, 300_000)

it('nothing of the course, the ramp and its bar (whole, or each of its pieces) included, hides a marble from the betting view at any moment of the window or the roll', () => {
  const rays = new THREE.Raycaster()
  for (const { w, h, fov, free } of BETTING) {
    const camera = new THREE.PerspectiveCamera(fov, w / h, 0.05, 200)
    for (const track of Object.keys(TRACKS)) for (const seed of [1, 2]) for (const n of [3, 7]) {
      const sim = new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track, n })
      const meshes: any[] = []
      barPieces(sim.course, n)   // (the bar's pieces, posed in the roll)
      sim.course.root.traverse((o: any) => o.isMesh && meshes.push(o))
      for (const sway of [0, 4.5, 13.5]) { // (the middle of the sway and both ends)
        // from the betting view while bets are open, and the roll's (the panel put away) after
        const eyeOf = (rect: number[], roll: boolean) => { const v = introView(sim.course, camera, true, sway, sim.slots, ndc(w, h, rect), roll); return v.target.clone().add(v.offset) }
        const eyes = { betting: eyeOf(free, false), roll: eyeOf(rollFree(w, h), true) }
        // the whole window and the roll after it, 0.1 s apart: the wait behind the bar, the roll down the ramp, onto
        // the board and into the slots
        for (const slotOf of resultsOf(n, seed)) for (const { t, s, at: marbles } of betAndRoll(sim.course, n, slotOf, 0.1)) {
          if (t < BET - 0.5 && Math.round(t * 10) % 10) continue // (while bets are open nothing moves but the sway: every second)
          const eye = s === -Infinity ? eyes.betting : eyes.roll
          poseRamp(sim.course, s, s === -Infinity ? null : rollPlan(sim.course, n, slotOf)) // (its bar as it is then: whole, or its pieces)
          sim.course.root.updateMatrixWorld(true)
          const visible = meshes.filter(shown)
          for (let i = 0; i < n; i++) {
            // how far short of its centre the line of sight to it is blocked (up to half a marble's radius of it may be
            // behind a rail it lies against)
            const p = marbles[i], d = p.distanceTo(eye)
            rays.set(eye, p.clone().sub(eye).normalize())
            rays.far = d
            const hit = rays.intersectObjects(visible, false)[0]
            expect(hit ? d - hit.distance : 0, `${w}x${h} ${track} seed ${seed} n ${n} [${slotOf}] sway ${sway}: marble ${i} at ${t.toFixed(1)} s, behind ${hit?.object.name}`).toBeLessThan(MARBLE_R / 2)
          }
        }
      }
    }
  }
}, 300_000)

// When bets close the camera eases from the betting view (turned three-quarters, framed in the part of the screen the
// panel left) to the roll's (straight down the ramp, framed in the screen below the top bar and above the caption
// strip), as the scene does every frame, while the marbles start down: every marble stays inside the roll's free part
// of the screen (the panel is away, and captions keep to the strip) all the way across.
it('as bets close the camera eases from the betting view to the roll\'s, every marble on screen', () => {
  for (const { w, h, fov, free } of BETTING) {
    const camera = new THREE.PerspectiveCamera(fov, w / h, 0.05, 200)
    const rect = ndc(w, h, rollFree(w, h))
    for (const track of Object.keys(TRACKS)) for (const seed of [1, 2]) for (const n of [3, 7]) {
      const sim = new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track, n })
      for (const slotOf of resultsOf(n, seed)) for (const t0 of [0, 4.5, 13.5]) for (const dt of [1 / 60, 0.05]) {
        const v0 = introView(sim.course, camera, true, t0, sim.slots, ndc(w, h, free))
        const cam = { target: v0.target.clone(), pos: v0.target.clone().add(v0.offset) }
        // (its heading: which way round the ramp it looks from, seen from above)
        const heading = () => { const o = cam.pos.clone().sub(cam.target); return THREE.MathUtils.radToDeg(Math.atan2(o.x, o.z)) }
        const turn = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180)   // (the shorter way round)
        const first = heading()
        let step = 0
        for (let s = 0; s < 2; s += dt) {
          const v = introView(sim.course, camera, true, t0 + s, sim.slots, rect, true)
          const before = heading()
          followCamera(cam, v.target, v.offset, 1 - Math.exp(-dt * 8))
          step = Math.max(step, turn(heading(), before))
          const { right, up } = look(camera, { target: cam.target, offset: cam.pos.clone().sub(cam.target) })
          for (let q = 0; q < n; q++) {
            const p = rollPose(sim.course, n, slotOf, q, s)
            for (const [sx, sy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
              const c = p.clone().addScaledVector(right, sx * MARBLE_R).addScaledVector(up, sy * MARBLE_R).project(camera)
              const at = `${w}x${h} (free ${free}) ${track} seed ${seed} n ${n} [${slotOf}] sway ${t0} dt ${dt.toFixed(3)}, ${s.toFixed(2)} s after close: marble ${q} (${c.x.toFixed(3)}, ${c.y.toFixed(3)})`
              expect(c.x, at).toBeGreaterThanOrEqual(rect.left)
              expect(c.x, at).toBeLessThanOrEqual(rect.right)
              expect(c.y, at).toBeGreaterThanOrEqual(rect.bottom)
              expect(c.y, at).toBeLessThanOrEqual(rect.top)
            }
          }
        }
        // and eased round, not cut: it turns 13° or more in all (20.6° less the roll's sway), no frame more than 40% of that
        const swing = turn(heading(), first), where = `${w}x${h} ${track} seed ${seed} n ${n} sway ${t0} dt ${dt.toFixed(3)}`
        expect(swing, `${where}: the view's turn round the ramp, degrees`).toBeGreaterThan(13)
        expect(step, `${where}: the most it turns in a frame, degrees (of ${swing.toFixed(1)})`).toBeLessThanOrEqual(0.4 * swing)
      }
    }
  }
}, 300_000)

// When the roll is over the camera eases from the roll's view (high over the gate) to the countdown's (downhill,
// looking back up at the line-up), as the scene does every frame: every marble, in its slot, stays on screen.
it('from the roll to the countdown the camera keeps every marble on screen', () => {
  for (const [w, h, fov] of [[390, 844, 62], [360, 640, 62], [844, 390, 48], [1280, 800, 48]]) {
    const camera = new THREE.PerspectiveCamera(fov, w / h, 0.05, 200)
    for (const track of Object.keys(TRACKS)) for (const seed of [1, 2]) for (const n of [3, 7]) {
      const sim = new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track, n })
      for (const t0 of [0, 4.5, 13.5]) for (const dt of [1 / 60, 0.05]) {
        const v0 = introView(sim.course, camera, true, t0, sim.slots, ndc(w, h, rollFree(w, h)), true)
        const cam = { target: v0.target.clone(), pos: v0.target.clone().add(v0.offset) }
        for (let t = t0; t < t0 + 2; t += dt) {
          const v = introView(sim.course, camera, false, t)
          followCamera(cam, v.target, v.offset, 1 - Math.exp(-dt * 8))
          const { right, up } = look(camera, { target: cam.target, offset: cam.pos.clone().sub(cam.target) })
          for (const [i, p] of sim.slots.entries()) for (const [sx, sy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const q = p.clone().addScaledVector(right, sx * MARBLE_R).addScaledVector(up, sy * MARBLE_R).project(camera)
            const at = `${w}x${h} ${track} seed ${seed} n ${n} sway ${t0} dt ${dt.toFixed(3)}, ${(t - t0).toFixed(2)} s in: marble ${i} (${q.x.toFixed(3)}, ${q.y.toFixed(3)})`
            expect(Math.abs(q.x), at).toBeLessThanOrEqual(1)
            expect(Math.abs(q.y), at).toBeLessThanOrEqual(1)
          }
        }
      }
    }
  }
})

// Once the marbles are in their slots the ramp and its legs are lifted clear (clearRamp, s seconds after they are),
// out of the countdown's picture, and put away by GO: from behind the pack, where the chase camera swings round to off
// the gate, the ramp behind the pen would hide the line-up.
it('the ramp hides no marble from the countdown, nor from the chase camera off the gate up to the first piece, its bar down or lifted', async () => {
  const rays = new THREE.Raycaster()
  for (const [w, h, fov] of [[390, 844, 62], [360, 640, 62], [844, 390, 48], [1280, 800, 48]]) {
    const camera = new THREE.PerspectiveCamera(fov, w / h, 0.05, 200)
    for (const track of Object.keys(TRACKS)) for (const seed of [1, 2]) {
      const { course, frames } = await race(track, seed, 2)
      const T = course.ramp, rig: any[] = []
      for (const g of [T.group, T.legs]) g.traverse((o: any) => o.isMesh && rig.push(o))
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(course.startSeg.quat)
      // what of the ramp is in view, between eye and the marble at p (its centre or its top)
      const hides = (eye: any, p: any) => [p, p.clone().addScaledVector(up, MARBLE_R)].map((q) => {
        rays.set(eye, q.clone().sub(eye).normalize())
        rays.far = q.distanceTo(eye)
        return rays.intersectObjects(rig.filter(shown), false)[0]?.object.name
      }).find(Boolean)
      for (const s of [Infinity, -Infinity]) { // (the bar dropped; or up, the marbles placed at once after a late cast)
        const at = `${w}x${h} ${track} seed ${seed} bar ${s > 0 ? 'dropped' : 'up'}`
        poseRamp(course, s)
        // the countdown, the marbles in their slots, as the ramp is lifted clear
        for (const u of [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, Infinity]) {
          clearRamp(course, u)
          course.root.updateMatrixWorld(true)
          for (const sway of [0, 2.5, 4.5, 13.5]) {
            const v = introView(course, camera, false, sway)
            const eye = v.target.clone().add(v.offset)
            for (const [i, p] of frames[0].entries()) expect(hides(eye, p), `${at} countdown sway ${sway}, ${u} s after the ramp started up: marble ${i}`).toBeUndefined()
            // and it is put away only once it is out of the picture (above it)
            if (rig.some(shown)) continue
            look(camera, v)
            for (const q of corners(T.group).concat(corners(T.legs))) expect(q.project(camera).y, `${at} countdown sway ${sway}: the ramp put away in view`).toBeGreaterThan(1)
          }
        }
        // GO: the scene puts the ramp away (clearRamp(course, Infinity) in runCountdown and startAt; that it does is
        // checked in the browser by tools/bet-test.mjs and tools/remote-test.mjs). So this part checks that, put away,
        // nothing of it is left in the way: the countdown view swings round to the start view, eased every frame as
        // the scene does; and from the start view itself (where the swing settles: a page that joins at GO starts there)
        clearRamp(course, Infinity)
        course.root.updateMatrixWorld(true)
        for (const sway of [0, 2.5, 4.5, 13.5]) {
          const intro = introView(course, camera, false, sway)
          const cam = { target: intro.target.clone(), pos: intro.target.clone().add(intro.offset) }
          const k = 1 - Math.exp(-REC_DT * 3.2)
          for (let f = 0; f < frames.length; f++) {
            const marbles = frames[f]
            const v = startView(course, marbles, course.startSeg.fwd, camera)
            followCamera(cam, v.target, v.offset, k, true)
            for (const [i, p] of marbles.entries()) {
              const where = `${at} sway ${sway} at ${(f * REC_DT).toFixed(2)} s: marble ${i}`
              expect(hides(cam.pos, p), `${where}, swinging round`).toBeUndefined()
              expect(hides(v.target.clone().add(v.offset), p), `${where}, from the start view`).toBeUndefined()
            }
            if (Math.max(...marbles.map((p: any) => course.progress(p))) >= course.segments[1].startDist) break
          }
        }
      }
    }
  }
}, 300000)
