// Which courses race inside their track's window (raceFits in src/sim/core.js): every allowed course of a track, or
// a sample of them, raced with a few seeds each over all cores. Prints each course's fits (races that fit / races),
// first and last finish, and per track how many courses fit at least half their races, the share of races that fit,
// the run-length bands, the courses under half, and any obstacle with no allowed course that fits. Also counts the
// stall hops, respawns and shortcuts the races logged.
// After a change to the physics, a module, a track's pace or its run limits, run it to see that the limits still
// hold; --run tries other limits before changing them in server/courses.ts.
//
// Usage: node tools/course-fits.mjs [options]   (Node only. On 32 threads: Short's 112 courses ~20 s; Medium, about 2 s a
// course; Long, about 3 s a course, so --sample it: it has thousands)
//   --track short,medium        tracks to race (default: all three)
//   --seeds 8                   seeds per course (9001, 9002, ...)
//   --sample 128                at most this many courses per track, drawn at random from the allowed ones (default: all)
//   --draw 2                    draw a different sample (default 1)
//   --run medium=0,72           try other run limits (none = no limit: --run short=none); repeat for more tracks
//   --pace medium=3.4           try another pace; repeat for more tracks
//   --defaults                  race DEFAULT_COURSES instead (default 24 seeds; a default should fit 2/3 of them)
//   --courses a,b,c/d,e,f       race these courses instead (with --track, one track)
//   --quiet                     per-track summary only
//   --json out.json             also write every race
import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { writeFileSync } from 'node:fs';
import { courseError, courseRun, DEFAULT_COURSES, OBSTACLES, TRACKS } from '../server/courses.ts';
import { raceFits, RaceSim } from '../src/sim/core.js';
import { rng } from '../src/rng.js';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf('--' + name); return i < 0 ? dflt : args[i + 1]; };
// every --name track=value given (the option can be repeated)
const perTrack = (name) => Object.fromEntries(args.flatMap((a, i) => a === '--' + name ? [args[i + 1].split('=')] : []));

// Every course a track could have, ignoring its run limits: its obstacles in any order, the zones in the gaps after
// them (no two side by side, none first), the slow zone in any of their places.
function allCourses(track) {
  const T = TRACKS[track], plain = OBSTACLES.filter(k => k !== 'spiral'), out = [];
  const perms = (pool, k) => k === 0 ? [[]] : pool.flatMap(a => perms(pool.filter(b => b !== a), k - 1).map(r => [a, ...r]));
  const lists = T.spirals
    ? perms(plain, T.obstacles - 1).flatMap(p => Array.from({ length: T.obstacles }, (_, i) => [...p.slice(0, i), 'spiral', ...p.slice(i)]))
    : perms(plain, T.obstacles);
  const nz = 1 + T.boosts;
  const choose = (from, k) => k === 0 ? [[]] : from.flatMap((g, i) => choose(from.slice(i + 1), k - 1).map(r => [g, ...r]));
  const gapSets = choose(Array.from({ length: T.obstacles }, (_, g) => g + 1), nz);   // gap g: after obstacle g
  for (const list of lists) for (const gaps of gapSets) for (let slow = 0; slow < nz; slow++) {
    const c = [];
    list.forEach((o, i) => { c.push(o); const z = gaps.indexOf(i + 1); if (z >= 0) c.push(z === slow ? 'slow' : 'boost'); });
    out.push(c);
  }
  return out;
}

// Each job's result, over all cores.
function raceAll(jobs) {
  const res = Array(jobs.length);
  let next = 0, done = 0;
  const work = () => new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url));
    let job;
    const feed = () => { if (next < jobs.length) w.postMessage(jobs[job = next++]); else w.terminate().then(resolve); };
    w.on('message', r => { res[job] = r; if (++done % 500 === 0) process.stderr.write(`${done}/${jobs.length} races\n`); feed(); });
    w.on('error', reject);
    feed();
  });
  return Promise.all(Array.from({ length: Math.max(1, availableParallelism() - 1) }, work)).then(() => res);
}

const fmt = (a) => `${Math.min(...a).toFixed(1)}-${Math.max(...a).toFixed(1)}`;

