// Drives a full race headlessly and reports positions over time + final results.
import { chromium } from 'playwright';
const [url = 'http://localhost:5199/?ts=3', outDir = '.', shots = '1'] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 420, height: 860 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message));
page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
await page.goto(url);
await page.waitForTimeout(1500);
await page.evaluate(async () => { __game.goLineup(); __game.setPrediction(__game.result[1]); await __game.prepared; });
await page.waitForTimeout(300);
if (shots === '1') await page.screenshot({ path: `${outDir}/lineup.png` });
await page.evaluate(() => __game.startRace());
const t0 = Date.now();
let i = 0;
while (Date.now() - t0 < 240000) {
  await page.waitForTimeout(+(process.env.EVERY || 4000));
  const st = await page.evaluate(() => {
    const r = __game.scenes.race;
    if (!r.marbles) return { cur: __game.current };
    return { state: r.state, time: +r.time.toFixed(1), cur: __game.current, result: __game.result.join(','),
      m: r.marbles.map(m => `${m.def.name}:${m.finished ? 'FIN' + m.place : m.progress.toFixed(1)}@y${m.mesh.position.y.toFixed(1)}`).join(' ') };
  });
  console.log(JSON.stringify(st));
  if (shots === '1') await page.screenshot({ path: `${outDir}/race_${String(i++).padStart(2, '0')}.png` });
  if (!st || st.cur === 'results') break;
}
if (shots === '1') await page.screenshot({ path: `${outDir}/results.png` });
console.log('errors:', errs.filter(e => !e.includes('404')).slice(0, 10));
await browser.close();
