// The start: through the betting window the marbles wait in a row at the top of the ramp behind the start board
// (Course.ramp, built in src/track.js), in number order (waitSpot), held by its bar. Once bets are closed and the
// result is cast (which marble is which simulated body, so which slot of the line-up each starts from: slotOf), the
// roll: each marble's piece of the bar drops and it rolls in one smooth way, seen from above, from its spot down the
// ramp, over the lip and on across the pen into its own slot (Course.pileSlots): a diagonal where its slot is not
// straight below it, bent only as much as it takes to keep clear of the ramp's rails, of the bar pieces and marbles
// still waiting, and of the marbles already in their slots (see way()). It speeds up all the way down the ramp, flies
// off the lip and eases steadily to rest in its slot; it never turns back or slides sideways after landing. Where ways
// cross, the marbles go a moment apart (rollPlan). The roll takes as long as that takes; the page plays it in the
// roll slot (ROLL_SECONDS, from bets closing to the countdown), a little faster if it is longer than the slot (rollRate).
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
// How fast a marble goes over the lip (u/s, along its way). It rolls down the ramp speeding up all the way to it, in
// 1.5 times the time that speed would take over the way (it would be at that speed just as it got there).
const OFF = 2.2;
const BAR = 0.2;   // seconds the bar takes to drop into its slot
const PULL = 20;   // the pull on a marble in the air (u/s²)
const CLEAR = 2 * MARBLE_R + 0.003;   // two marbles' centres never come closer (Course.settle's touch is 2R + 0.005)
const MARGIN = 0.02;                  // more than that, as the release times are found on a grid
const STEP = 1 / 120;                 // the grid (seconds) the start times are found on, and the ways matched on
const LATEST = 15;                    // (a start no later than this; a way that never clears says so: m.stuck)
const ON_BOARD = MARBLE_R + 0.01;     // a marble's centre above the board (as Course.pileSlots)
const RC = MARBLE_R + RAMP.clear;     // a marble's centre above the ramp's floor
const PAST = 0.04;   // how far past the lip a marble keeps to the ramp's line before it falls (going too fast to follow
                     // the edge round, it leaves it as it passes over it)
const COS = Math.cos(RAMP.tilt), SIN = Math.sin(RAMP.tilt), TAN = SIN / COS;
// A marble's centre on the ramp, seen from above: z along the board from the ramp's own z (up it from the lip; zr)
const planZ = zr => RAMP.z - RC * SIN + zr * COS;
const rampY = z => RAMP.y + RC * COS + (z - (RAMP.z - RC * SIN)) * TAN;   // its height there (start-board y)
const Z_WAIT = planZ(RAMP.travel), Z_EXIT = planZ(-PAST), Y_EXIT = rampY(Z_EXIT);
const BAR_Z = RAMP.travel - RC - RAMP.bar;   // the bar's axis, up the ramp from the lip (track.js modRamp)
const HALF = SPREAD + MARBLE_R + 0.04;       // the ramp's inside half-width (track.js modRamp)
// The most a marble's centre is off the ramp's centre line from its spot until a marble's width past the lip (clear of
// its rails by a hair)
const RAIL_X = HALF - MARBLE_R - 0.006, RAIL_TO = Z_EXIT - MARBLE_R;
// The shapes a marble's way may take, seen from above, straightest first: x = x0 + (slot.x - x0) g(u), u its share of
// the way along the board (z), g a Hermite from 0 to 1 with tangents m0 (leaving its spot) and m1 (arriving in its slot)
// of the straight line's (1, 1: the straight line; 0: leaving straight down the ramp, or arriving straight down the
// board), of u^p (p > 1: across later). Each marble takes the straightest whose way clears what it must (rollPlan), its
// p raised from that until it clears the ramp's rails.
const BENDS = [[1, 1, 1], [0.6, 1, 1], [1, 0.6, 1], [0.3, 0.6, 1], [0.6, 0.3, 1], [0, 0.3, 1], [0.3, 0, 1], [0, 0, 1.5], [0, 0, 2.2]];
const BENT = 0.12;   // seconds a marble is willing to be later in its slot for each step straighter
const JITTER = 0.14; // the most a marble's start is put off (from the result: not every marble starts on the same beat)
// The last resort (planLast): how close a marble's centre comes to a marble at rest, in its slot or at its spot, while
// it moves. A hair inside Course.settle's touch (2R + 0.005): a marble settling beside a touching neighbour comes up
// to 1e-5 closer than that just before it is in its slot, so at the touch itself two touching slots, each come into
// from the other's side, would each be in the other's way, and there would be no order. And how many times, by how
// much, its ways may be bent more (p raised) to find an order.
const PASS = 2 * MARBLE_R + 0.004;
const MORE_BENT = 3, BEND_MORE = 0.5;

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

