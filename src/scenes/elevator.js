// The elevator in the betting view: while bets are placed, the lift (Course.elevator, built in src/track.js) carries
// the marbles up from the tray at its foot, one per step, and tips them into the pen, where each rolls to its place
// in the line-up (RaceSim.slots). A pure function of the clock, so a player who joins or reloads mid-window sees the
// lift where everyone else does. Only a picture: nothing here touches the physics or the course's random stream.
import * as THREE from 'three';
import { MARBLE_R } from '../track.js';

const STROKE = 0.6;   // share of each beat the lift spends lifting (the rest the marbles rest on their steps)
// Beats a marble takes from the top step to the mouth: off the top, down the chute, over the back rail onto its top
// edge, along it and off it at the mouth (the marbles follow each other along this way, a beat apart); and from
// there down at the mouth and on to its slot, in LEG beats: one, so each is in place before the next one drops in.
const ROUTE = 4, LEG = 1;
const RAIL = { top: 0.5, ahead: 0.055 };   // the back rail's height (src/track.js modStart); how far in front of
                                            // its face a marble riding its top edge sits
const D = 2 * MARBLE_R + 0.005;   // two marbles' centres when they touch (as the line-up is laid)

// When the lift runs, in seconds from the window opening: the first marble starts riding at start and the last one
// reaches the pile at end, 1.5 s before bets close; at most 12 s (less for a small field), so a long window doesn't
// leave the lift idle and a short one simply runs it faster.
export function liftTimes(betSeconds, n) {
  const end = betSeconds - 1.5;
  return { start: Math.max(0, end - Math.min(12, 1.6 * n + 4)), end };
}

// The lift's beat: every beat each riding marble goes up a step (and the tray moves up one place). Marble i boards
// on beat i, reaches the top step steps - 1 beats later, the mouth ROUTE beats after that and its slot LEG beats
// after that; the last one arrives at end.
function beat(betSeconds, n, steps) {
  const { start, end } = liftTimes(betSeconds, n), run = Math.max(end - start, 1e-3);
  return { start, beat: run / (n - 1 + steps - 1 + ROUTE + LEG) };
}

// When marble i of n drops into the pen at the mouth (it has come down the chute and along the back rail) and when
// it reaches its slot, in seconds from the window opening.
export function rideTimes(course, n, i, betSeconds) {
  const steps = course.elevator.steps, { start, beat: b } = beat(betSeconds, n, steps), top = start + (i + steps - 1) * b;
  return { mouth: top + ROUTE * b, slot: top + (ROUTE + LEG) * b };
}

// Where the marbles drop into the pen off the back rail's top edge: the middle of the pen's back, at a waiting
// marble's height (world; a new vector). Fixed by the course, no draws.
export function rideMouth(course) {
  const seg = course.startSeg, pen = course.startPen();
  const c = pen.center.clone().sub(seg.origin).applyQuaternion(seg.inv);
  return new THREE.Vector3(0, c.y, c.z + pen.depth / 2 - MARBLE_R).applyQuaternion(seg.quat).add(seg.origin);
}

export const HOP = 0.24;      // how far a marble is lifted off the line of the steps mid-lift, to clear the step above

// How many steps the lift has gone up x beats in (a smooth lift, then a rest, every beat), and how far through the
// lift of this beat it is (0..1; 0 at rest).
function lifted(x) {
  if (x <= 0) return { steps: 0, stroke: 0 };
  const k = Math.floor(x), s = Math.min(1, (x - k) / STROKE);
  return { steps: k + s * s * (3 - 2 * s), stroke: s < 1 ? s : 0 };
}

// Marble i's position t seconds into the betting window (betSeconds long); slots: where the field waits behind the
// gate (RaceSim.slots, laid from the course's stream before this is ever asked). Before its turn it waits in the
// tray at the lift's foot, moving up a place as each marble ahead boards; then it rides up a step a beat (lifted
// over the edge of each); at the top it rolls off down the chute, drops onto the back rail's top edge and runs along
// it to the mouth, the marbles a beat apart all the way; there it drops into the pen and rolls on to its slot (over
// the marbles already there) before the next one drops in; from then on it stays in its slot. A new vector.
export function elevatorPose(course, slots, i, t, betSeconds) {
  const E = course.elevator, last = E.steps - 1;
  const { start, beat: b } = beat(betSeconds, slots.length, E.steps);
  const x = (t - start) / b;
  if (x >= i + last) {
    const k = x - i - last;   // beats since it reached the top step
    if (k < ROUTE) return along(paths(course, slots).route, k / ROUTE);
    return k < ROUTE + LEG ? along(paths(course, slots).legs[i], (k - ROUTE) / LEG) : slots[i].clone();
  }
  const { steps, stroke } = lifted(x), m = steps - i;   // steps up the lift (below 0: places back in the tray)
  if (m < 0) return E.bottom.clone().addScaledVector(E.trayStep, -m);
  // from step to step it is lifted up and over the edge of the next one, off the line of the steps (toward the
  // board, away from their underside), and set down on it
  const p = E.bottom.clone().lerp(E.top, m / last);
  if (stroke > 0) p.addScaledVector(off(E), HOP * Math.sin(Math.PI * stroke));
  return p;
}

