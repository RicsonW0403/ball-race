// The start: through the betting window the marbles wait in a row at the top of the ramp behind the start board
// (Course.ramp, built in src/track.js), in number order (waitSpot), held by its bar. Once bets are closed and the
// result is cast (which marble is which simulated body, so which slot of the line-up each starts from: slotOf), the
// roll: the bar drops out of their way and each marble rolls down the ramp, crossing it to the cup over where its own
// slot was poured (Course.layout(n).cups), speeding up all the way, flies off the lip onto the board near where the
// line-up was poured (layout drops) and rolls on to its slot (layout slots, Course.pileSlots), round the marbles
// already there just as Course.settle laid it out. Their ways cross (a marble waiting on the left may have its slot on
// the right), so they go each at its own moment and in its own time down the ramp, crossing it when the others are
// out of its way, so that every two of them keep clear of each other. Every marble is in its slot IN_PLACE seconds
// after the bar drops, so the ramp can be put away before the countdown. The roll slot (ROLL_SECONDS) runs from bets
// closing to the countdown.
// Pure functions of the roll's clock (seconds from the bar starting to drop) and the result: every page works out the
// same roll (a page that gets the result late plays it from the bar, faster, to end with everyone else's; see
// src/scenes/race.js). Only a picture: nothing here touches the physics or draws from the course's stream.
import * as THREE from 'three';
import { MARBLE_R, RAMP, SPREAD } from '../track.js';

// Seconds from bets closing to the countdown (the server's ROLL_SECONDS in server/engine.ts is the same), and how soon
// after the bar starts to drop every marble is in its slot (the rest of the roll slot puts the ramp away).
export const ROLL_SECONDS = 3;
export const IN_PLACE = ROLL_SECONDS - 0.5;
const LEAD = 0.05;   // seconds the bar has been dropping when the first marble can start down
const GRID = 1 / 24;   // the marbles start down the ramp on a grid this many seconds apart (see START_MOST)
const AFTER = 0.05;   // how much later a marble leaves the ramp than those it must follow onto the board (see ways)
// How long a marble may take down the ramp (seconds; the faster it goes the sooner it is out of the way of the ones
// behind it), and when it crosses it (a share of its time on it: from, to). Across, it speeds up evenly (SIDE_MOST,
// u/s²) to a steady speed (SIDE_FAST at most, u/s) and slows evenly again, so it goes over the lip straight down the
// ramp.
const DOWNS = [0.65, 0.75, 0.85, 0.95, 1.05, 1.15, 1.25, 1.4, 1.55];
const CROSS = [[0, 1], [0.3, 1], [0, 0.7], [0.5, 1], [0.15, 0.85], [0, 0.5], [0.4, 0.9], [0.6, 1]];
const SIDE_MOST = 50, SIDE_FAST = 6;
// How fast a marble goes off the lip: so many times its average speed down the ramp (from 1.5 to 3 it speeds up all
// the way down; at 1.5 it would be at its top speed just as it reaches the lip).
const END = 1.6;
const BAR = 0.2;   // seconds the bar takes to drop into its slot
// The pull on a marble in the air (u/s²): PULL at pace 1, pace² times that in a faster roll, but no more than
// PULL_MOST; weakened for a long drift across, but never below PULL_LEAST (so it falls faster every moment)
const PULL = 12, PULL_MOST = 20, PULL_LEAST = 4;
const DRIFT_MOST = 30;   // the sharpest change of a marble's velocity across the board as it drifts in the air (u/s²)
// The ways a marble can go from the lip to its slot, least changed first: how much faster than the roll's own pace
// (pace: the pull in the air pace² times as strong, up to PULL_MOST, the roll on the board pace times as fast), how
// fast it lands (a share of ROLL.land: the slower, the sooner it lands) and how much longer it takes to fall (the pull
// weaker by its square). Each marble takes the first that keeps it clear of the marbles before it, rolling on the
// board no faster than keeps it clear of them either (see follow), and has it in its slot by IN_PLACE.
const LINES = [];
for (const pace of [1, 1.3, 1.6, 2, 2.5]) for (const land of [1, 0.7, 0.4, 0.15]) for (const fall of [1, 1.2, 1.4]) {
  LINES.push({ pace, land, fall, cost: 3 * (pace - 1) + 2 * (1 - land) + 2 * (fall - 1) });
}
LINES.sort((a, b) => a.cost - b.cost);
const FASTEST = { pace: 2.5, land: 1, fall: 1 };
// Rolling on the board: the speed it lands at (at most), its top speed, how fast it speeds up and slows down (pace²
// times that in a faster roll, but never more than most), the most its velocity turns by where its way bends, and
// round a curve (bend: its velocity turning at that rate; it slows for a bend, as for the marble it meets there), and
// the least it slows to behind a marble in its way that is still moving (it doesn't stop). It slows to a stop in its
// slot.
const ROLL = { land: 1.5, top: 2, up: 6, down: 10, most: 45, turn: 0.3, bend: 25, least: 0.1 };   // (u/s, u/s²)
const CLEAR = 2 * MARBLE_R + 0.003;   // two marbles' centres never come closer (Course.settle's touch is 2R + 0.005)
const DT = 1 / 480;                   // the step the schedule works in
const DT2 = 1 / 240;                  // the step the ways down the ramp are first matched in (GRID: a whole number)
const NEAR = CLEAR + 0.01;            // how close two ways down may come, matched that coarsely
const TOUCH = 2 * MARBLE_R + 0.006;   // two marbles touching on the board (Course.settle's touch, and a hair)
const SEARCH_MOST = 200;              // how many steps a search takes before it gives up
const ATTEMPTS = 30;                  // how many searches, in turn until one finds a roll (the first tries each
                                      // marble's ways in its order, the rest shuffled)