// Once the last marble is off the lip the ramp and its legs go: they slide back away from the pen (up the board, away
// from the cameras, which all look from downhill of the gate) and down, fading out as they go, gone by GO. Never toward
// the camera. AWAY: how long it takes (seconds), how far back and how far down it goes.
export const AWAY = { time: 1.2, back: 2.5, down: 1.5 };

// The ramp and its legs s seconds after they started away (s = Infinity: gone; s <= 0: in place). Each of its meshes
// gets a material of its own for the fade the first time it moves (its bar pieces too); until then they share the
// course's.
export function clearRamp(course, s) {
  const T = course.ramp, { group, legs, hinge } = T, u = Math.min(1, Math.max(0, s / AWAY.time)), e = u * u * (3 - 2 * u);
  if (u > 0) for (const root of [group, legs]) root.traverse(o => {
    if (!o.isMesh || o.userData.fading) return;
    o.material = o.material.clone();
    o.userData.fading = { opacity: o.material.opacity, transparent: o.material.transparent, depthWrite: o.material.depthWrite };
  });
  const iq = _iq.copy(course.startSeg.quat).invert();
  const move = _up.set(0, -AWAY.down * e, 0).applyQuaternion(iq).add(_back.set(0, 0, AWAY.back * e));   // (start-board frame)
  group.position.copy(hinge).add(move);
  legs.position.copy(move);
  const fade = 1 - Math.min(1, Math.max(0, (u - 0.15) / 0.75));
  for (const root of [group, legs]) root.traverse(o => {   // (as it was while it stays; see-through while it fades)
    const f = o.userData.fading;
    if (!f) return;
    const m = o.material, on = fade < 1, transparent = on || f.transparent;
    if (m.transparent !== transparent) { m.transparent = transparent; m.needsUpdate = true; }
    m.opacity = f.opacity * fade;
    m.depthWrite = on ? false : f.depthWrite;
  });
  group.visible = legs.visible = u < 1;
}
const _up = new THREE.Vector3(), _back = new THREE.Vector3(), _iq = new THREE.Quaternion();

// Marble q's spot across the ramp (q: its place in number order, of n): evenly from -SPREAD to SPREAD.
const spotX = (n, q) => n > 1 ? -SPREAD + q * 2 * SPREAD / (n - 1) : 0;

// Where marble q of n (in number order) waits behind the bar, in world coordinates (a new vector).
export function waitSpot(course, n, q) {
  const seg = course.startSeg;
  return inRamp(course.ramp, spotX(n, q), RAMP.travel).applyQuaternion(seg.quat).add(seg.origin);
}

const plans = new WeakMap();   // course -> "n slotOf" -> the roll (the last few asked for)
const waysKept = new WeakMap();   // course -> "n q i" -> marble q's ways to slot i
const KEEP = 2;

