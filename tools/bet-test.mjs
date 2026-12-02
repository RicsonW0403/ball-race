// Checks the betting rules end to end with a fixed finishing order (?result=):
//   payouts (1st ×3, 2nd ×1.5, 3rd ×1.1, others lose), 4% of bets into the jackpot,
//   the Best Run jackpot paying out on a new record, history (1st counts, median place),
//   and open bets being refunded when the page is reloaded mid-round; then, through the panel itself, the
//   Correct result bet (picking a sequence, payout, no jackpot share), ×2, Rebet and Cancel bet.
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

// Correct result through the panel (the reload fixed the order again: sol, moss, jam, ...)
const btn = sel => page.$eval(sel, b => b.disabled);
const buttons = async () => ({ cancel: await btn('#bet-actions .cancel'), rebet: await btn('#bet-actions .rebet'), x2: await btn('#bet-actions .x2') });
const same = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), got);
const tap = id => page.click(`#balls .ball[data-id="${id}"]`);
same('nothing bet yet: only Rebet (round 2 had a bet)', await buttons(), { cancel: true, rebet: false, x2: true });
await page.evaluate(() => { __game.save.best = { time: 999, id: 'aurora', round: 0 }; __game.save.balance = 1000; });
await page.click('#bet-method [data-m="exact"]');
await tap('sol');
check('one pick is not enough', await btn('#slip .place'), null);
await tap('jam'); await tap('moss'); await tap('jam'); await tap('jam');   // taking jam out moves moss up; then jam goes last
same('picks are in tapping order', await page.evaluate(() => __game.slip.picks), ['sol', 'moss', 'jam']);
await page.click('#chips .chip[data-c="50"]'); await page.click('#chips .chip[data-c="10"]');
same('the picks survive a redraw', await page.$$eval('#balls .pos', els => els.map(e => e.closest('.ball').dataset.id + e.textContent)), ['moss2nd', 'sol1st', 'jam3rd']);
check('the slip shows the numbers and the multiplier', (await page.textContent('#slip')).includes('4 - 3 - 5 · ×101'), await page.textContent('#slip'));
await page.click('#slip .place');
await tap('jam'); await tap('sol'); await tap('sol');                       // now moss, sol
await page.click('#slip .place');
same('two sequences placed', await page.evaluate(() => ({ bets: __game.bets, bal: __game.save.balance })), { bets: { 'sol-moss-jam': 10, 'moss-sol': 10 }, bal: 980 });
same('with bets: Cancel bet and ×2 are on', await buttons(), { cancel: false, rebet: true, x2: false });
await page.click('#bet-actions .x2');
same('×2 doubles every stake', await page.evaluate(() => ({ bets: __game.bets, bal: __game.save.balance })), { bets: { 'sol-moss-jam': 20, 'moss-sol': 20 }, bal: 960 });
const r4 = await page.evaluate(async () => { const g = __game, jp0 = g.save.jackpot; await g.prepared; g.closeBets(); return { jp0 }; });
await page.waitForFunction(() => __game.phase === 'results', null, { timeout: 120000, polling: 250 });
const s4 = await page.evaluate(() => ({ set: __game.settlement, bal: __game.save.balance, rows: [...document.querySelectorAll('#results .seq-row')].map(r => r.textContent.replace(/\s+/g, ' ').trim()) }));
check('the exact sequence pays ×101 and the wrong order nothing', near(s4.set.returned, 20 * 101) && near(s4.bal, 960 + 2020), s4);
check('a sequence does not share the Best Run jackpot', s4.set.jackpot?.paid === 0 && near(s4.set.jackpot.rolled, r4.jp0 + 40 * 0.04), s4.set.jackpot);
same('results list both sequences', s4.rows, ['4 - 3 - 5 ×101 +2,020', '3 - 4 −20']);

await page.evaluate(() => __game.newRound());
same('a new round starts with no picks, and Rebet on', { picks: await page.evaluate(() => __game.slip.picks), ...(await buttons()) }, { picks: [], cancel: true, rebet: false, x2: true });
await page.click('#bet-actions .rebet');
same('Rebet places the last bets again', await page.evaluate(() => ({ bets: __game.bets, bal: __game.save.balance })), { bets: { 'sol-moss-jam': 20, 'moss-sol': 20 }, bal: 2940 });
same('Rebet works once', { ...(await buttons()), again: await page.evaluate(() => { __game.rebet(); return __game.save.balance; }) }, { cancel: false, rebet: true, x2: false, again: 2940 });
await page.evaluate(() => { __game.save.balance = 39; });
check('×2 does nothing without the coins', await page.evaluate(() => { __game.doubleBets(); return __game.bets['moss-sol'] === 20 && __game.save.balance === 39; }), null);
await page.evaluate(() => { __game.save.balance = 2940; });
await tap('sol');
await page.click('#bet-actions .cancel');
same('Cancel bet takes everything back and empties the picks', await page.evaluate(() => ({ bets: __game.bets, bal: __game.save.balance, picks: __game.slip.picks })), { bets: {}, bal: 2980, picks: [] });
await page.click('#bet-method [data-m="single"]');
await tap('moss');
same('Single still bets with one tap', await page.evaluate(() => __game.bets), { moss: 10 });

// on a landscape phone too, every control can be reached (the sheet may scroll)
for (const [width, height] of [[844, 390], [667, 375], [390, 667]]) for (const m of ['exact', 'single']) {
  await page.setViewportSize({ width, height });
  await page.click(`#bet-method [data-m="${m}"]`);
  const lost = await page.evaluate(() => [...document.querySelectorAll('#bet-method button, #slip .place, #balls .ball, .chip, .act')].filter(e => {
    e.scrollIntoView({ block: 'nearest' });
    const r = e.getBoundingClientRect(), t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return r.top < 0 || r.bottom > innerHeight + 1 || r.right > innerWidth + 1 || !(t === e || e.contains(t));
  }).map(e => e.textContent.trim().slice(0, 12)));
  check(`${width}x${height} ${m}: every control is reachable`, !lost.length, lost);
}
await page.setViewportSize({ width: 390, height: 800 });

// median place helper
const med = await page.evaluate(async () => { const m = await import('/src/save.js'); return [m.medianPlace([1, 0, 1]), m.medianPlace([0, 2, 1]), m.medianPlace([3, 0, 0, 0, 0, 0, 2])]; });
check('median place', JSON.stringify(med) === JSON.stringify([2, 2, 1]), med);

console.log(fails ? `${fails} check(s) failed` : 'all checks passed', errs.length ? errs : '');
await browser.close();
process.exit(fails ? 1 : 0);
