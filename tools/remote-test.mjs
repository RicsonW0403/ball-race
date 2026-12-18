// Platform mode in the browser, end to end: the built game server (in this process, as server/index.ts runs it) on
// a throwaway Postgres, with its wallet on the fake platform (tests/fake-platform.ts), driven by headless Chromium.
//   - the page opens from ?launch=, greets the player, and the token is gone from the address;
//   - the start screen is over the lobby until START, and stays away once ticked;
//   - two taps leave nothing debited; Confirm bet makes one debit and the balance updates; a Confirm whose reply is
//     lost is sent again under its key and debited once, and one with no answer at all is settled under its key
//     before a changed slip goes under a new one;
//   - a joiner mid-race (whose bets request never answers) is at the same race time; a reload mid-race shows the bets;
//   - the race plays back in step with the server's clock; the unconfirmed slip is dropped when betting closes;
//   - the results balance matches the fake's;
//   - no session shows the open-from-hub screen: a reload without ?launch= keeps the session, but a used launch in a
//     fresh browser, a dead stored session, or a session replaced by a launch elsewhere shows #open-from-hub;
//   - framed in a page on the hub's origin: a Confirm the wallet answers late shows "Confirming…", then posts
//     hub:balance; home posts hub:close; the frame never navigates; framed without a session, the open-from-hub
//     button posts hub:close too;
//   - platform mode with the rooms not running: "unavailable" (never demo coins), the launch unused and gone.
// Usage: npm run build && node tools/remote-test.mjs [shotsPrefix]   (serves on port 5199; Chromium from CHROME_PATH)
import { chromium } from 'playwright';
import EmbeddedPostgres from 'embedded-postgres';
import postgres from 'postgres';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startFakePlatform } from '../tests/fake-platform.ts';
import { createApi } from '../server/api.ts';
import { createApp, hardenServer, hubOriginOf } from '../server/app.ts';
import { connect, migrate } from '../server/db.ts';
import { createStore } from '../server/store.ts';
import { DEFAULT_RULES } from '../server/rules.ts';

const root = resolve(import.meta.dirname, '..');
const PORT = 5199;
const BASE = `http://localhost:${PORT}`;
const shots = process.argv[2];
let fails = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' — got ' + JSON.stringify(got)}`); if (!ok) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = netServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

// ---------- a throwaway Postgres, the fake platform, and the game server ----------
const pgDir = await mkdtemp(join(tmpdir(), 'ballrace-remote-pg-'));
const pgPort = await freePort();
const pg = new EmbeddedPostgres({ databaseDir: pgDir, port: pgPort, user: 'test', password: 'test', persistent: false, onLog: () => {} });
await pg.initialise();
await pg.start();
const admin = postgres(`postgres://test:test@localhost:${pgPort}/postgres`, { onnotice: () => {} });
await admin.unsafe('create database race');
await admin.end();
const databaseUrl = `postgres://test:test@localhost:${pgPort}/race`;
// a 40 s betting window, so a slow headless page has time for the checks in one round, and one room on the Long track,
// so a second headless page can load before its race is over (both saved before the rooms start)
{
  const sql = connect(databaseUrl);
  await migrate(sql);
  const store = createStore(sql);
  await store.saveRules({ ...DEFAULT_RULES, bet_seconds: 40 }, 0, 'remote-test', { email: 'remote-test@example.com' });
  const [room] = await store.addRooms(1, { jackpot: DEFAULT_RULES.jackpot_base });
  await store.updateRoom(room.id, { track: 'long' });
  await sql.end();
}
const fake = await startFakePlatform();
const api = createApi({ databaseUrl, engine: true, initialRooms: 1, simWorkers: 1, simDir: join(root, 'server', 'sim'), platformUrl: fake.url, platformKey: fake.key, log: () => {} });
await api.ready;
const server = createServer(createApp(api, join(root, 'dist'), { rateLimitPerMinute: 0, hubOrigin: hubOriginOf(databaseUrl, fake.url, fake.key) }));
hardenServer(server);
await new Promise((r, j) => { server.once('error', j); server.listen(PORT, r); });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