const EFFORT_MOST = 12000;            // how many ways off the lip all the searches together try before giving up
const START_MOST = 0.6;               // every marble has started down the ramp this soon after the bar starts to drop
const ON_BOARD = MARBLE_R + 0.01;     // a marble's centre above the board (as Course.pileSlots)
const RC = MARBLE_R + RAMP.clear;     // a marble's centre above the ramp's floor
const PAST = 0.04;   // how far past the lip a marble keeps to the ramp's line before it falls (going too fast to follow
                     // the edge round, it leaves it as it passes over it)
const X = new THREE.Vector3(1, 0, 0);
const DOWNHILL = new THREE.Vector3(0, 0, -1).applyAxisAngle(X, -RAMP.tilt);   // straight down the ramp

// How far the bar has dropped s seconds into the roll, as a share of the way into its slot (0 up, holding the
// marbles; 1 down, under the floor): up until the roll starts, then down BAR later (fast at first, so it is out of
// the first marble's way as it starts), and there from then on. Dropping, it is never between a marble and anyone
// looking at the ramp from above it.
function barDown(s) {
  if (!(s > 0)) return 0;
  const u = Math.min(1, s / BAR);
  return 1 - (1 - u) * (1 - u);
}

// Set the course's ramp (its bar) to where it is s seconds into the roll (before it, s < 0 or -Infinity: up).
export function poseRamp(course, s) {
  const T = course.ramp;
  T.bar.position.y = T.barY + (T.barDown - T.barY) * barDown(s);
}

// Once every marble is in its slot the ramp and its legs are lifted clear, straight up, out of the countdown's
// picture, and put away there: from behind the pack, where the chase camera swings round to off the gate, the ramp
// behind the pen would hide the line-up. AWAY: how long it takes (seconds) and how high it goes.
export const AWAY = { time: 1.2, height: 6 };

// Lift the course's ramp and legs to where they are s seconds after they started up (s = Infinity: put away; s <= 0:
// in place). Its bar is left as it is.
export function clearRamp(course, s) {
  const { group, legs, hinge } = course.ramp, u = Math.min(1, Math.max(0, s / AWAY.time));
  const lift = _up.set(0, 1, 0).applyQuaternion(_iq.copy(course.startSeg.quat).invert()).multiplyScalar(AWAY.height * u * u);
  group.position.copy(hinge).add(lift);
  legs.position.copy(lift);
  group.visible = legs.visible = u < 1;
}
const _up = new THREE.Vector3(), _iq = new THREE.Quaternion();

// Marble q's spot across the ramp (q: its place in number order, of n): evenly from -SPREAD to SPREAD.
const spotX = (n, q) => n > 1 ? -SPREAD + q * 2 * SPREAD / (n - 1) : 0;

// Where marble q of n (in number order) waits behind the bar, in world coordinates (a new vector).
export function waitSpot(course, n, q) {
  const seg = course.startSeg;
  return inRamp(course.ramp, spotX(n, q), RAMP.travel).applyQuaternion(seg.quat).add(seg.origin);
}