// The roll of n marbles, marble q (number order) to slot slotOf[q], in start-board coordinates, with times in seconds
// from the bar starting to drop. Worked out the first time it is asked (some milliseconds), then kept.
// { marbles: in the order they were planned, of: by marble q, last: when the last is in its slot, off: when the last
// leaves the lip, stuck: whether a way never cleared (never, for the results measured: see planLast), safe: whether
// it is the last resort }
//
// Every marble's way is one smooth line seen from above (way(): straight if it can be, else bent as little as it
// takes), and it goes along it without stopping: down the ramp speeding up, off the lip, easing to rest in its slot.
// The marbles are planned one at a time, the gate row first and then those behind it (so that no way has to pass
// through a slot filled behind the gate row): each time, of every marble left and every shape of its way (BENDS) whose
// way leaves clear of the spots and bar pieces of the marbles left after it (they are still waiting there), the one in
// its slot soonest, a step straighter worth BENT seconds. It starts (m.start) at the first moment on the STEP grid (no
// sooner than LEAD after the bar starts down, put off by up to JITTER, from the result) at which its whole way keeps
// more than CLEAR from every marble planned before it at every moment: waiting at their spots, rolling, or in their
// slots; and passes a bar piece only once it is down. Its piece drops LEAD before it starts (m.drop).
// Should that leave a marble without a way, the roll is the last resort instead (planLast; P.safe). Options, for
// tests: safe, only the last resort; greedyTries, how many goes the greedy plan has (0: straight to the last resort).
export function rollPlan(course, n, slotOf, { safe = false, greedyTries = n + 1 } = {}) {
  let byKey = plans.get(course);
  if (!byKey) plans.set(course, byKey = new Map());
  const key = `${n} ${slotOf.join(',')}`, keep = key + (safe ? ' safe' : greedyTries === n + 1 ? '' : ` ${greedyTries}`);
  if (byKey.has(keep)) return byKey.get(keep);
  const T = course.ramp, seg = course.startSeg, slots = course.pileSlots(n), c = context(course, n), { L, kept, edges, spots } = c;
  const P = { T, marbles: [], of: [], slots, seg, stuck: false, safe: false };
  const first = Math.ceil(LEAD / STEP - 1e-9), most = Math.ceil(LATEST / STEP);
  const floor = q => first + Math.round(JITTER * hash(key, q) / STEP) - 1;   // (no sooner than this: the jitter)
  let plan = null;
  if (!safe) {
    // every marble's ways (one for each shape, the same ones dropped; kept for the course, as a way depends only on
    // the marble's spot and its slot)
    const all = slotOf.map((i, q) => {
      const x0 = spotX(n, q), slot = L.slots[i], wkey = `${n} ${q} ${i}`;
      let ways = kept.get(wkey);
      if (!ways) {
        const seen = new Set();
        ways = [];
        BENDS.forEach((b, rank) => {
          const w = way(x0, slot, b);
          const id = w.p.toFixed(3) + ' ' + (Math.abs(slot.x - x0) < 1e-6 ? '' : b.join());
          if (seen.has(id)) return;
          seen.add(id);
          const path = sampled(w);
          ways.push({ ...w, rank, path, clips: clipsOf(path, edges, q), near: spots.map((s, j) => j !== q && passesNear(path, s, CLEAR + MARGIN)),
            passes: L.slots.map((s, j) => j !== i && passesNear(path, new THREE.Vector3(s.x, ON_BOARD, s.z), CLEAR)) });
        });
        kept.set(wkey, ways);
      }
      return { q, i, x: x0, slot, ways, floor: floor(q) };
    });
    // planned in turn (plan); a marble that gets stuck is put first (urgent) and it is planned again, at most n times
    const urgent = new Set();
    for (let tries = 0; tries < greedyTries; tries++) {
      plan = planIn(all, urgent, first, most);
      const stuck = plan.find(e => e.stuck);
      if (!stuck || urgent.has(stuck.m.q)) break;
      urgent.add(stuck.m.q);
    }
  }
  if (!plan || plan.some(e => e.stuck)) {
    plan = planLast(c, slotOf, floor, first);
    P.safe = true;
  }
  for (const { m, w, k, stuck } of plan) {
    const e = { q: m.q, i: m.i, x: m.x, slot: m.slot, ...w, way: w, stuck };
    if (stuck) P.stuck = true;
    timeOf(e, k * STEP);
    P.marbles.push(e);
    P.of[e.q] = e;
  }
  P.last = Math.max(...P.marbles.map(m => m.arrive));
  P.off = Math.max(...P.marbles.map(m => m.release));
  byKey.set(keep, P);
  if (byKey.size > KEEP) byKey.delete(byKey.keys().next().value);
  return P;
}

// What the plans of n marbles on a course share: { n, L: its line-up, kept: its ways, edges: the bar pieces' (pieceEdges),
// spots: where the marbles wait (start-board coordinates) }.
function context(course, n) {
  let kept = waysKept.get(course);
  if (!kept) waysKept.set(course, kept = new Map());
  const T = course.ramp;
  return { n, L: course.layout(n), kept, edges: pieceEdges(n), spots: Array.from({ length: n }, (_, q) => inRamp(T, spotX(n, q), RAMP.travel)) };
}

