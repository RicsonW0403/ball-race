// Server mode in the browser, against a running game server and client dev server:
//   lobby lists the rooms; a Correct result bet through the panel survives a reload, ×2 doubles it once even
//   when the panel was out of date, and Cancel bet refunds it; a marble tapped while a sequence is on its way is ignored; entering a room in its betting window and tapping a marble places a real bet;
//   the race plays back in step with the server's clock (checked against race_starts_at); a second
//   browser that joins mid-race is at the same race time, even when the request for its bets never answers; after a
//   reload mid-race the race screen shows the bets again; the results panel's balance matches the server; in the next
//   round's betting window a player who joins mid-ride sees the elevator where a player there from the start does.
// Needs a betting window of about 60 s (game rules), and a Long room: a Short race can be over before the second
// headless browser has loaded.
// Usage: node tools/remote-test.mjs [shotsPrefix]   (`npm run dev -- --port 5199` with DATABASE_URL set, so the dev server runs the rooms)
import { chromium } from 'playwright';
import { liftTimes } from '../src/scenes/elevator.js';
const shots = process.argv[2];
const URL = 'http://localhost:5199/ball-race';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let fails = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' — got ' + JSON.stringify(got)}`); if (!ok) fails++; };
const open = async () => { const p = await browser.newPage({ viewport: { width: 390, height: 800 } }); const errs = []; p.on('pageerror', e => errs.push(e.message)); p.errs = errs; await p.goto(URL); return p; };

const a = await open();
await a.waitForSelector('.room-card', { timeout: 20000 });
const listed = await a.evaluate(async () => (await (await fetch('/api/game/rooms')).json()).rooms.length);
check('lobby lists the rooms', listed > 0 && (await a.$$('.room-card')).length === listed, (await a.$$('.room-card')).length);
if (shots) await a.screenshot({ path: `${shots}_lobby.png` });
// a room with at least 35 s of betting left (the bets below take about 30 s)
let roomId = null;
for (let i = 0; i < 80 && !roomId; i++) {
  roomId = await a.evaluate(async () => { const r = await (await fetch('/api/game/rooms')).json(); const x = r.rooms.find(x => x.phase === 'betting' && x.closes_at - r.server_time > 35000); return x?.id ?? null; });
  if (!roomId) await a.waitForTimeout(500);
}
await a.click(`.room-card[data-id="${roomId}"]`);
await a.waitForSelector('#bet-panel.on', { timeout: 10000 });
const bal0 = await a.evaluate(() => __game.player.balance);
// Correct result (needs about 30 s of betting: raise the betting window for this test)
const state = () => a.evaluate(() => ({ bets: __game.round.bets, bal: __game.player.balance }));
const until = fn => a.waitForFunction(fn, null, { timeout: 15000, polling: 100 });
await a.click('#bet-method [data-m="exact"]');
await a.click('.ball[data-id="sol"]'); await a.click('.ball[data-id="jam"]');
await a.click('#slip .place');
await until(() => __game.round.bets['sol-jam'] === 10);
check('a sequence is bet', (await state()).bal === bal0 - 1000, await state());
await until(() => !__game.round.busy && !__game.round.inFlight);
const picksLeft = await a.evaluate(() => ({ picks: __game.slip.picks, shown: document.querySelectorAll('#balls .pos').length }));
check('and its picks are cleared', JSON.stringify(picksLeft) === JSON.stringify({ picks: [], shown: 0 }), picksLeft);
await a.reload();
await until(() => window.__game?.round?.bets?.['sol-jam'] === 10);
await a.waitForSelector('#slip .placed span');
check('it is still there after a reload', (await a.textContent('#slip .placed')).includes('4 - 5 10'), await a.textContent('#slip .placed'));
await a.click('#bet-actions .x2');
await until(() => __game.round.bets['sol-jam'] === 20);
check('×2 doubles it', (await state()).bal === bal0 - 2000, await state());
// while a tap is on its way, the buttons that act on every bet wait for it
await a.route('**/bets', async r => { await new Promise(x => setTimeout(x, 1500)); await r.continue(); });
await a.click('#bet-method [data-m="single"]');
await a.click('.ball[data-id="aurora"]');
check('Cancel bet and ×2 wait for a tap still on its way', await a.$$eval('.act.cancel, .act.x2', els => els.every(e => e.disabled)), null);
await until(() => __game.round.bets.aurora === 10);
check('and then are back', await a.$$eval('.act.cancel, .act.x2', els => els.every(e => !e.disabled)), null);
// while a sequence is on its way, tapping a marble does nothing (it can't add to the picks being bet); they clear once it is placed
const slipState = () => a.evaluate(() => ({ picks: __game.slip.picks, inFlight: __game.round.inFlight, shown: [...document.querySelectorAll('#balls .pos')].map(e => e.closest('.ball').dataset.id + e.textContent) }));
await a.click('#bet-method [data-m="exact"]');
await a.click('.ball[data-id="sol"]'); await a.click('.ball[data-id="jam"]');
await a.click('#slip .place');
await a.click('.ball[data-id="moss"]');
const midFlight = await slipState();
check('a tap while a sequence is on its way is ignored', JSON.stringify(midFlight) === JSON.stringify({ picks: ['sol', 'jam'], inFlight: 1, shown: ['sol1st', 'jam2nd'] }), midFlight);
await until(() => __game.round.bets['sol-jam'] === 30 && !__game.round.busy && !__game.round.inFlight);   // (20 already, from ×2)
check('and once it is placed the picks are clear', JSON.stringify(await slipState()) === JSON.stringify({ picks: [], inFlight: 0, shown: [] }), await slipState());
await a.unroute('**/bets');
await a.click('.act.cancel');
await until(() => !Object.keys(__game.round.bets).length);
await a.click('#bet-method [data-m="exact"]');
await a.click('.ball[data-id="sol"]'); await a.click('.ball[data-id="jam"]');
await a.click('#slip .place');
await until(() => __game.round.bets['sol-jam'] === 10);
await a.click('#bet-actions .x2');
await until(() => __game.round.bets['sol-jam'] === 20);
// another tab bets: this panel's total is out of date, so ×2 is refused, and the panel catches up
await a.evaluate(() => fetch(`/api/game/rooms/${__game.view.id}/bets`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-player-token': localStorage.getItem('marble-derby-player') }, body: JSON.stringify({ picks: ['moss'], amount: 10, round_id: __game.view.round.id }) }));
await a.click('#bet-actions .x2');
await until(() => __game.round.bets.moss === 10);
check('an out-of-date ×2 changes nothing and shows the real bets', JSON.stringify(await state()) === JSON.stringify({ bets: { 'sol-jam': 20, moss: 10 }, bal: bal0 - 3000 }), await state());
await a.click('#bet-actions .x2');
await until(() => __game.round.bets.moss === 20);
check('and then it works', (await state()).bal === bal0 - 6000, await state());
await a.click('#bet-actions .cancel');
await until(() => !Object.keys(__game.round.bets).length);
check('Cancel bet refunds everything', (await state()).bal === bal0, await state());
await a.click('#bet-method [data-m="single"]');
await a.click('.chip[data-c="50"]');
await a.click('.ball[data-id="moss"]');
await a.waitForFunction(() => window.__game?.round?.bets?.moss === 50, null, { timeout: 8000 });
check('tapping a marble places a server bet', (await a.evaluate(() => __game.player.balance)) === bal0 - 5000, null);
await a.evaluate(() => __game.placeBet('sol-jam'));
await until(() => __game.round.bets['sol-jam'] === 50);
if (shots) await a.screenshot({ path: `${shots}_bet.png` });

// race: playback time vs server clock
await a.waitForFunction(() => __game.race.state === 'racing' && __game.race.time > 8, null, { timeout: 90000, polling: 250 });
const sync = await a.evaluate(() => { const r = __game.view.round; return { t: __game.race.time, expected: (Date.now() + __game.offset - r.race_starts_at) / 1000 }; });
check('playback in step with the server clock (±0.5 s)', Math.abs(sync.t - sync.expected) < 0.5, sync);
if (shots) await a.screenshot({ path: `${shots}_race.png` });

// a second player joins mid-race, and the request for their bets never answers
const b = await open();
let held = 0;
await b.route(`**/api/game/rooms/${roomId}`, () => { held++; });
await b.goto(`${URL}#room=${roomId}`);
await b.waitForFunction(() => window.__game?.race?.state === 'racing' && __game.race.time > 1, null, { timeout: 30000, polling: 250 }).catch(() => {});
check('a bets request that never answers does not keep the race off the screen', held === 1 && (await b.evaluate(() => __game.race.state)) === 'racing', { held, state: await b.evaluate(() => __game.race.state) });
const [ta, tb] = await Promise.all([a.evaluate(() => __game.race.time), b.evaluate(() => __game.race.time)]);
check('late joiner is at the same race time (±0.5 s)', Math.abs(ta - tb) < 0.5, { ta, tb });
const pa = await a.evaluate(() => __game.race.marbles.map(m => m.def.id + ':' + m.place).join());
const pb = await b.evaluate(() => __game.race.marbles.map(m => m.def.id + ':' + m.place).join());
check('both see the same cast', pa === pb, { pa, pb });

