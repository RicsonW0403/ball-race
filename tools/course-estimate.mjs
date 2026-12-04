// How close courseEstimate (server/courses.ts) comes to the real simulation: 20 random allowed courses per
// track, 8 races each, the estimated end against the races' average end (the last marble to finish).
// --fit: prints a fresh weight table instead, fitted to 100 allowed courses per track (Short has 112), by least
// squares on the course's length and its pieces. Put it in courses.ts after a change to the physics or to a
// module, then run this again without --fit (its courses and races are not the ones fitted).
// Usage: node tools/course-estimate.mjs [--fit]   (Node only; on 32 threads about 1 minute, --fit 4)
import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { courseError, courseEstimate, courseRun, OBSTACLES, TRACKS } from '../server/courses.ts';
import { drawCourse, RaceSim } from '../src/sim/core.js';
import { rng } from '../src/rng.js';

const SEEDS = 8;
const FITTED = OBSTACLES.filter(k => k !== 'spiral');   // in every Long course and no other: part of the base
const RIDGE = 1e-3;                                     // the pieces add up to a constant, so some weights are free

// Up to n different courses a room could have on a track.
function allowedCourses(track, n, rand) {
  const found = new Map();
  for (let i = 0; i < 100 * n && found.size < n; i++) {
    const c = drawCourse(rand, { track });
    if (!courseError(c, track)) found.set(c.join(), c);
  }
  return [...found.values()];
}

// When each race ended, over all cores: the last marble to finish (null if none did).
function raceEnds(jobs) {
  const ends = Array(jobs.length);
  let next = 0;
  const work = () => new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url));
    let job;
    const feed = () => { if (next < jobs.length) w.postMessage(jobs[job = next++]); else w.terminate().then(resolve); };
    w.on('message', end => { ends[job] = end; feed(); });
    w.on('error', reject);
    feed();
  });
  return Promise.all(Array.from({ length: availableParallelism() }, work)).then(() => ends);
}

// Solve A x = b (Gaussian elimination, partial pivoting).
function solve(A, b) {
  const M = A.map((row, i) => [...row, b[i]]), n = b.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) x[r] = (M[r][n] - x.reduce((s, v, k) => s + (k > r ? M[r][k] * v : 0), 0)) / M[r][r];
  return x;
}

function fit(track, courses, ends) {
  const X = courses.map(c => [1, courseRun(c, TRACKS[track].levels), ...FITTED.map(k => +c.includes(k))]);
  const n = X[0].length;
  const A = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => X.reduce((s, x) => s + x[i] * x[j], i === j ? RIDGE : 0)));
  const [base, perLength, ...w] = solve(A, Array.from({ length: n }, (_, i) => X.reduce((s, x, k) => s + x[i] * ends[k], 0)));
  return `${track}: base: ${base.toFixed(2)}, perLength: ${perLength.toFixed(4)}, pieces: { ${FITTED.map((k, i) => `${k}: ${w[i].toFixed(2)}`).join(', ')} }`;
}

async function main() {
  const fitting = process.argv.includes('--fit');
  // the check's courses and races are not the ones the weights were fitted to
  const rand = rng(fitting ? 1 : 2), firstSeed = fitting ? 1 : 1001;
  const sets = Object.keys(TRACKS).map(track => ({ track, courses: allowedCourses(track, fitting ? 100 : 20, rand) }));
  const jobs = sets.flatMap(({ track, courses }) => courses.flatMap(order => Array.from({ length: SEEDS }, (_, s) => ({ track, order, seed: firstSeed + s }))));
  const ends = await raceEnds(jobs);
  for (const { track, courses } of sets) {
    const means = courses.map(() => ends.splice(0, SEEDS).filter(e => e !== null)).map(e => e.reduce((a, b) => a + b, 0) / e.length);
    if (fitting) { console.log(fit(track, courses, means)); continue; }
    const errors = courses.map((c, i) => Math.abs(courseEstimate(c, track).end - means[i]));
    console.log(`${track}: ${courses.length} courses, average error ${(errors.reduce((a, b) => a + b, 0) / errors.length).toFixed(2)} s, worst ${Math.max(...errors).toFixed(2)} s`);
  }
}

if (isMainThread) await main();
else parentPort.on('message', async ({ track, order, seed }) => {
  const sim = await new RaceSim({ seed, order, track }).run({ sliceMs: Infinity });
  const times = sim.st.map(s => s.time).filter(t => t !== null);
  parentPort.postMessage(times.length ? Math.max(...times) : null);
});
