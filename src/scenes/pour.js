// The start: through the betting window the marbles wait in a row at the top of the ramp behind the start board
// (Course.ramp, built in src/track.js), in number order (waitSpot), held by its bar. Once bets are closed and the
// result is cast (which marble is which simulated body, so which slot of the line-up each starts from: slotOf), the
// roll: the bar drops out of their way and each marble rolls straight down its own lane of the ramp, speeding up all
// the way, and over the lip into the back of the pen. There it turns and rolls across the pen to above its own slot
// (Course.pileSlots) and on down the board into it. The slots fill from the gate back, so no marble's way passes a
// marble already in its slot; and each goes over the lip just late enough that its way keeps clear of every marble
// before it. The roll (rollPlan) takes as long as that takes; the page plays it in the roll slot (ROLL_SECONDS, from
// bets closing to the countdown), a little faster if it is longer than the slot (rollRate).
// Pure functions of the roll's clock (seconds from the bar starting to drop) and the result: every page works out the
// same roll, at once. Only a picture: nothing here touches the physics or draws from the course's stream.
import * as THREE from 'three';
import { MARBLE_R, RAMP, SPREAD } from '../track.js';
import { ROLL_SECONDS } from '../../server/roll.ts';

export { ROLL_SECONDS };
// The most a roll is played faster than its own clock to catch up with everyone else's (for a page whose result came
// late; one that comes later still is played to end with the slot, faster). Every marble's acceleration stays inside
// the no-snap bound (0.5 u/s in 1/120 s) at that rate.
export const RATE_MOST = 1.25;
const LEAD = 0.05;   // seconds its piece of the bar has been dropping when a marble starts down
// How fast a marble goes over the lip (u/s). It rolls down the ramp speeding up all the way to it, in 1.5 times the
// time that speed would take over the way (D: it would be at that speed just as it got there); until it is let go it
// waits at its spot behind its piece of the bar.
const OFF = 2.2;
const BAR = 0.2;   // seconds the bar takes to drop into its slot
const PULL = 20;   // the pull on a marble in the air (u/s²)
const LAND_Z = -0.46;   // where a marble lands, along the board (start-board z): at the back of the pen, under the lip
// Behind the gate row a marble may have to pass a slot already filled there: then it goes round behind it, along the
// back rail (BACK_Z: as far back as a marble's centre goes on the board, more than CLEAR behind any slot)
const BACK_Z = -0.18;
// Its way on the board: the curve it turns across the pen on as it lands, and the one it turns down the board on
// above its slot (radii; less where there is not room); how much faster than ROLL it goes
const TURN_IN = 0.06, TURN_DOWN = 0.25, PACE = 2;
// Rolling on the board: its top speed, how fast it speeds up and slows down (pace² times that, but never more than
// most), the most its velocity turns by where its way bends, and round a curve (bend: its velocity turning at that
// rate). It slows to a stop in its slot. (All of it inside the no-snap bound played RATE_MOST times as fast.)
const ROLL = { top: 2, up: 6, down: 10, most: 30, turn: 0.2, bend: 20 };   // (u/s, u/s²)
const CLEAR = 2 * MARBLE_R + 0.003;   // two marbles' centres never come closer (Course.settle's touch is 2R + 0.005)
const MARGIN = 0.02;                  // more than that, as the release times are found on a grid
const STEP = 1 / 240;                 // the grid (seconds) the release times are found on, and the ways matched on
const LATEST = 15;                    // (a release time no later than this; a way that never clears says so: m.stuck)
const ON_BOARD = MARBLE_R + 0.01;     // a marble's centre above the board (as Course.pileSlots)
const RC = MARBLE_R + RAMP.clear;     // a marble's centre above the ramp's floor
const PAST = 0.04;   // how far past the lip a marble keeps to the ramp's line before it falls (going too fast to follow
                     // the edge round, it leaves it as it passes over it)
const WAY = RAMP.travel + PAST;       // from its spot to where it leaves the ramp's line
const D = 1.5 * WAY / OFF;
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

