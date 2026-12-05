// The pour in the betting view: the marbles wait in the tray hung over the start board (Course.tray, built in
// src/track.js), one at each of its cups (Course.layout(n).cups), resting against its lip; near the close of bets the
// tray tips, and once it is past what the lip can hold they roll over it nearly together, fall onto the board where
// the line-up was poured (layout drops) and roll on to their places in it (layout slots, Course.pileSlots), round
// the marbles already there just as Course.settle laid it out. Pure functions of the betting window's clock, so a
// player who joins or reloads mid-window sees the tray and the marbles where everyone else does. Only a picture:
// nothing here touches the physics or draws from the course's stream.
import * as THREE from 'three';
import { MARBLE_R } from '../track.js';

const TILT = THREE.MathUtils.degToRad(50);   // the tray's pouring angle
const TIP = 0.8, LEVEL = 0.6;   // seconds the tray takes to tip, and to come back level once the pour is over
const POUR = 4.5;   // seconds from the tray starting to tip to the end of the pour
const OVER = 0.25, FALL = 0.4;   // seconds a marble takes from the lip's back edge over it, and from there to the board
const STAGGER = 0.08;   // seconds between one marble going over the lip and the next (at the soonest)
const WAIT = 0.02;      // steps a marble's release is put off by while its way meets a marble still moving
const LEAVE = THREE.MathUtils.degToRad(60);   // where a marble leaves the lip's edge: so far round from square to the
                                              // board toward the gate (once the tray is fully tipped)
const LAND = -0.55;   // where it lands along the board, unless that is less than two marbles' radii behind one already
                      // there in its way down (then it lands against that one, where Course.settle has it meet it)
// Rolling on the board: the speed it lands at (at most), its top speed, how fast it speeds up and slows down
// (u/s²), and the most its velocity turns by where its way bends (u/s: it slows for a bend, as for the marble it
// meets there). It slows to a stop in its slot.
const ROLL = { land: 0.8, top: 1.5, up: 1.5, down: 3, turn: 0.3 };
const CLEAR = 2 * MARBLE_R + 0.003;   // two marbles' centres never come closer (Course.settle's touch is 2R + 0.005)
const DT = 1 / 480;                   // the step the schedule checks that at
const ON_BOARD = MARBLE_R + 0.01;     // a marble's centre above the board (as Course.pileSlots)
const X = new THREE.Vector3(1, 0, 0);

// When the tray tips and when the pour is over (every marble in its slot), in seconds from the window opening: it
// ends 1.5 s before bets close and the tray tips 4.5 s before that (never in the first half second).
export function pourTimes(betSeconds) {
  const end = betSeconds - 1.5;
  return { tip: Math.max(0.5, end - POUR), end };
}

const ease = u => u * u * (3 - 2 * u);
const tipped = s => TILT * ease(Math.min(1, Math.max(0, s / TIP)));   // the tilt s seconds after it starts to tip

// The tray's tilt (radians, the lip down) t seconds into the window: level until it tips, at its pouring angle TIP
// seconds later, held there until the pour is over, then level again LEVEL seconds after that.
export function trayTilt(t, betSeconds) {
  const { tip, end } = pourTimes(betSeconds);
  if (t <= tip) return 0;
  if (t < end) return tipped(t - tip);
  return tipped(end - tip) * (1 - ease(Math.min(1, (t - end) / LEVEL)));
}

// Tip the course's tray to where it is t seconds into the window.
export function tiltTray(course, t, betSeconds) {
  course.tray.group.rotation.x = -trayTilt(t, betSeconds);
}

// The tray's shape as the marbles meet it: r, a marble's centre to the floor and the lip's edges; lip, its height
// and thickness; meet, how far behind the lip's back face a marble resting against it is.
function shape(course) {
  const T = course.tray, lip = T.lip.height, r = T.cupY - (T.hinge.y - lip);
  return { r, lip, t: T.lip.thickness, meet: Math.sqrt(r * r - (r - lip) ** 2) };
}