// The last resort: the marbles one at a time in an order for the result (lastOrder), each on a way that leaves its spot
// straight down the ramp and comes into its slot straight down the board (lastWay), at the first step at which its
// whole way keeps PASS from every marble planned before it while one of the two is at rest, and CLEAR + MARGIN while
// both move (forbid), with no LATEST: [{ m, w, k, stuck }] as planIn's. Its piece of the bar drops LEAD before it
// starts.
//
// Why a start is always found, once there is an order (lastOrder; stuck says if not):
// - Every way stays more than CLEAR + MARGIN from every other marble's spot, and passes no other bar piece (lastWay).
//   So no way limits when a marble still waiting must have gone, and no bar piece holds anything up.
// - The order keeps every way more than PASS from every slot filled before it: a marble planned earlier, once parked,
//   is never in a later way. Spots are more than CLEAR apart, slots at least Course.settle's touch, and every slot
//   is more than 1 from every spot, so no two marbles at rest are in each other's way either.
// - That leaves forbid only steps at which two marbles would both be moving (which end once the earlier is parked)
//   and steps too early (upTo). Some step after every earlier marble is parked is free, and earliest finds the first.
// That much is proven. That an order exists is only measured: a test finds one, with ways not bent more, for every
// result of two to seven marbles on every track, seeds 1..10 (tests/pour.test.ts). Should there be none, the ways in
// the way are bent more (MORE_BENT; it is not known to help: a later sideways move comes closer to a slot beside its
// own), and failing that the order is far-first, and forbid may leave a marble stuck (stuck, at a finite start).
function planLast(c, slotOf, floor, first) {
  const { order, ways } = lastOrder(c, slotOf), barSteps = (BAR - LEAD) / STEP, done = [], out = [];
  for (const q of order) {
    const w = ways[q], i = slotOf[q];
    // (no step past the last earlier marble's arrival and its bar piece is ever ruled out but by upTo)
    const size = Math.ceil(Math.max(floor(q), ...done.map(d => d.start + d.at.length / 3 + barSteps))) + 2;
    const no = { at: new Uint8Array(size + 1), from: Infinity, upTo: floor(q) };
    for (const d of done) {
      forbid(no, w.path, d, first, PASS);
      if (w.clips[d.q] >= 0) no.upTo = Math.max(no.upTo, Math.ceil(d.start + barSteps - w.clips[d.q]) - 1);
      if (d.clips[q] >= 0) no.from = Math.min(no.from, Math.floor(d.start + d.clips[q] - barSteps) + 1);
    }
    const e = earliest(no, first, size), k = Math.min(e, size);
    out.push({ m: { q, i, x: spotX(c.n, q), slot: c.L.slots[i] }, w, k, stuck: !(e < no.from) || e > size });
    done.push({ start: k, at: w.path, grid: w.grid ??= cells(w.path), q, clips: w.clips });
  }
  return out;
}

// The last resort's order for a result (marble q to slot slotOf[q]): { order: the marbles in turn, ways: each one's
// (lastWay), bent: how many times ways were bent more to find it, forced: whether none was found (far-first, then) }.
// A marble goes only once no marble left has a way that passes its slot within PASS; of those that may, the first
// far-first (farFirst). If none may, the ways in the way are bent more, at most MORE_BENT times.
export function lastResortOrder(course, n, slotOf) {
  return lastOrder(context(course, n), slotOf);
}
function lastOrder(c, slotOf) {
  const qOf = [];
  slotOf.forEach((i, q) => { qOf[i] = q; });
  const pref = farFirst(c.L.slots).map(i => qOf[i]), level = slotOf.map(() => 0);
  for (let bent = 0; ; bent++) {
    const ways = slotOf.map((i, q) => lastWay(c, q, i, level[q])), left = [...pref], order = [];
    while (left.length) {
      const k = left.findIndex(q => !left.some(o => o !== q && ways[o].passes[slotOf[q]]));
      if (k < 0) break;
      order.push(...left.splice(k, 1));
    }
    if (!left.length) return { order, ways, bent, forced: false };
    if (bent >= MORE_BENT) return { order: [...order, ...left], ways, bent, forced: true };
    for (const q of left) if (left.some(o => o !== q && ways[q].passes[slotOf[o]])) level[q]++;
  }
}

