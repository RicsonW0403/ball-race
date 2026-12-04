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
import { chaseOffset, introView, LEAD_CALLS_FROM, LeadCalls, StartPhase, standings, startView } from '../src/scenes/start.js'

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

it('on a phone the chase camera shows the whole pack: every marble is on screen from 1 s after GO to the first piece', async () => {
  for (const [w, h] of [[390, 844], [360, 640]]) {
    const camera = new THREE.PerspectiveCamera(62, w / h, 0.05, 200) // the race camera in portrait
    for (const track of Object.keys(TRACKS)) for (const seed of [1, 2]) {
      const { course, frames } = await race(track, seed, 2)
      const fwd = course.startSeg.fwd, right = course.startSeg.right, runUp = course.segments[1].startDist
      // the countdown view at GO, then eased toward the start view every frame, as the scene does
      const intro = introView(course, camera.aspect, false, 2.5)
      const camTarget = intro.target.clone(), camPos = intro.target.clone().add(intro.offset)
      const k = 1 - Math.exp(-REC_DT * 3.2)
      let f = 1, checked = 0
      for (; f < frames.length; f++) {
        const marbles = frames[f]
        const v = startView(course, marbles, fwd, camera)
        camTarget.lerp(v.target, k)
        camPos.lerp(v.target.clone().add(v.offset), k)
        if (f < 60) continue
        for (const p of onScreen(camera, camPos, camTarget, marbles, right)) {
          expect(Math.abs(p.x), `${w}x${h} ${track} seed ${seed} at ${(f * REC_DT).toFixed(2)} s`).toBeLessThan(1)
          expect(Math.abs(p.y)).toBeLessThan(1)
          expect(p.z).toBeLessThan(1)
        }
        checked++
        if (Math.max(...marbles.map((p: any) => course.progress(p))) >= runUp) break
      }
      expect(checked, `${w}x${h} ${track} seed ${seed}`).toBeGreaterThan(10) // (the run-up lasts past 1 s)
      // (at the first piece, where the fan has spread the pack, the plain chase framing aimed at its centre does not fit it)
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
  for (const track of Object.keys(TRACKS)) for (const seed of [1, 2, 3]) {
    const at = `${track} seed ${seed}`
    const { course, frames } = await race(track, seed, 6)
    const log = commentary(course, frames), runUp = course.segments[1].startDist
    expect(log.filter((e) => e.call && e.t < LEAD_CALLS_FROM), at).toEqual([])
    // the same condition as the camera's start view: before the drift is in and while the leader is on the run-up
    for (const e of log) expect(e.hold, `${at} at ${e.t.toFixed(2)} s`).toBe(e.t < LEAD_CALLS_FROM && log.slice(0, log.indexOf(e) + 1).every((x) => x.lead < runUp))
    for (const e of log.filter((e) => e.hold)) expect(e.order, at).toEqual([1, 2, 3, 4, 5, 6, 7])
    // at 1 s (over halfway down the run-up at the launch speed) the clump is rows deep, so by progress it is
    // not in gate order: the hold is what keeps it
    const e1 = log[Math.round(1 / REC_DT)]
    expect(e1.lead, at).toBeLessThan(runUp)
    expect(e1.hold, at).toBe(true)
    expect(e1.byProgress, at).not.toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(log.at(-1)!.hold, at).toBe(false) // over by 6 s
  }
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
