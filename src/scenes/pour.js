// The start in the betting view: the marbles wait in a row at the top of the ramp behind the start board (Course.ramp,
// built in src/track.js), one at each of its cups (Course.layout(n).cups), held by its bar; near the close of bets the
// bar drops out of their way and they roll down the ramp nearly together, speeding up all the way, fly off its lip
// onto the board near where the line-up was poured (layout drops) and roll on to their places in it (layout slots,
// Course.pileSlots), round the marbles already there just as Course.settle laid it out. Pure functions of the betting
// window's clock, so a player who joins or reloads mid-window sees the ramp and the marbles where everyone else does.
// Only a picture: nothing here touches the physics or draws from the course's stream.
import * as THREE from 'three';
import { MARBLE_R, RAMP } from '../track.js';

const BEFORE = 6;   // seconds from the bar dropping to the end of the pour (all a window has, if it has less)
// Seconds a marble takes down the ramp, from the bar to the lip: DOWN, less in a window shorter than BEFORE, but never
// less than SHORTEST (any faster and it would fly off the lip too far to land behind the marbles already on the gate)
const DOWN = 1.6, SHORTEST = 1.4;
const LEAD = 0.05;   // seconds the bar has been dropping when the first marble starts down
// How fast a marble goes off the lip: so many times its average speed down the ramp (from 1.5 to 3 it speeds up all
// the way down; at 1.5 it would be at its top speed just as it reaches the lip).
const END = 1.6;
// Seconds the bar takes to drop into its slot, and to come back up once the pour is over
const BAR = { open: 0.2, close: 0.6 };
// The pull on a marble in the air (u/s²): PULL at pace 1, pace² times that in a faster pour, but no more than PULL_MOST
const PULL = 12, PULL_MOST = 20;
const DRIFT_MOST = 30;   // the sharpest change of a marble's velocity across the board as it drifts in the air (u/s²)
const STAGGER = 0.08;   // seconds between one marble starting down the ramp and the next
const WAIT = 0.02;   // steps a marble starts down the ramp later by, when no line keeps it clear (see schedule)
// The lines a marble can take, least changed first: how fast it lands (a share of ROLL.land: the slower, the sooner it
// lands), how much longer it takes down the ramp (ROLL_LAG a step) and how much longer it takes to fall (the pull
// weaker by its square). Each marble takes the first that keeps it clear of the marbles before it, rolling on the
// board no faster than keeps it clear of them either (see follow).
const LINES = [];
for (const land of [1, 0.7, 0.4, 0.15]) for (const roll of [1, 1.4, 1.8]) for (const fall of [1, 1.2, 1.4]) {
  LINES.push({ land, roll, fall, cost: 2 * (1 - land) + (roll - 1) + 2 * (fall - 1) });
}
LINES.sort((a, b) => a.cost - b.cost);
const ROLL_LAG = 0.25;   // a line's way down the ramp takes ROLL_LAG * (roll - 1) seconds longer (at pace 1)
// Rolling on the board: the speed it lands at (at most), its top speed, how fast it speeds up and slows down, the
// most its velocity turns by where its way bends (it slows for a bend, as for the marble it meets there), and the
// least it slows to behind a marble in its way that is still moving (it doesn't stop). It slows to a stop in its slot.
const ROLL = { land: 1.5, top: 2, up: 6, down: 10, turn: 0.3, least: 0.1 };   // (u/s, u/s², u/s, u/s)
const CLEAR = 2 * MARBLE_R + 0.003;   // two marbles' centres never come closer (Course.settle's touch is 2R + 0.005)
const DT = 1 / 480;                   // the step the schedule works in
const ON_BOARD = MARBLE_R + 0.01;     // a marble's centre above the board (as Course.pileSlots)
const RC = MARBLE_R + RAMP.clear;     // a marble's centre above the ramp's floor
const PAST = 0.04;   // how far past the lip a marble keeps to the ramp's line before it falls (going too fast to follow
                     // the edge round, it leaves it as it passes over it)
const X = new THREE.Vector3(1, 0, 0);

// When the bar drops (lift: it lets them go), when the first marble leaves the ramp's line PAST its lip (tip: LEAD and
// its way down later) and when the pour is over (every marble in its slot), in seconds from the window opening: it
// ends 1.5 s before bets close and the bar drops BEFORE seconds before that (never in the first half second).
export function pourTimes(betSeconds) {
  const end = betSeconds - 1.5, lift = Math.max(0.5, end - BEFORE);
  return { lift, tip: lift + LEAD + Math.max(SHORTEST, DOWN * Math.min(1, (end - lift) / BEFORE)), end };
}

