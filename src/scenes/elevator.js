// The elevator in the betting view: while bets are placed, the lift (Course.elevator, built in src/track.js) carries
// the marbles up from the tray at its foot, one per step, and tips them into the pen, where each rolls to its place
// in the clump (RaceSim.slots). A pure function of the clock, so a player who joins or reloads mid-window sees the
// lift where everyone else does. Only a picture: nothing here touches the physics or the course's random stream.
import * as THREE from 'three';
import { MARBLE_R } from '../track.js';

const STROKE = 0.6;   // share of each beat the lift spends lifting (the rest the marbles rest on their steps)
// the tip into the pen (from the top step down the chute to the clump) takes this share of the lift's run, within
// these bounds (seconds)
const TIP = { share: 0.22, min: 1, max: 1.6 };
const D = 2 * MARBLE_R + 0.005;   // two marbles' centres when they touch (as the clump is laid)

// When the lift runs, in seconds from the window opening: the first marble starts riding at start and the last one
// reaches the pile at end, 1.5 s before bets close; at most 12 s (less for a small field), so a long window doesn't
// leave the lift idle and a short one simply runs it faster.
export function liftTimes(betSeconds, n) {
  const end = betSeconds - 1.5;
  return { start: Math.max(0, end - Math.min(12, 1.6 * n + 4)), end };
}

// The lift's beat: every beat each riding marble goes up a step (and the tray moves up one place). Marble i boards
// on beat i and reaches the top step after steps - 1 more, then tips into the pen, taking `tip` seconds; the last
// one arrives at end.
function beat(betSeconds, n, steps) {
  const { start, end } = liftTimes(betSeconds, n), run = Math.max(end - start, 1e-3);
  const tip = Math.min(TIP.max, Math.max(TIP.min, TIP.share * run), run / 2);
  return { start, tip, beat: (run - tip) / (n - 1 + steps - 1) };
}

const HOP = 0.24;      // how far a marble is lifted off the line of the steps mid-lift, to clear the step above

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
// over the edge of each); at the top it rolls down the chute into the back of the pen and on to its slot, over the
// marbles already there; from then on it stays in its slot. A new vector.
export function elevatorPose(course, slots, i, t, betSeconds) {
  const E = course.elevator, last = E.steps - 1;
  const { start, tip, beat: b } = beat(betSeconds, slots.length, E.steps);
  const x = (t - start) / b;
  if (x >= i + last) {
    const k = (t - start - (i + last) * b) / tip;
    return k >= 1 ? slots[i].clone() : along(tipPath(course, slots, i), k);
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

const paths = new WeakMap();   // course -> slots -> [path per marble]

// Marble i's way from the top step to its slot: along the chute, a drop over the back rail into the pen beside it,
// along the back of the pen to the mouth, then down to its slot; wherever a marble that arrived before it lies in
// the way, it rolls over the top. A polyline (world) with its running lengths.
function tipPath(course, slots, i) {
  let bySlots = paths.get(course);
  if (!bySlots) paths.set(course, bySlots = new WeakMap());
  let list = bySlots.get(slots);
  if (!list) bySlots.set(slots, list = []);
  if (list[i]) return list[i];

  const seg = course.startSeg, E = course.elevator;
  const local = p => p.clone().sub(seg.origin).applyQuaternion(seg.inv), world = p => p.clone().applyQuaternion(seg.quat).add(seg.origin);
  const [top, edge, turn, drop] = E.chute.map(local), mouth = local(course.startPen(slots.length).mouth);
  const goal = local(slots[i]), before = slots.slice(0, i).map(local);
  const land = new THREE.Vector3(drop.x, goal.y, mouth.z), over = new THREE.Vector3(drop.x, 0.8, land.z);
  const pts = [top];
  const line = (b) => {   // on to b in pieces of at most 5 cm
    const a = pts[pts.length - 1], k = Math.ceil(a.distanceTo(b) / 0.05);
    for (let j = 1; j <= k; j++) pts.push(a.clone().lerp(b, j / k));
  };
  line(edge);   // off the top step sideways, level until clear of it
  line(turn);
  line(drop);
  // off the end of the chute: on forward over the back rail, falling ever faster, then straight down
  for (let j = 1; j <= 24; j++) {
    const s = j / 24;
    pts.push(new THREE.Vector3(drop.x, drop.y + (over.y - drop.y) * s * s, over.z + (drop.z - over.z) * (1 - s) * (1 - s)));
  }
  line(land);
  line(new THREE.Vector3(mouth.x, goal.y, mouth.z));
  line(goal);
  // over the marbles already in the pile (local y is height off the board)
  for (const p of pts) for (const q of before) {
    const dx = p.x - q.x, dz = p.z - q.z, h = D * D - dx * dx - dz * dz;
    if (h > 0) p.y = Math.max(p.y, goal.y + Math.sqrt(h));
  }
  const out = pts.map(world);
  out[out.length - 1] = slots[i].clone();
  const run = [0];
  for (let j = 1; j < out.length; j++) run.push(run[j - 1] + out[j].distanceTo(out[j - 1]));
  return (list[i] = { pts: out, run });
}

// The point k (0..1) of the way along a path, by distance.
function along({ pts, run }, k) {
  const s = k * run[run.length - 1];
  let lo = 0, hi = run.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (run[mid] <= s) lo = mid; else hi = mid; }
  const span = run[hi] - run[lo];
  return pts[lo].clone().lerp(pts[hi], span > 0 ? (s - run[lo]) / span : 0);
}
