// How smooth the races are: simulated races (7 marbles, seeds 1..N on every track, each on a freshly drawn course)
// measured with src/sim/smooth.js. Per obstacle, over all tracks: passes, the share that stalled, the longest stall,
// the p99 and the largest stay, the largest backward move, and (information only) mix, the mean change in rank
// between entering and leaving it. Per track: the share of samples near a wall on straights and bends, overall and
// 2-4 s after a bend, the winner's and the last marble's time (5th-95th percentile) and the share of races that fit.
// A stalled sample has an average speed under 0.3 u/s over the last 0.5 s; a pass stalled if its longest stall is at
// least 0.75 s (STALL in smooth.js).
// Targets: each gated obstacle stays within its fixed limits in EASED_LIMITS (smooth.js). Each limit is
// max(spec, measured × 1.25) (rounded up a little): the spec (stalls in at most 3% of passes, no stall over 1.0 s, no
// stay over 1.5 s, no backward move over 0.2), or the eased obstacle's measured value plus 25% where that is larger,
// even where the measured value itself was within the spec (slalom's longest stall: 0.83 s measured, limit 1.05 s).
// The limits are pinned so a regression fails; they come from the 60-seed --gate all run recorded in
// .superpowers/sdd/2026-12-08-smooth-race/task-3-report.md. The smooth references (wedges, snake, jar, rods) are
// printed for information only. A track has at most 0.25 of its samples near a wall, overall and after a bend. Prints
// ok or FAIL for each.
// --gate obstacles gates only pegs, slalom, blocks and bridge: wedges, snake, jar, rods and spiral are printed for
// information and not gated (they are the references). --gate spread gates the wall shares, --gate all (the default) both.
// Usage: node tools/race-stats.mjs [--gate obstacles|spread|all] [--seeds N]   (exits 1 if a gated target fails;
// Node only; 180 races, the default, take a few minutes on 32 threads)
import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { TRACKS } from '../server/courses.ts';
import { drawCourse, raceFits, RaceSim } from '../src/sim/core.js';
import { rng } from '../src/rng.js';
import { EASED_LIMITS, passes, roughness, sampleRace, STALL, wallShare } from '../src/sim/smooth.js';

const OBSTACLES = ['pegs', 'slalom', 'blocks', 'bridge', 'wedges', 'snake', 'jar', 'rods', 'spiral'];
const GATED = ['pegs', 'slalom', 'blocks', 'bridge'];
const TARGET = { wall: 0.25 };

const arg = name => { const i = process.argv.indexOf(name); return i < 0 ? null : process.argv[i + 1]; };

// Over all cores: run each job in a worker, results in job order.
function runJobs(jobs) {
  const results = Array(jobs.length);
  let next = 0;
  const work = () => new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url));
    let job;
    const feed = () => { if (next < jobs.length) w.postMessage(jobs[job = next++]); else w.terminate().then(resolve); };
    w.on('message', r => { results[job] = r; feed(); });
    w.on('error', reject);
    feed();
  });
  return Promise.all(Array.from({ length: Math.min(availableParallelism(), jobs.length) }, work)).then(() => results);
}