// Set the course's ramp (its bar) to where it is s seconds into the roll P (before it, s < 0 or -Infinity: up).
// Without a roll the bar is one piece, dropping as the roll starts. With one, it is in a piece for each marble's
// lane (barPieces), meeting edge to edge, the same steel: all up it is the same bar. Each piece drops when its own
// marble is let go (m.drop: LEAD before it starts down), so no marble ever rests on the ramp without its piece of the
// bar in front of it.
export function poseRamp(course, s, P = null) {
  const T = course.ramp, pieces = P ? barPieces(course, P.of.length) : course.ramp.pieces;
  T.bar.visible = !P;
  if (!P) T.bar.position.y = T.barY + (T.barDown - T.barY) * barDown(s);
  for (const [n, list] of Object.entries(T.pieces ?? {})) for (const piece of list) piece.visible = !!P && +n === P.of.length;
  if (P) pieces.forEach((piece, q) => { piece.position.y = T.barY + (T.barDown - T.barY) * barDown(s - P.of[q].drop); });
}

// The bar in a piece for each of n lanes (marble q's piece is the q-th), made the first time they are asked for: each
// from halfway to the lane beside it (the end ones from the ramp's side), with a rod under its middle down through
// the slot, as the whole bar has two. Kept on the ramp (ramp.pieces[n]), hidden until a roll poses them.
export function barPieces(course, n) {
  const T = course.ramp;
  T.pieces ??= {};
  if (T.pieces[n]) return T.pieces[n];
  const half = T.bar.geometry.parameters.height / 2, rb = T.bar.geometry.parameters.radiusTop, edges = [-half];
  for (let q = 1; q < n; q++) edges.push((spotX(n, q - 1) + spotX(n, q)) / 2);
  edges.push(half);
  T.pieces[n] = edges.slice(0, -1).map((a, q) => {
    const b = edges[q + 1], piece = new THREE.Mesh(new THREE.CylinderGeometry(rb, rb, b - a, 12), T.bar.material);
    piece.rotation.z = Math.PI / 2; piece.position.set((a + b) / 2, T.barY, T.bar.position.z); piece.name = 'ramp bar piece'; piece.castShadow = true;
    const rodL = 0.3, rod = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, rodL, 8), T.bar.material);
    rod.rotation.z = -Math.PI / 2; rod.position.set(-rodL / 2, 0, 0); rod.name = 'ramp bar rod'; rod.castShadow = true;   // (the piece's x is the ramp's y)
    piece.add(rod);
    piece.visible = false;
    T.group.add(piece);
    return piece;
  });
  return T.pieces[n];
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

const plans = new WeakMap();   // course -> "n slotOf" -> the roll (the last few asked for)
const KEEP = 2;
const scratch = { no: new Uint8Array(0) };   // (the steps a way may not leave the lip at, reused)

