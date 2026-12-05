// The pour in the betting view: the marbles wait in the tray hung over the start board (Course.tray, built in
// src/track.js), one at each of its cups (Course.layout(n).cups); near the close of bets the tray tips, and one after
// another they roll over its lip, fall onto the board where the line-up was poured (layout drops) and roll on to
// their places in it (layout slots, Course.pileSlots), round the marbles already there just as Course.settle laid it
// out. Pure functions of the betting window's clock, so a player who joins or reloads mid-window sees the tray and the
// marbles where everyone else does. Only a picture: nothing here touches the physics or draws from the course's stream.
import * as THREE from 'three';
import { MARBLE_R } from '../track.js';

const TILT = THREE.MathUtils.degToRad(50);   // the tray's pouring angle
const TIP = 0.4, LEVEL = 0.6;   // seconds the tray takes to tip, and to come back level once the pour is over
const POUR = 2.1;   // seconds from the tray being tipped to the last marble in its slot (in any window from 4.5 s)
// Seconds a marble takes from its cup over the lip, and from the lip to the board; and the most it takes from there
// to its slot. A marble is in its slot GAP before the next one lands, so only one is on the board at a time and its
// way round the marbles already there is clear.
const OVER = 0.25, FALL = 0.35, ROLL = 0.5, GAP = 0.02;
const LEAVE = THREE.MathUtils.degToRad(60);   // where a marble leaves the lip's edge: so far round from square to the
                                              // board toward the gate
const LAND = -0.55;   // where it lands along the board, unless that is less than two marbles' radii behind one already
                      // there in its way down (then it lands against that one, where Course.settle has it meet it)
const ON_BOARD = MARBLE_R + 0.01;   // a marble's centre above the board (as Course.pileSlots)
const X = new THREE.Vector3(1, 0, 0);

// When the tray tips and when the pour is over (every marble in its slot), in seconds from the window opening: it
// ends 1.5 s before bets close and the tray tips 2.5 s before that (never in the first half second).
export function pourTimes(betSeconds) {
  const end = betSeconds - 1.5;
  return { tip: Math.max(0.5, end - 2.5), end };
}

const ease = u => u * u * (3 - 2 * u);

// The tray's tilt (radians, the lip down) t seconds into the window: level until it tips, at its pouring angle TIP
// seconds later, held there until the pour is over, then level again LEVEL seconds after that.
export function trayTilt(t, betSeconds) {
  const { tip, end } = pourTimes(betSeconds);
  if (t <= tip) return 0;
  if (t < end) return TILT * ease(Math.min(1, (t - tip) / TIP));
  return TILT * ease(Math.min(1, (end - tip) / TIP)) * (1 - ease(Math.min(1, (t - end) / LEVEL)));
}

// Tip the course's tray to where it is t seconds into the window.
export function tiltTray(course, t, betSeconds) {
  course.tray.group.rotation.x = -trayTilt(t, betSeconds);
}

// The pour's timing for n marbles: marble i leaves its cup at from + i * stagger, is over the lip `over` later, on
// the board `fall` after that and in its slot `roll` after that; the last one is in its slot when the pour is over.
// (A window too short for the whole pour has it all done faster.)
function timing(n, betSeconds) {
  const { tip, end } = pourTimes(betSeconds), run = Math.max(end - tip - TIP, 1e-3);
  const k = Math.min(1, run / POUR), over = OVER * k, fall = FALL * k, gap = GAP * k;
  const roll = Math.min(ROLL * k, (run - over - fall - gap * (n - 1)) / n);
  return { from: end - run, over, fall, roll, stagger: n > 1 ? (run - over - fall - roll) / (n - 1) : 0 };
}

const plans = new WeakMap();   // course -> n -> the ways the marbles take

