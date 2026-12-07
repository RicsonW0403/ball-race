// How the start of a race is shown: the betting view and countdown, then the first seconds after GO.
// The marbles wait spread across the board behind the gate (Course.pileSlots) and fan out across the track as it opens
// (RaceSim.fanOut). Until the leader reaches the first piece (the end of the run-up), and at most until the drift
// is in (DRIFT_IN in src/sim/core.js), the scene holds the start: the standings keep the gate order (the marbles'
// numbers) and the chase camera stands back far enough to show the whole pack. No lead-change calls before the
// drift is in. Plain functions and small classes, so the tests can run them without a page.
import * as THREE from 'three';
import { DRIFT_IN } from '../sim/core.js';
import { MARBLE_R } from '../track.js';
import { poseRamp, waitSpot } from './pour.js';

// No lead-change calls before every marble's pace has its full drift.
export const LEAD_CALLS_FROM = DRIFT_IN[1];

// The start hold. runUpEnd: progress where the first piece begins (course.segments[1].startDist).
export class StartPhase {
  constructor(runUpEnd) { this.runUpEnd = runUpEnd; this.hold = true; }
  // marbles: [{ progress, finished }]; time: seconds since GO. Returns whether the start is still held; once
  // over, it stays over.
  update(marbles, time) {
    if (!this.hold) return false;
    if (time >= LEAD_CALLS_FROM || marbles.some(m => m.finished || m.progress >= this.runUpEnd)) this.hold = false;
    return this.hold;
  }
  // Lead-change calls are open once the drift is in (the hold is over by then).
  callsOpen(time) { return !this.hold && time >= LEAD_CALLS_FROM; }
}

// The standings: finishers by place, then by how far each marble has got; while the start is held (hold), in gate
// order (by number). marbles: [{ def: { no }, place, progress, finished }], listed in finishing order (race.js), so
// marbles exactly level (the line-up's front row leaves the gate side by side) go by number too, never by that order.
export function standings(marbles, hold) {
  if (hold) return [...marbles].sort((a, b) => a.def.no - b.def.no);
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

// How far the countdown stands back from the start, [portrait, 16:9 landscape]: far enough that the line-up (rail to
// rail) fits the screen.
const INTRO_ZOOM = [2.3, 1.75];

// The betting view (betting = true; see pourView), the roll's once bets are closed (roll = true too) and the countdown:
// the countdown looks back up at the line-up from downhill, swaying slowly from side to side (t: seconds of sway), high
// enough to see over the first obstacles. zoom: the whole view pulled back from the line-up. camera: the scene's camera
// (its fov and aspect are used). slots: where the field waits behind the gate (RaceSim.slots); free: the part of the
// screen the betting panel leaves free (NDC: { left, right, bottom, top }).
export function introView(course, camera, betting, t, slots = null, free = FULL, roll = false) {
  if (betting && slots) return pourView(course, camera, t, slots, free, roll ? VIEW.roll : VIEW.betting);
  const aspect = camera.aspect, seg = course.startSeg, s = seg.origin, zoom = aspect < 1 ? INTRO_ZOOM[0] : INTRO_ZOOM[1] * Math.max(1, 16 / 9 / aspect);
  const drop = 0.2 * zoom, dist = (aspect < 1 ? 3.3 : 2.6) * zoom;
  const target = new THREE.Vector3(s.x, s.y + 0.1 - drop, s.z - 0.7);
  const a = Math.sin(t * 0.35) * 0.5;
  return { target, offset: new THREE.Vector3(Math.sin(a) * dist, 2.3 * zoom + drop, -Math.cos(a) * dist) };
}

export const FULL = { left: -1, right: 1, bottom: -1, top: 1 };
// The lines of sight of the betting view and of the roll's: from downhill, turned by turn (radians about the vertical)
// and rise up from level, swaying by up to sway; what it shows fills fill of the free part of the screen. Both look
// down at 46° from level, from behind and above the gate and pulled back a little (fill), 10° or more off the ramp's
// normal (the ramp's floor is about 32° from level), so the ramp shows as a slope going away rather than face-on. While bets are open the view is turned three-quarters, 20.6°
// off the ramp's centre line and held there (a sway would take it under 20°), so one side rail and the frame under the
// ramp's top show its slope. Once bets close the roll is seen straight down the ramp (once the marbles roll, the
// slope shows plainly), which leaves the marbles in the pen bigger in landscape; the camera eases from one to the other
// (race.js). Not further round to the side: the waiting marbles would line up behind each other and be smaller.
// (tests/start.test.ts checks the angles, that every marble is in plain view all the while they wait and roll and as
// the view changes, and how big they are.)
const VIEW = {
  betting: { turn: 0.36, rise: 0.8, sway: 0, fill: 0.85 },
  roll: { turn: 0, rise: 0.8, sway: 0.12, fill: 0.78 },
};
const pourPoints = new WeakMap();   // slots -> the points the betting view keeps in frame

// The betting view, and the roll's once bets are closed: the ramp the marbles wait on and roll down
// (src/scenes/pour.js), its legs, and the pen they roll into, rail to rail from the gate to the back rail, in the free
// part of the screen: above the betting sheet on a phone, beside the panel in landscape, all of it once the panel is
// away. It is aimed and pulled back so that all of the ramp, its bar up and dropped, the pen's corners and, a
// marble's radius round each, every marble behind the bar and every slot are inside it. (Not the rest of the start
// board: the run-up below the gate would leave the marbles small.) V: its line of sight (VIEW.betting or VIEW.roll).
function pourView(course, camera, t, slots, free, V) {
  let pts = pourPoints.get(slots);
  if (!pts) pourPoints.set(slots, pts = framed(course, slots));
  const a = V.turn + Math.sin(t * 0.35) * V.sway, back = course.startSeg.fwd.clone().setY(0).normalize();
  const dir = back.applyAxisAngle(UP, a).multiplyScalar(Math.cos(V.rise)).setY(Math.sin(V.rise));
  probe.fov = camera.fov; probe.aspect = camera.aspect; probe.near = camera.near; probe.far = camera.far;
  probe.updateProjectionMatrix();
  const cx = (free.left + free.right) / 2, cy = (free.bottom + free.top) / 2;
  const hw = (free.right - free.left) / 2 * V.fill, hh = (free.top - free.bottom) / 2 * V.fill;
  const target = new THREE.Vector3();
  for (const p of pts) target.add(p);
  target.divideScalar(pts.length);
  let dist = 10;
  // aim and pull back until the points' extent on screen is centred in the free part and fills it (a few rounds:
  // the extent depends on the distance)
  for (let round = 0; round < 12; round++) {
    const box = extent(pts, target, dir, dist);
    const tan = Math.tan(THREE.MathUtils.degToRad(probe.fov / 2)) * dist;
    target.addScaledVector(_right, ((box.left + box.right) / 2 - cx) * tan * probe.aspect).addScaledVector(_up, ((box.bottom + box.top) / 2 - cy) * tan);
    dist *= Math.max((box.right - box.left) / 2 / hw, (box.top - box.bottom) / 2 / hh);
  }
  return { target, offset: dir.multiplyScalar(dist) };
}

// The points the betting view keeps in frame (see pourView), in world coordinates.
function framed(course, slots) {
  const T = course.ramp, n = slots.length, pen = course.startPen(), seg = course.startSeg;
  const pts = [...slots.map((_, q) => waitSpot(course, n, q)), ...slots];   // the marbles behind the bar, and in their slots
  const c = pen.center.clone().sub(seg.origin).applyQuaternion(seg.quat.clone().invert());
  for (const x of [-pen.halfWidth, pen.halfWidth]) for (const z of [c.z - pen.depth / 2, c.z + pen.depth / 2]) {
    pts.push(new THREE.Vector3(x, 0, z).applyQuaternion(seg.quat).add(seg.origin));
  }
  const bar = T.bar.position.y;
  for (const s of [-Infinity, Infinity]) {   // the bar up, and dropped
    poseRamp(course, s);
    pts.push(...corners(T.group));
  }
  T.bar.position.y = bar;
  pts.push(...corners(T.legs));
  return pts;
}

// The corners of the boxes round every mesh under obj, as it is posed now, in world coordinates.
function corners(obj) {
  obj.updateWorldMatrix(true, true);
  const out = [];
  obj.traverse(o => {
    if (!o.isMesh) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    const { min, max } = o.geometry.boundingBox;
    for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) out.push(new THREE.Vector3(x, y, z).applyMatrix4(o.matrixWorld));
  });
  return out;
}

