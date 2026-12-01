// Server mode in the browser, against a running game server and client dev server:
//   lobby lists the rooms; entering a room in its betting window and tapping a marble places a real bet;
//   the race plays back in step with the server's clock (checked against race_starts_at); a second
//   browser that joins mid-race is at the same race time; the results panel's balance matches the server.
// Usage: node tools/remote-test.mjs [shotsPrefix]   (`npm run dev -- --port 5199` with DATABASE_URL set, so the dev server runs the rooms)
import { chromium } from 'playwright';
const shots = process.argv[2];
const URL = 'http://localhost:5199/ball-race';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let fails = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' — got ' + JSON.stringify(got)}`); if (!ok) fails++; };
const open = async () => { const p = await browser.newPage({ viewport: { width: 390, height: 800 } }); const errs = []; p.on('pageerror', e => errs.push(e.message)); p.errs = errs; await p.goto(URL); return p; };

const a = await open();
await a.waitForSelector('.room-card', { timeout: 20000 });
check('lobby lists the rooms', (await a.$$('.room-card')).length >= 40, (await a.$$('.room-card')).length);
if (shots) await a.screenshot({ path: `${shots}_lobby.png` });
// a room with at least 9 s of betting left
let roomId = null;
for (let i = 0; i < 80 && !roomId; i++) {
  roomId = await a.evaluate(async () => { const r = await (await fetch('/api/game/rooms')).json(); const x = r.rooms.find(x => x.phase === 'betting' && x.closes_at - r.server_time > 9000); return x?.id ?? null; });
  if (!roomId) await a.waitForTimeout(500);
}
await a.click(`.room-card[data-id="${roomId}"]`);
await a.waitForSelector('#bet-panel.on', { timeout: 10000 });
const bal0 = await a.evaluate(() => __game.player.balance);
await a.click('.chip[data-c="50"]');
await a.click('.ball[data-id="moss"]');
await a.waitForFunction(() => window.__game?.round?.bets?.moss === 50, null, { timeout: 8000 });
check('tapping a marble places a server bet', (await a.evaluate(() => __game.player.balance)) === bal0 - 5000, null);
if (shots) await a.screenshot({ path: `${shots}_bet.png` });

// race: playback time vs server clock
await a.waitForFunction(() => __game.race.state === 'racing' && __game.race.time > 8, null, { timeout: 90000, polling: 250 });
const sync = await a.evaluate(() => { const r = __game.view.round; return { t: __game.race.time, expected: (Date.now() + __game.offset - r.race_starts_at) / 1000 }; });
check('playback in step with the server clock (±0.5 s)', Math.abs(sync.t - sync.expected) < 0.5, sync);
if (shots) await a.screenshot({ path: `${shots}_race.png` });

// a second player joins mid-race
const b = await open();
await b.goto(`${URL}#room=${roomId}`);
await b.waitForFunction(() => window.__game?.race?.state === 'racing' && __game.race.time > 1, null, { timeout: 30000, polling: 250 });
const [ta, tb] = await Promise.all([a.evaluate(() => __game.race.time), b.evaluate(() => __game.race.time)]);
check('late joiner is at the same race time (±0.5 s)', Math.abs(ta - tb) < 0.5, { ta, tb });
const pa = await a.evaluate(() => __game.race.marbles.map(m => m.def.id + ':' + m.place).join());
const pb = await b.evaluate(() => __game.race.marbles.map(m => m.def.id + ':' + m.place).join());
check('both see the same cast', pa === pb, { pa, pb });

// results
await a.waitForSelector('#results.on .res-panel', { timeout: 90000 });
if (shots) await a.screenshot({ path: `${shots}_res.png` });
const shown = await a.evaluate(() => __game.player.balance);
const server = await a.evaluate(async () => (await (await fetch('/api/game/me', { headers: { 'x-player-token': localStorage.getItem('marble-derby-player') } })).json()).player.balance);
check('results balance matches the server', shown === server, { shown, server });
check('no page errors', !a.errs.length && !b.errs.length, [...a.errs, ...b.errs]);
console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
await browser.close();
process.exit(fails ? 1 : 0);
