// Marbles riding on top of each other: per race, the seconds any marble spends resting or rolling on
// another (touching, centre clearly above the other's), and where it happens.
// Usage: node tools/stack-test.mjs [N]   (expects `npm run dev -- --port 5199`)
import { chromium } from 'playwright';
const N = +(process.argv[2] || 3);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 240, height: 420 } });
const errs = [];
page.on('pageerror', e => errs.push(e.message));
await page.goto('http://localhost:5199/ball-race?mode=local&ts=40&bettime=999');
await page.waitForTimeout(1000);
let total = 0;
for (let k = 0; k < N; k++) {
  const r = await page.evaluate(async () => {
    __game.newRound();
    await __game.prepared;
    const R = __game.race, c = R.course, { frames, st } = R.sim, n = st.length;
    const P = (f, i) => [frames[f][i * 7], frames[f][i * 7 + 1], frames[f][i * 7 + 2]];
    let stacked = 0, longest = 0; const where = {}; const run = new Map();
    for (let f = 0; f < frames.length; f++) {
      for (let i = 0; i < n; i++) {
        if (st[i].finished && f / 60 >= st[i].time) continue;
        let on = false;
        for (let j = 0; j < n; j++) {
          if (i === j) continue;
          const a = P(f, i), b = P(f, j), dy = a[1] - b[1], d = Math.hypot(a[0] - b[0], dy, a[2] - b[2]);
          if (d < 0.43 && dy > 0.2) { on = true; break; }   // touching, centre at least a radius higher
        }
        if (on) {
          stacked += 1 / 60;
          const len = (run.get(i) || 0) + 1 / 60; run.set(i, len); longest = Math.max(longest, len);
          const kind = c.locate({ x: frames[f][i * 7], y: frames[f][i * 7 + 1], z: frames[f][i * 7 + 2] }).kind || 'bowl';
          where[kind] = +((where[kind] || 0) + 1 / 60).toFixed(2);
        } else run.set(i, 0);
      }
    }
    return { stacked: +stacked.toFixed(2), longest: +longest.toFixed(2), where, times: st.map(s => s.time && +s.time.toFixed(1)) };
  });
  total += r.stacked;
  console.log(`race ${k + 1}: stacked ${r.stacked}s (longest ${r.longest}s)`, JSON.stringify(r.where), 'finish', JSON.stringify(r.times));
}
console.log(`total stacked ${total.toFixed(2)}s over ${N} races`, errs.length ? errs : '');
await browser.close();