// reloading mid-race: the race screen waits for the bets (for a moment) when they come after the recording
await b.close();   // (two pages rendering in software are too slow for what is left of the race)
await a.route(`**/api/game/rooms/${roomId}`, async r => {
  await a.waitForFunction(() => window.__game?.race?.sim, null, { timeout: 20000, polling: 50 });
  await r.continue();
});
await a.reload();
await a.waitForSelector('.standings .st', { state: 'attached', timeout: 30000 });
const screen = await a.evaluate(() => {
  const rows = [...document.querySelectorAll('.standings .st')];
  // each column's sequence, read back from the places beside the rows: the marbles' numbers, by place
  const cols = [...document.querySelectorAll('.seq-col')].map(c => [...c.querySelectorAll('span')].map((cell, i) => [+cell.textContent, rows[i].querySelector('.no').textContent])
    .filter(([place]) => place).sort((x, y) => x[0] - y[0]).map(([, no]) => no).join(' '));
  return { cols, me: [...document.querySelectorAll('.st.me')].map(e => e.dataset.id) };
});
check('after a reload mid-race the sequence has its column and the Single bet its red row', JSON.stringify(screen) === JSON.stringify({ cols: ['4 5'], me: ['moss'] }), screen);
await a.unroute(`**/api/game/rooms/${roomId}`);
if (shots) await a.screenshot({ path: `${shots}_reload.png` });