// The tilt past which the lip no longer holds a marble resting against it: its centre is then downhill of the lip's
// edge. (The tray hangs square to the start board, which slopes down toward the gate.)
export function holdTilt(course) {
  const { r, lip, meet } = shape(course);
  return Math.atan2(meet, r - lip) - course.startSeg.slope;
}

const plans = new WeakMap();   // course -> "n span" -> the pour

// The pour of n marbles (see schedule) for a pour span seconds long, from the tip to the end. A window too short for
// it at its usual pace has the marbles go faster once released (pace), just fast enough that the last is in its slot
// by the end. Worked out the first time it is asked, then kept.
function plan(course, n, span) {
  let byN = plans.get(course);
  if (!byN) plans.set(course, byN = new Map());
  const key = `${n} ${span}`;
  if (byN.has(key)) return byN.get(key);
  let P;
  for (let pace = 1; pace <= 3; pace += 0.1) if ((P = schedule(course, n, pace)).last <= span) break;
  byN.set(key, P);
  return P;
}

// The pour of n marbles, in start-board coordinates, with times in seconds from the tray starting to tip.
// over: the way over the lip, in the tray's frame about its hinge ({ y, z }, as the tray hangs level): from resting
// against the lip round its back edge, across its top and round its front edge (the hinge) to where the marble leaves
// it; every marble takes it at its cup's x. Then each marble's way on the board from where it lands ({ x, z }): down
// the board and round the marbles already there to its slot (Course.settle's way), with its speed along it. Marble i
// goes over the lip STAGGER after marble i - 1, the first as soon as the tray is past what the lip holds; one whose
// way would come within CLEAR of a marble still moving waits against the lip, WAIT at a time, until it is clear.
function schedule(course, n, pace) {
  const T = course.tray, L = course.layout(n), { r, lip, t, meet } = shape(course);
  const over = [], arc = (z0, a, b) => {
    const k = Math.max(1, Math.ceil(Math.abs(b - a) / 0.05));
    for (let j = 0; j <= k; j++) { const f = a + (b - a) * j / k; over.push({ y: r * Math.cos(f), z: z0 + r * Math.sin(f) }); }
  };
  arc(t, Math.atan2(meet, r - lip), 0);   // from resting against the lip's back edge
  arc(0, 0, -(LEAVE - TILT));
  const hold = solve(s => tipped(s) - holdTilt(course), 0, TIP);
  const P = { T, over: measured(over), hold, marbles: [], slots: course.pileSlots(n), seg: course.startSeg, overT: OVER / pace, fallT: FALL / pace };
  const steps = [];   // each scheduled marble's position (start-board) every DT from the tip
  for (let i = 0; i < n; i++) {
    const trace = [];
    course.settle(L.slots.slice(0, i), L.drops[i], L.sides[i], trace);
    const land = Math.max(LAND, trace[0].z);
    const m = { cup: L.cups[i], drop: L.drops[i], land, slot: L.slots[i], ...rolling([{ x: L.drops[i], z: land }, ...trace], pace) };
    P.marbles.push(m);
    // the soonest it can go without meeting a marble still moving (once all before it are in their slots, it can)
    const settled = Math.max(0, ...P.marbles.slice(0, i).map(q => q.arrive));
    let go = Math.max(hold + i * STAGGER, i ? P.marbles[i - 1].release + STAGGER : 0);
    for (;;) {
      release(P, m, go);
      if (go >= settled || clear(P, m, steps)) break;
      go += WAIT;
    }
    const at = [];
    for (let k = 0; k * DT <= m.arrive + DT; k++) at.push(motion(P, m, k * DT));
    steps.push(at);
  }
  P.last = Math.max(...P.marbles.map(m => m.arrive));
  return P;
}

// Whether m, released as set, keeps CLEAR of every marble scheduled before it (steps) while it moves.
function clear(P, m, steps) {
  for (let k = Math.floor(m.release / DT); k * DT <= m.arrive + DT; k++) {
    const p = motion(P, m, k * DT);
    for (const at of steps) {
      const q = at[Math.min(k, at.length - 1)];
      if (p.distanceToSquared(q) < CLEAR * CLEAR) return false;
    }
  }
  return true;
}