const ease = u => u * u * (3 - 2 * u);

// How far the bar has dropped t seconds into the window, as a share of the way into its slot (0 up, holding the
// marbles; 1 down, under the floor): up until lift, down BAR.open later (fast at first, so it is out of the first
// marble's way as it starts), there until the pour is over, then up again BAR.close after that. Dropping, it is never
// between a marble and anyone looking at the ramp from above it.
function barDown(t, betSeconds) {
  const { lift, end } = pourTimes(betSeconds);
  if (t <= lift) return 0;
  if (t < end) { const u = Math.min(1, (t - lift) / BAR.open); return 1 - (1 - u) * (1 - u); }
  return 1 - ease(Math.min(1, (t - end) / BAR.close));
}

// Set the course's ramp (its bar) to where it is t seconds into the window.
export function poseRamp(course, t, betSeconds) {
  const T = course.ramp;
  T.bar.position.y = T.barY + (T.barDown - T.barY) * barDown(t, betSeconds);
}

// Once bets are closed the ramp and its legs are lifted clear, straight up, out of the countdown's picture, and put
// away there: from behind the pack, where the chase camera swings round to off the gate, the ramp behind the pen
// would hide the line-up. AWAY: how long it takes (seconds; the countdown is longer) and how high it goes.
export const AWAY = { time: 1.2, height: 6 };

// Lift the course's ramp and legs to where they are s seconds after bets closed (s = Infinity: put away; s = 0: in
// place). Its bar is left as it is.
export function clearRamp(course, s) {
  const { group, legs, hinge } = course.ramp, u = Math.min(1, Math.max(0, s / AWAY.time));
  const lift = _up.set(0, 1, 0).applyQuaternion(_iq.copy(course.startSeg.quat).invert()).multiplyScalar(AWAY.height * u * u);
  group.position.copy(hinge).add(lift);
  legs.position.copy(lift);
  group.visible = legs.visible = u < 1;
}
const _up = new THREE.Vector3(), _iq = new THREE.Quaternion();

// Once the race is cast, each marble hops from its stand-in's place in the pour to its own (src/scenes/race.js): both
// ends move with the pour, the marble eased from one to the other with a little arc (HOP.arc) over the rest. A hop
// takes HOP.min seconds, or longer for one over 2.2 apart (across the ramp about 0.9 s), so that on top of the pour's
// own motion (a marble landing falls about 4 u/s) no marble moves more than about half a unit in a 20th of a second
// (tests/cast.test.ts).
export const HOP = { min: 0.55, speed: 4, arc: 0.45 };   // (s, u/s: the hop's average speed at most)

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

const plans = new WeakMap();   // course -> "n span down" -> the pour

// The pour of n marbles (see schedule) for a pour span seconds long from the tip to the end, the way down the ramp
// taking down seconds. A window too short for it at its usual pace has the marbles go faster once off the lip (pace),
// just fast enough that the last is in its slot by the end. Worked out the first time it is asked, then kept.
function plan(course, n, span, down) {
  let byN = plans.get(course);
  if (!byN) plans.set(course, byN = new Map());
  const key = `${n} ${span} ${down}`;
  if (byN.has(key)) return byN.get(key);
  let P;
  for (let pace = 1; pace <= 3; pace += 0.1) if ((P = schedule(course, n, pace, down)).last <= span) break;
  byN.set(key, P);
  return P;
}