// The slots far-first: the gate row, then each row resting on those before it; within a row, left to right (x).
function farFirst(slots) {
  const front = Math.min(...slots.map(s => s.z)), row = [], touch = 2 * MARBLE_R + 0.01;
  const rowOf = i => row[i] ??= slots[i].z - front < 1e-6 ? 0 : 1 + Math.max(0, ...slots.map((s, j) =>
    s.z < slots[i].z - 1e-6 && Math.hypot(s.x - slots[i].x, s.z - slots[i].z) < touch ? rowOf(j) : 0));
  return slots.map((_, i) => i).sort((a, b) => rowOf(a) - rowOf(b) || slots[a].x - slots[b].x);
}

// Marble q's last-resort way to slot i (kept for the course): the bend that leaves straight down the ramp and comes in
// straight down the board (BENDS [0, 0, p]), its p raised (0.1 at a time) until the way keeps more than CLEAR + MARGIN
// from every other spot and passes no other bar piece (raising p only moves the sideways move later, nearer the
// slot); bent more (level: p BEND_MORE more each) as lastOrder asks. With passes: which slots it comes within PASS of.
// Its rank is past BENDS' (0 if straight).
function lastWay(c, q, i, level) {
  const wkey = `${c.n} ${q} ${i} last`;
  let ways = c.kept.get(wkey);
  if (!ways) c.kept.set(wkey, ways = []);
  if (ways[level]) return ways[level];
  const x0 = spotX(c.n, q), slot = c.L.slots[i];
  const clear = (path, clips) => clips.every((a, j) => j === q || a < 0) && c.spots.every((s, j) => j === q || !passesNear(path, s, CLEAR + MARGIN));
  let w, path, clips;
  for (let p = level ? lastWay(c, q, i, 0).p + BEND_MORE * level : 1; ; p = w.p + 0.1) {
    w = way(x0, slot, [0, 0, p]);
    path = sampled(w);
    clips = clipsOf(path, c.edges, q);
    if (level || clear(path, clips) || w.p > 12) break;
  }
  return ways[level] = { ...w, rank: Math.abs(slot.x - x0) < 1e-6 ? 0 : BENDS.length, path, clips,
    passes: c.L.slots.map((s, j) => j !== i && passesNear(path, new THREE.Vector3(s.x, ON_BOARD, s.z), PASS)) };
}

// One go at planning the marbles (all: each with its ways) in turn (see rollPlan), those in urgent first where they
// can go: [{ m, w: its way, k: its start (steps), stuck }] in the order planned.
function planIn(all, urgent, first, most) {
  const barSteps = (BAR - LEAD) / STEP, left = [...all], filled = new Set(), out = [];
  const nos = new Map(all.flatMap(m => m.ways.map(w => [w, { at: new Uint8Array(most + 1), from: most + 1, upTo: m.floor }])));
  // (whether some marble left but m has no way that passes no slot filled, with m's: m would shut it out)
  const shuts = m => left.some(o => o !== m && !o.ways.some(v => !v.passes[m.i] && ![...filled].some(j => v.passes[j])));
  while (left.length) {
    const waiting = new Set(left.map(m => m.q));
    let best = null;
    for (const m of left) {
      const shut = shuts(m) ? 1e3 : 0;
      for (const w of m.ways) {
        // (its way must leave clear of the spots and bar pieces of every other marble still waiting)
        let ok = true;
        for (const j of waiting) if (j !== m.q && (w.near[j] || w.clips[j] >= 0)) { ok = false; break; }
        const no = nos.get(w), k = earliest(no, first, most), stuck = k >= Math.min(most, no.from) || !ok;
        const cost = shut + (stuck ? 1e3 : 0) + (ok ? 0 : 1e4) + (urgent.has(m.q) && !stuck ? -100 : 0) + k * STEP + w.time + BENT * w.rank;
        if (!best || cost < best.cost) best = { m, w, k: Math.min(k, most), cost, stuck };
      }
    }
    const { m, w, k } = best;
    left.splice(left.indexOf(m), 1);
    filled.add(m.i);
    out.push(best);
    const d = { start: k, at: w.path, grid: w.grid ??= cells(w.path), q: m.q, clips: w.clips };
    // what that means for the marbles left
    for (const o of left) for (const v of o.ways) {
      const no = nos.get(v);
      forbid(no, v.path, d, first);
      // it passes d's bar piece only once that is down; d passes its piece only once that is down
      if (v.clips[d.q] >= 0) no.upTo = Math.max(no.upTo, Math.ceil(d.start + barSteps - v.clips[d.q]) - 1);
      if (d.clips[o.q] >= 0) no.from = Math.min(no.from, Math.floor(d.start + d.clips[o.q] - barSteps) + 1);
    }
  }
  return out;
}

