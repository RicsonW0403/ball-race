// End-to-end check of Neon Auth in a real browser against a running server with a real Neon Auth branch.
// Players: guest → create an account (the guest's coins move to it) → reload (still signed in, same
// wallet) → the old guest token is dead → a bet with the account (if the rooms are running here) →
// sign out (a new guest) → sign in again (same wallet).
// Admin portal: an email on the team but not verified is asked for the emailed code, and no session
// starts. (The verified path needs a real inbox; tests/admin.test.ts covers it with a stand-in.)
//
// Usage: node tools/account-e2e.mjs <base url> [admin-email-on-team]
// Accounts it creates use @example.com addresses (reserved, never delivered): list them afterwards
// with `neon neon-auth user list`.
import { chromium } from 'playwright';

const base = (process.argv[2] || 'http://localhost:8799').replace(/\/$/, '');
const adminEmail = process.argv[3];
const stamp = Date.now().toString(36);
const playerEmail = `e2e-player-${stamp}@example.com`;
const password = `e2e-pass-${stamp}-x9`;
let failed = 0;
const check = (ok, what, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${extra ? `  (${extra})` : ''}`); if (!ok) failed++; };

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
// The page keeps the server's real CSP (so a connect-src that blocks Neon Auth fails here). Waits poll with
// page.evaluate, which the CSP allows, instead of waitForFunction, which needs eval.
const ctx = await browser.newContext({ viewport: { width: 420, height: 800 } });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', e => errs.push(e.message));

async function waitFor(p, fn, arg, timeout = 30_000) {
  const until = Date.now() + timeout;
  for (;;) {
    if (await p.evaluate(fn, arg).catch(() => false)) return;
    if (Date.now() > until) throw new Error(`timed out waiting for ${fn}`);
    await new Promise(r => setTimeout(r, 200));
  }
}
const game = () => page.evaluate(() => ({ account: window.__game?.account ?? null, player: window.__game?.player ?? null, token: localStorage.getItem('marble-derby-player') }));
async function openGame() {
  await page.goto(base + '/ball-race');
  await waitFor(page, () => window.__game?.player);
}
async function submitAccount(fields) {
  for (const [name, value] of Object.entries(fields)) await page.fill(`#account form [name=${name}]`, value);
  await page.click('#account form button[type=submit]');
  await waitFor(page, () => {
    const t = document.querySelector('#account .body')?.textContent || '';
    return /Signed in as/.test(t) || !document.querySelector('#account .err')?.hidden;
  });
  return page.textContent('#account .body');
}

console.log(`server ${base}\nplayer ${playerEmail}`);
const status = await (await fetch(base + '/api/status')).json();
check(Boolean(status.auth), 'the server reports a Neon Auth URL', status.auth);
const csp = (await fetch(base + '/ball-race')).headers.get('content-security-policy');
check(!csp || new RegExp(`connect-src [^;]*${new URL(status.auth).origin.replace(/\./g, '\\.')}`).test(csp), "the page's CSP lets it call Neon Auth", csp ? csp.match(/connect-src[^;]*/)[0] : 'no CSP');

// ---- players ----
await openGame();
const guest = await game();
check(!guest.account && guest.player && guest.token, 'starts as a guest', `${guest.player?.id} balance ${guest.player?.balance}`);
check(await page.isVisible('#acct-btn'), 'the account button is shown');

await page.click('#acct-btn');
await page.click('#account [data-go=signup]');
let text = await submitAccount({ email: playerEmail, name: 'E2E Player', password });
let g = await game();
check(/Your coins are now on your account/.test(text), 'creating an account moves the guest coins to it', text.slice(0, 80));
check(g.account?.email === playerEmail && g.player?.id === guest.player.id && g.player?.balance === guest.player.balance, 'same wallet and balance after sign-up', `${g.player?.id} ${g.player?.balance}`);
check(g.token === null, 'the guest token is dropped from this browser');
const dead = await fetch(base + '/api/game/me', { headers: { 'x-player-token': guest.token } });
check(dead.status === 401, 'the old guest token no longer opens the wallet', `HTTP ${dead.status}`);

await page.reload();
await waitFor(page, () => window.__game?.player);
g = await game();
check(g.account?.email === playerEmail && g.player?.id === guest.player.id, 'still signed in after a reload, same wallet', JSON.stringify(g.account));