const plans = new WeakMap();   // course -> "n slotOf" -> the roll

// The roll of n marbles, marble q (number order) to slot slotOf[q] (see search). Worked out the first time it is
// asked (planRoll), then kept. { marbles: in the order they go, of: by marble q, last: when the last is in its slot,
// fastest: the most any marble goes (u/s), found: whether it keeps every two marbles clear, ... }
export function rollPlan(course, n, slotOf) {
  const it = planRoll(course, n, slotOf);
  for (;;) { const r = it.next(); if (r.done) return r.value; }
}

// Work out the roll (see rollPlan) a step at a time: a generator that yields after each step of the search (a page
// works it out a few steps a frame) and returns the roll. The same steps everywhere, so the same roll.
export function* planRoll(course, n, slotOf) {
  let byKey = plans.get(course);
  if (!byKey) plans.set(course, byKey = new Map());
  const key = `${n} ${slotOf.join(',')}`;
  if (byKey.has(key)) return byKey.get(key);
  const base = ways(course, n, slotOf);
  let P = null;
  for (let attempt = 0; attempt < ATTEMPTS && !P?.found && base.effort < EFFORT_MOST; attempt++) P = yield* search(course, n, base, attempt);
  if (!P.found) P = yield* search(course, n, base, 0, true);
  byKey.set(key, P);
  return P;
}

// How many times as fast as the clock a roll is played that starts late seconds after bets closed (the race cast and
// its roll worked out then), with left seconds of the roll slot left: as fast as it takes to be over when it would
// have been on time (so a page that was late shows the same as the others from then on), or, once that is past, by
// the end of the slot; at least as fast as the clock, but never so fast that any marble moves more than FRAME_MOST in
// a 20th of a second. Started after the slot (left <= 0): over at once (Infinity).
export function rollRate(P, late, left) {
  if (left <= 0) return Infinity;
  const want = late < P.last - 0.05 ? P.last / (P.last - late) : P.last / left;
  return Math.max(1, Math.min(FRAME_MOST / 0.05 / P.fastest, want));
}
const FRAME_MOST = 0.55;
const WAYS = DOWNS.length * CROSS.length, SHIFTS = Math.ceil((START_MOST - LEAD) / GRID);

// What the search starts from, for marble q (number order) to slot slotOf[q]: for each slot i of the line-up (the
// i-th poured), the marble that goes there (q), its way on the board (trace: as Course.settle laid it, round the
// slots before it), and the slots whose marbles must be on the board before it (after: those whose ways pass its
// slot, and those it rests on). (A marble whose way rolls round a slot whose marble is not there yet still rolls
// round it: holding it back for that leaves too few ways to go in a crowded line-up.)
function ways(course, n, slotOf) {
  const T = course.ramp, L = course.layout(n), who = [];
  slotOf.forEach((i, q) => { who[i] = q; });
  const W = [];
  for (let i = 0; i < n; i++) {
    const trace = [];
    course.settle(L.slots.slice(0, i), L.drops[i], L.sides[i], trace);
    W.push({ i, q: who[i], trace, after: [], exit: inRamp(T, L.cups[i], -PAST) });
  }
  // (how close a way on the board comes to p)
  const along = (trace, p) => Math.min(...trace.map((a, k) => {
    const b = trace[Math.min(k + 1, trace.length - 1)], dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
    const u = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2)) : 0;
    return Math.hypot(a.x + dx * u - p.x, a.z + dz * u - p.z);
  }));
  for (let j = 0; j < n; j++) for (let i = 0; i < j; i++) {
    const a = L.slots[i], b = L.slots[j];
    if (along(W[i].trace, b) < CLEAR + 0.001   // i's way passes j's slot
      || (Math.hypot(a.x - b.x, a.z - b.z) < TOUCH && b.z > a.z + 0.05)) W[j].after.push(i);   // j rests on i
  }
  return { T, L, W, memo: new Map(), effort: 0 };
}

