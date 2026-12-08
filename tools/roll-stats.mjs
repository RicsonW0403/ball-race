// How the start's roll (rollPlan in src/scenes/pour.js) does on the line-ups it is measured on: every result of seven
// marbles on six line-ups (medium 48, long 26, medium 163, short 901, medium 902, long 903: the first three have two
// marbles behind the gate row, as in tests/pour.test.ts), and every result of three and five on short 911, medium 912
// and long 913. For each line-up it prints:
// - last: when the last marble is in its slot (P.last, seconds from the bar starting to drop): p50, p99 and max, and
//   how many rolls are over ROLL_SECONDS and over ROLL_SECONDS × RATE_MOST;
// - gap: the least gap between two marbles' surfaces while at least one of them moves, every 1/240 s, and where (but in
//   the slot-neighbour exception, below; approach: the least by which a marble there keeps over its floor);
// - stuck: rolls with a marble that never got a way;
// - S-curves: the share of rolls with a marble on an S-curve (sCurve in pour.js: more than a marble's width across,
//   most of it after the lip); rank S_CURVE: the share with a marble on a way of rank S_CURVE or more, or the last
//   resort's (information, not a target);
// - safe: the share that fell back to the last resort;
// - plan ms: how long a roll takes to work out (node, its ways already worked out): p50, p99 and max.
// Then all of them together, and each target of the plan (docs/superpowers/plans/2026-12-07-start-roll.md, Global
// Constraints) with whether it holds. It exits 1 if any target fails.
//
// The slot-neighbour exception (GAP and APPROACH from pour.js): a marble's final approach (its last APPROACH seconds
// before it is in its slot) into a slot that the line-up puts closer than 2R + GAP to the slot of the other marble,
// while that one is at rest in it, is held only to that spacing less 0.005.
//
// Usage: node tools/roll-stats.mjs [options]   (Node only; every line-up: a few minutes)
//   --n 7|3|5|all     which field sizes (default: all)
//   --limit K         at most the first K results of each line-up
import { drawCourse, RaceSim } from '../src/sim/core.js';
import { rng } from '../src/rng.js';
import { MARBLE_R } from '../src/track.js';
import { APPROACH, GAP, RATE_MOST, ROLL_SECONDS, rollLocal, rollPlan, S_CURVE, sCurve } from '../src/scenes/pour.js';
import * as THREE from 'three';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf('--' + name); return i < 0 ? dflt : args[i + 1]; };
const which = opt('n', 'all'), limit = +opt('limit', Infinity);
if (!(limit >= 1)) { console.error(`--limit ${opt('limit')}: a count of results (1 or more)`); process.exit(2); }

// The targets
const S_CURVES = 0.10;             // the most rolls of seven with an S-curve
const PLAN_P99 = 30;               // (ms) the 99th percentile of the time a roll takes to work out
const H = 1 / 240;                 // (s) the gap is checked this often

const SETS = [
  ...[['medium', 48], ['long', 26], ['medium', 163], ['short', 901], ['medium', 902], ['long', 903]].map(([t, s]) => [t, s, 7]),
  ...[['short', 911], ['medium', 912], ['long', 913]].flatMap(([t, s]) => [3, 5].map(n => [t, s, n])),
].filter(([, , n]) => which === 'all' || String(n) === which);
if (!SETS.length) { console.error(`--n ${which}: no line-ups (7, 3, 5 or all)`); process.exit(2); }

// Every order of 0..n-1.
function perms(n) {
  const out = [], a = [...Array(n).keys()];
  const go = k => {
    if (k === n) { out.push([...a]); return; }
    for (let i = k; i < n; i++) { [a[k], a[i]] = [a[i], a[k]]; go(k + 1); [a[k], a[i]] = [a[i], a[k]]; }
  };
  go(0);
  return out;
}
const q = (sorted, f) => sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))];
const f2 = v => v.toFixed(2);

// How close the marbles of the roll P (n of them, to slotOf) come while one moves: { gap: the least surface gap but in
// an approach, where, approach: the least by which a marble in its approach keeps over its floor there }
function gaps(P, n, slotOf, slots) {
  const K = Math.ceil(P.last / H) + 1, xs = new Float64Array(K * n * 3), p = new THREE.Vector3();
  for (let k = 0; k < K; k++) for (let j = 0; j < n; j++) { rollLocal(P, j, k * H, p); xs.set([p.x, p.y, p.z], (k * n + j) * 3); }
  // (the line-up's spacing of two marbles' slots, where it is closer than the gap allows)
  const near = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => {
    const a = slots[slotOf[i]], b = slots[slotOf[j]], s = Math.hypot(a.x - b.x, a.z - b.z);
    return s < 2 * MARBLE_R + GAP ? s : Infinity;
  }));
  let gap = Infinity, where = '', approach = Infinity;
  for (let k = 0; k < K; k++) {
    const t = k * H;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = P.of[i], b = P.of[j], movesA = t >= a.start && t < a.arrive, movesB = t >= b.start && t < b.arrive;
      if (!movesA && !movesB) continue;
      const u = (k * n + i) * 3, v = (k * n + j) * 3, d = Math.hypot(xs[u] - xs[v], xs[u + 1] - xs[v + 1], xs[u + 2] - xs[v + 2]);
      // (a marble settling beside its neighbour, that one at rest in its slot)
      const inApproach = near[i][j] < Infinity && ((movesA && t >= b.arrive && t >= a.arrive - APPROACH) || (movesB && t >= a.arrive && t >= b.arrive - APPROACH));
      if (inApproach) approach = Math.min(approach, d - (near[i][j] - 0.005));
      else if (d - 2 * MARBLE_R < gap) { gap = d - 2 * MARBLE_R; where = `[${slotOf}] ${i}-${j} at ${t.toFixed(3)}`; }
    }
  }
  return { gap, where, approach };
}

