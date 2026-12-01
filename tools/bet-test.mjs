// Checks the betting rules end to end with a fixed finishing order (?result=):
//   payouts (1st ×3, 2nd ×1.5, 3rd ×1.1, others lose), 4% of bets into the jackpot,
//   the Best Run jackpot paying out on a new record, history (1st counts, median place),
//   and open bets being refunded when the page is reloaded mid-round.
// Usage: node tools/bet-test.mjs   (expects `npm run dev -- --port 5199`)
import { chromium } from 'playwright';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
const errs = []; page.on('pageerror', e => errs.push(e.message));
const order = 'sol,moss,jam,ember,riptide,obsidian,aurora';
let fails = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' — got ' + JSON.stringify(got)}`); if (!ok) fails++; };
const near = (a, b) => Math.abs(a - b) < 1e-6;

await page.goto('http://localhost:5199/ball-race?mode=local&ts=40&bettime=999');
await page.evaluate(() => { localStorage.clear(); });
await page.goto(`http://localhost:5199/ball-race?mode=local&ts=40&bettime=999&result=${order}`);
await page.waitForTimeout(800);

// round 1: bets on 1st, 2nd, 3rd and 4th; seed a slow record so this race's winning time beats it
const r1 = await page.evaluate(async () => {
  const g = __game;
  g.save.best = { time: 999, id: 'aurora', round: 0 };
  const bal0 = g.save.balance, jp0 = g.save.jackpot;
  g.placeBet('sol', 100); g.placeBet('moss', 100); g.placeBet('jam', 100); g.placeBet('ember', 50);
  const afterBets = g.save.balance;
  await g.prepared; g.closeBets();
  return { bal0, jp0, afterBets };
});
await page.waitForFunction(() => __game.phase === 'results', null, { timeout: 120000, polling: 250 });
const s1 = await page.evaluate(() => ({ bal: __game.save.balance, jp: __game.save.jackpot, set: __game.settlement, best: __game.save.best, stats: __game.save.stats }));
check('settled order is the drawn order', s1.set.order.join(',') === order, s1.set.order);
check('stakes taken when placed', r1.afterBets === r1.bal0 - 350, r1.afterBets);
const jpBefore = r1.jp0 + 350 * 0.04;   // 4% of this round's bets went in before the race
const expectRet = 100 * 3 + 100 * 1.5 + 100 * 1.1 + 0 + jpBefore;   // + the jackpot: new record, and we backed the winner
check('payouts ×3 / ×1.5 / ×1.1 / lose, plus jackpot', near(s1.set.returned, expectRet), s1.set.returned);
check('balance after settlement', near(s1.bal, r1.bal0 - 350 + expectRet), s1.bal);
check('jackpot paid and reset to 200', near(s1.jp, 200) && s1.set.jackpot?.paid > 0, { jp: s1.jp, j: s1.set.jackpot });
check('new record stored', s1.best.id === 'sol' && s1.best.time < 999, s1.best);
check('history: sol has one 1st place', s1.stats.sol.places[0] === 1 && s1.stats.moss.places[1] === 1, s1.stats);

// round 2 (random order): bet only on a marble that cannot... just check the jackpot grows by 4% and a record not beaten keeps it
const r2 = await page.evaluate(async () => {
  const g = __game; g.newRound();
  g.save.best = { time: 0.01, id: 'aurora', round: 0 };   // unbeatable record
  const jp0 = g.save.jackpot; g.placeBet('aurora', 500);
  await g.prepared; g.closeBets();
  return { jp0 };
});
await page.waitForFunction(() => __game.phase === 'results', null, { timeout: 120000, polling: 250 });
const s2 = await page.evaluate(() => ({ jp: __game.save.jackpot, set: __game.settlement, rounds: __game.save.rounds.length }));
check('jackpot grows by 4% of bets when no record', near(s2.jp, r2.jp0 + 20) && !s2.set.jackpot, { jp: s2.jp, j: s2.set.jackpot });
check('two rounds in history', s2.rounds === 2, s2.rounds);

// open bets are refunded if the page reloads mid-round
const r3 = await page.evaluate(() => { const g = __game; g.newRound(); const b = g.save.balance; g.placeBet('moss', 50); return { b }; });
await page.reload(); await page.waitForTimeout(800);
const s3 = await page.evaluate(() => __game.save.balance);
check('open bets refunded on reload', near(s3, r3.b), { before: r3.b, after: s3 });

// median place helper
const med = await page.evaluate(async () => { const m = await import('/src/save.js'); return [m.medianPlace([1, 0, 1]), m.medianPlace([0, 2, 1]), m.medianPlace([3, 0, 0, 0, 0, 0, 2])]; });
check('median place', JSON.stringify(med) === JSON.stringify([2, 2, 1]), med);

console.log(fails ? `${fails} check(s) failed` : 'all checks passed', errs.length ? errs : '');
await browser.close();
process.exit(fails ? 1 : 0);