const errs = [];
async function page(context) {
  const ctx = context ?? await browser.newContext({ viewport: { width: 390, height: 800 } });
  // (the start screen is in the way of the clicks: off, as "Don't show this screen again" leaves it)
  await ctx.addInitScript(() => { try { localStorage.setItem('marble-derby-ui', JSON.stringify({ intro: false })); } catch { /* a page without storage */ } });
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push(e.message));
  return p;
}
const debitsOf = id => fake.moves.filter(m => m.kind === 'debit' && m.player_id === id);
const messages = p => p.evaluate(() => got.map(m => ({ type: m.data?.type, origin: m.origin })));
// the hub page's messages once it has `n` (5 s at most: the frame is another process, and these pages render in software)
async function messagesAt(p, n) {
  for (let end = Date.now() + 5000; Date.now() < end && (await p.evaluate(() => got.length)) < n;) await sleep(100);
  await sleep(300);   // (and nothing more after them)
  return messages(p);
}
const gameFrame = p => p.frames().find(f => f.url().startsWith(BASE));
// Polls fn in the page (or frame) until it is truthy. (Not waitForFunction: the page's CSP has no 'unsafe-eval'.)
async function until(p, fn, timeout = 15000, arg) {
  const end = Date.now() + timeout;
  for (;;) {
    if (await p.evaluate(fn, arg).catch(() => false)) return true;
    if (Date.now() > end) throw new Error(`timed out (${timeout} ms) waiting for ${fn}`);
    await sleep(50);
  }
}
// the room, once its open round has at least `secs` of betting left
async function bettingRoom(secs) {
  for (let i = 0; i < 480; i++) {
    const r = await (await fetch(`${BASE}/api/game/rooms`)).json().catch(() => null);
    const x = r?.rooms?.find(x => x.phase === 'betting' && x.closes_at - r.server_time > secs * 1000);
    if (x) return x.id;
    await sleep(500);
  }
  throw new Error(`no room with ${secs} s of betting left`);
}