async function main() {
  const tracks = (opt('track', '') || Object.keys(TRACKS).join(',')).split(',');
  const defaults = args.includes('--defaults'), quiet = args.includes('--quiet');
  const seeds = +opt('seeds', defaults ? 24 : 8), sample = opt('sample', null), json = opt('json', null);
  const runs = perTrack('run'), paces = perTrack('pace');
  for (const [track, r] of Object.entries(runs)) TRACKS[track].run = r === 'none' ? undefined : r.split(',').map(Number);
  for (const [track, p] of Object.entries(paces)) TRACKS[track].pace = +p;
  const given = opt('courses', null), rand = rng(4320 + +opt('draw', 1));
  const sets = tracks.map(track => {
    let courses = given ? given.split('/').map(c => c.split(',')) : defaults ? DEFAULT_COURSES[track] : allCourses(track).filter(c => !courseError(c, track));
    if (sample && courses.length > +sample) {
      for (let i = courses.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [courses[i], courses[j]] = [courses[j], courses[i]]; }
      courses = courses.slice(0, +sample);
    }
    return { track, courses };
  });
  const jobs = sets.flatMap(({ track, courses }) => courses.flatMap(order => Array.from({ length: seeds }, (_, s) =>
    ({ track, order, seed: (defaults ? 31000 : 9000) + s + 1, pace: TRACKS[track].pace }))));
  const t0 = Date.now();
  const res = await raceAll(jobs);
  process.stderr.write(`${jobs.length} races in ${((Date.now() - t0) / 1000).toFixed(0)} s\n`);
  if (json) writeFileSync(json, JSON.stringify(jobs.map((j, k) => ({ ...j, ...res[k] }))));

  const need = Math.ceil(seeds * (defaults ? 2 / 3 : 1 / 2));
  for (const { track, courses } of sets) {
    const T = TRACKS[track];
    const rows = courses.map(order => {
      const rs = jobs.map((j, k) => j.track === track && j.order === order ? res[k] : null).filter(Boolean);
      const first = rs.map(r => Math.min(...r.times.filter(t => t !== null))), last = rs.map(r => r.times.includes(null) ? Infinity : Math.max(...r.times));
      return { order, run: courseRun(order, T.levels), fits: rs.filter(r => r.fits).length, n: rs.length, first, last,
        early: first.filter(t => t < T.seconds[0]).length, late: last.filter(t => t > T.seconds[1]).length,
        hops: rs.reduce((s, r) => s + r.hops, 0), respawns: rs.reduce((s, r) => s + r.respawns, 0), shortcuts: rs.reduce((s, r) => s + r.shortcuts, 0) };
    }).sort((a, b) => a.run - b.run);
    const races = rows.reduce((s, r) => s + r.n, 0), fit = rows.reduce((s, r) => s + r.fits, 0);
    console.log(`\n${T.name}: window ${T.seconds.join('-')} s, pace ${T.pace}, run limits ${T.run ? T.run.join('-') : 'none'}; ${rows.length} courses, ${seeds} seeds each`);
    if (!quiet) for (const r of rows) {
      console.log(`  ${r.order.join(',').padEnd(52)} run ${r.run.toFixed(1).padStart(5)}  fits ${r.fits}/${r.n}${r.fits < need ? ' UNDER' : ''}  first ${fmt(r.first)}  last ${fmt(r.last).replace('Infinity', 'DNF')}${r.early ? `  early ${r.early}` : ''}${r.late ? `  late ${r.late}` : ''}`);
    }
    const bands = {};
    for (const r of rows) (bands[Math.floor(r.run)] ||= []).push(r);
    if (rows.length > 3) for (const [b, list] of Object.entries(bands).sort((x, y) => x[0] - y[0])) {
      const winners = list.flatMap(r => r.first).filter(Number.isFinite);   // (a race nobody finished has no winner)
      console.log(`  run ${b}: ${String(list.length).padStart(4)} courses, ${list.filter(r => r.fits >= need).length} fit ${need}/${seeds}+, min ${Math.min(...list.map(r => r.fits))}, mean winner ${(winners.reduce((a, x) => a + x, 0) / winners.length).toFixed(1)} s, early ${list.reduce((s, r) => s + r.early, 0)}, late ${list.reduce((s, r) => s + r.late, 0)}`);
    }
    const under = rows.filter(r => r.fits < need);
    console.log(`  => ${rows.length - under.length}/${rows.length} courses fit ${need}/${seeds} or more (min ${Math.min(...rows.map(r => r.fits))}); ${fit}/${races} races fit (${(100 * fit / races).toFixed(1)}%); early ${rows.reduce((s, r) => s + r.early, 0)}, late or DNF ${rows.reduce((s, r) => s + r.late, 0)}`);
    console.log(`  stall hops ${rows.reduce((s, r) => s + r.hops, 0)} (in ${jobs.filter((j, k) => j.track === track && res[k].hops).length} races), respawns ${rows.reduce((s, r) => s + r.respawns, 0)}, shortcuts ${rows.reduce((s, r) => s + r.shortcuts, 0)}`);
    if (under.length) console.log(`  under ${need}/${seeds}: ${under.map(r => `${r.order.join(',')} (${r.run.toFixed(1)}) ${r.fits}/${r.n}`).join('; ')}`);
    if (!given && !defaults) {
      const obs = OBSTACLES.filter(o => T.spirals || o !== 'spiral'), missing = obs.filter(o => !rows.some(r => r.order.includes(o) && r.fits >= need));
      console.log(`  obstacles with no allowed course that fits: ${missing.length ? missing.join(', ') : 'none'}`);
    }
  }
}

if (isMainThread) await main();
else parentPort.on('message', async ({ track, order, seed, pace }) => {
  // The log's own labels can't be trusted (where()'s piece kind overwrites them), so each call is classified by the
  // marble's state: below the floor line is a respawn, progress jumped ahead is a shortcut, anything else a stall hop.
  let hops = 0, respawns = 0, shortcuts = 0;
  const sim = new RaceSim({ seed, order, track, pace, log: (e) => {
    const b = sim.bodies[e.i], c = sim.course;
    if (b.position.y < c.floorY + 0.6) respawns++;
    else if (c.progress(b.position) - sim.sim.st[e.i].progress > 3 && !c.bowlAt(b.position)) shortcuts++;
    else hops++;
  } });
  const r = await sim.run({ sliceMs: Infinity });
  const times = r.st.map(s => s.time);
  parentPort.postMessage({ times, fits: raceFits(times, track), hops, respawns, shortcuts });
});