// The roll of n marbles, marble q (number order) to slot slotOf[q], in start-board coordinates, with times in seconds
// from the bar starting to drop. Worked out the first time it is asked (a few milliseconds), then kept.
// { marbles: in the order they go, of: by marble q, last: when the last is in its slot, off: when the last leaves the
// lip, stuck: whether a way never cleared (it doesn't happen: see below) }
//
// Every marble's way after the lip has the same shape: off the lip straight down its lane at OFF, a flight under PULL
// landing at LAND_Z at the lane's x (its speed along the board easing steadily to the one it lands with), then on the
// board a turn across the pen, across it, a turn down the board above its slot, and down into it (rolling: as fast
// as ROLL at PACE allows, slowing for the turns, to a stop in the slot). The slots are filled from the gate back: the
// gate row first (the longest way first), then the few behind it (nearest the gate first). The way across is more
// than CLEAR behind the gate row and the way down comes from behind, so no way passes a marble already in its slot;
// a marble behind the gate row whose way across would pass a slot already filled behind it goes round behind that
// slot instead, along BACK_Z (detour). So each marble can always go late enough to keep clear of those before it: it
// goes over the lip at the first moment (on the STEP grid, no sooner than the fastest way down the ramp allows) at
// which its whole way, from the lip to its slot, keeps more than CLEAR from every marble before it at every moment.
// Down the ramp it speeds up all the way, taking D; until then it waits at its spot behind its piece of the bar,
// which drops LEAD before it starts (m.drop).
export function rollPlan(course, n, slotOf) {
  let byKey = plans.get(course);
  if (!byKey) plans.set(course, byKey = new Map());
  const key = `${n} ${slotOf.join(',')}`;
  if (byKey.has(key)) return byKey.get(key);
  const T = course.ramp, L = course.layout(n), seg = course.startSeg, slots = course.pileSlots(n);
  const flight = flightOf(inRamp(T, 0, -PAST));
  const P = { T, marbles: [], of: [], slots, seg, flight, stuck: false };
  const who = [];
  slotOf.forEach((i, q) => { who[i] = q; });
  const ms = L.slots.map((slot, i) => {
    const q = who[i], x = spotX(n, q);
    return { q, x, slot, i, exit: inRamp(T, x, -PAST), ...boardWay(x, flight.land, slot) };
  });
  const gate = Math.min(...ms.map(m => m.slot.z)) + 0.05;
  const row = ms.filter(m => m.slot.z <= gate).sort((a, b) => b.len - a.len || a.i - b.i);
  // behind the gate row: next, the nearest the gate that can land clear of the slots filled there; if none can, the
  // nearest goes sideways down the ramp to land above its own slot, after all the others (so that every other marble
  // has left the ramp before it crosses their lanes, and it is in its slot only once they are)
  const left = ms.filter(m => m.slot.z > gate).sort((a, b) => a.slot.z - b.slot.z || a.i - b.i), behind = [], last = [];
  while (left.length) {
    const clear = m => behind.every(e => Math.hypot(e.slot.x - m.x, e.slot.z - flight.land.z) >= CLEAR + MARGIN);
    const k = left.findIndex(clear);
    if (k < 0) { const m = left.shift(); last.push(Object.assign(m, sideWay(T, m, flight))); continue; }
    const m = left.splice(k, 1)[0];
    if (behind.some(e => passes(m.board, e.slot))) Object.assign(m, detourWay(m.x, flight.land, m.slot), { detour: true });
    behind.push(m);
  }
  behind.push(...last);
  const first = Math.ceil((LEAD + D) / STEP - 1e-9), most = Math.ceil(LATEST / STEP), done = [];
  for (const m of [...row, ...behind]) {
    if (scratch.no.length < most + 1) scratch.no = new Uint8Array(most + 1);
    scratch.no.fill(0);
    const path = sampled(m, flight), no = { at: scratch.no, from: most + 1, upTo: first - 1 };
    // (a marble going sideways down the ramp starts once every marble before it has left the ramp; any after it, once
    // it has)
    if (m.ax || P.marbles.some(e => e.ax)) no.upTo = Math.ceil((Math.max(...P.marbles.map(e => e.release)) + D) / STEP) - 1;
    for (const d of done) forbid(no, path, d, first);
    let k = Math.max(first, no.upTo + 1);
    while (k < no.from && no.at[k]) k++;
    m.stuck = k >= Math.min(most, no.from);
    if (m.stuck) { P.stuck = true; k = most; }
    timeOf(m, k * STEP, flight);
    done.push({ start: k, at: path, grid: cells(path) });
    P.marbles.push(m);
    P.of[m.q] = m;
  }
  P.last = Math.max(...P.marbles.map(m => m.arrive));
  P.off = Math.max(...P.marbles.map(m => m.release));
  byKey.set(key, P);
  if (byKey.size > KEEP) byKey.delete(byKey.keys().next().value);
  return P;
}

// Whether a way on the board (rolling()'s board) comes within CLEAR of a point ({ x, z }).
const passes = (board, p) => board.some(b => Math.hypot(b.x - p.x, b.z - p.z) < CLEAR);