// The extent on screen (NDC) of the points, a marble's radius round each, seen from target + dir * dist; leaves the
// probe there and its right and up in _right and _up.
const UP = new THREE.Vector3(0, 1, 0), _right = new THREE.Vector3(), _up = new THREE.Vector3(), _q = new THREE.Vector3();
function extent(pts, target, dir, dist) {
  probe.position.copy(target).addScaledVector(dir, dist);
  probe.lookAt(target);
  probe.updateMatrixWorld();
  _right.setFromMatrixColumn(probe.matrixWorld, 0); _up.setFromMatrixColumn(probe.matrixWorld, 1);
  const box = { left: Infinity, right: -Infinity, bottom: Infinity, top: -Infinity };
  for (const p of pts) for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    _q.copy(p).addScaledVector(_right, x * MARBLE_R).addScaledVector(_up, y * MARBLE_R).project(probe);
    box.left = Math.min(box.left, _q.x); box.right = Math.max(box.right, _q.x);
    box.bottom = Math.min(box.bottom, _q.y); box.top = Math.max(box.top, _q.y);
  }
  return box;
}

// Move the camera (cam: { target, pos }, where it looks and where it is) a share k of the way toward looking at
// target from target + offset. orbit: swing round what it looks at (the heading the shorter way round, the height
// and the distance eased) rather than straight across: off the gate the countdown view (downhill, looking back up at
// the line-up) hands over to the chase (uphill, behind the pack), and a straight line between them passes so close
// over the pack that the marbles fanning out leave the screen.
const _a = new THREE.Spherical(), _b = new THREE.Spherical();
export function followCamera(cam, target, offset, k, orbit = false) {
  if (!orbit) {
    cam.target.lerp(target, k);
    cam.pos.lerp(target.clone().add(offset), k);
    return;
  }
  _a.setFromVector3(cam.pos.clone().sub(cam.target));
  _b.setFromVector3(offset);
  const turn = Math.atan2(Math.sin(_b.theta - _a.theta), Math.cos(_b.theta - _a.theta));
  cam.target.lerp(target, k);
  cam.pos.setFromSphericalCoords(_a.radius + (_b.radius - _a.radius) * k, _a.phi + (_b.phi - _a.phi) * k, _a.theta + turn * k).add(cam.target);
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