// The pour of n marbles, in start-board coordinates, with times in seconds from the tip (the first marble leaving the
// ramp). Marble i starts down the ramp from its cup STAGGER after marble i - 1 (the first LEAD after the bar starts to
// drop, down seconds before the tip) and rolls down it speeding up all the way, leaving it down seconds later (or as
// much more as its line's roll asks) going END times its average speed for down seconds (v); it flies onto the board
// (see fly) and rolls on to its slot the way Course.settle laid it, round the marbles already there, slowing behind
// one in its way.
// It takes the first of LINES that keeps it CLEAR of the marbles before it without stopping on the board. If none does
// (three marbles poured into one lane, the last resting on the middle one: about 1 field in 90 of seven, more in a
// short window), it starts down the ramp late, WAIT at a time, until the first line does, as if caught on the bar (late;
// one marble, 0.5-0.8 s after its turn); once it starts it rolls on like the rest.
function schedule(course, n, pace, down) {
  const T = course.ramp, L = course.layout(n), v = END * (RAMP.travel + PAST) / down;
  const dir = new THREE.Vector3(0, 0, -1).applyAxisAngle(X, -RAMP.tilt);   // straight down the ramp
  const P = { T, down, v, pace, exitV: dir.multiplyScalar(v), marbles: [], slots: course.pileSlots(n), seg: course.startSeg };
  const steps = [];   // each scheduled marble's position (start-board) every DT from the tip, until it is in its slot
  for (let i = 0; i < n; i++) {
    const trace = [];
    course.settle(L.slots.slice(0, i), L.drops[i], L.sides[i], trace);
    const m = { cup: L.cups[i], slot: L.slots[i], late: false, exit: inRamp(T, L.cups[i], -PAST) };
    P.marbles.push(m);
    const take = (line, go = i * STAGGER) => {
      fly(P, m, trace, Math.min(PULL_MOST, PULL * pace * pace) / line.fall ** 2, line.land * ROLL.land * pace);
      release(P, m, go - down, go + ROLL_LAG * (line.roll - 1) / pace, steps);
    };
    if (!LINES.some(line => (take(line), !m.stopped && gap(P, m, steps, true) >= CLEAR))) {
      // no line keeps it clear without stopping on the board: it starts down the ramp late, as soon as one does
      let go = i * STAGGER;
      m.late = true;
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

// How close m, released as set, comes to the marbles scheduled before it (steps), from the tip until it and they are
// all in their slots: its closest approach, or (first) as soon as it is found closer than CLEAR, that.
function gap(P, m, steps, first) {
  let least = Infinity;
  const last = Math.max(Math.ceil(m.arrive / DT) + 1, ...steps.map(at => at.length));
  for (let k = 0; k <= last; k++) {
    const p = motion(P, m, k * DT);
    for (const at of steps) {
      const d = p.distanceTo(stepAt(at, k));
      if (d < least) { least = d; if (first && d < CLEAR) return d; }
    }
  }
  return least;
}

// Send m down the ramp: it leaves its cup at start, leaves the ramp (PAST its lip) at off, lands m.fallT later and
// rolls on to its slot (follow).
function release(P, m, start, off, steps) {
  Object.assign(m, { start, release: off });
  follow(m, off + m.fallT, steps);
}

// m's flight from the ramp to the board, under a pull g toward the board (weakened if need be so the flight is long
// enough for its drift across), landing going speed (at most) down the board, onto the way Course.settle laid for it
// (trace: from where it first meets a marble or the gate below its drop, round the marbles it rolls round, to its
// slot). It leaves the ramp going P.exitV. Along the board its velocity eases steadily from that to the one it lands
// with, so it lands half that change's worth short of where it would land without it (A); it lands behind the first
// point of its way well ahead of A, at that point's x, and rolls on down the board to it and on along its way. Across
// the board it drifts from its cup to there, speeding up and then slowing evenly, DRIFT_MOST at most. If no point of
// its way is ahead of A (a slot high behind the gate), it lands at A, stopped, and rolls back to its slot. Sets
// m.fallT, m.g, m.landAt ({ x, z }), m.airA (its steady change of velocity along the board) and its roll (rolling).
function fly(P, m, trace, g, speed) {
  const e = m.exit, v = P.exitV, h = e.y - ON_BOARD, flight = g => (v.y + Math.sqrt(v.y * v.y + 2 * g * h)) / g;
  let F = flight(g), k = -1, A = 0;
  for (let pass = 0; pass < 3; pass++) {   // (the point it lands behind sets the drift, which may lengthen the flight)
    A = e.z + v.z * F / 2;
    k = trace.findIndex(p => p.z < A - 0.05);
    const least = Math.sqrt(4 * Math.abs(trace[k < 0 ? trace.length - 1 : k].x - e.x) / DRIFT_MOST);
    if (F >= least - 1e-9) break;
    F = least; g = 2 * (h + v.y * F) / (F * F);
  }
  const to = k < 0 ? trace[trace.length - 1] : trace[k], way = k < 0 ? [to] : trace.slice(k);
  let s = k < 0 ? 0 : Math.min(speed, 2 * 0.9 * (A - to.z) / F);
  for (let pass = 0; ; pass++) {
    const landAt = { x: to.x, z: A - s * F / 2 };
    Object.assign(m, { fallT: F, g, landAt }, rolling([landAt, ...way], P.pace, s));
    if (m.board[0].v >= s - 1e-9 || pass > 4) break;
    s = m.board[0].v;   // its way is too short to roll on from there that fast: it lands slower, sooner
  }
  m.airA = (m.landV.z - v.z) / F;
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

// The centre of a marble on the ramp at across-track x, z up it from the lip, in start-board coordinates.
const inRamp = (T, x, z) => new THREE.Vector3(x, RC, z).applyAxisAngle(X, -RAMP.tilt).add(T.hinge);

// The way on the board (pts, { x, z }) with the most speed it may have along it: it lands at up to land, speeds up
// and slows down gently, slows for each bend so its velocity turns by at most ROLL.turn there, and comes to a stop at
// the end; all pace times as fast (the turn at a bend as sharp). Returns { board: the way in pieces of at most 1 cm,
// with the distance (s) and that speed (v) at each point, len: its length, landV: the velocity it lands with
// ({ x, z }), pace }.
function rolling(way, pace, land) {
  const top = ROLL.top * pace, up = ROLL.up * pace * pace, down = ROLL.down * pace * pace;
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

// Hermite: from a going va to b going vb, a share u of the way (va, vb: per the whole way).
const hermite = (a, va, b, vb, u) => {
  const u2 = u * u, u3 = u2 * u;
  return a * (2 * u3 - 3 * u2 + 1) + va * (u3 - 2 * u2 + u) + b * (3 * u2 - 2 * u3) + vb * (u3 - u2);
};

// Marble m at s seconds from the tip (start-board coordinates; a new vector). Until it starts it waits at its cup
// against the bar; then it rolls down the ramp, from rest, speeding up all the way to PAST the lip, where it is going
// P.v (a Hermite from 0 to that speed: END times the average speed of a way down taking P.down, and the speed never
// falls while it takes no more than twice that); flies onto the board (fly), landing rolling along it as fast as it
// goes on; rolls on to its slot; and from then on stays there.
function motion(P, m, s) {
  if (s >= m.arrive) return new THREE.Vector3(m.slot.x, ON_BOARD, m.slot.z);
  if (s < m.start) return inRamp(P.T, m.cup, RAMP.travel);
  if (s < m.release) {
    const D = m.release - m.start, way = RAMP.travel + PAST;
    return inRamp(P.T, m.cup, RAMP.travel - way * hermite(0, 0, 1, P.v * D / way, (s - m.start) / D));
  }
  const t1 = m.release, t2 = t1 + m.fallT;
  if (s < t2) {
    // in the air: across the board drifting (evenly faster, then evenly slower); along it, its velocity easing
    // steadily to the one it lands with; square to the board, falling faster and faster under the pull
    const u = s - t1, e = m.exit, v = P.exitV, f = u / m.fallT, d = m.landAt.x - e.x;
    return new THREE.Vector3(e.x + d * (f < 0.5 ? 2 * f * f : 1 - 2 * (1 - f) * (1 - f)), e.y + v.y * u - m.g * u * u / 2, e.z + v.z * u + m.airA * u * u / 2);
  }
  const f = (s - t2) / DT, k = Math.min(Math.floor(f), m.rolled.length - 2), a = m.rolled[k], b = m.rolled[k + 1];
  const at = pointOn(m.board, a + (b - a) * (f - k));
  return new THREE.Vector3(at.x, ON_BOARD, at.z);
}

// The pour for a field of n in a window betSeconds long.
const pourFor = (course, n, betSeconds) => {
  const { lift, tip, end } = pourTimes(betSeconds);
  return plan(course, n, end - tip, tip - lift);
};

// Slot i's marble of n, t seconds into the betting window (betSeconds long), in world coordinates (a new vector).
export function pourPose(course, n, i, t, betSeconds) {
  const { tip, end } = pourTimes(betSeconds), P = pourFor(course, n, betSeconds);
  if (t >= end) return P.slots[i].clone();
  return motion(P, P.marbles[i], t - tip).applyQuaternion(P.seg.quat).add(P.seg.origin);
}

// When each slot's marble of n starts down the ramp (seconds into the window), and whether the schedule held it back
// (late: it starts after the others, as if caught on the bar).
export function rampStarts(course, n, betSeconds) {
  const { tip } = pourTimes(betSeconds);
  return pourFor(course, n, betSeconds).marbles.map(m => ({ start: tip + m.start, late: m.late }));
}