// The ways down the ramp slot w.i's marble can take, for each of DOWNS and CROSS (not swerving too sharply): its centre
// every DT2 from leaving its spot until it lands (as on the first of LINES) and the soonest it can be in its slot
// after it starts (soonest: the fastest of LINES, with nothing in its way).
function downsOf(base, w, n) {
  if (!w.list) {
    const { T, L } = base, P = { T }, i = w.i;
    const m0 = { q: w.q, from: spotX(n, w.q), cup: L.cups[i], exit: inRamp(T, L.cups[i], -PAST) }, wide = Math.abs(m0.cup - m0.from);
    w.list = [];
    for (const D of DOWNS) for (const cross of CROSS) {
      if (!sideways(wide, (cross[1] - cross[0]) * D)) continue;
      const m = { ...m0 };
      down(m, 0, D, cross);
      launch(m, w.trace, FASTEST);
      follow(m, m.release + m.fallT, []);
      const soonest = m.arrive;
      launch(m, w.trace, LINES[0]);
      const end = m.release + m.fallT, K = Math.ceil(end / DT2), pos = new Float64Array(3 * K);
      for (let k = 0; k < K; k++) { const p = motion(P, m, k * DT2); pos[3 * k] = p.x; pos[3 * k + 1] = p.y; pos[3 * k + 2] = p.z; }
      const at = inRamp(T, m.from, RAMP.travel);
      w.list.push({ D, cross, pos, K, wait: [at.x, at.y, at.z], soonest, index: w.list.length });
    }
  }
  return w.list;
}

// How soon after it starts slot w.i's marble can be in its slot going down the ramp as o and on from the lip on line,
// with nothing in its way.
function freeOf(w, o, line) {
  o.free ??= new Map();
  let t = o.free.get(line);
  if (t === undefined) {
    const m = { from: 0, cup: 0, exit: w.exit };
    down(m, 0, o.D, o.cross);
    launch(m, w.trace, line);
    follow(m, m.release + m.fallT, []);
    o.free.set(line, t = m.arrive);
  }
  return t;
}

// Send m off the lip onto the board on line (see LINES, fly).
const launch = (m, trace, line) => fly(m, trace, Math.min(PULL_MOST, PULL * line.pace ** 2) / line.fall ** 2, line.land * ROLL.land * line.pace, line.pace);

// Whether two ways down (A starting a grid steps into the roll, B b steps) keep NEAR apart from the bar dropping until
// either lands.
function apart(A, a, B, b) {
  const sa = Math.round(a * GRID / DT2), sb = Math.round(b * GRID / DT2), K = Math.min(A.K + sa, B.K + sb), N2 = NEAR * NEAR;
  for (let k = 0; k < K; k++) {
    const ka = k - sa, kb = k - sb;
    const pa = ka < 0 ? A.wait : null, pb = kb < 0 ? B.wait : null;
    const ax = pa ? pa[0] : A.pos[3 * ka], ay = pa ? pa[1] : A.pos[3 * ka + 1], az = pa ? pa[2] : A.pos[3 * ka + 2];
    const bx = pb ? pb[0] : B.pos[3 * kb], by = pb ? pb[1] : B.pos[3 * kb + 1], bz = pb ? pb[2] : B.pos[3 * kb + 2];
    const dx = ax - bx, dy = ay - by, dz = az - bz;
    if (dx * dx + dy * dy + dz * dz < N2) return false;
  }
  return true;
}

