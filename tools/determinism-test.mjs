// Determinism check: the same (seed, course) must produce the same race every time within one JavaScript
// engine (Node, and Chromium), with other races in between and after a reload. Node vs Chromium is reported
// but not required: different V8 versions round some float operations differently and the physics
// amplifies it, which is why the game server ships its recording instead of letting browsers re-simulate.
// Compares finish times, the finishing rank of the bodies, and a hash of the recorded frames.
// Usage: node tools/determinism-test.mjs [cases]   (expects `npm run dev -- --port 5199`)
import { chromium } from 'playwright';
import { RaceSim, fingerprint, drawCourse } from '../src/sim/core.js';
import { rng } from '../src/rng.js';

const N = +(process.argv[2] || 3);
const r = rng(12345);
// N no-track courses, then one Medium and one Long track course (they have bends)
const cases = [
  ...Array.from({ length: N }, () => ({ seed: (r() * 2 ** 32) >>> 0, order: drawCourse(r) })),
  ...['medium', 'long'].map(track => ({ seed: (r() * 2 ** 32) >>> 0, track, order: drawCourse(r, { track }) })),
];
const runNode = async c => fingerprint(await new RaceSim({ seed: c.seed, order: c.order, track: c.track }).run({ sliceMs: Infinity }));

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage();
await page.goto('http://localhost:5199/ball-race?mode=local&bettime=999');
const runPage = c => page.evaluate(async c => {
  const { RaceSim, fingerprint } = await import('/src/sim/core.js');
  return fingerprint(await new RaceSim({ seed: c.seed, order: c.order, track: c.track }).run({ sliceMs: Infinity }));
}, c);

let bad = 0;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
for (const [k, c] of cases.entries()) {
  const n1 = await runNode(c);
  await runNode(cases[(k + 1) % cases.length]);          // another race in between (global counters move on)
  const n2 = await runNode(c);
  const p1 = await runPage(c);
  await runPage(cases[(k + 1) % cases.length]);
  const p2 = await runPage(c);
  await page.reload();
  const p3 = await runPage(c);
  const ok = same(n1, n2) && same(p1, p2) && same(p1, p3);
  if (!ok) bad++;
  console.log(`case ${k} ${c.track ?? 'no track'} seed ${c.seed} ${c.order.join(',')}: ${ok ? 'repeatable' : 'NOT REPEATABLE'} in each engine; Node vs Chromium ${same(n1, p1) ? 'identical' : 'differ'} (${n1.duration}s / ${p1.duration}s)`);
  if (!ok) for (const [name, f] of Object.entries({ n1, n2, p1, p2, p3 })) console.log(`   ${name}`, JSON.stringify(f));
}
console.log(bad ? `${bad}/${cases.length} cases not repeatable` : `all ${cases.length} cases repeatable in Node and in Chromium`);
await browser.close();
process.exit(bad ? 1 : 0);