// The ways n marbles take, in start-board coordinates. over: the way over the lip, in the tray's frame about its
// hinge ({ y, z }, as the tray hangs level): along the floor from the cup to the lip, round its back edge, across
// its top and round its front edge (the hinge) to where the marble leaves it (LEAVE, once the tray is tipped);
// every marble takes it at its cup's x. Then for each marble: where it lands, and its way on from there ({ x, z }):
// down the board and round the marbles already there to its slot (Course.settle's way).
function plan(course, n) {
  let byN = plans.get(course);
  if (!byN) plans.set(course, byN = new Map());
  if (byN.has(n)) return byN.get(n);
  const T = course.tray, L = course.layout(n), seg = course.startSeg;
  const lip = T.lip.height, t = T.lip.thickness, r = T.cupY - (T.hinge.y - lip);   // r: centre to the floor and edges
  const cz = T.cupZ - T.hinge.z, cy = r - lip, meet = Math.sqrt(r * r - cy * cy);   // the cup; at the back edge
  const over = [{ y: cy, z: cz }], arc = (z0, a, b) => {
    const k = Math.max(1, Math.ceil(Math.abs(b - a) / 0.05));
    for (let j = 0; j <= k; j++) { const f = a + (b - a) * j / k; over.push({ y: r * Math.cos(f), z: z0 + r * Math.sin(f) }); }
  };
  arc(t, Math.atan2(meet, cy), 0);   // from where it meets the back edge
  arc(0, 0, -(LEAVE - TILT));
  const marbles = L.slots.map((_, i) => {
    const trace = [];
    course.settle(L.slots.slice(0, i), L.drops[i], L.sides[i], trace);
    const land = Math.max(LAND, trace[0].z);
    return { cup: L.cups[i], drop: L.drops[i], land, board: measured([{ x: L.drops[i], z: land }, ...trace]) };
  });
  const out = { over: measured(over), marbles, slots: course.pileSlots(n), seg };
  byN.set(n, out);
  return out;
}

// A path (points with some of x, y, z) with the distance along it to each point.
const measured = pts => {
  const run = [0], d = (a, b, c) => (b[c] ?? 0) - (a[c] ?? 0);
  for (let j = 1; j < pts.length; j++) run.push(run[j - 1] + Math.hypot(d(pts[j - 1], pts[j], 'x'), d(pts[j - 1], pts[j], 'y'), d(pts[j - 1], pts[j], 'z')));
  return { pts, run, len: run[run.length - 1] };
};

// The point a share k (0..1) of the way along a path, by distance: { x, y, z } (whichever it has), and the
// direction of the piece it is on.
function along({ pts, run, len }, k) {
  const s = k * len;
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (run[mid] <= s) lo = mid; else hi = mid; }
  const a = pts[lo], b = pts[hi], span = run[hi] - run[lo], f = span > 0 ? Math.min(1, (s - run[lo]) / span) : 1;
  const at = {}, dir = {};
  for (const c of ['x', 'y', 'z']) if (c in a) { at[c] = a[c] + (b[c] - a[c]) * f; dir[c] = span > 0 ? (b[c] - a[c]) / span : 0; }
  return { at, dir };
}

// A point in the tray's frame ({ y, z } about the hinge) at across-track x, with the tray tipped by tilt, in
// start-board coordinates.
const inTray = (T, x, p, tilt) => new THREE.Vector3(x, p.y, p.z).applyAxisAngle(X, -tilt).add(T.hinge);

// Slot i's marble of n, t seconds into the betting window (betSeconds long), in world coordinates (a new vector).
// Until its turn it waits at its cup in the tray (tipping with it); then it rolls over the lip, speeding up; falls
// onto the board at its drop, drifting across from its cup as it falls; rolls on to its slot, slowing to a stop as it
// gets there (round the marbles already in theirs); and from then on stays there.
export function pourPose(course, n, i, t, betSeconds) {
  const P = plan(course, n), T = course.tray, m = P.marbles[i], { from, over, fall, roll, stagger } = timing(n, betSeconds);
  const t0 = from + i * stagger, t1 = t0 + over, t2 = t1 + fall, t3 = t2 + roll;
  if (t >= t3) return P.slots[i].clone();
  let p;
  if (t < t0) p = inTray(T, m.cup, P.over.pts[0], trayTilt(t, betSeconds));
  else if (t < t1) {
    const u = (t - t0) / over;
    p = inTray(T, m.cup, along(P.over, u * u).at, trayTilt(t, betSeconds));
  } else if (t < t2) {
    // a parabola from where it leaves the lip, as fast as it was going and the same way, to where it lands
    const tilt = trayTilt(t1, betSeconds), end = P.over.pts[P.over.pts.length - 1], dir = along(P.over, 1).dir;
    const p0 = inTray(T, m.cup, end, tilt);
    const v = new THREE.Vector3(0, dir.y, dir.z).applyAxisAngle(X, -tilt).multiplyScalar(2 * P.over.len / over * fall);
    const p1 = new THREE.Vector3(m.drop, ON_BOARD, m.land), u = (t - t1) / fall;
    p = p0.clone().addScaledVector(v, u).addScaledVector(p1.clone().sub(p0).sub(v), u * u);   // (across: from the cup to the drop)
  } else {
    const u = (t - t2) / roll, { at } = along(m.board, u * (3 - u * u) / 2);
    p = new THREE.Vector3(at.x, ON_BOARD, at.z);
  }
  return p.applyQuaternion(P.seg.quat).add(P.seg.origin);
}