// The first step a way may start at (no: see forbid).
function earliest(no, first, most) {
  let k = Math.max(first, no.upTo + 1);
  while (k < no.from && k < most && no.at[k]) k++;
  return k;
}

// A number in [0, 1) from the result and a marble (the same on every page).
function hash(key, q) {
  let h = 2166136261 ^ q;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

// The x of each bar piece's ends, of n (as barPieces).
function pieceEdges(n) {
  const half = HALF - 0.002, edges = [-half];
  for (let q = 1; q < n; q++) edges.push((spotX(n, q - 1) + spotX(n, q)) / 2);
  edges.push(half);
  return edges;
}

// For each lane j, the first sample of a way (path) at which the marble would touch j's bar piece, up (-1: never;
// its own lane, q, never counts).
function clipsOf(path, edges, q) {
  const out = new Array(edges.length - 1).fill(-1), reach = MARBLE_R + RAMP.bar + 0.004;
  for (let a = 0; a < path.length / 3; a++) {
    const x = path[3 * a], z = path[3 * a + 2];
    if (z < Z_EXIT) break;
    const dz = (z - planZ(0)) / COS - BAR_Z;   // (up the ramp from the bar's axis)
    if (Math.abs(dz) >= reach) continue;
    for (let j = 0; j < out.length; j++) {
      if (j === q || out[j] >= 0) continue;
      const dx = Math.max(0, edges[j] - x, x - edges[j + 1]);
      if (dx * dx + dz * dz < reach * reach) out[j] = a;
    }
  }
  return out;
}

// Whether a way (but for its ends) comes within r of a point (a spot on the ramp, a slot).
function passesNear(path, p, r) {
  for (let a = 1; a < path.length / 3 - 1; a++) {
    const dx = path[3 * a] - p.x, dy = path[3 * a + 1] - p.y, dz = path[3 * a + 2] - p.z;
    if (dx * dx + dy * dy + dz * dz < r * r) return true;
  }
  return false;
}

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
// its centre every STEP from leaving its spot, at its spot first and in its slot last) may not start, for d (a way
// that starts at step d.start): those at which, at some moment, they come closer than CLEAR while both are at rest,
// ends while one moves (CLEAR, but for the last resort), and CLEAR + MARGIN while both move (the ways are matched
// only every STEP). A way's first sample stands for its marble waiting at its spot, until it starts; its last for it
// in its slot, from then on. (The samples of d close to each sample of path are found through d.grid.)
function forbid(no, path, d, first, ends = CLEAR) {
  const A = path, B = d.at, la = A.length / 3 - 1, lb = B.length / 3 - 1, near = CLEAR + MARGIN, kd = d.start;
  for (let a = 0; a <= la; a++) {
    const x = A[3 * a], y = A[3 * a + 1], z = A[3 * a + 2], endA = a === 0 || a === la;
    for (const b of d.grid.near(x, z)) {
      const dx = x - B[3 * b], dy = y - B[3 * b + 1], dz = z - B[3 * b + 2], dd = dx * dx + dy * dy + dz * dz;
      const endB = b === 0 || b === lb, bound = endA && endB ? CLEAR : endA || endB ? ends : near;
      if (dd >= bound * bound) continue;
      // path's sample a is where it is at k + a (waiting: up to k; in its slot: from k + la); d's b at kd + b (waiting:
      // up to kd; in its slot: from kd + lb). The steps k at which those moments meet.
      if (!endA && !endB) { const k = kd + b - a; if (k >= first && k < no.at.length) no.at[k] = 1; }
      else if (!endA) { if (b === 0) no.upTo = Math.max(no.upTo, kd - a); else no.from = Math.min(no.from, kd + lb - a); }
      else if (!endB) { if (a === 0) no.from = Math.min(no.from, kd + b); else no.upTo = Math.max(no.upTo, kd + b - la); }
      else if ((a === 0) === (b === 0)) no.upTo = Infinity;   // (both waiting, or both in their slots: never)
      else if (a === 0) no.from = Math.min(no.from, kd + lb);
      else no.upTo = Math.max(no.upTo, kd - la);
    }
  }
}

// A grid (cells NEAR_CELL wide, along the board) of a way's samples, to find those near a point quickly: near(x, z)
// lists the samples in the cell of (x, z) and the eight round it.
const NEAR_CELL = 0.45;   // (at least CLEAR + MARGIN)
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

// Hermite: from a going va to b going vb, a share u of the way (va, vb: per the whole way).
const hermite = (a, va, b, vb, u) => {
  const u2 = u * u, u3 = u2 * u;
  return a * (2 * u3 - 3 * u2 + 1) + va * (u3 - 2 * u2 + u) + b * (3 * u2 - 2 * u3) + vb * (u3 - u2);
};
const N_RAMP = 600, N_BOARD = 300;   // the points a way is drawn through, down the ramp and after it

// A marble's way from its spot (x0 across the ramp) to its slot ({ x, z }) with the shape bend ([m0, m1, p]: see
// BENDS), seen from above: x = x0 + (slot.x - x0) g(u), z going steadily from the spot's to the slot's; on the ramp at
// the ramp's height, after it falling. Its p is raised (0.1 at a time) until it keeps inside the ramp's rails. And how
// it goes along it: down the ramp its distance along it (3D) a Hermite from rest to off just PAST the lip (taking
// D = 1.5 times the way over off: its speed rises all the way); then it flies under PULL, its speed along its way seen
// from above easing steadily (a) from what it left the lip with (p0) to rest in its slot (post after leaving the lip),
// landing (tf after) on the way. { X, Z, S (its length from the spot, seen from above), L (3D, down the ramp), the
// lip's point (n1), D, p0, vy0, tf, a, post, time (from its start to in its slot) }
function way(x0, slot, [m0, m1, p0Bend]) {
  const dz = Z_WAIT - slot.z, dx = slot.x - x0, uE = (Z_WAIT - Z_EXIT) / dz;
  const g = (p, u) => hermite(0, m0, 1, m1, p === 1 ? u : Math.pow(u, p));
  let p = p0Bend;
  const railOk = p => {
    for (let k = 0; k <= 200; k++) { const u = k / 200, z = Z_WAIT - dz * u; if (z < RAIL_TO) break; if (Math.abs(x0 + dx * g(p, u)) > RAIL_X) return false; }
    return true;
  };
  while (!railOk(p) && p < 6) p += 0.1;
  const N = N_RAMP + N_BOARD, X = new Float64Array(N + 1), Z = new Float64Array(N + 1), S = new Float64Array(N + 1), L = new Float64Array(N_RAMP + 1);
  for (let k = 0; k <= N; k++) {
    const u = k <= N_RAMP ? uE * k / N_RAMP : uE + (1 - uE) * (k - N_RAMP) / N_BOARD;
    X[k] = k === N ? slot.x : x0 + dx * g(p, u); Z[k] = k === N ? slot.z : Z_WAIT - dz * u;
    if (k) {
      const sx = X[k] - X[k - 1], sz = Z[k] - Z[k - 1], h = Math.hypot(sx, sz);
      S[k] = S[k - 1] + h;
      if (k <= N_RAMP) L[k] = L[k - 1] + Math.hypot(h, sz * TAN);
    }
  }
  const lE = L[N_RAMP], sE = S[N_RAMP], post = S[N] - sE;
  const dsdl = (S[N_RAMP] - S[N_RAMP - 1]) / (L[N_RAMP] - L[N_RAMP - 1]), dzds = (Z[N_RAMP] - Z[N_RAMP - 1]) / (S[N_RAMP] - S[N_RAMP - 1]);
  let off = OFF, w;
  for (let tries = 0; ; tries++) {   // (off a little slower if it would come to rest in the air: it doesn't happen for
    // slots in the pen; a little faster if, crossing the lip at a slant, it would drop into the lip's edge)
    const p0 = off * dsdl, vy0 = p0 * dzds * TAN, tf = (vy0 + Math.sqrt(vy0 * vy0 + 2 * PULL * (Y_EXIT - ON_BOARD))) / PULL;
    const T = 2 * post / p0;
    w = { x0, slot, p, X, Z, S, L, D: 1.5 * lE / off, lE, sE, p0, vy0, tf, a: p0 * p0 / (2 * post), postT: T };
    if (tries < 40 && off < 3 * OFF && !clearsLip(w)) { off *= 1.05; continue; }
    if (T > tf + 0.05 || off < 0.3 || tries >= 40) break;
    off *= 0.9;
  }
  w.time = w.D + w.postT;
  return w;
}

// Whether a way, once off the lip, keeps its marble's centre a marble's radius from the lip's edge (the floor's front
// top edge) until it is well past it: a marble crossing the lip at a slant goes over it slowly and falls soon.
function clearsLip(w) {
  const p = new THREE.Vector3();
  for (let s = 0; s < w.tf; s += 1 / 480) {
    onWay(w, w.D + s, p);
    const y = p.y - RAMP.y, z = p.z - RAMP.z, yr = y * COS - z * SIN, zr = y * SIN + z * COS;
    if (zr < -(RC + 0.02)) return true;
    if (zr < 0 && Math.hypot(yr, zr) < MARBLE_R + 0.001) return false;
  }
  return true;
}

// Where along a way's points (from k0 to k1) the distance v is (in arr: S or L), into out.
function along(w, arr, k0, k1, v, out) {
  let lo = k0, hi = k1;
  if (v <= arr[lo]) return out.set(w.X[lo], 0, w.Z[lo]);
  if (v >= arr[hi]) return out.set(w.X[hi], 0, w.Z[hi]);
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (arr[mid] <= v) lo = mid; else hi = mid; }
  const f = (v - arr[lo]) / (arr[hi] - arr[lo]);
  return out.set(w.X[lo] + (w.X[hi] - w.X[lo]) * f, 0, w.Z[lo] + (w.Z[hi] - w.Z[lo]) * f);
}