const all = { last: [], ms: [], gap: Infinity, where: '', approach: Infinity, stuck: 0, rolls7: 0, s7: 0 };
for (const [track, seed, n] of SETS) {
  const course = new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track, n }).course, slots = course.layout(n).slots;
  // (its ways worked out first: every marble to every slot)
  for (let s = 0; s < n; s++) rollPlan(course, n, Array.from({ length: n }, (_, j) => (j + s) % n));
  const results = perms(n).slice(0, limit), last = [], ms = [];
  let gap = Infinity, where = '', approach = Infinity, stuck = 0, curves = 0, ranked = 0, safe = 0;
  for (const slotOf of results) {
    const t0 = performance.now(), P = rollPlan(course, n, slotOf);
    ms.push(performance.now() - t0);
    last.push(P.last);
    if (P.stuck) stuck++;
    if (P.safe) safe++;
    if (P.marbles.some(sCurve)) curves++;
    if (P.marbles.some(m => m.rank >= S_CURVE)) ranked++;
    const g = gaps(P, n, slotOf, slots);
    if (g.gap < gap) { gap = g.gap; where = g.where; }
    approach = Math.min(approach, g.approach);
  }
  last.sort((a, b) => a - b);
  ms.sort((a, b) => a - b);
  const N = results.length;
  console.log(`${track} ${seed} n ${n}: ${N} results; last p50 ${f2(q(last, 0.5))} p99 ${f2(q(last, 0.99))} max ${f2(last[N - 1])}, ` +
    `over ${ROLL_SECONDS} s ${last.filter(v => v > ROLL_SECONDS).length}, over ${f2(ROLL_SECONDS * RATE_MOST)} s ${last.filter(v => v > ROLL_SECONDS * RATE_MOST).length}; ` +
    `gap ${gap.toFixed(4)} (${where}), approach ${approach === Infinity ? '-' : approach.toFixed(4)}; stuck ${stuck}; ` +
    `S-curves ${(100 * curves / N).toFixed(1)}%; rank ${S_CURVE}+ ${(100 * ranked / N).toFixed(1)}%; safe ${(100 * safe / N).toFixed(1)}%; plan ms p50 ${q(ms, 0.5).toFixed(1)} p99 ${q(ms, 0.99).toFixed(1)} max ${ms[N - 1].toFixed(1)}`);
  all.last.push(...last);
  all.ms.push(...ms);
  if (gap < all.gap) { all.gap = gap; all.where = `${track} ${seed} n ${n} ${where}`; }
  all.approach = Math.min(all.approach, approach);
  all.stuck += stuck;
  if (n === 7) { all.rolls7 += N; all.s7 += curves; }
}

all.last.sort((a, b) => a - b);
all.ms.sort((a, b) => a - b);
const N = all.last.length, p99 = q(all.last, 0.99), max = all.last[N - 1], msP99 = q(all.ms, 0.99), share = all.rolls7 ? all.s7 / all.rolls7 : 0;
console.log(`all: ${N} rolls; last p50 ${f2(q(all.last, 0.5))} p99 ${f2(p99)} max ${f2(max)}; gap ${all.gap.toFixed(4)} (${all.where}); ` +
  `stuck ${all.stuck}; S-curves (of seven) ${(100 * share).toFixed(1)}%; plan ms p50 ${q(all.ms, 0.5).toFixed(1)} p99 ${msP99.toFixed(1)} max ${all.ms[N - 1].toFixed(1)}`);
const targets = [
  ['stuck: 0', all.stuck === 0],
  [`gap: at least ${GAP} while one moves`, all.gap >= GAP],
  ['slot neighbours: over their spacing less 0.005 in the approach', !(all.approach < 0)],
  [`S-curves: at most ${100 * S_CURVES}% of rolls of seven`, share <= S_CURVES],
  [`last: p99 at most ${ROLL_SECONDS} s`, p99 <= ROLL_SECONDS],
  [`last: max at most ${f2(ROLL_SECONDS * RATE_MOST)} s`, max <= ROLL_SECONDS * RATE_MOST],
  [`plan: p99 at most ${PLAN_P99} ms`, msP99 <= PLAN_P99],
];
for (const [what, ok] of targets) console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
process.exit(targets.every(([, ok]) => ok) ? 0 : 1);