// How many times as fast as its own clock a roll is played, in a roll slot slot seconds long, starting late seconds
// after bets closed with left seconds of the slot left (late 0: the page had the result as bets closed). On time: as
// fast as it takes to fit the slot (at least the clock's pace). Late: as fast as it takes to be over when it would
// have been on time, so that it ends with everyone else's, if that is no faster than RATE_MOST (or than it plays on
// time); otherwise as fast as it takes to be over by the end of the slot, however fast that is. Null only for a
// result after the slot (the marbles are then put in their slots at once).
export function rollRate(P, late, left, slot = ROLL_SECONDS) {
  const own = Math.max(1, P.last / slot);
  if (late <= 0) return own;
  if (left <= 0) return null;
  const end = P.last / own, catchUp = end > late ? P.last / (end - late) : Infinity;   // (end: when it is over on time)
  return Math.max(own, catchUp <= Math.max(RATE_MOST, own) + 1e-9 ? catchUp : P.last / left);
}

// Mark in no (at: steps; from: every step from there on; upTo: every step up to there) the steps at which a way (path:
// its centre every STEP from leaving the lip, the last in its slot) may not leave the lip, for d (a way that leaves
// it at step d.start): those at which, at some moment both are past the lip, they come closer than CLEAR (CLEAR +
// MARGIN while both are moving: the ways are matched only every STEP). Before they leave the lip marbles are in their
// own lanes of the ramp, apart. (The samples of d close to each sample of path are found through d.grid.)
function forbid(no, path, d, first) {
  const A = path, B = d.at, na = A.length / 3, nb = B.length / 3, near = CLEAR + MARGIN;
  for (let a = 0; a < na; a++) {
    const x = A[3 * a], y = A[3 * a + 1], z = A[3 * a + 2], parkedA = a === na - 1;
    for (const b of d.grid.near(x, z)) {
      const dx = x - B[3 * b], dy = y - B[3 * b + 1], dz = z - B[3 * b + 2], dd = dx * dx + dy * dy + dz * dz;
      const parkedB = b === nb - 1, bound = parkedA || parkedB ? CLEAR : near;
      if (dd >= bound * bound) continue;
      // the same moment: path's step a at k + a = d's step b at d.start + b; a parked way is there from then on
      const k = d.start + b - a;
      if (parkedA && parkedB) { no.upTo = Infinity; }
      else if (parkedB) no.from = Math.min(no.from, k);    // (k + a >= d.start + b)
      else if (parkedA) no.upTo = Math.max(no.upTo, k);    // (k + a <= d.start + b)
      else if (k >= first && k < no.at.length) no.at[k] = 1;
    }
  }
}

// A grid (cells NEAR_CELL wide, along the board) of a way's samples, to find those near a point quickly: near(x, z)
// lists the samples in the cell of (x, z) and the eight round it.
const NEAR_CELL = 0.5;
function cells(path) {
  const map = new Map(), key = (i, j) => i * 4096 + j, cell = v => Math.floor(v / NEAR_CELL) + 2048;
  for (let b = 0; b < path.length / 3; b++) {
    const k = key(cell(path[3 * b]), cell(path[3 * b + 2]));
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(b);
  }
  const around = new Map(), none = [];
  return {
    near(x, z) {
      const k = key(cell(x), cell(z));
      let l = around.get(k);
      if (!l) {
        l = [];
        for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) { const m = map.get(k + di * 4096 + dj); if (m) l.push(...m); }
        around.set(k, l.length ? l : none);
      }
      return l;
    },
  };
}

// The flight off the lip (the same for every lane, but for its x): from the exit (its centre PAST the lip, going OFF
// straight down the ramp) under PULL to the board, landing at LAND_Z, its velocity along the board easing steadily
// from the one it leaves with to the one it lands with (land; at least 0). { time, g, land: { z, v }, exitV, airA }
function flightOf(e) {
  const v = DOWNHILL.clone().multiplyScalar(OFF), h = e.y - ON_BOARD;
  const time = (v.y + Math.sqrt(v.y * v.y + 2 * PULL * h)) / PULL;
  const vz = Math.min(0, 2 * (LAND_Z - e.z) / time - v.z);   // (along the board: z falls, going toward the gate)
  const z = e.z + (v.z + vz) / 2 * time;
  return { time, g: PULL, exitV: v, airA: (vz - v.z) / time, land: { z, v: -vz } };
}

