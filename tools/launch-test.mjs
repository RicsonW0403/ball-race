// The hub launching a game hosted as its own service (Sword Forging), in a real browser:
//   the tile is second and playable; PLAY → confirm goes to the game's address with a one-time token; the
//   game redeeming that token gets the same player the hub was (this browser's guest); a launch the server
//   refuses leaves the popup open with the error; no page errors.
// Usage: node tools/launch-test.mjs [base] <game key>   (`npm run dev -- --port 5199` with DATABASE_URL and a
// PLATFORM_GAMES entry for sword-forging at http://localhost:5174 with that key)
import { chromium } from 'playwright';

const [base = 'http://localhost:5199', key] = process.argv.slice(2);
if (!key) { console.error('Usage: node tools/launch-test.mjs [base] <game key>'); process.exit(2); }
const GAME_URL = 'http://localhost:5174';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
let fails = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' — got ' + JSON.stringify(got)}`); if (!ok) fails++; };
const errors = [];
const context = await browser.newContext({ viewport: { width: 420, height: 860 } });
// the game itself isn't running here: an empty page stands in for it
await context.route(`${GAME_URL}/**`, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>game</title>' }));
const open = async () => {
  const p = await context.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(base + '/');
  await p.waitForSelector('.game button.play');
  return p;
};

// 1. the tile
const page = await open();
await page.waitForFunction(() => document.querySelector('.game[data-id="sword-forging"] button.play')?.textContent === 'PLAY', null, { timeout: 10_000 }).catch(() => {});
const ids = await page.$$eval('.game', (els) => els.map((e) => e.dataset.id));
check('the Sword Forging tile is second', ids[1] === 'sword-forging', ids);
const label = await page.textContent('.game[data-id="sword-forging"] button.play').catch(() => null);
check('and shows PLAY', label === 'PLAY', label);

// 2. PLAY → confirm → the game's address with a one-time token
let token = null;
if (label === 'PLAY') {
  await page.click('.game[data-id="sword-forging"] button.play');
  await page.click('#pop-go');
  await page.waitForURL(new RegExp(`^${GAME_URL}/\\?launch=`), { timeout: 15_000 }).catch(() => {});
  token = new URL(page.url()).searchParams.get('launch');
}
check('confirm opens the game with a launch token', Boolean(token), page.url());

// 3. the game redeems the token for the player the hub was
if (token) {
  const hub = await open();
  const guest = await hub.evaluate(() => localStorage.getItem('marble-derby-player'));
  const me = await fetch(`${base}/api/game/me`, { headers: { 'x-player-token': guest } }).then((r) => r.json());
  const redeemed = await fetch(`${base}/api/wallet/launch/redeem`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-game-id': 'sword-forging', 'x-game-key': key }, body: JSON.stringify({ token }),
  }).then((r) => r.json());
  check('the game gets the same player as the hub', redeemed.player?.id && redeemed.player.id === me.player?.id, { redeemed, me });
  await hub.close();
}

// 4. a refused launch keeps the popup open with the error
{
  const p = await open();
  await p.route('**/api/platform/launch', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' }));
  await p.waitForFunction(() => document.querySelector('.game[data-id="sword-forging"] button.play')?.textContent === 'PLAY', null, { timeout: 10_000 }).catch(() => {});
  try {
    await p.click('.game[data-id="sword-forging"] button.play', { timeout: 5_000 });
    await p.click('#pop-go', { timeout: 5_000 });
    await p.waitForTimeout(1500);
  } catch { /* the checks below report it */ }
  const shown = await p.evaluate(() => ({
    open: !document.getElementById('enter-pop').hidden,
    text: document.getElementById('enter-pop').textContent,
    enabled: !document.getElementById('pop-go').disabled && !document.getElementById('pop-cancel').disabled,
    url: location.href,
  }));
  check('a refused launch keeps the popup open with the error', shown.open && /boom/.test(shown.text) && shown.enabled && shown.url.startsWith(base), shown);
  await p.close();
}

// 5. found in review: the grid doesn't wait for the server's status
{
  const p = await context.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  await p.route('**/api/status', async (r) => { await new Promise((res) => setTimeout(res, 6_000)); await r.continue(); });
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1_500);
  const early = await p.evaluate(() => ({
    derby: document.querySelector('.game[data-id="ball-race"] button.play')?.textContent ?? null,
    sword: document.querySelector('.game[data-id="sword-forging"] button.play')?.textContent ?? null,
  }));
  check('a slow status still shows the games at once (Marble Derby playable)', early.derby === 'PLAY' && early.sword !== null, early);
  await p.waitForFunction(() => document.querySelector('.game[data-id="sword-forging"] button.play')?.textContent === 'PLAY', null, { timeout: 15_000 }).catch(() => {});
  const later = await p.textContent('.game[data-id="sword-forging"] button.play').catch(() => null);
  check('and the launch tile turns playable when the status answers', later === 'PLAY', later);
  await p.close();
}

// 6. found in review: coming back (Back, from the page cache) to a hub left on "Opening…" leaves it usable
{
  const p = await open();
  await p.route('**/api/platform/launch', () => { /* never answers: the popup stays on "Opening…" */ });
  await p.waitForFunction(() => document.querySelector('.game[data-id="sword-forging"] button.play')?.textContent === 'PLAY', null, { timeout: 10_000 }).catch(() => {});
  try {
    await p.click('.game[data-id="sword-forging"] button.play', { timeout: 5_000 });
    await p.click('#pop-go', { timeout: 5_000 });
    await p.waitForTimeout(800);
  } catch { /* reported below */ }
  const after = await p.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    return { open: !document.getElementById('enter-pop').hidden, go: document.getElementById('pop-go').disabled, cancel: document.getElementById('pop-cancel').disabled };
  });
  check('a hub restored from the page cache is usable again', !after.open && !after.go && !after.cancel, after);
  await p.close();
}

check('no page errors', errors.length === 0, errors);
await browser.close();
console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
