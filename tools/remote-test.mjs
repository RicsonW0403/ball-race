// Server mode in the browser, against a running game server and client dev server:
//   lobby lists the rooms; a Correct result bet through the panel survives a reload, ×2 doubles it once even
//   when the panel was out of date, and Cancel bet refunds it; a marble tapped while a sequence is on its way is ignored; entering a room in its betting window and tapping a marble places a real bet;
//   the race plays back in step with the server's clock (checked against race_starts_at); a second
//   browser that joins mid-race is at the same race time, even when the request for its bets never answers; after a
//   reload mid-race the race screen shows the bets again; the results panel's balance matches the server; in the next
//   round's betting window a player who joins before the tray tips finds every marble in it, one who joins mid-pour
//   sees the marbles where a player there from the start does, and one who joins after the pour finds them in their slots.
// Needs a betting window of about 60 s (game rules), and a Long room: a Short race can be over before the second
// headless browser has loaded.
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
check('and finds the tray put away', await b.evaluate(() => { const T = __game.race.course.tray; return !T.group.visible && !T.stand.visible; }), null);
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

// the pour runs on the server's clock (src/scenes/pour.js): in the next round's betting window, a player who joins before
// the tray tips finds every marble in it, one who is there mid-pour sees the marbles where a player there from the
// start does, and one who joins after the pour finds them in their slots. Each page works out where its marbles are on
// its own clock (from its own reading of the server's).
const first = await a.evaluate(() => __game.round.id);
await a.waitForFunction(id => __game.round?.id !== id && __game.view.round.phase === 'betting' && __game.race.pour, first, { timeout: 60000, polling: 250 });
const win = await a.evaluate(() => ({ bet: __game.view.round.rules.bet_seconds, n: __game.race.lineup.length }));
const { tip, end } = await a.evaluate(async bet => { const { pourTimes } = await import('/src/scenes/pour.js'); return pourTimes(bet); }, win.bet);
const D = (x, y) => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
// c's first frames once it is in the room's new round: the window's clock, and each marble shown (a stand-in, or once
// the race is cast its own marble), its distance from where the clock puts it, from its cup and from its slot
const firstFrames = () => c.evaluate(async () => {
  const { pourPose } = await import('/src/scenes/pour.js');
  const old = __game.race.token;
  window.__first = new Promise(done => {
    const frames = [];
    const f = () => {
      const r = __game.race;
      if (__game.round && r.token !== old && r.course && (r.preview.length || r.marbles)) {
        const n = r.lineup.length, bet = __game.view.round.rules.bet_seconds, t = r.pourClock();
        const shown = r.marbles ? r.marbles.map(m => ({ m, i: m.bi, standIn: false })) : r.preview.map((m, i) => ({ m: { mesh: m.mesh }, i, standIn: true }));
        frames.push({ t, state: r.state, server: Date.now() + __game.offset, marbles: shown.map(({ m, i, standIn }) => {
          const p = m.mesh.position;
          return { standIn, p: p.toArray(), clock: p.distanceTo(pourPose(r.course, n, i, r.pourT, bet)), cup: p.distanceTo(pourPose(r.course, n, i, 0, bet)), slot: p.distanceTo(r.raceSim.slots[i]),
            cups: Math.min(...r.lineup.map((_, k) => p.distanceTo(pourPose(r.course, n, k, 0, bet)))) };
        }) });
      }
      if (frames.length >= 3) done(frames); else requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
});
const c = await open();   // (in the lobby: software rendering takes a while to load the page)
await c.waitForSelector(`.room-card[data-id="${roomId}"]`, { timeout: 20000 });

// before the tip: in the tray
const early = Math.max(2, tip - 20);
await a.waitForFunction(s => __game.race.pourClock() >= s, early, { timeout: 90000, polling: 100 });
await firstFrames();
await c.click(`.room-card[data-id="${roomId}"]`);
let frames = await c.evaluate(() => window.__first);
check(`a player joining before the tray tips (${frames[0].t.toFixed(2)} s in, the tray tips at ${tip} s) finds every marble in it, at its cup, where the clock puts it`,
  frames.every(f => f.t < tip && f.marbles.length === win.n && f.marbles.every(m => m.standIn && m.cup < 1e-6 && m.clock < 1e-6)), frames.map(f => ({ t: f.t, m: f.marbles })));

// mid-pour: both players' marbles at the same server time T, 1.5 s after the tip, on each page's own clock
const T = await a.evaluate(s => { const r = __game.view.round; return Math.max(Date.now() + __game.offset + 300, r.closes_at - r.rules.bet_seconds * 1000 + s * 1000); }, tip + 1.5);
const at = (p, T) => p.evaluate(async T => {
  const { pourPose } = await import('/src/scenes/pour.js');
  const r = __game.race, t = (performance.now() + (T - (Date.now() + __game.offset)) - r.pour.openedAt) / 1000, n = r.lineup.length;
  const shown = r.preview.every((m, i) => m.mesh.position.distanceTo(r.pourAt(i)) < 1e-6);
  return { t, shown, pos: r.preview.map((_, i) => pourPose(r.course, n, i, t, r.pour.betSeconds).toArray()),
    tray: r.preview.map((_, i) => pourPose(r.course, n, i, 0, r.pour.betSeconds).toArray()), slots: r.raceSim.slots.map(p => p.toArray()) };
}, T);
const [pa2, pc2] = await Promise.all([at(a, T), at(c, T)]);
const gap = Math.max(...pa2.pos.map((p, i) => D(p, pc2.pos[i])));
const moved = pa2.pos.filter((p, i) => D(p, pa2.tray[i]) > 0.01).length;
const home = pa2.pos.filter((p, i) => D(p, pa2.slots[i]) < 1e-6).length;
check(`mid-pour a player there from the start and one who joined see the marbles in the same places (${pa2.t.toFixed(2)} s in: ${moved} of ${win.n} out of the tray, ${home} in their slots; ${gap.toFixed(3)} apart)`,
  gap < 0.3 && moved > 0 && home < win.n && Math.abs(pa2.t - pc2.t) < 0.3, { gap, moved, home, ta: pa2.t, tc: pc2.t });
check('and both show their marbles where their clock puts them', pa2.shown && pc2.shown, { a: pa2.shown, c: pc2.shown });
if (shots) await c.screenshot({ path: `${shots}_join.png` });

// after the pour: c goes back to the lobby and enters again once a's clock is past the end of the pour (bets close 1.5 s
// later; c may arrive after that, and find the race cast): on its first frames every marble is in its slot, or for
// a cast marble hopping from its stand-in's slot to its own, on the board; none back in the tray
await c.click('#back-btn');
await c.waitForSelector(`.room-card[data-id="${roomId}"]`, { timeout: 20000 });
const late = await a.waitForFunction(s => __game.race.pourClock() >= s && __game.view.round.phase === 'betting', end + 0.05, { timeout: 90000, polling: 20 }).then(() => true, () => false);
check(`the round reaches the end of the pour (${end} s) with bets still open, for a late join`, late, null);
if (late) {
  await firstFrames();
  await c.click(`.room-card[data-id="${roomId}"]`);
  frames = await c.evaluate(() => window.__first);
  const astray = frames.flatMap(f => f.marbles.filter(m => m.standIn ? m.slot > 1e-6 : m.cups < 0.5));
  check(`a player joining after the pour (${frames[0].t.toFixed(2)} s in, ${frames[0].state}${frames[0].marbles[0]?.standIn ? '' : ', cast'}) finds every marble in its slot, none in the tray`,
    frames[0].t >= end && frames.every(f => f.marbles.length === win.n) && !astray.length, { frames, astray });
  if (shots) await c.screenshot({ path: `${shots}_late.png` });
}
await c.close();
check('no page errors', !a.errs.length && !b.errs.length && !c.errs.length, [...a.errs, ...b.errs, ...c.errs]);
console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
await browser.close();
process.exit(fails ? 1 : 0);
