// Plays N full rounds in the room (betting skipped) and checks each: pre-simulation time, finish times,
// stalls/respawns/shortcuts, and that the race and the settlement both follow the order drawn before it.
// Usage: node tools/stall-test.mjs [N]   (expects `npm run dev -- --port 5199`)
import { chromium } from 'playwright';
const N = +(process.argv[2] || 3);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 240, height: 420 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message));
await page.goto('http://localhost:5199/ball-race?mode=local&ts=40&bettime=999');
await page.waitForTimeout(1000);
let bad = 0;
for (let k = 0; k < N; k++) {
  const prep = await page.evaluate(async () => {
    window.__stalls = [];
    if (__game.phase !== 'betting') __game.newRound();
    const drawn = [...__game.result];
    await __game.prepared;
    const r = __game.race;
    return { drawn, ms: r.sim.wallMs, dur: +r.sim.duration.toFixed(1), fin: r.sim.st.map(s => s.finished ? +s.time.toFixed(1) : 'DNF'), stalls: window.__stalls };
  });
  await page.evaluate(() => __game.closeBets());
  await page.waitForFunction(() => __game.phase === 'results', null, { timeout: 120000, polling: 250 });
  const res = await page.evaluate(() => ({ order: __game.settlement.order, times: __game.settlement.ranking.map(r => r.time),
    dropped: __game.race.finishOrder.map(m => m.def.id) }));
  // the settled order, and the order marbles actually dropped through the hole in playback, are the drawn order
  const match = JSON.stringify(res.order) === JSON.stringify(prep.drawn)
    && JSON.stringify(res.dropped) === JSON.stringify(prep.drawn.slice(0, res.dropped.length))
    && res.times.every((t, i) => i === 0 || t == null || t >= res.times[i - 1]);
  const dnf = prep.fin.filter(f => f === 'DNF').length;
  const kinds = prep.stalls.reduce((o, s) => (o[s.kind || 'stall'] = (o[s.kind || 'stall'] || 0) + 1, o), {});
  if (!match || dnf || kinds.RESPAWN || kinds.SHORTCUT) bad++;
  console.log(`round ${k}: presim ${prep.ms}ms, ${prep.dur}s, finish=${JSON.stringify(prep.fin)} ${JSON.stringify(kinds)} match=${match}`);
  if (!match) console.log('   drawn', prep.drawn, 'settled', res.order, 'dropped', res.dropped, res.times);
  await page.evaluate(() => __game.newRound());
}
console.log(`${N - bad}/${N} rounds clean (no DNF/respawn/shortcut, result matched)`, errs.length ? errs : '');
await browser.close();
