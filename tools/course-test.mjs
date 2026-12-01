// Course health check for forced or random course orders. Per race: pre-simulation time, finishes,
// respawns, route shortcuts (progress jumps), laps and time in each mid-course spiral bowl, and pace by module.
// Usage: node tools/course-test.mjs [N] [course]   course: comma list per position, e.g. spiral,x,snake (x = random)
// (expects `npm run dev -- --port 5199`)
import { chromium } from 'playwright';
const N = +(process.argv[2] || 3), course = process.argv[3] || '';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 240, height: 420 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message));
await page.goto(`http://localhost:5199/ball-race?mode=local&ts=40&bettime=999${course ? '&course=' + course : ''}`);
await page.waitForTimeout(1000);
let bad = 0;
for (let k = 0; k < N; k++) {
  const r = await page.evaluate(async () => {
    window.__stalls = [];
    __game.newRound();
    await __game.prepared;
    const R = __game.race, c = R.course, { frames, st } = R.sim, n = st.length;
    const pos = (f, i) => ({ x: frames[f][i * 7], y: frames[f][i * 7 + 1], z: frames[f][i * 7 + 2] });
    const mids = c.bowls.filter(B => !B.final);
    const laps = mids.map(() => []), inT = mids.map(() => []), jumps = [], pace = {}, finalT = [], air = {};
    for (let i = 0; i < n; i++) {
      const ang = mids.map(() => null), turn = mids.map(() => 0), tin = mids.map(() => 0);
      let prev = c.progress(pos(0, i)), enterFinal = null;
      for (let f = 1; f < frames.length; f++) {
        const p = pos(f, i), B = c.bowlAt(p), prog = c.progress(p);
        if (B?.final && enterFinal === null) enterFinal = f / 60;
        if (prog - prev > 3 && !B?.final && prev < c.funnelProgress) jumps.push({ i, t: +(f / 60).toFixed(1), from: +prev.toFixed(1), to: +prog.toFixed(1), at: c.where(p) });
        if (!st[i].finished || f / 60 < st[i].time) {
          const loc = c.locate(p), q = pos(f - 1, i);
          if (!loc.bowl && loc.kind !== 'funnel') { const sp = Math.hypot(p.x - q.x, p.z - q.z) * 60; (pace[loc.kind] ||= []).push(sp); }
          // airborne higher than an obstacle (top 0.42 + radius 0.2) on a board: a marble that could clear one
          if (!loc.bowl && loc.kind !== 'funnel' && loc.kind !== 'turn' && loc.y > 0.62) air[loc.kind] = (air[loc.kind] || 0) + 1 / 60;
        }
        prev = prog;
        mids.forEach((M, m) => {
          if (B !== M) return;
          tin[m] += 1 / 60;
          const a = Math.atan2(p.z - M.center.z, p.x - M.center.x);
          if (ang[m] !== null) { let d = a - ang[m]; d = (d + 3 * Math.PI) % (2 * Math.PI) - Math.PI; turn[m] += d; }
          ang[m] = a;
        });
      }
      finalT.push(st[i].finished && enterFinal !== null ? +(st[i].time - enterFinal).toFixed(1) : null);
      mids.forEach((M, m) => { laps[m].push(+(Math.abs(turn[m]) / (2 * Math.PI)).toFixed(1)); inT[m].push(+tin[m].toFixed(1)); });
    }
    const avg = a => +(a.reduce((s, v) => s + v, 0) / a.length).toFixed(2);
    const fin = st.map(s => s.finished ? +s.time.toFixed(1) : 'DNF');
    return { air: Object.fromEntries(Object.entries(air).map(([k, v]) => [k, +v.toFixed(1)])), finalT, order: R.order.join(','), ms: R.sim.wallMs, fin, laps, inT, jumps: jumps.slice(0, 5), nJumps: jumps.length,
      respawns: window.__stalls.filter(s => s.kind === 'RESPAWN').length, stalls: window.__stalls.length,
      stallAt: window.__stalls.map(s => `${s.kind}(${s.x},${s.y},${s.z})`),
      pace: Object.fromEntries(Object.entries(pace).map(([k, v]) => [k, avg(v)])) };
  });
  const dnf = r.fin.filter(f => f === 'DNF').length;
  if (dnf || r.respawns || r.nJumps) bad++;
  const done = r.fin.filter(f => f !== 'DNF');
  console.log(`race ${k}: presim ${r.ms}ms  finish ${JSON.stringify(r.fin)} spread ${(Math.max(...done) - Math.min(...done)).toFixed(1)}s  stalls ${r.stalls} respawns ${r.respawns} jumps ${r.nJumps}`);
  console.log(`   course ${r.order}`);
  r.laps.forEach((l, m) => console.log(`   mid bowl ${m}: laps ${JSON.stringify(l)}  seconds ${JSON.stringify(r.inT[m])}`));
  console.log('   finish bowl seconds', JSON.stringify(r.finalT));
  console.log('   pace', JSON.stringify(r.pace));
  console.log('   seconds airborne above obstacle height, by module', JSON.stringify(r.air));
  if (r.stalls) console.log('   stalls at', r.stallAt.join(' '));
  if (r.nJumps) console.log('   JUMPS', JSON.stringify(r.jumps));
}
console.log(`${N - bad}/${N} races clean (no DNF, respawn or shortcut)`, errs.length ? errs : '');
await browser.close();