// A marble on its way t seconds after it starts (start-board coordinates, into out): at its spot before, in its slot
// after.
function onWay(w, t, out) {
  if (!(t > 0)) return out.set(w.x0, rampY(Z_WAIT), Z_WAIT);
  if (t < w.D) {
    const u = t / w.D, l = w.lE * (1.5 * u * u - 0.5 * u * u * u);
    along(w, w.L, 0, N_RAMP, l, out);
    return out.setY(rampY(out.z));
  }
  const s = t - w.D;
  if (s >= w.postT) return out.set(w.slot.x, ON_BOARD, w.slot.z);
  along(w, w.S, N_RAMP, N_RAMP + N_BOARD, w.sE + w.p0 * s - w.a * s * s / 2, out);
  return out.setY(s < w.tf ? Y_EXIT + w.vy0 * s - PULL * s * s / 2 : ON_BOARD);
}

// A way's centre every STEP from its start, in its slot at the end, as a flat array.
function sampled(w) {
  const K = Math.ceil(w.time / STEP) + 1, out = new Float64Array(3 * K), p = new THREE.Vector3();
  for (let k = 0; k < K; k++) { onWay(w, k * STEP, p); out[3 * k] = p.x; out[3 * k + 1] = p.y; out[3 * k + 2] = p.z; }
  return out;
}

// Set m's times: it starts at start, its piece of the bar dropping LEAD before (drop); leaves the lip (release),
// lands, and is in its slot (arrive).
function timeOf(m, start) {
  Object.assign(m, { start, drop: start - LEAD, release: start + m.D, land: start + m.D + m.tf, arrive: start + m.time });
}

const inRamp = (T, x, z, out = new THREE.Vector3()) => out.set(x + T.hinge.x, T.hinge.y + RC * COS + z * SIN, T.hinge.z - RC * SIN + z * COS);

// Marble m at s seconds into the roll (start-board coordinates, into out).
const motion = (P, m, s, out = new THREE.Vector3()) => onWay(m.way, s - m.start, out);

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