// The root of f between a and b (f(a) < 0 < f(b)), by halving.
function solve(f, a, b) {
  for (let k = 0; k < 50; k++) { const c = (a + b) / 2; if (f(c) < 0) a = c; else b = c; }
  return (a + b) / 2;
}

// Release m at time go: it goes over the lip from then, leaves it P.overT later (where, and how fast: the tray may
// still be tipping), lands P.fallT after that and is in its slot when its roll is over.
function release(P, m, go) {
  m.release = go;
  const t1 = go + P.overT, h = 1e-4;
  m.exit = overAt(P, m, t1);
  m.exitV = m.exit.clone().sub(overAt(P, m, t1 - h)).divideScalar(h);
  m.arrive = t1 + P.fallT + m.time;
}

// m on its way over the lip at s (from the tip), in start-board coordinates.
function overAt(P, m, s) {
  const u = (s - m.release) / P.overT;
  return inTray(P.T, m.cup, along(P.over, u * u).at, tipped(s));
}

// A point in the tray's frame ({ y, z } about the hinge) at across-track x, with the tray tipped by tilt, in
// start-board coordinates.
const inTray = (T, x, p, tilt) => new THREE.Vector3(x, p.y, p.z).applyAxisAngle(X, -tilt).add(T.hinge);

// The way on the board (pts, { x, z }) with the speed along it: it lands at up to ROLL.land, speeds up and slows down
// gently, slows for each bend so its velocity turns by at most ROLL.turn there, and comes to a stop at the end; all
// pace times as fast (the turn at a bend as sharp).
// Returns { board: the way in pieces of at most 1 cm, with the distance and speed at each point and the time it
// reaches each, time: how long it takes, landV: the velocity it lands with ({ x, z }) }.
function rolling(way, pace) {
  const land = ROLL.land * pace, top = ROLL.top * pace, up = ROLL.up * pace * pace, down = ROLL.down * pace * pace;
  const pts = [way[0]];
  for (const p of way.slice(1)) if (Math.hypot(p.x - pts[pts.length - 1].x, p.z - pts[pts.length - 1].z) > 1e-9) pts.push(p);
  const dir = (a, b) => { const l = Math.hypot(b.x - a.x, b.z - a.z); return { x: (b.x - a.x) / l, z: (b.z - a.z) / l }; };
  // the most it may be going at each corner of the way
  const cap = pts.map((p, k) => {
    if (k === pts.length - 1) return 0;
    if (k === 0) return land;
    const a = dir(pts[k - 1], p), b = dir(p, pts[k + 1]), turn = Math.hypot(b.x - a.x, b.z - a.z);   // = 2 sin(angle / 2)
    return Math.min(top, turn > 1e-9 ? ROLL.turn / turn : Infinity);
  });
  // in pieces of at most 1 cm
  const fine = [{ ...pts[0], s: 0, cap: cap[0] }];
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1], b = pts[k], l = Math.hypot(b.x - a.x, b.z - a.z), m = Math.ceil(l / 0.01), s0 = fine[fine.length - 1].s;
    for (let j = 1; j <= m; j++) fine.push({ x: a.x + (b.x - a.x) * j / m, z: a.z + (b.z - a.z) * j / m, s: s0 + l * j / m, cap: j === m ? cap[k] : top });
  }
  const v = fine.map(p => p.cap);
  for (let k = fine.length - 2; k >= 0; k--) v[k] = Math.min(v[k], Math.sqrt(v[k + 1] ** 2 + 2 * down * (fine[k + 1].s - fine[k].s)));
  for (let k = 1; k < fine.length; k++) v[k] = Math.min(v[k], Math.sqrt(v[k - 1] ** 2 + 2 * up * (fine[k].s - fine[k - 1].s)));
  let time = 0;
  fine.forEach((p, k) => {
    p.v = v[k];
    if (k) time += 2 * (p.s - fine[k - 1].s) / (v[k] + v[k - 1]);
    p.t = time;
  });
  const d0 = pts.length > 1 ? dir(pts[0], pts[1]) : { x: 0, z: -1 };
  return { board: fine, time, landV: { x: d0.x * v[0], z: d0.z * v[0] } };
}