// The roll, in start-board coordinates, with times in seconds from the bar starting to drop: which marble goes when,
// and how. A search, one marble at a time: next goes, of the marbles whose slots' 'after' are all on the board, the
// one with the fewest ways down the ramp left that keep clear of those already going (if any marble has none left,
// the search goes back a step); it tries them soonest first, then closest to its share of the time (attempt 0), or
// shuffled (attempt: the seed). A marble starts down the ramp from its spot on the GRID, LEAD or more after the bar
// starts to drop and by START_MOST (in any order: those whose ways cross go far enough apart), rolls down it speeding
// up all the way and crossing it to its slot's cup, leaves it going END times its average speed straight down it,
// flies onto the board (see fly) and rolls on to its slot the way Course.settle laid it, round the marbles already
// there, slowing behind one in its way. It takes the first of LINES that keeps it CLEAR of the marbles before it at
// every moment (those not yet started wait at their spots), without stopping on the board, and in its slot by
// IN_PLACE. A generator: it yields at each step. found: whether every marble went so; if the last search gives up,
// the rest go as best they can (tight).
function* search(course, n, base, attempt, last = false) {
  const { T, L, W } = base;
  const P = { T, marbles: [], of: [], slots: course.pileSlots(n), seg: course.startSeg, found: false };
  const order = [], steps = [], placed = new Array(n).fill(false), G = Math.floor((START_MOST - LEAD) / GRID + 1e-9);
  let tries = 0, best = null;
  const memo = base.memo, rand = mulberry(attempt);
  // whether marble w going as { g, o } keeps clear of marble v going as { g: gv, o: ov } on the ramp and in the air
  // (only how much later one starts than the other matters: before either starts both wait at their spots, apart)
  const fits = (w, g, o, v, gv, ov) => {
    if (w.i > v.i) return fits(v, gv, ov, w, g, o);
    let pair = memo.get(w.i * 8 + v.i);
    if (!pair) memo.set(w.i * 8 + v.i, pair = new Int8Array(WAYS * WAYS * (2 * SHIFTS + 1)).fill(-1));
    const k = (o.index * WAYS + ov.index) * (2 * SHIFTS + 1) + gv - g + SHIFTS;
    if (pair[k] < 0) pair[k] = g <= gv ? +apart(o, 0, ov, gv - g) : +apart(o, g - gv, ov, 0);
    return pair[k] === 1;
  };
  // each marble's ways still open ([{ g, o }]): to start with, those that can have it in its slot by IN_PLACE
  const open0 = W.map(w => {
    const out = [];
    for (let g = 0; g <= G; g++) for (const o of downsOf(base, w, n)) if (LEAD + g * GRID + o.soonest <= IN_PLACE) out.push({ g, o });
    return out;
  });
  const marble = (w, g, o) => {
    const m = { q: w.q, from: spotX(n, w.q), cup: L.cups[w.i], slot: L.slots[w.i], tight: false, exit: inRamp(T, L.cups[w.i], -PAST) };
    down(m, LEAD + g * GRID, o.D, o.cross);
    return m;
  };
  // the marble of w, going as { g, o }, on the first of LINES that keeps it clear (or null)
  const go = (w, g, o) => {
    const m = marble(w, g, o);
    base.effort++;
    if (gap(P, m, steps, true, 0, m.release) < CLEAR) return null;   // (on the ramp)
    for (const line of LINES) {
      if (m.start + freeOf(w, o, line) > IN_PLACE) continue;   // (it can't be in its slot in time on this line)
      launch(m, w.trace, line);
      if (m.swerve) continue;   // (it would drift across too sharply in the air)
      const t2 = m.release + m.fallT;
      m.arrive = t2;
      if (t2 > IN_PLACE || gap(P, m, steps, true, m.release, t2) < CLEAR) continue;   // (in the air)
      follow(m, t2, steps, true);
      if (!m.stopped && m.arrive <= IN_PLACE && gap(P, m, steps, true, t2) >= CLEAR) return m;
    }
    return null;
  };
  const take = (w, g, o, m) => {
    order.push({ w, g, o, m }); placed[w.i] = true;
    const at = [];
    for (let k = 0; k * DT <= m.arrive + DT; k++) at.push(motion(P, m, k * DT));
    steps.push(at);
  };
  const untake = () => { placed[order.pop().w.i] = false; steps.pop(); };
  const step = function* (r, open) {
    if (r === n) return true;
    if (++tries > SEARCH_MOST || base.effort > EFFORT_MOST) return false;
    yield;
    let next = null;
    for (const w of W) {
      if (placed[w.i]) continue;
      if (!open[w.i].length) return false;
      if (w.after.some(j => !placed[j])) continue;
      if (!next || open[w.i].length < open[next.i].length) next = w;
    }
    if (!next) return false;
    const prefer = DOWNS[0] + (1.4 - DOWNS[0]) * (n > 1 ? r / (n - 1) : 0);
    const left = attempt ? shuffle([...open[next.i]], rand).sort((a, b) => a.g - b.g)
      : [...open[next.i]].sort((a, b) => a.g - b.g || Math.abs(a.o.D - prefer) - Math.abs(b.o.D - prefer) || a.o.index - b.o.index);
    for (const { g, o } of left) {
      const m = go(next, g, o);
      if (!m) continue;
      take(next, g, o, m);
      if (!best || order.length > best.length) best = order.map(x => ({ ...x }));
      // what is still open to the others, now that it goes so: those that follow it onto the board leave the ramp after
      // it, and each keeps clear of it
      const off = m.release;
      const still = open.map((list, i) => placed[i] ? list : list.filter(x => (!W[i].after.includes(next.i) || LEAD + x.g * GRID + x.o.D >= off + AFTER)
        && fits(W[i], x.g, x.o, next, g, o)));
      if (yield* step(r + 1, still)) return true;
      untake();
      if (tries > SEARCH_MOST) return false;
    }
    return false;
  };
  P.found = yield* step(0, open0);
  if (!P.found && !last) return P;
  if (!P.found) {
    // the furthest it got, and the rest after it in slot order, each the way that keeps it clearest
    while (order.length) untake();
    for (const x of best ?? []) take(x.w, x.g, x.o, x.m);
    for (const w of W) {
      if (placed[w.i]) continue;
      const r = order.length, g = 0;
      let pick = null, most = -Infinity;
      for (const o of downsOf(base, w, n)) for (const line of LINES.filter(l => l.land === 1 && l.fall === 1)) {
        const m = marble(w, g, o);
        m.tight = true;
        launch(m, w.trace, line);
        follow(m, m.release + m.fallT, steps);
        const d = m.stopped ? -1 : gap(P, m, steps, false) - Math.max(0, m.arrive - IN_PLACE);
        if (d > most) { most = d; pick = { o, m }; }
      }
      take(w, g, pick.o, pick.m);
    }
  }
  for (const { m } of order) { P.marbles.push(m); P.of[m.q] = m; }
  P.last = Math.max(...P.marbles.map(m => m.arrive));
  P.fastest = Math.max(...steps.map(at => Math.max(...at.slice(1).map((p, k) => p.distanceTo(at[k]) / DT))));
  return P;
}

