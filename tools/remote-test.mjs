// Server mode in the browser, against a running game server and client dev server:
//   lobby lists the rooms; a Correct result bet through the panel survives a reload, ×2 doubles it once even
//   when the panel was out of date, and Cancel bet refunds it; a marble tapped while a sequence is on its way is ignored; entering a room in its betting window and tapping a marble places a real bet;
//   the race plays back in step with the server's clock (checked against race_starts_at); a second
//   browser that joins mid-race is at the same race time, even when the request for its bets never answers; after a
//   reload mid-race the race screen shows the bets again; the results panel's balance matches the server; in the next
//   round the marbles wait behind the ramp's bar in number order through betting, a player whose result arrives 1 s
//   late sees them wait behind the bar till then and roll into their slots with no hop, in place before the countdown,
//   a player who joins during the roll sees them where the roll's clock has them (never behind the bar), and one who
//   joins during the countdown finds them in their slots.
// Needs a betting window of about 60 s (game rules), and a Long room: a Short race can be over before the second
// headless browser has loaded; and a countdown of about 8 s, for the player who joins during it.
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
for (let i = 0; i < 400 && !roomId; i++) {   // (up to 200 s: a round with a long race takes about that)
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
check('and finds the ramp put away', await b.evaluate(() => { const T = __game.race.course.ramp; return !T.group.visible && !T.legs.visible; }), null);
const pa = await a.evaluate(() => __game.race.marbles.map(m => m.def.id + ':' + m.place).join());
const pb = await b.evaluate(() => __game.race.marbles.map(m => m.def.id + ':' + m.place).join());
check('both see the same cast', pa === pb, { pa, pb });

// reloading mid-race: the race screen waits for the bets (for a moment) when they come after the recording
await b.close();   // (two pages rendering in software are too slow for what is left of the race)
// (the bets are held back until the recording has been served to the page: released from here, not by watching the
// page, which software rendering keeps so busy that the watching alone can take longer than the page waits for them)
let served;
const recordingServed = new Promise(done => { served = done; });
await a.route('**/api/game/rounds/*/recording', async r => {
  const response = await r.fetch();
  await r.fulfill({ response });
  served();
});
await a.route(`**/api/game/rooms/${roomId}`, async r => {
  await recordingServed;
  await r.continue();
});
await a.reload();
await a.waitForSelector('.standings .st', { state: 'attached', timeout: 90000 });
const screen = await a.evaluate(() => {
  const rows = [...document.querySelectorAll('.standings .st')];
  // each column's sequence, read back from the places beside the rows: the marbles' numbers, by place
  const cols = [...document.querySelectorAll('.seq-col')].map(c => [...c.querySelectorAll('span')].map((cell, i) => [+cell.textContent, rows[i].querySelector('.no').textContent])
    .filter(([place]) => place).sort((x, y) => x[0] - y[0]).map(([, no]) => no).join(' '));
  return { cols, me: [...document.querySelectorAll('.st.me')].map(e => e.dataset.id) };
});
check('after a reload mid-race the sequence has its column and the Single bet its red row', JSON.stringify(screen) === JSON.stringify({ cols: ['4 5'], me: ['moss'] }), screen);
await a.unroute(`**/api/game/rooms/${roomId}`);
await a.unroute('**/api/game/rounds/*/recording');
if (shots) await a.screenshot({ path: `${shots}_reload.png` });

// results
await a.waitForSelector('#results.on .res-panel', { timeout: 90000 });
if (shots) await a.screenshot({ path: `${shots}_res.png` });
const shown = await a.evaluate(() => __game.player.balance);
const server = await a.evaluate(async () => (await (await fetch('/api/game/me', { headers: { 'x-player-token': localStorage.getItem('marble-derby-player') } })).json()).player.balance);
check('results balance matches the server', shown === server, { shown, server });

// c and d, who join the next round's roll and countdown below, look in on the room first (its results) and go back to
// the lobby: their first sight of a course takes software rendering many seconds; after that a course draws at once
const c = await open(), d = await open();
for (const p of [c, d]) {
  await p.waitForSelector(`.room-card[data-id="${roomId}"]`, { timeout: 20000 });
  await p.click(`.room-card[data-id="${roomId}"]`);
  const warm = await p.waitForFunction(() => window.__game?.race?.course, null, { timeout: 30000, polling: 250 }).then(() => true, () => false);
  if (!warm) console.log('(a page could not look in on the room before the round: its first sight of a course comes later)');
  await p.waitForTimeout(3000);
  await p.click('#back-btn');
}

// The start (src/scenes/pour.js): in the next round, through betting every marble waits behind the ramp's bar in
// number order. Bets close and the result comes a second late for a (all of the room's news held back): the marbles
// wait behind the bar till then, and roll from there into their slots, quicker, with no hop, in place when the
// countdown starts. c, waiting in the lobby, joins a second into the roll: it never shows a marble behind the bar, and
// once it has the result shows them where the roll's clock has them (as a page there all along does), moving on from
// there with no hop. d joins during the countdown (before GO) and finds every marble in its slot.
const first = await a.evaluate(() => __game.round.id);
await a.waitForFunction(id => __game.round?.id !== id && __game.view.round.phase === 'betting' && __game.race.preview?.length, first, { timeout: 240000, polling: 250 });
const D = (x, y) => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
const waiting = await a.evaluate(async () => {
  const { waitSpot } = await import('/src/scenes/pour.js');
  const r = __game.race, n = r.lineup.length, T = r.course.ramp;
  return { n, inOrder: r.preview.every((p, q) => p.def.id === r.lineup[q].id), off: Math.max(...r.preview.map((p, q) => p.mesh.position.distanceTo(waitSpot(r.course, n, q)))), barUp: T.bar.position.y === T.barY };
});
check('through betting every marble waits behind the bar in number order', waiting.inOrder && waiting.off < 1e-9 && waiting.barUp, waiting);
await c.waitForSelector(`.room-card[data-id="${roomId}"]`, { timeout: 20000 });
await d.waitForSelector(`.room-card[data-id="${roomId}"]`, { timeout: 20000 });
// a: the cast a second late, and every frame from just before bets close to a second into the countdown slot
const late = a.evaluate(() => new Promise(done => {
  const r = __game.race, cast = r.cast, meshes = r.preview.map(p => p.mesh);   // (number order; each stand-in's mesh becomes its marble's)
  r.cast = function (result) { setTimeout(() => cast.call(this, result), 1000); };
  const play = r.play;
  r.play = function (o) { const go = () => (this.marbles ? play.call(this, o) : setTimeout(go, 20)); go(); };
  const out = [];
  const f = async () => {
    const { waitSpot } = await import('/src/scenes/pour.js');
    const now = performance.now(), R = r.roll, n = r.lineup.length;
    out.push({ now, closed: !!R, at: R?.at, until: R?.until, castAt: R?.castAt ?? null, barUp: r.course.ramp.bar.position.y === r.course.ramp.barY,
      p: meshes.map(m => m.position.toArray()), spot: Math.max(...meshes.map((m, q) => m.position.distanceTo(waitSpot(r.course, n, q)))),
      slot: r.marbles ? Math.max(...r.marbles.map(m => m.mesh.position.distanceTo(r.raceSim.slots[m.bi]))) : null });
    if (R && now > R.until + 1000 || r.state === 'racing') { r.cast = cast; r.play = play; done(out); } else requestAnimationFrame(f);
  };
  f();
}));
// a page's frames from when it enters the room (its scene staged anew): the stand-ins shown, and once cast where each marble is against the
// roll's clock (s, and the clock as it should be: from bets closing, at the roll's own rate to fit the slot)
const recorder = async () => {
  const { rollPlan, rollPose } = await import('/src/scenes/pour.js');
  const old = window.__game?.race?.token;   // (the round it looked in on before, behind the lobby)
  window.__first = new Promise(done => {
    const frames = [];
    const f = () => {
      const r = window.__game?.race;
      if (r?.course && r.token !== old && r.state !== 'racing' && (r.marbles || r.preview?.length)) {
        const R = r.roll, now = r.rollNow ?? performance.now(), n = r.lineup.length;
        const frame = { now, cast: !!r.marbles, standIns: r.preview.filter(p => p.mesh.visible).length, present: R?.present ?? null,
          sinceClose: R ? (performance.now() - R.at) / 1000 : null, castAfter: R?.castAt != null ? (R.castAt - R.at) / 1000 : null };
        if (r.marbles && R?.rate) {
          const P = rollPlan(r.course, n, r.slotOf), own = Math.max(1, P.last / ((R.until - R.at) / 1000));
          Object.assign(frame, { s: r.rollS, clockS: (now - R.at) / 1000 * own, onClock: R.origin === R.at && R.rate === own, last: P.last,
            shown: r.marbles.filter(m => m.mesh.visible).length, off: Math.max(...r.marbles.map(m => m.mesh.position.distanceTo(rollPose(r.course, n, r.slotOf, m.q, r.rollS)))),
            p: r.marbles.map(m => m.mesh.position.toArray()) });
        } else if (r.marbles) Object.assign(frame, { placed: R?.placed, shown: r.marbles.filter(m => m.mesh.visible).length,
          slot: Math.max(...r.marbles.map(m => m.mesh.position.distanceTo(r.raceSim.slots[m.bi]))) });
        frames.push(frame);
      }
      if (frames.filter(x => x.cast).length >= 20 || r?.state === 'racing') done(frames); else requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
};
// c: joins a second into the roll
await a.waitForFunction(() => __game.race.roll && performance.now() > __game.race.roll.at + 1000, null, { timeout: 90000, polling: 50 });
await c.evaluate(recorder);
await c.click(`.room-card[data-id="${roomId}"]`);
// d: joins once a's roll slot is over (the countdown under way)
await a.waitForFunction(() => __game.race.roll && performance.now() > __game.race.roll.until + 100, null, { timeout: 90000, polling: 50 });
await d.evaluate(recorder);
await d.click(`.room-card[data-id="${roomId}"]`);
const log = await late;
const closed = log.findIndex(f => f.closed), cast = log.findIndex(f => f.castAt !== null);
let hop = 0;
for (let k = 1; k < log.length; k++) {
  const dt = Math.max((log[k].now - log[k - 1].now) / 1000, 0.05);
  log[k].p.forEach((p, i) => { hop = Math.max(hop, D(p, log[k - 1].p[i]) * 0.05 / dt); });
}
const waited = log.slice(closed, cast < 0 ? log.length : cast);
check(`the result a second late: the marbles wait behind the bar till then (${waited.length} frames after bets closed)`,
  closed >= 0 && cast > closed && log[cast].castAt - log[closed].at > 900 && waited.every(f => f.spot < 1e-9 && f.barUp), { closed, cast, castAt: log[cast]?.castAt - log[closed]?.at });
check(`and then roll into their slots with no hop (the most a marble moves in a 20th of a second: ${hop.toFixed(3)})`, hop < 0.6, hop);
const atCountdown = log.find(f => f.closed && f.now >= f.until);
check('in their slots when the countdown starts', atCountdown && atCountdown.slot !== null && atCountdown.slot < 1e-4, atCountdown && { slot: atCountdown.slot, since: atCountdown.now - atCountdown.until });
// c
const cf = await c.evaluate(() => window.__first), rolled = cf.filter(f => f.s !== undefined);
let chop = 0;
for (let k = 1; k < rolled.length; k++) {
  const dt = Math.max((rolled[k].now - rolled[k - 1].now) / 1000, 0.05);
  rolled[k].p.forEach((p, i) => { chop = Math.max(chop, D(p, rolled[k - 1].p[i]) * 0.05 / dt); });
}
check(`a player who joins during the roll never sees a marble behind the bar (${cf.filter(f => !f.cast).length} frames before the result)`,
  cf.length && cf.every(f => f.present === false || f.present === null) && cf.every(f => f.standIns === 0), cf.slice(0, 4));
check(`and once it has the result, sees the marbles where the roll's clock has them, mid-roll (first at ${rolled[0]?.s?.toFixed(2)} s of ${rolled[0]?.last?.toFixed(2)})`,
  rolled.length >= 10 && rolled[0].s < rolled[0].last && rolled.every(f => f.onClock && Math.abs(f.s - f.clockS) < 0.05 && f.off < 1e-9 && f.shown === waiting.n), rolled.slice(0, 3).map(({ p, ...f }) => f));
check(`moving on from there with no hop (${chop.toFixed(3)})`, chop < 0.6, chop);
// d
const df = await d.evaluate(() => window.__first), seen = df.filter(f => f.cast && f.shown);
check(`a player who joins during the countdown finds every marble in its slot (${seen.length} frames before GO; no stand-ins shown: ${df.every(f => f.standIns === 0)})`,
  seen.length > 0 && df.every(f => f.standIns === 0) && seen.every(f => f.shown === waiting.n && (f.slot ?? f.off) < 1e-4 && (f.s === undefined || f.s >= f.last)), df.slice(0, 4));
if (shots) await d.screenshot({ path: `${shots}_late.png` });
await c.close();
await d.close();
check('no page errors', !a.errs.length && !b.errs.length && !c.errs.length && !d.errs.length, [...a.errs, ...b.errs, ...c.errs, ...d.errs]);
console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
await browser.close();
process.exit(fails ? 1 : 0);