// results
await a.waitForSelector('#results.on .res-panel', { timeout: 90000 });
if (shots) await a.screenshot({ path: `${shots}_res.png` });
const shown = await a.evaluate(() => __game.player.balance);
const server = await a.evaluate(async () => (await (await fetch('/api/game/me', { headers: { 'x-player-token': localStorage.getItem('marble-derby-player') } })).json()).player.balance);
check('results balance matches the server', shown === server, { shown, server });

// the elevator runs on the server's clock: a player who joins in the middle of the next round's betting window sees
// the ride where one who was there from the start sees it. Each page works out where its marbles are at the same
// server time T (on its own clock, from its own reading of the server's) and shows them where its clock puts them.
const first = await a.evaluate(() => __game.round.id);
await a.waitForFunction(id => __game.round?.id !== id && __game.view.round.phase === 'betting' && __game.race.ride, first, { timeout: 60000, polling: 250 });
const win = await a.evaluate(() => ({ bet: __game.view.round.rules.bet_seconds, n: __game.race.lineup.length }));
const { start: liftStart, end: liftEnd } = liftTimes(win.bet, win.n);
const c = await open();   // (in the lobby: software rendering takes a while to load the page)
await c.waitForSelector(`.room-card[data-id="${roomId}"]`, { timeout: 20000 });
await a.waitForFunction(s => __game.race.rideClock() >= s, liftStart - 4, { timeout: 90000, polling: 100 });
await c.click(`.room-card[data-id="${roomId}"]`);
await c.waitForFunction(id => window.__game?.round?.id === id && __game.race.preview?.length, await a.evaluate(() => __game.round.id), { timeout: 30000, polling: 100 });
// (at least 3 s into the ride, so some marbles are riding and some may be in the pile)
const T = await a.evaluate(s => { const r = __game.view.round; return Math.max(Date.now() + __game.offset + 300, r.closes_at - r.rules.bet_seconds * 1000 + s * 1000); }, liftStart + 3);
const at = (p, T) => p.evaluate(async T => {
  const { elevatorPose } = await import('/src/scenes/elevator.js');
  const r = __game.race, t = (performance.now() + (T - (Date.now() + __game.offset)) - r.ride.openedAt) / 1000;
  const shown = r.preview.every(m => m.mesh.position.distanceTo(r.ridePose(r.preview.indexOf(m))) < 1e-6);
  return { t, shown, pos: r.preview.map((_, i) => elevatorPose(r.course, r.raceSim.slots, i, t, r.ride.betSeconds).toArray()),
    tray: r.preview.map((_, i) => elevatorPose(r.course, r.raceSim.slots, i, 0, r.ride.betSeconds).toArray()), slots: r.raceSim.slots.map(p => p.toArray()) };
}, T);
const [pa2, pc2] = await Promise.all([at(a, T), at(c, T)]);
const gap = Math.max(...pa2.pos.map((p, i) => Math.hypot(...p.map((v, k) => v - pc2.pos[i][k]))));
const moved = pa2.pos.filter((p, i) => Math.hypot(...p.map((v, k) => v - pa2.tray[i][k])) > 0.01).length;
const home = pa2.pos.filter((p, i) => Math.hypot(...p.map((v, k) => v - pa2.slots[i][k])) < 1e-6).length;
check(`a player joining mid-window sees the ride where one there from the start does (${pa2.t.toFixed(2)} s in: ${moved} of ${win.n} off the tray, ${home} in the pile; ${gap.toFixed(3)} apart)`,
  gap < 0.3 && moved > 0 && home < win.n && Math.abs(pa2.t - pc2.t) < 0.3, { gap, moved, home, ta: pa2.t, tc: pc2.t });
