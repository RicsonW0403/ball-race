// Peek at a course segment from above: node tools/peek.mjs <segKind> <out.png> [localX localZ height]
import { chromium } from 'playwright';
const [kind, out, lx = '0', lz = '-3', h = '4.5'] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 420, height: 860 } });
page.on('pageerror', e => console.log('ERR', e.message));
await page.goto('http://localhost:5199/?ts=4');
await page.waitForTimeout(1200);
await page.evaluate(async ([kind, lx, lz, h]) => {
  __game.goLineup(); await __game.prepared; await __game.startRace();
  const r = __game.scenes.race, c = r.course;
  const seg = c.segments.find(s => s.kind === kind) || c.runIn;
  const THREE_V = r.camera.position.constructor;
  const p = new THREE_V(+lx, 0, +lz).applyQuaternion(seg.quat).add(seg.origin);
  r.updateCamera = function () { this.camera.position.set(p.x + 0.01, p.y + +h, p.z + 1.2); this.camera.lookAt(p); };
  window.__p = p;
}, [kind, lx, lz, h]);
await page.addStyleTag({ content: '#race-hud,#topbar{display:none!important}' });
await page.waitForTimeout(+(process.env.WAIT || 4000));
await page.screenshot({ path: out });
await browser.close();
