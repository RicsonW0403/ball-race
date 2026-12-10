// Platform mode in the browser, end to end: the built game server (in this process, as server/index.ts runs it) on
// a throwaway Postgres, with its wallet on the fake platform (tests/fake-platform.ts), driven by headless Chromium.
//   - the page opens from ?launch=, greets the player, and the token is gone from the address;
//   - two taps leave nothing debited; Confirm bet makes one debit and the balance updates; a Confirm whose reply is
//     lost is sent again under its key and debited once;
//   - the race plays back in step with the server's clock; the unconfirmed slip is dropped when betting closes;
//   - the results balance matches the fake's;
//   - no session shows the open-from-hub screen: a reload without ?launch= keeps the session, but a used launch in a
//     fresh browser, a dead stored session, or a session replaced by a launch elsewhere shows #open-from-hub;
//   - framed in a page on the hub's origin: a Confirm the wallet answers late shows "Confirming…", then posts
//     hub:balance; home posts hub:close; the frame never navigates; framed without a session, the open-from-hub
//     button posts hub:close too.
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
// a 30 s betting window, so a slow headless page has time to tap and confirm (saved before the rooms start)
{
  const sql = connect(databaseUrl);
  await migrate(sql);
  await createStore(sql).saveRules({ ...DEFAULT_RULES, bet_seconds: 30 }, 0, 'remote-test', { email: 'remote-test@example.com' });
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
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push(e.message));
  return p;
}
const debitsOf = id => fake.moves.filter(m => m.kind === 'debit' && m.player_id === id);
const messages = p => p.evaluate(() => got.map(m => ({ type: m.data?.type, origin: m.origin })));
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

  // ---------- taps, Confirm ----------
  const roomId = await bettingRoom(20);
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

  // ---------- close: the unconfirmed slip is dropped ----------
  await a.click('.ball[data-id="sol"]');
  check('a tap after Confirm goes on the slip', await a.evaluate(() => __game.betSlip.bets.sol === 10), null);
  await until(a, () => __game.view.round.phase !== 'betting', 40000);
  await sleep(300);
  const closed = { slip: await a.evaluate(() => __game.betSlip.total()), bets: await a.evaluate(() => __game.round.bets), debits: debitsOf(ada).length };
  check('the slip is discarded at close', closed.slip === 0 && closed.bets.sol === 20 && closed.debits === 2, closed);

  // ---------- race, results ----------
  await until(a, () => __game.race.state === 'racing' && __game.race.time > 3, 90000);
  const sync = await a.evaluate(() => { const r = __game.view.round; return { t: __game.race.time, expected: (Date.now() + __game.offset - r.race_starts_at) / 1000 }; });
  check('playback in step with the server clock (±0.5 s)', Math.abs(sync.t - sync.expected) < 0.5, sync);
  await a.waitForSelector('#results.on .res-panel', { timeout: 120000 });
  if (shots) await a.screenshot({ path: `${shots}_results.png` });
  let res;
  for (let i = 0; i < 50; i++) {
    res = { shown: await a.evaluate(() => __game.balance), fake: fake.balance(ada), credits: fake.moves.filter(m => m.kind === 'credit' && m.player_id === ada).length };
    if (res.shown === res.fake && res.credits) break;
    await sleep(200);
  }
  check('the results balance matches the fake', res.shown === res.fake && res.credits > 0 && res.fake > 91_000, res);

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
  // a launch elsewhere replaces Ada's session: this page's next request shows the screen, not an error
  await fetch(`${BASE}/api/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ launch: fake.launch(ada) }) });
  await a.click('#back-btn');
  await a.waitForSelector('#open-from-hub:not([hidden])', { timeout: 15000 });
  check('a session replaced by another launch shows it mid-play', await a.evaluate(() => __game.ended && !document.querySelector('#lobby').classList.contains('on')), null);

  // ---------- framed by the hub ----------
  const hubPage = `${fake.url}/play/ball-race`;
  const frameHtml = src => `<!doctype html><title>hub</title><body style="margin:0"><iframe id="g" src="${src}" style="width:390px;height:800px;border:0"></iframe>
    <script>window.got = []; addEventListener('message', e => got.push({ data: e.data, origin: e.origin }));</script></body>`;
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
  const late = { confirming, debits: debitsOf(bo).length, shown: await f.evaluate(() => __game.balance), fake: fake.balance(bo), got: await messages(h) };
  check('framed: a Confirm the wallet answers late shows "Confirming…", then is confirmed once and posts hub:balance',
    late.confirming && late.debits === 1 && late.shown === 49_000 && late.fake === 49_000 && JSON.stringify(late.got) === JSON.stringify([{ type: 'hub:balance', origin: BASE }]), late);
  await f.click('#back-btn');
  await f.waitForSelector('#home-btn:not([hidden])');
  await f.click('#home-btn');
  await sleep(500);
  const home = { got: await messages(h), frame: gameFrame(h)?.url(), top: h.url() };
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
  await sleep(500);
  const none = { got: await messages(n), frame: gameFrame(n)?.url(), top: n.url() };
  check('framed without a session: the open-from-hub button posts hub:close and the frame stays',
    JSON.stringify(none.got) === JSON.stringify([{ type: 'hub:close', origin: BASE }]) && !!none.frame && none.top === hubPage, none);
  if (shots) await n.screenshot({ path: `${shots}_framed_no_session.png` });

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
