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
export const STAGGER = 0.08;   // seconds between one marble going over the lip and the next
const WAIT = 0.02;   // steps a marble goes over the lip later by, when no line keeps it clear (see schedule)
// The lines a marble can take once over the lip, least changed first: where it lands along the board (start-board z;
// never in front of where its way down meets a marble already there), and how much longer it takes to roll over the
// lip and to fall. Each marble takes the first that keeps it clear of the marbles before it, rolling on the board no
// faster than keeps it clear of them either (see follow).
const LINES = [];
for (const land of [-0.55, -0.45, -0.65, -0.35, -0.75]) for (const over of [1, 1.4, 1.8]) for (const fall of [1, 1.2, 1.4]) {
  LINES.push({ land, over, fall, cost: 2 * Math.abs(land + 0.55) + (over - 1) + 2 * (fall - 1) });
}
LINES.sort((a, b) => a.cost - b.cost);
const LEAVE = THREE.MathUtils.degToRad(75);   // where a marble leaves the lip's edge: so far round from square to the
                                              // board toward the gate (once the tray is fully tipped)
// Rolling on the board: the speed it lands at (at most), its top speed, how fast it speeds up and slows down, the
// most its velocity turns by where its way bends (it slows for a bend, as for the marble it meets there), and the
// least it slows to behind a marble in its way that is still moving (it doesn't stop). It slows to a stop in its slot.
const ROLL = { land: 1.5, top: 2, up: 6, down: 10, turn: 0.3, least: 0.1 };   // (u/s, u/s², u/s, u/s)
const CLEAR = 2 * MARBLE_R + 0.003;   // two marbles' centres never come closer (Course.settle's touch is 2R + 0.005)
const DT = 1 / 480;                   // the step the schedule works in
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

// Once bets are closed the tray and its stand are lifted clear, straight up, out of the countdown's picture, and put
// away there: from behind the pack, where the chase camera swings round to off the gate, the tray hung over the pen
// would hide the line-up. AWAY: how long it takes (seconds; the countdown is longer) and how high it goes.
export const AWAY = { time: 1.2, height: 6 };

// Lift the course's tray and stand to where they are s seconds after bets closed (s = Infinity: put away; s = 0: in
// place). Its tilt is left as it is.
export function clearTray(course, s) {
  const { group, stand, hinge } = course.tray, u = Math.min(1, Math.max(0, s / AWAY.time));
  const lift = _up.set(0, 1, 0).applyQuaternion(_iq.copy(course.startSeg.quat).invert()).multiplyScalar(AWAY.height * u * u);
  group.position.copy(hinge).add(lift);
  stand.position.copy(lift);
  group.visible = stand.visible = u < 1;
}
const _up = new THREE.Vector3(), _iq = new THREE.Quaternion();

// Once the race is cast, each marble hops from its stand-in's place in the pour to its own (src/scenes/race.js): both
// ends move with the pour, the marble eased from one to the other with a little arc (HOP.arc) over the rest. A hop
// takes HOP.min seconds, or longer for one over 1.8 apart (across the tray about 0.9 s), so that on top of the pour's
// own motion no marble moves more than about half a unit in a 20th of a second (tests/cast.test.ts).
export const HOP = { min: 0.45, speed: 4, arc: 0.45 };   // (s, u/s: the hop's average speed at most)

// How long a hop between places d apart (when it starts) takes, in seconds.
export const hopTime = d => Math.max(HOP.min, d / HOP.speed);