// A marble's way on the board, from landing at the lane's x (going land.v down the board) to its slot: a turn across
// the pen (TURN_IN), straight across to above its slot, a turn down the board (TURN_DOWN), and down into the slot;
// straight down if the slot is in line with the lane. Returns rolling()'s way, with the time to roll each piece of it.
function boardWay(x, land, slot) {
  const z0 = land.z, dx = slot.x - x, sx = Math.sign(dx), pts = [{ x, z: z0 }];
  if (Math.abs(dx) > 1e-6) {
    let r1 = TURN_IN, r2 = Math.min(TURN_DOWN, z0 - r1 - slot.z);
    if (r1 + r2 > Math.abs(dx)) { const f = Math.abs(dx) / (r1 + r2); r1 *= f; r2 *= f; }
    const zc = z0 - r1;   // the way across
    const arc = (cx, cz, r, a0, a1) => {
      const k = Math.max(2, Math.ceil(Math.abs(a1 - a0) / 0.1));
      for (let j = 1; j <= k; j++) { const a = a0 + (a1 - a0) * j / k; pts.push({ x: cx + r * Math.cos(a), z: cz + r * Math.sin(a) }); }
    };
    // turning across: round a centre r1 to the side it goes, from heading down the board to heading across
    arc(x + sx * r1, z0, r1, sx > 0 ? Math.PI : 0, sx > 0 ? 1.5 * Math.PI : -0.5 * Math.PI);
    // across, then turning down the board round a centre r2 below the way across
    arc(slot.x - sx * r2, zc - r2, r2, sx > 0 ? 0.5 * Math.PI : 0.5 * Math.PI, sx > 0 ? 0 : Math.PI);
  }
  pts.push({ x: slot.x, z: slot.z });
  return timed(rolling(pts, PACE, land.v));
}

// A marble behind the gate row whose lane would land it too close to a slot filled there goes sideways down the ramp
// instead: across it speeding up evenly (ax), so that its speed rises the whole way down, over the lip still going
// sideways (vx), and that is shed evenly in the air, so that it lands above its own slot (or as near as going over
// the lip inside the ramp's sides allows) and rolls straight down into it. It takes D down the ramp, as every marble.
function sideWay(T, m, flight) {
  const F = flight.time, edge = SPREAD + 0.04;
  let ax = (m.slot.x - m.x) / (D * D / 2 + D * F / 2);
  if (Math.abs(m.x + ax * D * D / 2) > edge) ax = (Math.sign(ax) * edge - m.x) / (D * D / 2);
  const xlip = m.x + ax * D * D / 2, vx = ax * D, xland = xlip + vx * F / 2;
  return { ax, vx, exit: inRamp(T, xlip, -PAST), ...boardWay(xland, flight.land, m.slot) };
}

// A way on the board round behind the slots there (see rollPlan): from landing at the lane's x (stopping as it lands),
// back up the board to BACK_Z, across along it to above its slot, and down the board into it.
function detourWay(x, land, slot) {
  return timed(rolling([{ x, z: land.z }, { x, z: BACK_Z }, { x: slot.x, z: BACK_Z }, { x: slot.x, z: slot.z }], PACE, 0));
}

// rolling()'s way, with the time to roll each piece of it (times) and the whole of it (rollT).
function timed(way) {
  const t = [0];
  for (let k = 1; k < way.board.length; k++) {
    const a = way.board[k - 1], b = way.board[k], v = (a.v + b.v) / 2;
    t.push(t[k - 1] + (b.s - a.s) / Math.max(v, 1e-3));
  }
  return { ...way, times: t, rollT: t[t.length - 1] };
}