// A stream of numbers in [0, 1) from seed (the same everywhere), and a shuffle with one.
function mulberry(seed) {
  let a = seed * 0x9e3779b9 >>> 0;
  return () => {
    a = a + 0x6d2b79f5 >>> 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function shuffle(a, rand) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// Set m's way down the ramp: it leaves its spot at start, takes D seconds to PAST the lip, going END times its average
// speed for that when it gets there, straight down the ramp, and crosses the ramp in its share cross of that time.
function down(m, start, D, cross) {
  const v = END * (RAMP.travel + PAST) / D;
  Object.assign(m, { start, release: start + D, D, cross, v, exitV: DOWNHILL.clone().multiplyScalar(v), arrive: Infinity });
  m.side = sideways(Math.abs(m.cup - m.from), (cross[1] - cross[0]) * D);
}

// Crossing wide in time seconds: speeding up at SIDE_MOST to a steady speed (v) for the middle of it, and slowing at
// SIDE_MOST again; null if that would take a steady speed over SIDE_FAST (or more than SIDE_MOST to get there).
function sideways(wide, time) {
  if (wide < 1e-9) return { v: 0, up: 0, time, wide: 0 };
  const a = SIDE_MOST, d = a * a * time * time - 4 * a * wide;
  if (d < 0) return null;
  const v = (a * time - Math.sqrt(d)) / 2;
  return v > SIDE_FAST ? null : { v, up: v / a, time, wide };
}

const _p = new THREE.Vector3();

// Where marble j (of steps) is at step k (in its slot once it has got there).
const stepAt = (at, k) => at[Math.max(0, Math.min(k, at.length - 1))];

// How close m, released as set, comes to the marbles scheduled before it (steps), from the bar dropping (or from) until
// it and they are all in their slots (or until): its closest approach, or (first) as soon as it is found closer than
// CLEAR, that.
function gap(P, m, steps, first, from = 0, until = Infinity) {
  let least = Infinity;
  const last = Math.max(Math.ceil(m.arrive / DT) + 1, ...steps.map(at => at.length));
  const p = _p;
  for (let k = Math.max(0, Math.floor(from / DT)); k <= last && k * DT < until; k++) {
    motion(P, m, k * DT, p);
    for (const at of steps) {
      const d = p.distanceTo(stepAt(at, k));
      if (d < least) { least = d; if (first && d < CLEAR) return d; }
    }
  }
  return least;
}

// m's flight from the ramp to the board, under a pull g toward the board (weakened if need be so the flight is long
// enough for its drift across), landing going speed (at most) down the board and rolling on at pace (see rolling),
// onto the way Course.settle laid for it
// (trace: from where it first meets a marble or the gate below its drop, round the marbles it rolls round, to its
// slot). It leaves the ramp going m.exitV. Along the board its velocity eases steadily from that to the one it lands
// with, so it lands half that change's worth short of where it would land without it (A); it lands behind the first
// point of its way well ahead of A, at that point's x, and rolls on down the board to it and on along its way. Across
// the board it drifts from its cup to there, speeding up and then slowing evenly, DRIFT_MOST at most. If no point of
// its way is ahead of A (a slot high behind the gate), it lands at A, stopped, and rolls back to its slot. Sets
// m.fallT, m.g, m.landAt ({ x, z }), m.airA (its steady change of velocity along the board) and its roll (rolling):
// where the flight ends is where the roll starts, going as fast. m.swerve: the flight is too short for its drift
// (going off the lip that fast, it can't fall slowly enough).
function fly(m, trace, g, speed, pace) {
  const e = m.exit, v = m.exitV, h = e.y - ON_BOARD, flight = g => (v.y + Math.sqrt(v.y * v.y + 2 * g * h)) / g;
  let F = flight(g), k = -1, A = 0;
  m.swerve = false;
  const aim = () => { A = e.z + v.z * F / 2; k = trace.findIndex(p => p.z < A - 0.05); };
  for (let pass = 0; pass < 4; pass++) {   // (the point it lands behind sets the drift, which may lengthen the flight)
    aim();
    const least = Math.sqrt(4 * Math.abs(trace[k < 0 ? trace.length - 1 : k].x - e.x) / DRIFT_MOST);
    if (F >= least - 1e-9) break;
    F = least; g = 2 * (h + v.y * F) / (F * F);
    if (g < PULL_LEAST) { g = PULL_LEAST; F = flight(g); m.swerve = true; break; }   // (it can't fall slow enough)
  }
  aim();   // (where the flight it has takes it)
  const to = k < 0 ? trace[trace.length - 1] : trace[k], way = k < 0 ? [to] : trace.slice(k);
  let s = k < 0 ? 0 : Math.min(speed, 2 * 0.9 * (A - to.z) / F);
  for (let pass = 0; pass < 6; pass++) {
    const { board } = rolling([{ x: to.x, z: A - s * F / 2 }, ...way], pace, s);
    if (board[0].v >= s - 1e-9) break;
    s = board[0].v;   // its way is too short to roll on from there that fast: it lands slower, sooner
  }
  // landing going s puts it here, its way on from there only longer than the one s was found for, so it can roll on
  // from there as fast
  const landAt = { x: to.x, z: A - s * F / 2 };
  Object.assign(m, { fallT: F, g, landAt }, rolling([landAt, ...way], pace, s));
  m.airA = (m.landV.z - v.z) / F;
}

// m's roll on the board from landing at t2: every DT it goes as fast as its way allows (ROLL), speeding up or slowing
// down gently, unless from where that brings it, slowing down, it could not stop short of a marble before it (steps)
// as that marble is then: then it slows down. Slowing below ROLL.least where its way doesn't, it would have to stop:
// m.stopped says so (the line is not taken). Sets m.rolled (how far along its way it is every DT from landing) and
// m.arrive. (quick: give up as soon as it stops or is still rolling at IN_PLACE; m.arrive is then Infinity)
function follow(m, t2, steps, quick = false) {
  const { board, len } = m, down = Math.min(ROLL.most, ROLL.down * m.pace ** 2), up = Math.min(ROLL.most, ROLL.up * m.pace ** 2), k2 = Math.round(t2 / DT);
  const near = (s, k) => {
    const q = pointOn(board, s), p = new THREE.Vector3(q.x, ON_BOARD, q.z);
    return steps.some(at => p.distanceToSquared(stepAt(at, k)) < CLEAR * CLEAR);
  };
  const rolled = [0];
  let s = 0, v = board[0].v;
  m.stopped = false;
  for (let k = k2 + 1; s < len && rolled.length < 20 / DT; k++) {
    if (quick && (m.stopped || k * DT > IN_PLACE)) { m.rolled = rolled; m.arrive = Infinity; return; }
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
const COS = Math.cos(RAMP.tilt), SIN = Math.sin(RAMP.tilt);
const inRamp = (T, x, z, out = new THREE.Vector3()) => out.set(x + T.hinge.x, T.hinge.y + RC * COS + z * SIN, T.hinge.z - RC * SIN + z * COS);

// The way on the board (pts, { x, z }) with the most speed it may have along it: it lands at up to land, speeds up
// and slows down gently, slows for each bend so its velocity turns by at most ROLL.turn there, and comes to a stop at
// the end; all pace times as fast (the turn at a bend as sharp). Returns { board: the way in pieces of at most 1 cm,
// with the distance (s) and that speed (v) at each point, len: its length, landV: the velocity it lands with
// ({ x, z }), pace }.
function rolling(way, pace, land) {
  const top = ROLL.top * pace, up = Math.min(ROLL.most, ROLL.up * pace * pace), down = Math.min(ROLL.most, ROLL.down * pace * pace);
  const pts = [way[0]];
  for (const p of way.slice(1)) if (Math.hypot(p.x - pts[pts.length - 1].x, p.z - pts[pts.length - 1].z) > 1e-9) pts.push(p);
  const dir = (a, b) => { const l = Math.hypot(b.x - a.x, b.z - a.z); return { x: (b.x - a.x) / l, z: (b.z - a.z) / l }; };
  // the most it may be going at each corner of the way
  const cap = pts.map((p, k) => {
    if (k === pts.length - 1) return 0;
    if (k === 0) return land;
    const a = dir(pts[k - 1], p), b = dir(p, pts[k + 1]), turn = Math.hypot(b.x - a.x, b.z - a.z);   // = 2 sin(angle / 2)
    const near = Math.min(Math.hypot(p.x - pts[k - 1].x, p.z - pts[k - 1].z), Math.hypot(pts[k + 1].x - p.x, pts[k + 1].z - p.z));
    return Math.min(top, turn > 1e-9 ? Math.min(ROLL.turn / turn, Math.sqrt(ROLL.bend * near / turn)) : Infinity);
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

// How far across the ramp m is u of its time on it: from its spot to its cup in its share of that time (m.cross; see
// sideways).
function across(m, u) {
  const { v, up, time, wide } = m.side, t = Math.min(time, Math.max(0, (u - m.cross[0]) * m.D));
  if (!wide) return m.from;
  const gone = t < up ? SIDE_MOST * t * t / 2 : t > time - up ? wide - SIDE_MOST * (time - t) ** 2 / 2 : SIDE_MOST * up * up / 2 + v * (t - up);
  return m.from + Math.sign(m.cup - m.from) * gone;
}

// Marble m at s seconds into the roll (start-board coordinates; a new vector). Until it starts it waits at its spot
// against the bar; then it rolls down the ramp, from rest, speeding up all the way to PAST the lip, where it is going
// m.v (a Hermite from 0 to that speed, END times its average speed down the ramp, so the speed never falls), crossing
// it to its cup (across); flies onto the board (fly), landing rolling along it as fast as it goes on; rolls on to its
// slot; and from then on stays there.
function motion(P, m, s, out = new THREE.Vector3()) {
  if (s >= m.arrive) return out.set(m.slot.x, ON_BOARD, m.slot.z);
  if (!(s >= m.start)) return inRamp(P.T, m.from, RAMP.travel, out);
  if (s < m.release) {
    const way = RAMP.travel + PAST, u = (s - m.start) / m.D, f = hermite(0, 0, 1, END, u);
    return inRamp(P.T, across(m, u), RAMP.travel - way * f, out);
  }
  const t1 = m.release, t2 = t1 + m.fallT;
  if (s < t2) {
    // in the air: across the board drifting (evenly faster, then evenly slower); along it, its velocity easing
    // steadily to the one it lands with; square to the board, falling faster and faster under the pull
    const u = s - t1, e = m.exit, v = m.exitV, f = u / m.fallT, d = m.landAt.x - e.x;
    return out.set(e.x + d * (f < 0.5 ? 2 * f * f : 1 - 2 * (1 - f) * (1 - f)), e.y + v.y * u - m.g * u * u / 2, e.z + v.z * u + m.airA * u * u / 2);
  }
  const f = (s - t2) / DT, k = Math.min(Math.floor(f), m.rolled.length - 2), a = m.rolled[k], b = m.rolled[k + 1];
  const at = pointOn(m.board, a + (b - a) * (f - k));
  return out.set(at.x, ON_BOARD, at.z);
}

// Marble q (number order) of n, s seconds into the roll that takes marble q to slot slotOf[q] (RaceSim.slots), in
// world coordinates (a new vector): at its spot behind the bar before the roll (s < 0, or -Infinity), in its slot
// once it is over.
export function rollPose(course, n, slotOf, q, s) {
  const P = rollPlan(course, n, slotOf);
  if (s >= P.last) return P.slots[slotOf[q]].clone();
  return motion(P, P.of[q], s).applyQuaternion(P.seg.quat).add(P.seg.origin);
}