// Square to the line of the steps, up and away from their underside.
const off = E => {
  const dir = E.top.clone().sub(E.bottom).normalize();
  return new THREE.Vector3(0, 1, 0).addScaledVector(dir, -dir.y).normalize();
};

const cache = new WeakMap();   // course -> slots -> paths

// The ways from the top step to the slots, as polylines (world) with their running lengths (see along()):
// route: the way every marble takes from the top step to the mouth: the chute (Course.elevator.chute), then off its
// end forward over the back rail, falling ever faster, onto the rail's top edge, along it to the mouth and off it;
// legs[i]: marble i's way from there to its slot: down onto the board at the mouth and on to its slot, rolling over
// any marble already in the pile in the way (they all are by then).
function paths(course, slots) {
  let bySlots = cache.get(course);
  if (!bySlots) cache.set(course, bySlots = new WeakMap());
  if (bySlots.has(slots)) return bySlots.get(slots);

  const seg = course.startSeg, E = course.elevator;
  const local = p => p.clone().sub(seg.origin).applyQuaternion(seg.inv), world = p => p.clone().applyQuaternion(seg.quat).add(seg.origin);
  const mouth = local(rideMouth(course)), end = local(E.chute[E.chute.length - 1]);
  // on the rail's top edge (local y: height off the board; the rail's face is a marble's radius behind the mouth)
  const z = mouth.z + MARBLE_R - RAIL.ahead, rail = new THREE.Vector3(end.x, RAIL.top + Math.sqrt(MARBLE_R ** 2 - RAIL.ahead ** 2) + 0.01, z);
  const above = new THREE.Vector3(mouth.x, rail.y, z);
  const route = E.chute.map(local);
  for (let j = 1; j <= 24; j++) {
    const s = j / 24;
    route.push(new THREE.Vector3(end.x, end.y + (rail.y - end.y) * s * s, z + (end.z - z) * (1 - s) * (1 - s)));
  }
  route.push(above, new THREE.Vector3(mouth.x, rail.y - 0.08, mouth.z));   // off the rail's edge, clear of it

  const legs = slots.map((slot, i) => {
    const goal = local(slot), pts = [route[route.length - 1].clone()];
    const line = (b) => {   // on to b in pieces of at most 2.5 cm
      const a = pts[pts.length - 1], k = Math.ceil(a.distanceTo(b) / 0.025);
      for (let j = 1; j <= k; j++) pts.push(a.clone().lerp(b, j / k));
    };
    line(new THREE.Vector3(mouth.x, goal.y, mouth.z));
    line(goal);
    for (const p of pts) for (const q of slots.slice(0, i).map(local)) {
      const dx = p.x - q.x, dz = p.z - q.z, h = D * D - dx * dx - dz * dz;
      if (h > 0) p.y = Math.max(p.y, goal.y + Math.sqrt(h));
    }
    const out = pts.map(world);
    out[out.length - 1] = slot.clone();
    return measured(out);
  });
  const out = { route: measured(route.map(world)), legs };
  bySlots.set(slots, out);
  return out;
}

const measured = pts => {
  const run = [0];
  for (let j = 1; j < pts.length; j++) run.push(run[j - 1] + pts[j].distanceTo(pts[j - 1]));
  return { pts, run };
};

// The point k (0..1) of the way along a path, by distance.
function along({ pts, run }, k) {
  const s = k * run[run.length - 1];
  let lo = 0, hi = run.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (run[mid] <= s) lo = mid; else hi = mid; }
  const span = run[hi] - run[lo];
  return pts[lo].clone().lerp(pts[hi], span > 0 ? (s - run[lo]) / span : 0);
}