if (status.engine === 'running') {
  const rooms = (await (await fetch(base + '/api/game/rooms')).json()).rooms;
  const room = rooms[0];
  await page.evaluate(id => window.__game.enterRoom(id), room.id);
  await waitFor(page, () => window.__game.view?.round?.phase === 'betting', null, 60_000);
  const before = (await game()).player.balance;
  await page.evaluate(() => window.__game.placeBet(window.__game.view.round.rules.field[0]));
  const after = await page.evaluate(() => ({ balance: window.__game.player.balance, bets: window.__game.round.bets }));
  check(after.balance < before && Object.keys(after.bets).length === 1, 'a bet as the signed-in account is taken from its wallet', `${before} → ${after.balance} ${JSON.stringify(after.bets)}`);
  await page.evaluate(() => window.__game.clearBets());
  check((await game()).player.balance === before, 'taking the bet back refunds it');
  await page.evaluate(() => window.__game.showLobby());
} else {
  console.log(`SKIP bet as the account (the rooms run elsewhere: engine ${status.engine})`);
}

await page.evaluate(() => window.__game.signOut());
await waitFor(page, () => window.__game.account === null && window.__game.player);
g = await game();
check(!g.account && g.player.id !== guest.player.id && g.token, 'signing out leaves a new guest wallet, not the account', g.player.id);

await page.click('#acct-btn');
text = await submitAccount({ email: playerEmail, password });
g = await game();
check(/Welcome back/.test(text) && g.player?.id === guest.player.id, 'signing in again opens the same account wallet', g.player?.id);

await page.evaluate(() => window.__game.signOut());
await page.click('#acct-btn');
text = await submitAccount({ email: playerEmail, password: 'wrong-password-1' });
check(!(await page.isHidden('#account .err')) && !(await game()).account, 'a wrong password shows an error and stays signed out', (await page.textContent('#account .err')).trim());
text = await submitAccount({ email: playerEmail, password });
check(/Welcome back/.test(text), 'signs in again');

// ---- admin portal ----
if (adminEmail) {
  const admin = await ctx.newPage();
  admin.on('pageerror', e => errs.push(e.message));
  await admin.goto(base + '/admin');
  await admin.waitForSelector('form input[type=email]', { timeout: 30_000 });
  await admin.click('text=Create an account');
  await admin.fill('input[type=email]', adminEmail);
  await admin.fill('input[type=password]', password);
  await admin.click('button[type=submit]');
  // (the email must not have a Neon Auth account yet: use a new team email on each run)
  await waitFor(admin, () => /Verify your email/.test(document.body.innerText) || Boolean(document.querySelector('.login .error'))).catch(async () => {
    throw new Error(`admin sign-up: no code screen or error; page says: ${(await admin.textContent('body')).replace(/\s+/g, ' ').slice(0, 300)}`);
  });
  if (await admin.isVisible('.login .error')) throw new Error(`admin sign-up failed: ${await admin.textContent('.login .error')}`);
  const info = await admin.textContent('.login');
  check(/We emailed a code to/.test(info), 'an unverified admin email is asked for the emailed code', adminEmail);
  const s = await (await admin.request.get(base + '/api/admin/session')).json();
  check(s.admin === null, 'and no admin session starts before the email is verified');
  const res = await admin.evaluate(async () => (await fetch('/api/admin/overview')).status);
  check(res === 401, 'admin routes stay closed', `HTTP ${res}`);
  // the emailed codes can't be read here, but a wrong one must come back from Neon Auth as an error
  await admin.fill('input[autocomplete=one-time-code]', '000000');
  await admin.click('button[type=submit]');
  await admin.waitForSelector('.error', { timeout: 30_000 });
  check(true, 'a wrong email code is refused by Neon Auth', (await admin.textContent('.error')).trim());
  // forgot password: Neon Auth emails a code, then a wrong code is refused
  await admin.click('text=Back to sign in');
  await admin.click('text=Forgot password');
  await admin.click('button[type=submit]');
  await admin.waitForSelector('text=Choose a new password', { timeout: 30_000 });
  check(/we emailed it a code/.test(await admin.textContent('.login')), 'forgot password asks Neon Auth to email a reset code');
  await admin.fill('input[autocomplete=one-time-code]', '000000');
  await admin.fill('input[type=password]', 'another-pass-123');
  await admin.click('button[type=submit]');
  await admin.waitForSelector('.error', { timeout: 30_000 });
  check(true, 'a wrong reset code is refused by Neon Auth', (await admin.textContent('.error')).trim());
  await admin.close();
  // a player who is signed in and opens /admin is not emailed a code or shown an error
  const peek = await ctx.newPage();
  await peek.goto(base + '/admin');
  await peek.waitForSelector('form input[type=email]', { timeout: 30_000 });
  await new Promise(r => setTimeout(r, 2500));
  check(!(await peek.isVisible('text=Verify your email')) && !(await peek.isVisible('.error')), 'opening /admin while signed in as a player stays quiet');
  await peek.close();
}

check(errs.length === 0, 'no page errors', errs.join(' | '));
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
await browser.close();
process.exit(failed ? 1 : 0);