// The way after the lip (path: its centre every STEP from leaving the lip, in its slot at the end), as a flat array.
function sampled(m, flight) {
  const total = flight.time + m.rollT, K = Math.ceil(total / STEP) + 1, out = new Float64Array(3 * K), p = new THREE.Vector3();
  for (let k = 0; k < K; k++) { after(m, flight, k * STEP, p); out[3 * k] = p.x; out[3 * k + 1] = p.y; out[3 * k + 2] = p.z; }
  return out;
}

// Set m's times: it leaves the lip at release, so it starts down the ramp D before, waiting at its spot behind its
// piece of the bar until then (the piece drops LEAD before: m.drop); lands and is in its slot (arrive).
function timeOf(m, release, flight) {
  const start = release - D;
  Object.assign(m, { release, D, start, drop: start - LEAD, land: release + flight.time, arrive: release + flight.time + m.rollT });
}

// Marble m s seconds after it leaves the lip (start-board coordinates, into out): in the air, then on the board.
function after(m, flight, s, out) {
  if (s < flight.time) {
    const e = m.exit, v = flight.exitV, vx = m.vx ?? 0;
    return out.set(e.x + vx * s - vx / flight.time * s * s / 2, e.y + v.y * s - flight.g * s * s / 2, e.z + v.z * s + flight.airA * s * s / 2);
  }
  const t = s - flight.time, T = m.times;
  if (t >= T[T.length - 1]) return out.set(m.slot.x, ON_BOARD, m.slot.z);
  let lo = 0, hi = T.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (T[mid] <= t) lo = mid; else hi = mid; }
  const a = m.board[lo], b = m.board[hi], f = T[hi] > T[lo] ? (t - T[lo]) / (T[hi] - T[lo]) : 1;
  // (constant acceleration over the piece: the share of the way that time has gone)
  const va = a.v, vb = b.v, dt = T[hi] - T[lo], acc = dt > 0 ? (vb - va) / dt : 0, tt = f * dt;
  const ds = b.s - a.s, g = ds > 0 ? Math.min(1, (va * tt + acc * tt * tt / 2) / ds) : 1;
  return out.set(a.x + (b.x - a.x) * g, ON_BOARD, a.z + (b.z - a.z) * g);
}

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

// Marble m at s seconds into the roll (start-board coordinates, into out). Until it starts it waits at its spot
// against the bar; then it rolls straight down its lane, from rest, speeding up all the way to PAST the lip, where it
// is going OFF (a Hermite from 0 to that speed, taking D = 1.5 WAY / OFF: the speed never falls);
// then flies, lands and rolls to its slot (after), and stays there.
function motion(P, m, s, out = new THREE.Vector3()) {
  if (s >= m.arrive) return out.set(m.slot.x, ON_BOARD, m.slot.z);
  if (!(s >= m.start)) return inRamp(P.T, m.x, RAMP.travel, out);
  if (s < m.release) {
    const u = (s - m.start) / m.D, f = hermite(0, 0, 1, OFF * m.D / WAY, u), t = s - m.start;
    return inRamp(P.T, m.x + (m.ax ?? 0) * t * t / 2, RAMP.travel - WAY * f, out);
  }
  return after(m, P.flight, s - m.release, out);
}

// Marble q of the roll P, s seconds into it, in start-board coordinates (into out).
export const rollLocal = (P, q, s, out = new THREE.Vector3()) => (s >= P.last ? out.set(P.of[q].slot.x, ON_BOARD, P.of[q].slot.z) : motion(P, P.of[q], s, out));

// Marble q (number order) of n, s seconds into the roll that takes marble q to slot slotOf[q] (RaceSim.slots), in
// world coordinates (a new vector): at its spot behind the bar before the roll (s < 0, or -Infinity), in its slot
// once it is over.
export function rollPose(course, n, slotOf, q, s) {
  const P = rollPlan(course, n, slotOf);
  if (s >= P.last) return P.slots[slotOf[q]].clone();
  return motion(P, P.of[q], s).applyQuaternion(P.seg.quat).add(P.seg.origin);
}