check('and both show their marbles where their clock puts them', pa2.shown && pc2.shown, { a: pa2.shown, c: pc2.shown });
if (shots) await c.screenshot({ path: `${shots}_join.png` });

// a player who opens the room late in the window, with marbles already delivered, finds them in the pile on the first
// frames (not restarted from the tray), the rest where the clock puts them, and both where a player there from the
// start sees them. (c goes back to the lobby and enters again: its first entry above has loaded the page, which under
// software rendering takes several seconds, longer than the lift leaves.)
await c.click('#back-btn');
await c.waitForSelector(`.room-card[data-id="${roomId}"]`, { timeout: 20000 });
// when the second marble reaches its slot (src/scenes/elevator.js rideTimes, on a's course); the last arrives at liftEnd
const joinAt = await a.evaluate(async () => {
  const { rideTimes } = await import('/src/scenes/elevator.js');
  const r = __game.race;
  return rideTimes(r.course, r.lineup.length, 1, r.ride.betSeconds).slot + 0.3;
});
const late = await a.waitForFunction(s => __game.race.rideClock() >= s && __game.view.round.phase === 'betting', joinAt, { timeout: 90000, polling: 50 }).then(() => true, () => false);
check(`the round reaches ${joinAt.toFixed(2)} s, two marbles delivered (the lift ends at ${liftEnd} s), for a late join`, late, null);
if (late) {
  // c records its first frames in the room: the ride clock, each marble, and where the clock and the pile put it
  await c.evaluate(async () => {
    const { elevatorPose, rideTimes } = await import('/src/scenes/elevator.js');
    const old = __game.race.token;
    window.__first = new Promise(done => {
      const frames = [];
      const f = () => {
        const r = __game.race;
        if (__game.round && r.token !== old && r.ride && r.preview.length) {
          const n = r.preview.length, bet = r.ride.betSeconds;
          // (the server's time when this pose was taken: from when this page's ride started, not from the round)
          frames.push({ t: r.rideT, server: r.ride.openedAt + r.rideT * 1000 + (Date.now() + __game.offset - performance.now()), marbles: r.preview.map((m, i) => ({
            p: m.mesh.position.toArray(), slot: r.raceSim.slots[i].toArray(), pose: elevatorPose(r.course, r.raceSim.slots, i, r.rideT, bet).toArray(),
            delivered: rideTimes(r.course, n, i, bet).slot <= r.rideT })) });
        }
        if (frames.length >= 3) done(frames); else requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    });
  });
  await c.click(`.room-card[data-id="${roomId}"]`);
  const frames = await c.evaluate(() => window.__first);
  // where a (there from the start) has each marble at the same server times, on its own clock
  const there = await a.evaluate(async Ts => {
    const { elevatorPose } = await import('/src/scenes/elevator.js');
    const r = __game.race;
    return Ts.map(T => { const t = (performance.now() + (T - (Date.now() + __game.offset)) - r.ride.openedAt) / 1000;
      return r.preview.map((_, i) => elevatorPose(r.course, r.raceSim.slots, i, t, r.ride.betSeconds).toArray()); });
  }, frames.map(f => f.server));
  const D = (x, y) => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
  const delivered = frames[0].marbles.filter(m => m.delivered).length;
  const offPile = Math.max(...frames.flatMap(f => f.marbles.filter(m => m.delivered).map(m => D(m.p, m.slot))));
  const offClock = Math.max(...frames.flatMap(f => f.marbles.map(m => D(m.p, m.pose))));
  const apart = Math.max(...frames.flatMap((f, k) => f.marbles.map((m, i) => D(m.p, there[k][i]))));
  check(`a late joiner (${frames[0].t.toFixed(2)} s in) finds the ${delivered} marbles already delivered in the pile on its first frames (within 0.3: ${offPile.toFixed(3)}), some still riding`,
    delivered >= 2 && delivered < win.n && offPile < 0.3, { delivered, offPile, t: frames.map(f => f.t) });
  check(`and every marble where the clock puts it (${offClock.toExponential(1)})`, offClock < 1e-6, offClock);
  check(`and where the player there from the start has it (within 0.3: ${apart.toFixed(3)})`, apart < 0.3, apart);
  if (shots) await c.screenshot({ path: `${shots}_late.png` });
}
await c.close();
check('no page errors', !a.errs.length && !b.errs.length && !c.errs.length, [...a.errs, ...b.errs, ...c.errs]);
console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
await browser.close();
process.exit(fails ? 1 : 0);