// Where a hopping marble is u of the way through its hop (0..1), from `from` (where its stand-in's place is now) to `to`
// (where its own is now), into out.
export function hopPose(from, to, u, out = new THREE.Vector3()) {
  const e = u * u * (3 - 2 * u);
  out.lerpVectors(from, to, e);
  out.y += Math.sin(Math.PI * u) * HOP.arc;
  return out;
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
// it; every marble takes it at its cup's x. Marble i goes over the lip as soon as the tray is past what the lip holds,
// STAGGER after marble i - 1, and takes the first of LINES that keeps it CLEAR of the marbles before it without
// stopping on the board: it falls onto the board at its drop and rolls on to its slot the way Course.settle laid it,
// round the marbles already there, slowing behind one in its way. If no line does (three marbles poured into one
// lane, the last resting on the middle one: about 1 field in 75 of seven, one marble 0.4-0.8 s late), it goes over the lip late, WAIT at a
// time, until the first line does.
function schedule(course, n, pace) {
  const T = course.tray, L = course.layout(n), { r, lip, t, meet } = shape(course);
  const over = [], arc = (z0, a, b) => {
    const k = Math.max(1, Math.ceil(Math.abs(b - a) / 0.05));
    for (let j = 0; j <= k; j++) { const f = a + (b - a) * j / k; over.push({ y: r * Math.cos(f), z: z0 + r * Math.sin(f) }); }
  };
  arc(t, Math.atan2(meet, r - lip), 0);   // from resting against the lip's back edge
  arc(0, 0, -(LEAVE - TILT));
  const hold = solve(s => tipped(s) - holdTilt(course), 0, TIP);
  const P = { T, over: measured(over), hold, pace, marbles: [], slots: course.pileSlots(n), seg: course.startSeg };
  const steps = [];   // each scheduled marble's position (start-board) every DT from the tip, until it is in its slot
  for (let i = 0; i < n; i++) {
    const trace = [];
    course.settle(L.slots.slice(0, i), L.drops[i], L.sides[i], trace);
    const m = { cup: L.cups[i], drop: L.drops[i], slot: L.slots[i] };
    P.marbles.push(m);
    const take = (line, go = hold + i * STAGGER) => {
      m.land = Math.max(line.land, trace[0].z);
      Object.assign(m, { overT: OVER * line.over / pace, fallT: FALL * line.fall / pace }, rolling([{ x: m.drop, z: m.land }, ...trace], pace));
      release(P, m, go, steps);
    };
    if (!LINES.some(line => (take(line), !m.stopped && gap(P, m, steps, true) >= CLEAR))) {
      // no line keeps it clear without stopping on the board: it goes over the lip late, as soon as one does
      let go = hold + i * STAGGER;
      for (;;) {
        go += WAIT;
        take(LINES[0], go);
        if (gap(P, m, steps, true) >= CLEAR || go > 20) break;
      }
    }
    const at = [];
    for (let k = 0; k * DT <= m.arrive + DT; k++) at.push(motion(P, m, k * DT));
    steps.push(at);
  }
  P.last = Math.max(...P.marbles.map(m => m.arrive));
  return P;
}

// Where marble j (of steps) is at step k (in its slot once it has got there).
const stepAt = (at, k) => at[Math.max(0, Math.min(k, at.length - 1))];

// How close m, released as set, comes to the marbles scheduled before it (steps), from its release until it and they
// are all in their slots: its closest approach, or (first) as soon as it is found closer than CLEAR, that.
function gap(P, m, steps, first) {
  let least = Infinity;
  const last = Math.max(Math.ceil(m.arrive / DT) + 1, ...steps.map(at => at.length));
  for (let k = Math.floor(m.release / DT); k <= last; k++) {
    const p = motion(P, m, k * DT);
    for (const at of steps) {
      const d = p.distanceTo(stepAt(at, k));
      if (d < least) { least = d; if (first && d < CLEAR) return d; }
    }
  }
  return least;
}

// The root of f between a and b (f(a) < 0 < f(b)), by halving.
function solve(f, a, b) {
  for (let k = 0; k < 50; k++) { const c = (a + b) / 2; if (f(c) < 0) a = c; else b = c; }
  return (a + b) / 2;
}

// Release m at time go: it goes over the lip from then, leaves it m.overT later (where, and how fast: the tray may
// still be tipping), lands m.fallT after that, and rolls on to its slot (follow).
function release(P, m, go, steps) {
  m.release = go;
  const t1 = go + m.overT, h = 1e-4;
  m.exit = overAt(P, m, t1);
  m.exitV = m.exit.clone().sub(overAt(P, m, t1 - h)).divideScalar(h);
  follow(m, t1 + m.fallT, steps);
}

// m's roll on the board from landing at t2: every DT it goes as fast as its way allows (ROLL), speeding up or slowing
// down gently, unless from where that brings it, slowing down, it could not stop short of a marble before it (steps)
// as that marble is then: then it slows down. Slowing below ROLL.least where its way doesn't, it would have to stop:
// m.stopped says so (the line is not taken). Sets m.rolled (how far along its way it is every DT from landing) and
// m.arrive.
function follow(m, t2, steps) {
  const { board, len } = m, down = ROLL.down * m.pace ** 2, up = ROLL.up * m.pace ** 2, k2 = Math.round(t2 / DT);
  const near = (s, k) => {
    const q = pointOn(board, s), p = new THREE.Vector3(q.x, ON_BOARD, q.z);
    return steps.some(at => p.distanceToSquared(stepAt(at, k)) < CLEAR * CLEAR);
  };
  const rolled = [0];
  let s = 0, v = board[0].v;
  m.stopped = false;
  for (let k = k2 + 1; s < len && rolled.length < 20 / DT; k++) {
    let w = Math.min(v + up * DT, capOn(board, s + v * DT));
    const ahead = Math.min(len, s + w * DT), stop = Math.min(len, ahead + w * w / (2 * down));
    if (w > 0 && (near(ahead, k) || near((ahead + stop) / 2, k) || near(stop, k)) && !near(s, k)) {
      w = Math.max(0, v - down * DT);
      if (w < Math.min(ROLL.least * m.pace, capOn(board, s))) m.stopped = true;
    }
    s = Math.min(len, s + (v + w) / 2 * DT);
    if (len - s < 1e-6) s = len;
    v = w;
    rolled.push(s);
  }
  m.rolled = rolled;
  m.arrive = t2 + (rolled.length - 1) * DT;
}

// m on its way over the lip at s (from the tip), in start-board coordinates.
function overAt(P, m, s) {
  const u = (s - m.release) / m.overT;
  return inTray(P.T, m.cup, along(P.over, u * u).at, tipped(s));
}

// A point in the tray's frame ({ y, z } about the hinge) at across-track x, with the tray tipped by tilt, in
// start-board coordinates.
const inTray = (T, x, p, tilt) => new THREE.Vector3(x, p.y, p.z).applyAxisAngle(X, -tilt).add(T.hinge);

// The way on the board (pts, { x, z }) with the most speed it may have along it: it lands at up to ROLL.land, speeds
// up and slows down gently, slows for each bend so its velocity turns by at most ROLL.turn there, and comes to a stop
// at the end; all pace times as fast (the turn at a bend as sharp). Returns { board: the way in pieces of at most
// 1 cm, with the distance (s) and that speed (v) at each point, len: its length, landV: the velocity it lands with
// ({ x, z }), pace }.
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
  fine.forEach((p, k) => { p.v = v[k]; });
  const d0 = pts.length > 1 ? dir(pts[0], pts[1]) : { x: 0, z: -1 };
  return { board: fine, len: fine[fine.length - 1].s, landV: { x: d0.x * v[0], z: d0.z * v[0] }, pace };
}

