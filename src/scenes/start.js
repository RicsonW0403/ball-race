// How the start of a race is shown: the betting view and countdown, then the first seconds after GO.
// The marbles wait in a loose pile behind the gate (Course.pileSlots) and leave it at the same pace (DRIFT_IN in
// src/sim/core.js). Until the drift is in there are no lead-change calls, and on the run-up the chase camera
// stands back far enough to show the whole pack. While the pack is level (from GO only if the pile is less than a
// marble's width deep, which is rare) the standings hold the gate order (the marbles' numbers). Plain functions
// and small classes, so the tests can run them without a page.
import * as THREE from 'three';
import { DRIFT_IN } from '../sim/core.js';
import { MARBLE_R } from '../track.js';

// The pack is level until two marbles are this far apart along the course (a marble's width). Once it has
// spread it stays spread.
export const LEVEL_GAP = 2 * MARBLE_R;
// No lead-change calls before every marble's pace has its full drift.
export const LEAD_CALLS_FROM = DRIFT_IN[1];

export class StartPhase {
  constructor() { this.level = true; }
  // marbles: [{ progress, finished }]. Returns whether the pack is still level.
  update(marbles) {
    if (!this.level) return false;
    const p = marbles.filter(m => !m.finished).map(m => m.progress);
    if (p.length < marbles.length || Math.max(...p) - Math.min(...p) >= LEVEL_GAP) this.level = false;
    return this.level;
  }
  // Lead-change calls are open once the pack has spread and the drift is in.
  callsOpen(time) { return !this.level && time >= LEAD_CALLS_FROM; }
}

// The standings: finishers by place, then by how far each marble has got; while the pack is level, in gate order
// (by number). marbles: [{ def: { no }, place, progress, finished }], listed in finishing order (race.js), so
// marbles exactly level (a pile's front row leaves the gate side by side) go by number too, never by that order.
export function standings(marbles, level) {
  if (level) return [...marbles].sort((a, b) => a.def.no - b.def.no);
  return [...marbles].sort((a, b) => {
    if (a.finished && b.finished) return a.place - b.place;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.progress - a.progress || a.def.no - b.def.no;
  });
}

// When to call a lead change: a new leader that has held the lead 0.6 s, at most one call every 2.8 s, and only
// while calls are open. update() returns true when a call is due now.
export class LeadCalls {
  constructor() { this.leaderId = null; this.since = 0; this.called = false; this.last = -10; }
  update(time, leaderId, open) {
    if (this.leaderId !== leaderId) { this.leaderId = leaderId; this.since = time; this.called = false; }
    if (!open || this.called || time - this.since <= 0.6 || time - this.last <= 2.8) return false;
    this.called = true; this.last = time;
    return true;
  }
}

// How far the betting view and the countdown stand back from the start, [portrait, 16:9 landscape]: far enough
// that the pile (up to the whole 4.5 between the rails) fits the screen (and, betting, the room beside the panel).
const INTRO_ZOOM = [2.3, 1.75];

// The betting view (betting = true) and the countdown: look back up at the pile from downhill, swaying
// slowly from side to side (t: seconds of sway). High enough to see over the first obstacles; in portrait the aim
// drops so the pile sits above the betting sheet, in landscape it shifts right so the pile sits left of the panel.
// zoom: the whole view pulled back from the pile.
export function introView(course, aspect, betting, t) {
  const seg = course.startSeg, s = seg.origin, zoom = aspect < 1 ? INTRO_ZOOM[0] : INTRO_ZOOM[1] * Math.max(1, 16 / 9 / aspect);
  const drop = (betting && aspect < 1 ? 1.75 : 0.2) * zoom, side = betting && aspect >= 1 ? -1.1 * INTRO_ZOOM[1] : 0, dist = (aspect < 1 ? 3.3 : 2.6) * zoom;
  const target = new THREE.Vector3(s.x, s.y + 0.1 - drop, s.z - 0.7).addScaledVector(seg.right, side);
  const a = Math.sin(t * 0.35) * 0.5;
  return { target, offset: new THREE.Vector3(Math.sin(a) * dist, 2.3 * zoom + drop, -Math.cos(a) * dist) };
}

// The chase camera's offset from what it looks at: behind (along -fwd) and above.
export const chaseOffset = (fwd, aspect) => {
  const back = aspect < 1 ? 1 : 0.8;
  return new THREE.Vector3(0, 3.8 * back + 0.7, 0).addScaledVector(fwd, -(3.5 * back + 0.5));
};

// The chase camera off the gate: aimed at the middle of the track level with the pack (0.8 ahead,
// like the chase), and pulled back along its usual line just far enough that every marble, rails side included,
// is inside the frame with a margin. camera: the scene's camera (only its fov and aspect are used). zoom: keep this
// pull-back instead of finding it (while easing out of the view, once the pack has reached the first piece).
const probe = new THREE.PerspectiveCamera();
const MARGIN = 0.88;   // of the half-width of the screen: room for the lag of the eased camera
export function startView(course, positions, fwd, camera, zoom = null) {
  const mid = new THREE.Vector3();
  for (const p of positions) mid.add(p);
  mid.divideScalar(positions.length || 1);
  const loc = course.locate(mid);
  const target = mid.clone().addScaledVector(fwd, 0.8);
  if (!loc.bowl) target.addScaledVector(loc.right, -loc.x);   // (a bowl has no centreline)
  const base = chaseOffset(fwd, camera.aspect);
  if (zoom !== null) return { target, offset: base.multiplyScalar(zoom), zoom };
  probe.fov = camera.fov; probe.aspect = camera.aspect; probe.near = camera.near; probe.far = camera.far;
  probe.updateProjectionMatrix();
  const v = new THREE.Vector3();
  for (zoom = 1; zoom < 3; zoom += 0.05) {
    probe.position.copy(target).addScaledVector(base, zoom);
    probe.lookAt(target);
    probe.updateMatrixWorld();
    const fits = positions.every(p => [-1, 1].every(s => {
      v.copy(p).addScaledVector(loc.right, s * MARBLE_R).project(probe);
      return Math.abs(v.x) <= MARGIN;
    }));
    if (fits) break;
  }
  return { target, offset: base.multiplyScalar(zoom), zoom };
}
