// Runs N races back-to-back. For each: pre-simulation time, race length, DNFs, stalls/respawns,
// and whether the results screen matches the finishing order drawn before the race.
// Usage: node tools/stall-test.mjs [N]   (expects `npm run dev -- --port 5199`)
import { chromium } from 'playwright';
const N = +(process.argv[2] || 3);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 240, height: 420 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message));
await page.goto('http://localhost:5199/?ts=40');
await page.waitForTimeout(1500);
let bad = 0;
for (let k = 0; k < N; k++) {
  const prep = await page.evaluate(async () => {
    window.__stalls = [];
    const t0 = performance.now();
    __game.goLineup();
    const drawn = [...__game.result];
    await __game.prepared;
    const r = __game.scenes.race;
    return { drawn, ms: r.sim.wallMs, waited: Math.round(performance.now() - t0), dur: +r.sim.duration.toFixed(1),
      fin: r.sim.st.map(s => s.finished ? +s.time.toFixed(1) : 'DNF'), stalls: window.__stalls };
  });
  await page.evaluate(() => { __game.setPrediction(__game.result[2]); __game.startRace(); });
  await page.waitForFunction(() => __game.current === 'results', null, { timeout: 120000, polling: 250 });
  const res = await page.evaluate(() => ({ order: __game.courseOrder, ranking: __game.lastResult.ranking.map(r => r.def.id),
    times: __game.lastResult.ranking.map(r => r.time), dropped: __game.scenes.race.finishOrder.map(m => m.def.id) }));
  // The order marbles actually dropped through the hole during playback must be the drawn order.
  const match = JSON.stringify(res.ranking) === JSON.stringify(prep.drawn)
    && JSON.stringify(res.dropped) === JSON.stringify(prep.drawn.slice(0, res.dropped.length))
    && res.times.every((t, i) => i === 0 || t == null || t >= res.times[i - 1]);
  const dnf = prep.fin.filter(f => f === 'DNF').length;
  const respawns = prep.stalls.filter(s => s.kind === 'RESPAWN').length;
  if (!match || dnf) bad++;
  console.log(`race ${k}: presim ${prep.ms}ms (START waited ${prep.waited}ms), ${prep.dur}s, finish=${JSON.stringify(prep.fin)} stalls=${prep.stalls.length} respawns=${respawns} match=${match}`);
  if (!match) console.log('   drawn', prep.drawn, 'shown', res.ranking, 'dropped', res.dropped, res.times);
  const by = {};
  for (const s of prep.stalls) (by[s.kind] ||= []).push(`(${s.x},${s.z})`);
  for (const [k2, v] of Object.entries(by)) console.log(`   ${k2}: ${v.length} ${v.slice(0, 8).join(' ')}`);
}
console.log(`${N - bad}/${N} races clean (no DNF, result matched)`, errs.length ? errs : '');
await browser.close();