// The point of the board way s along it ({ x, z }), and the most speed it may have there.
function on(board, s) {
  let lo = 0, hi = board.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (board[mid].s <= s) lo = mid; else hi = mid; }
  const a = board[lo], b = board[hi], d = b.s - a.s, f = d > 0 ? Math.max(0, Math.min(1, (s - a.s) / d)) : 1;
  return { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f, v: a.v + (b.v - a.v) * f };
}
const pointOn = (board, s) => on(board, s);
const capOn = (board, s) => on(board, Math.min(s, board[board.length - 1].s)).v;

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
  const t1 = m.release + m.overT, F = m.fallT, t2 = t1 + F;
  if (s < t1) return overAt(P, m, s);
  if (s < t2) {
    // across and along the board: from where and how fast it left the lip to where and how fast it lands; square
    // to the board: falling from the lip (as if under a steady pull), landing at whatever speed that gives
    const u = (s - t1) / F, e = m.exit, v = m.exitV;
    return new THREE.Vector3(hermite(e.x, v.x * F, m.drop, m.landV.x * F, u),
      e.y + v.y * F * u + (ON_BOARD - e.y - v.y * F) * u * u,
      hermite(e.z, v.z * F, m.land, m.landV.z * F, u));
  }
  const f = (s - t2) / DT, k = Math.min(Math.floor(f), m.rolled.length - 2), a = m.rolled[k], b = m.rolled[k + 1];
  const at = pointOn(m.board, a + (b - a) * (f - k));
  return new THREE.Vector3(at.x, ON_BOARD, at.z);
}

// Slot i's marble of n, t seconds into the betting window (betSeconds long), in world coordinates (a new vector).
export function pourPose(course, n, i, t, betSeconds) {
  const { tip, end } = pourTimes(betSeconds), P = plan(course, n, end - tip);
  if (t >= end) return P.slots[i].clone();
  return motion(P, P.marbles[i], t - tip).applyQuaternion(P.seg.quat).add(P.seg.origin);
}