// Where along its way on the board it is s seconds after landing.
function rolled(board, s) {
  let lo = 0, hi = board.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (board[mid].t <= s) lo = mid; else hi = mid; }
  const a = board[lo], b = board[hi], d = b.s - a.s;
  if (d <= 0) return { x: b.x, z: b.z };
  const acc = (b.v * b.v - a.v * a.v) / (2 * d), tt = Math.min(s - a.t, b.t - a.t);
  const f = Math.min(1, (a.v * tt + acc * tt * tt / 2) / d);
  return { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f };
}

// A path (points with some of x, y, z) with the distance along it to each point.
const measured = pts => {
  const run = [0], d = (a, b, c) => (b[c] ?? 0) - (a[c] ?? 0);
  for (let j = 1; j < pts.length; j++) run.push(run[j - 1] + Math.hypot(d(pts[j - 1], pts[j], 'x'), d(pts[j - 1], pts[j], 'y'), d(pts[j - 1], pts[j], 'z')));
  return { pts, run, len: run[run.length - 1] };
};

// The point a share k (0..1) of the way along a path, by distance: { x, y, z } (whichever it has).
function along({ pts, run, len }, k) {
  const s = k * len;
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (run[mid] <= s) lo = mid; else hi = mid; }
  const a = pts[lo], b = pts[hi], span = run[hi] - run[lo], f = span > 0 ? Math.min(1, (s - run[lo]) / span) : 1;
  const at = {};
  for (const c of ['x', 'y', 'z']) if (c in a) at[c] = a[c] + (b[c] - a[c]) * f;
  return { at };
}

// Hermite: from a going va to b going vb, a share u of the way (va, vb: per the whole way).
const hermite = (a, va, b, vb, u) => {
  const u2 = u * u, u3 = u2 * u;
  return a * (2 * u3 - 3 * u2 + 1) + va * (u3 - 2 * u2 + u) + b * (3 * u2 - 2 * u3) + vb * (u3 - u2);
};

// Marble m at s seconds from the tip (start-board coordinates; a new vector). Until its release it rests against the
// lip at its cup, tipping with the tray; then it rolls over the lip, speeding up; falls onto the board at its drop,
// drifting across from its cup as it falls, and lands rolling along the board as fast as it goes on; rolls on to
// its slot; and from then on stays there.
function motion(P, m, s) {
  if (s >= m.arrive) return new THREE.Vector3(m.slot.x, ON_BOARD, m.slot.z);
  if (s < m.release) return inTray(P.T, m.cup, P.over.pts[0], tipped(s));
  const t1 = m.release + P.overT, F = P.fallT, t2 = t1 + F;
  if (s < t1) return overAt(P, m, s);
  if (s < t2) {
    // across and along the board: from where and how fast it left the lip to where and how fast it lands; square
    // to the board: falling from the lip (as if under a steady pull), landing at whatever speed that gives
    const u = (s - t1) / F, e = m.exit, v = m.exitV;
    return new THREE.Vector3(hermite(e.x, v.x * F, m.drop, m.landV.x * F, u),
      e.y + v.y * F * u + (ON_BOARD - e.y - v.y * F) * u * u,
      hermite(e.z, v.z * F, m.land, m.landV.z * F, u));
  }
  const at = rolled(m.board, s - t2);
  return new THREE.Vector3(at.x, ON_BOARD, at.z);
}

// Slot i's marble of n, t seconds into the betting window (betSeconds long), in world coordinates (a new vector).
export function pourPose(course, n, i, t, betSeconds) {
  const { tip, end } = pourTimes(betSeconds), P = plan(course, n, end - tip);
  if (t >= end) return P.slots[i].clone();
  return motion(P, P.marbles[i], t - tip).applyQuaternion(P.seg.quat).add(P.seg.origin);
}