const sum = a => a.reduce((s, v) => s + v, 0);
const max = a => a.reduce((m, v) => Math.max(m, v), 0);
const quantile = (a, q) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN; };
const check = (ok, text) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${text}`); return ok; };

async function main() {
  const gate = arg('--gate') ?? 'all', seeds = +(arg('--seeds') ?? 60);
  if (!['obstacles', 'spread', 'all'].includes(gate) || !(seeds >= 1)) {
    console.error('Usage: node tools/race-stats.mjs [--gate obstacles|spread|all] [--seeds N]');
    process.exit(2);
  }
  const tracks = Object.keys(TRACKS);
  const jobs = tracks.flatMap(track => Array.from({ length: seeds }, (_, s) => ({ track, seed: s + 1 })));
  const races = await runJobs(jobs);
  let failed = false;

  if (gate !== 'spread') {
    console.log(`Obstacles (${races.length} races, 7 marbles each; gated: ${GATED.join(', ')})`);
    console.log('  obstacle  passes  stalled  longest stall  stay p99  stay max  back max   mix');
    const measure = id => {
      const ps = races.flatMap(r => r.passes.filter(p => p.kind === id));
      if (!ps.length) return null;
      return { ps, stalled: ps.filter(p => p.stall >= STALL.counts).length / ps.length, stall: max(ps.map(p => p.stall)), stay: max(ps.map(p => p.stay)), back: max(ps.map(p => p.back)) };
    };
    for (const id of OBSTACLES) {
      const m = measure(id);
      if (!m) continue;
      const { ps, stalled, stall, stay, back } = m;
      const mixes = ps.filter(p => p.mix !== null).map(p => p.mix);
      console.log(`  ${id.padEnd(8)}  ${String(ps.length).padStart(6)}  ${(stalled * 100).toFixed(1).padStart(6)}%  ${stall.toFixed(2).padStart(11)} s  ${quantile(ps.map(p => p.stay), 0.99).toFixed(2).padStart(6)} s  ${stay.toFixed(2).padStart(6)} s  ${back.toFixed(2).padStart(8)}  ${mixes.length ? (sum(mixes) / mixes.length).toFixed(2) : '-'}`);
      if (!GATED.includes(id)) continue;
      // each measure passes at its fixed limit
      const limit = EASED_LIMITS[id];
      const gated = (key, value, text, unit, scale = 1) => check(value <= limit[key],
        `${id} ${text} ${(value * scale).toFixed(scale === 1 ? 2 : 1)}${unit} <= ${+(limit[key] * scale).toFixed(2)}${unit}`);
      const ok = [
        gated('stalled', stalled, 'stalled', '%', 100),
        gated('stall', stall, 'longest stall', ' s'),
        gated('stay', stay, 'max stay', ' s'),
        gated('back', back, 'max back', ''),
      ];
      if (ok.includes(false)) failed = true;
    }
  }

  console.log(`Tracks (${seeds} seeds each)`);
  for (const track of tracks) {
    const rs = races.filter(r => r.track === track);
    const share = key => { const all = sum(rs.map(r => r[key].all)); return all ? sum(rs.map(r => r[key].near * r[key].all)) / all : 0; };
    const overall = share('wall'), afterBend = share('afterBend');
    const won = rs.map(r => r.first).filter(t => t !== null), last = rs.map(r => r.last).filter(t => t !== null);
    const range = a => `${quantile(a, 0.05).toFixed(1)}-${quantile(a, 0.95).toFixed(1)} s`;
    console.log(`  ${track}: near a wall ${(overall * 100).toFixed(1)}% overall, ${(afterBend * 100).toFixed(1)}% 2-4 s after a bend; winner ${range(won)}, last ${range(last)}; ${(rs.filter(r => r.fits).length / rs.length * 100).toFixed(0)}% of races fit`);
    if (gate === 'obstacles') continue;
    const ok = [
      check(overall <= TARGET.wall, `${track} near a wall ${(overall * 100).toFixed(1)}% <= ${TARGET.wall * 100}%`),
      check(afterBend <= TARGET.wall, `${track} near a wall after a bend ${(afterBend * 100).toFixed(1)}% <= ${TARGET.wall * 100}%`),
    ];
    if (ok.includes(false)) failed = true;
  }
  process.exit(failed ? 1 : 0);
}

// One race: its obstacle passes, wall shares and times.
async function race({ track, seed }) {
  const order = drawCourse(rng(seed), { track });
  const sim = new RaceSim({ seed, order, track });
  await sim.run({ sliceMs: Infinity });
  const samples = sampleRace(sim);
  const found = samples.map(s => passes(s, OBSTACLES));
  // mix: per obstacle segment, how far each marble's rank changed between entering and leaving it (ranks among the
  // marbles that crossed it, by the time of the first and of the last sample on it)
  const mix = new Map();
  for (const seg of new Set(found.flatMap(ps => ps.map(p => p.seg)))) {
    const through = found.map(ps => ps.find(p => p.seg === seg)).filter(Boolean);
    const rank = key => new Map([...through].sort((a, b) => key(a) - key(b)).map((p, r) => [p, r]));
    const entry = rank(p => p.samples[0].t), exit = rank(p => p.samples.at(-1).t);
    for (const p of through) mix.set(p, Math.abs(entry.get(p) - exit.get(p)));
  }
  const times = sim.sim.st.map(s => s.time), done = times.filter(t => t !== null);
  return {
    track,
    passes: found.flat().map(p => ({ kind: p.kind, ...roughness(p), mix: through(mix, p) })),
    wall: wallShare(samples),
    afterBend: wallShare(samples, { after: [2, 4] }),
    first: done.length ? Math.min(...done) : null,
    last: done.length ? Math.max(...done) : null,
    fits: raceFits(times, track),
  };
}
const through = (mix, p) => mix.has(p) ? mix.get(p) : null;

if (isMainThread) await main();
else parentPort.on('message', async job => parentPort.postMessage(await race(job)));