try {
  // ---------- launch ----------
  const ada = fake.addPlayer('Ada', 100_000);   // 1,000 coins
  const firstLaunch = fake.launch(ada);
  const a = await page();
  await a.goto(`${BASE}/?launch=${firstLaunch}&from=hub`);
  await a.waitForSelector('#greeting:not([hidden])', { timeout: 30000 });
  const greet = { text: await a.textContent('#greeting'), url: a.url() };
  check('the page opens from ?launch=, greets the player, and the token is gone from the address',
    greet.text.includes('Ada') && !greet.url.includes('launch') && greet.url.includes('from=hub'), greet);
  check('it keeps the session token', await a.evaluate(() => (localStorage.getItem('marble-derby-session') ?? '').length > 20), null);
  check('home is shown in platform mode, open-from-hub is not', await a.evaluate(() => !document.querySelector('#home-btn').hidden && document.querySelector('#open-from-hub').hidden), null);
  if (shots) await a.screenshot({ path: `${shots}_lobby.png` });

  // ---------- the start screen ----------
  // over the lobby, with the session already made behind it; START puts it away, and ticked it stays away
  const introCtx = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const s1 = await introCtx.newPage();
  s1.on('pageerror', e => errs.push(e.message));
  await s1.goto(`${BASE}/?launch=${fake.launch(fake.addPlayer('Ivy', 5_000))}`);
  await s1.waitForSelector('#start-btn', { timeout: 30000 });
  await until(s1, () => __game.player?.name === 'Ivy' && document.querySelector('.intro-jp').textContent !== '★');
  if (shots) await s1.screenshot({ path: `${shots}_intro.png` });
  await s1.check('#intro-skip');
  await s1.click('#start-btn');
  await until(s1, () => document.querySelector('#intro').hidden);
  await s1.click('#menu-btn');   // (nothing is over the lobby any more)
  await s1.reload();
  await until(s1, () => !document.querySelector('#greeting').hidden);
  check("START opens the lobby, and \"Don't show this screen again\" keeps the start screen away", await s1.evaluate(() => document.querySelector('#intro').hidden), null);
  await introCtx.close();

  // ---------- taps, Confirm ----------
  const roomId = await bettingRoom(30);
  await a.click(`.room-card[data-id="${roomId}"]`);
  await a.waitForSelector('#bet-panel.on', { timeout: 20000 });
  await until(a, () => __game.round && __game.view.round.phase === 'betting', 10000);
  await a.click('.ball[data-id="moss"]'); await a.click('.ball[data-id="moss"]');
  await sleep(500);
  const tapped = { slip: await a.evaluate(() => __game.betSlip.total()), debits: debitsOf(ada).length, balance: fake.balance(ada) };
  check('two taps leave nothing debited', tapped.slip === 20 && tapped.debits === 0 && tapped.balance === 100_000, tapped);
  // every other marble too, so the slip is sure to win something back
  for (const id of ['ember', 'riptide', 'sol', 'jam', 'obsidian', 'aurora']) await a.click(`.ball[data-id="${id}"]`);
  await a.click('#bet-actions .confirm');
  await until(a, () => __game.round.bets.moss === 20 && !__game.betSlip.total() && !__game.round.confirming, 15000);
  const after = { debits: debitsOf(ada).map(m => m.amount), fake: fake.balance(ada), shown: await a.evaluate(() => __game.balance), top: await a.textContent('#balance b') };
  check('Confirm makes one debit, and the balance updates', JSON.stringify(after.debits) === '[8000]' && after.fake === 92_000 && after.shown === 92_000 && after.top === '920', after);
  if (shots) await a.screenshot({ path: `${shots}_confirmed.png` });

  // a Confirm whose reply is lost (the server got it): the page sends it again under the same key, and it is debited once
  let lost = 0;
  await a.route('**/slips', async r => { if (lost++) return r.continue(); await r.fetch(); return r.abort(); });
  await a.click('.ball[data-id="sol"]');
  await a.click('#bet-actions .confirm');
  await until(a, () => __game.round.bets.sol === 20 && !__game.betSlip.total() && !__game.round.confirming, 15000);
  await a.unroute('**/slips');
  const resent = { posts: lost, debits: debitsOf(ada).map(m => m.amount), fake: fake.balance(ada), shown: await a.evaluate(() => __game.balance) };
  check('a Confirm whose reply is lost is sent again with its key and debited once', resent.posts === 2 && JSON.stringify(resent.debits) === '[8000,1000]'
    && resent.fake === 91_000 && resent.shown === 91_000, resent);

  // a Confirm that gets no answer about its slip (the server got it; the reply is lost, then every resend meets a 429
  // from the rate limiter), one more chip, and Confirm again while the 429s go on: nothing new is sent. Once they stop,
  // Confirm settles the first press under its own key before a new key is used, so its chips are debited once.
  await a.evaluate(() => { __game.resendForMs = 1500; });
  let reached = 0, cut = true;
  await a.route('**/slips', async r => {
    if (!cut) return r.continue();
    if (!reached++) { await r.fetch(); return r.abort(); }
    return r.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: 'Too many requests. Slow down and try again shortly.' }) });
  });
  await a.click('.ball[data-id="riptide"]');
  await a.click('#bet-actions .confirm');
  await until(a, () => __game.round.unsure && !__game.round.confirming, 15000);
  const unknown = { debits: debitsOf(ada).length, slip: await a.evaluate(() => __game.betSlip.bets) };
  await a.click('.ball[data-id="riptide"]');
  await a.click('#bet-actions .confirm');
  await sleep(300);
  await until(a, () => !__game.round.confirming, 15000);
  const limited = { debits: debitsOf(ada).length, unsure: await a.evaluate(() => !!__game.round.unsure), slip: await a.evaluate(() => __game.betSlip.bets) };
  cut = false;
  await a.click('#bet-actions .confirm');
  await until(a, () => !__game.round.unsure && !__game.round.confirming && !__game.betSlip.total(), 15000);
  await a.unroute('**/slips');
  await a.evaluate(() => { __game.resendForMs = 30000; });
  const settled = { unknown, limited, debits: debitsOf(ada).map(m => m.amount), riptide: await a.evaluate(() => __game.round.bets.riptide), fake: fake.balance(ada), shown: await a.evaluate(() => __game.balance) };
  check('a Confirm with no answer (lost reply, then 429s), then a changed slip: nothing is sent while the 429s go on, then the first press is settled under its key, its chips debited once',
    unknown.debits === 3 && unknown.slip.riptide === 10 && limited.debits === 3 && limited.unsure && limited.slip.riptide === 20
    && JSON.stringify(settled.debits) === '[8000,1000,1000,1000]' && settled.riptide === 30 && settled.fake === 89_000 && settled.shown === 89_000, settled);

  // ---------- close: the unconfirmed slip is dropped ----------
  await a.click('.ball[data-id="sol"]');
  check('a tap after Confirm goes on the slip', await a.evaluate(() => __game.betSlip.bets.sol === 10), null);
  await until(a, () => __game.view.round.phase !== 'betting', 40000);
  await sleep(300);
  const closed = { slip: await a.evaluate(() => __game.betSlip.total()), bets: await a.evaluate(() => __game.round.bets), debits: debitsOf(ada).length };
  check('the slip is discarded at close', closed.slip === 0 && closed.bets.sol === 20 && closed.debits === 4, closed);

  // ---------- race, results ----------
  await until(a, () => __game.race.state === 'racing' && __game.race.time > 3, 90000);
  const sync = await a.evaluate(() => { const r = __game.view.round; return { t: __game.race.time, expected: (Date.now() + __game.offset - r.race_starts_at) / 1000 }; });
  check('playback in step with the server clock (±0.5 s)', Math.abs(sync.t - sync.expected) < 0.5, sync);
  if (shots) await a.screenshot({ path: `${shots}_race.png` });

  // a second player joins mid-race, and the request for their bets never answers
  const cy = fake.addPlayer('Cy', 10_000);
  const j = await page();
  let held = 0;
  await j.route(`**/api/game/rooms/${roomId}`, () => { held++; });
  await j.goto(`${BASE}/?launch=${fake.launch(cy)}#room=${roomId}`);
  await until(j, () => window.__game?.race?.state === 'racing' && __game.race.time > 1, 40000).catch(() => {});
  const joined = { held, state: await j.evaluate(() => window.__game?.race?.state) };
  check('a bets request that never answers does not keep the race off the screen', joined.held === 1 && joined.state === 'racing', joined);
  const [ta, tb] = await Promise.all([a.evaluate(() => __game.race.time), j.evaluate(() => __game.race.time)]);
  check('a joiner mid-race is at the same race time (±0.5 s)', Math.abs(ta - tb) < 0.5, { ta, tb });
  await j.close();   // (two pages rendering in software are too slow for what is left of the race)

  // reloading mid-race: the race screen waits for the bets (for a moment) when they come after the recording
  let served;
  const recordingServed = new Promise(done => { served = done; });
  await a.route('**/api/game/rounds/*/recording', async r => { const response = await r.fetch(); await r.fulfill({ response }); served(); });
  await a.route(`**/api/game/rooms/${roomId}`, async r => { await recordingServed; await r.continue(); });
  await a.reload();
  await a.waitForSelector('.standings .st', { state: 'attached', timeout: 90000 });
  const marked = await a.evaluate(() => ({ me: [...document.querySelectorAll('.standings .st.me')].map(e => e.dataset.id).sort(), bets: Object.keys(__game.round.bets).sort() }));
  check('after a reload mid-race the bets are shown', marked.bets.length === 7 && JSON.stringify(marked.me) === JSON.stringify(marked.bets), marked);
  await a.unroute(`**/api/game/rooms/${roomId}`);
  await a.unroute('**/api/game/rounds/*/recording');
  await a.waitForSelector('#results.on .res-panel', { timeout: 120000 });
  if (shots) await a.screenshot({ path: `${shots}_results.png` });
  let res;
  for (let i = 0; i < 50; i++) {
    res = { shown: await a.evaluate(() => __game.balance), fake: fake.balance(ada), credits: fake.moves.filter(m => m.kind === 'credit' && m.player_id === ada).length };
    if (res.shown === res.fake && res.credits) break;
    await sleep(200);
  }
  check('the results balance matches the fake', res.shown === res.fake && res.credits > 0 && res.fake > 89_000, res);

  // ---------- no session ----------
  await a.reload();
  await until(a, () => window.__game?.player, 30000);
  const reloaded = { name: await a.evaluate(() => __game.player.name), blocked: await a.evaluate(() => !document.querySelector('#open-from-hub').hidden) };
  const b = await page();
  await b.goto(`${BASE}/?launch=${firstLaunch}`);   // used already
  await b.waitForSelector('#open-from-hub:not([hidden])', { timeout: 30000 });
  const blocked = await b.evaluate(() => ({ text: document.querySelector('#open-from-hub').textContent.trim().replace(/\s+/g, ' '), href: document.querySelector('#to-hub').href,
    lobby: document.querySelector('#lobby').classList.contains('on'), url: location.href }));
  check('no session shows the open-from-hub screen', reloaded.name === 'Ada' && !reloaded.blocked && blocked.text.startsWith('Open this game from MINI GAMES')
    && blocked.href.startsWith(fake.url) && !blocked.lobby && !blocked.url.includes('launch'), { reloaded, blocked });
  if (shots) await b.screenshot({ path: `${shots}_no_session.png` });
  // a stored token the server no longer knows: the same screen, and the dead token is dropped
  await b.evaluate(() => localStorage.setItem('marble-derby-session', 'x'.repeat(43)));
  await b.goto(`${BASE}/`);
  await b.waitForSelector('#open-from-hub:not([hidden])', { timeout: 30000 });
  check('a dead stored session shows it too, and is dropped', await b.evaluate(() => localStorage.getItem('marble-derby-session') === null), null);
  // a refused launch never falls back to a stored session (a shared device's other player), and drops it
  await b.evaluate(tok => localStorage.setItem('marble-derby-session', tok), await a.evaluate(() => localStorage.getItem('marble-derby-session')));
  await b.goto(`${BASE}/?launch=${firstLaunch}`);
  await b.waitForSelector('#open-from-hub:not([hidden])', { timeout: 30000 });
  check('a refused launch ignores the stored session and drops it', await b.evaluate(() => localStorage.getItem('marble-derby-session') === null && !document.querySelector('#lobby').classList.contains('on')), null);
  // a launch elsewhere replaces Ada's session: this page's next request shows the screen, not an error
  await fetch(`${BASE}/api/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ launch: fake.launch(ada) }) });
  await a.click('#back-btn');
  await a.waitForSelector('#open-from-hub:not([hidden])', { timeout: 15000 });
  check('a session replaced by another launch shows it mid-play', await a.evaluate(() => __game.ended && !document.querySelector('#lobby').classList.contains('on')), null);

  // ---------- framed by the hub ----------
  const hubPage = `${fake.url}/play/ball-race`;
  const frameHtml = src => `<!doctype html><title>hub</title><body style="margin:0"><iframe id="g" src="${src}" style="width:390px;height:800px;border:0"></iframe>
    <script>window.got = []; window.starts = []; /* hub:loading, hub:ready */ addEventListener('message', e => (/^hub:(loading|ready)$/.test(e.data?.type) ? starts : got).push({ data: e.data, origin: e.origin }));</script></body>`;
  const bo = fake.addPlayer('Bo', 50_000);
  const hctx = await browser.newContext({ viewport: { width: 420, height: 840 } });
  await hctx.route(`${fake.url}/play/**`, r => r.fulfill({ contentType: 'text/html', body: frameHtml(`${BASE}/?launch=${fake.launch(bo)}`) }));
  const h = await page(hctx);
  await h.goto(hubPage);
  for (let i = 0; i < 100 && !gameFrame(h); i++) await sleep(100);
  const f = gameFrame(h);
  await f.waitForSelector('#greeting:not([hidden])', { timeout: 30000 });
  check('framed: the page opens from ?launch= in the hub frame', (await f.textContent('#greeting')).includes('Bo'), await f.textContent('#greeting'));
  // a Confirm the wallet can't answer at once (one failed debit): "Confirming…", then confirmed, and the hub hears of it
  const room2 = await bettingRoom(15);
  await f.click(`.room-card[data-id="${room2}"]`);
  await f.waitForSelector('#bet-panel.on', { timeout: 20000 });
  await until(f, () => __game.round && __game.view.round.phase === 'betting', 10000);
  await f.click('.ball[data-id="jam"]');
  fake.failNext(1, 'down');
  await f.click('#bet-actions .confirm');
  const confirming = await until(f, () => __game.round.pending.size > 0 && /Confirming/.test(document.querySelector('#bet-total').textContent), 8000).then(() => true, () => false);
  await until(f, () => __game.round.bets.jam === 10 && !__game.round.confirming && !__game.round.pending.size, 20000);
  const late = { confirming, debits: debitsOf(bo).length, shown: await f.evaluate(() => __game.balance), fake: fake.balance(bo), got: await messagesAt(h, 1) };
  check('framed: a Confirm the wallet answers late shows "Confirming…", then is confirmed once and posts hub:balance',
    late.confirming && late.debits === 1 && late.shown === 49_000 && late.fake === 49_000 && JSON.stringify(late.got) === JSON.stringify([{ type: 'hub:balance', origin: BASE }]), late);
  await f.click('#back-btn');
  await f.waitForSelector('#home-btn:not([hidden])');
  const before = (await messages(h)).length;
  await f.click('#home-btn');
  const home = { got: await messagesAt(h, before + 1), frame: gameFrame(h)?.url(), top: h.url() };
  check('framed: home posts hub:close to the hub, and the frame does not navigate',
    JSON.stringify(home.got.at(-1)) === JSON.stringify({ type: 'hub:close', origin: BASE }) && !!home.frame && home.top === hubPage, home);
  // framed without a session: the open-from-hub button closes the game instead of opening the hub in the frame
  const nctx = await browser.newContext({ viewport: { width: 420, height: 840 } });
  await nctx.route(`${fake.url}/play/**`, r => r.fulfill({ contentType: 'text/html', body: frameHtml(`${BASE}/`) }));
  const n = await page(nctx);
  await n.goto(hubPage);
  for (let i = 0; i < 100 && !gameFrame(n); i++) await sleep(100);
  const nf = gameFrame(n);
  await nf.waitForSelector('#open-from-hub:not([hidden])', { timeout: 30000 });
  await nf.click('#to-hub');
  const none = { got: await messagesAt(n, 1), frame: gameFrame(n)?.url(), top: n.url() };
  check('framed without a session: the open-from-hub button posts hub:close and the frame stays',
    JSON.stringify(none.got) === JSON.stringify([{ type: 'hub:close', origin: BASE }]) && !!none.frame && none.top === hubPage, none);
  if (shots) await n.screenshot({ path: `${shots}_framed_no_session.png` });

  // platform mode with the rooms not running (a second server on the same database, its engine off: game false):
  // never demo coins inside the hub, but "unavailable", the launch token unused and gone, and framed, hub:close
  const down = createApi({ databaseUrl, engine: false, simDir: join(root, 'server', 'sim'), platformUrl: fake.url, platformKey: fake.key, log: () => {} });
  await down.ready;
  const downServer = createServer(createApp(down, join(root, 'dist'), { rateLimitPerMinute: 0, hubOrigin: hubOriginOf(databaseUrl, fake.url, fake.key) }));
  await new Promise(r => downServer.listen(0, r));
  const DOWN = `http://localhost:${downServer.address().port}`;
  try {
    const status = await (await fetch(`${DOWN}/api/status`)).json();
    const dctx = await browser.newContext({ viewport: { width: 420, height: 840 } });
    const dee = fake.addPlayer('Dee', 10_000), dLaunch = fake.launch(dee);
    await dctx.route(`${fake.url}/play/**`, r => r.fulfill({ contentType: 'text/html', body: frameHtml(`${DOWN}/?launch=${dLaunch}`) }));
    const u = await page(dctx);
    const uLog = [];
    u.on('console', m => uLog.push(`${m.type()}: ${m.text()}`));
    u.on('requestfailed', r => uLog.push(`failed: ${r.url()} ${r.failure()?.errorText}`));
    u.on('response', r => { if (r.url().includes('/api/')) uLog.push(`${r.status()} ${r.url()}`); });
    await u.goto(hubPage);
    let uf;
    for (let i = 0; i < 100 && !(uf = u.frames().find(x => x.url().startsWith(DOWN))); i++) await sleep(100);
    await uf.waitForSelector('#open-from-hub:not([hidden])', { timeout: 30000 });
    const shown = await uf.evaluate(() => ({ text: document.querySelector('#hub-msg').textContent, url: location.href, local: !!window.__game, panel: document.querySelector('#bet-panel').classList.contains('on'),
      link: [document.querySelector('#to-hub').textContent, document.querySelector('#to-hub').getAttribute('href')] }));
    await uf.click('#to-hub');
    const uGot = await messagesAt(u, 1);
    const redeemed = await (await fetch(`${BASE}/api/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ launch: dLaunch }) })).status;
    const unavailable = { status: { platform: status.platform, game: status.game, hub: status.hub }, shown, got: uGot, redeemed, uLog };
    check('platform without the rooms running: "unavailable", not demo coins; the launch is unused and gone; framed, the button posts hub:close',
      shown.link[0].includes('MINI GAMES') && status.platform === true && status.game === false && /unavailable/.test(shown.text) && !shown.url.includes('launch') && !shown.local && !shown.panel
      && redeemed === 200 && JSON.stringify(unavailable.got) === JSON.stringify([{ type: 'hub:close', origin: DOWN }]) && u.frames().some(x => x.url().startsWith(DOWN)), unavailable);
  } finally {
    downServer.closeAllConnections();
    await new Promise(r => downServer.close(r));
    await down.close();
  }

  check('no page errors', !errs.length, errs);
} catch (e) {
  console.log(`FAIL the run stopped: ${e.stack ?? e}`);
  fails++;
} finally {
  await browser.close().catch(() => {});
  server.closeAllConnections();
  await new Promise(r => server.close(r));
  await api.close();
  await fake.close();
  await pg.stop();
  await rm(pgDir, { recursive: true, force: true });
}
console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
