// Checks the betting rules end to end with a fixed finishing order (?result=):
//   payouts (1st ×3, 2nd ×1.5, 3rd ×1.1, others lose), 4% of bets into the jackpot,
//   the Best Run jackpot paying out on a new record, history (1st counts, median place),
//   and open bets being refunded when the page is reloaded mid-round; then, through the panel itself, the
//   Correct result bet (picking a sequence, payout, no jackpot share), ×2, Rebet, Clear slip and Confirm bet (taps only fill the slip; the unconfirmed slip is dropped at close; Confirm pulses in the last 5 s); then the race
//   screen: a labelled column for each sequence, with the place each marble was picked for beside its row (following
//   the marble as the standings change), and times with two decimals; then the start: through betting the marbles wait
//   behind the ramp's bar in number order, once bets close they roll into their own slots with no hop, in place when
//   the countdown starts; the race's name tags show from the countdown, not over the roll.
// Usage: node tools/bet-test.mjs   (expects `npm run dev -- --port 5199`)
import { chromium } from 'playwright';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
// (the start screen is in the way of the clicks: off, as "Don't show this screen again" leaves it)
await page.addInitScript(() => localStorage.setItem('marble-derby-ui', JSON.stringify({ intro: false })));
const errs = []; page.on('pageerror', e => errs.push(e.message));
const order = 'sol,moss,jam,ember,riptide,obsidian,aurora';
let fails = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' — got ' + JSON.stringify(got)}`); if (!ok) fails++; };
const near = (a, b) => Math.abs(a - b) < 1e-6;

await page.goto('http://localhost:5199/?mode=local&ts=40&bettime=999');
await page.evaluate(() => { localStorage.clear(); });
await page.goto(`http://localhost:5199/?mode=local&ts=40&bettime=999&result=${order}`);
await page.waitForTimeout(800);

// round 1: bets on 1st, 2nd, 3rd and 4th; seed a slow record so this race's winning time beats it
const r1 = await page.evaluate(async () => {
  const g = __game;
  g.save.best = { time: 999, id: 'aurora', round: 0 };
  const bal0 = g.save.balance, jp0 = g.save.jackpot;
  g.placeBet('sol', 100); g.placeBet('moss', 100); g.placeBet('jam', 100); g.placeBet('ember', 50);
  const slipped = g.save.balance; g.confirmBets();
  const afterBets = g.save.balance;
  await g.prepared; g.closeBets();
  return { bal0, jp0, afterBets, slipped };
});
await page.waitForFunction(() => __game.phase === 'results', null, { timeout: 120000, polling: 250 });
const s1 = await page.evaluate(() => ({ bal: __game.save.balance, jp: __game.save.jackpot, set: __game.settlement, best: __game.save.best, stats: __game.save.stats }));
check('settled order is the drawn order', s1.set.order.join(',') === order, s1.set.order);
check('taps only fill the slip; the stakes are taken at Confirm', r1.slipped === r1.bal0 && r1.afterBets === r1.bal0 - 350, r1);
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
  const jp0 = g.save.jackpot; g.placeBet('aurora', 500); g.confirmBets();
  await g.prepared; g.closeBets();
  return { jp0 };
});
await page.waitForFunction(() => __game.phase === 'results', null, { timeout: 120000, polling: 250 });
const s2 = await page.evaluate(() => ({ jp: __game.save.jackpot, set: __game.settlement, rounds: __game.save.rounds.length }));
check('jackpot grows by 4% of bets when no record', near(s2.jp, r2.jp0 + 20) && !s2.set.jackpot, { jp: s2.jp, j: s2.set.jackpot });
check('two rounds in history', s2.rounds === 2, s2.rounds);

// open bets are refunded if the page reloads mid-round
const r3 = await page.evaluate(() => { const g = __game; g.newRound(); const b = g.save.balance; g.placeBet('moss', 50); g.confirmBets(); return { b }; });
await page.reload(); await page.waitForTimeout(800);
const s3 = await page.evaluate(() => __game.save.balance);
check('open bets refunded on reload', near(s3, r3.b), { before: r3.b, after: s3 });

// Correct result through the panel (the reload fixed the order again: sol, moss, jam, ...)
const btn = sel => page.$eval(sel, b => b.disabled);
const buttons = async () => ({ clear: await btn('#bet-actions .clear'), confirm: await btn('#bet-actions .confirm'), rebet: await btn('#bet-actions .rebet'), x2: await btn('#bet-actions .x2') });
const same = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), got);
const tap = id => page.click(`#balls .ball[data-id="${id}"]`);
const state = () => page.evaluate(() => ({ slip: { ...__game.betSlip.bets }, bets: __game.bets, bal: __game.save.balance }));
same('nothing on the slip: only Rebet (round 2 had a bet)', await buttons(), { clear: true, confirm: true, rebet: false, x2: true });
await page.evaluate(() => { __game.save.best = { time: 999, id: 'aurora', round: 0 }; __game.save.balance = 1000; });
await page.click('#bet-method [data-m="exact"]');
await tap('sol');
check('one pick is not enough', await btn('#slip .place'), null);
await tap('jam'); await tap('moss'); await tap('jam'); await tap('jam');   // taking jam out moves moss up; then jam goes last
same('picks are in tapping order', await page.evaluate(() => __game.picker.picks), ['sol', 'moss', 'jam']);
await page.click('#chips .chip[data-c="50"]'); await page.click('#chips .chip[data-c="10"]');
same('the picks survive a redraw', await page.$$eval('#balls .pos', els => els.map(e => e.closest('.ball').dataset.id + e.textContent)), ['moss2nd', 'sol1st', 'jam3rd']);
check('the slip shows the numbers and the multiplier', (await page.textContent('#slip')).includes('4 - 3 - 5 · ×101'), await page.textContent('#slip'));
await page.evaluate(() => { __game.save.balance = 5; });
await page.click('#slip .place');
same('Bet puts the sequence on the slip and clears the picks, taking nothing', { ...(await state()), picks: await page.evaluate(() => __game.picker.picks) }, { slip: { 'sol-moss-jam': 10 }, bets: {}, bal: 5, picks: [] });
check('Confirm is off when the slip is more than the balance', await btn('#bet-actions .confirm'), null);
check('Confirm shows the slip total', (await page.textContent('#bet-actions .confirm')).trim() === 'Confirm bet 10', await page.textContent('#bet-actions .confirm'));
await page.evaluate(() => { __game.save.balance = 1000; });
await tap('moss'); await tap('sol'); await page.click('#slip .place');
same('a second sequence joins the slip', await state(), { slip: { 'sol-moss-jam': 10, 'moss-sol': 10 }, bets: {}, bal: 1000 });
same('with a slip: Clear slip, Confirm and ×2 are on, Rebet is off', await buttons(), { clear: false, confirm: false, rebet: true, x2: false });
await page.click('#bet-actions .x2');
same('×2 doubles the slip only', await state(), { slip: { 'sol-moss-jam': 20, 'moss-sol': 20 }, bets: {}, bal: 1000 });
await page.click('#bet-actions .confirm');
same('Confirm bet takes the stakes and empties the slip', await state(), { slip: {}, bets: { 'sol-moss-jam': 20, 'moss-sol': 20 }, bal: 960 });
const r4 = await page.evaluate(async () => { const g = __game, jp0 = g.save.jackpot; g.placeBet('aurora', 10); await g.prepared; g.closeBets(); return { jp0, slip: { ...g.betSlip.bets } }; });
same('the unconfirmed slip is dropped at close', r4.slip, {});
await page.waitForFunction(() => __game.phase === 'results', null, { timeout: 120000, polling: 250 });
const s4 = await page.evaluate(() => ({ set: __game.settlement, bal: __game.save.balance, rows: [...document.querySelectorAll('#results .seq-row')].map(r => r.textContent.replace(/\s+/g, ' ').trim()) }));
check('the exact sequence pays ×101 and the wrong order nothing; the dropped slip cost nothing', near(s4.set.returned, 20 * 101) && s4.set.staked === 40 && near(s4.bal, 960 + 2020), s4);
check('a sequence does not share the Best Run jackpot', s4.set.jackpot?.paid === 0 && near(s4.set.jackpot.rolled, r4.jp0 + 40 * 0.04), s4.set.jackpot);
same('results list both sequences', s4.rows, ['4 - 3 - 5 ×101 +2,020', '3 - 4 −20']);

await page.evaluate(() => __game.newRound());
same('a new round starts with no picks, and Rebet on', { picks: await page.evaluate(() => __game.picker.picks), ...(await buttons()) }, { picks: [], clear: true, confirm: true, rebet: false, x2: true });
await page.click('#bet-actions .rebet');
same('Rebet fills the slip with the last bets, taking nothing', await state(), { slip: { 'sol-moss-jam': 20, 'moss-sol': 20 }, bets: {}, bal: 2980 });
same('Rebet is off while the slip has bets', await buttons(), { clear: false, confirm: false, rebet: true, x2: false });
await page.click('#bet-actions .confirm');
same('Confirm places the rebet', await state(), { slip: {}, bets: { 'sol-moss-jam': 20, 'moss-sol': 20 }, bal: 2940 });
await page.evaluate(() => { __game.betSlip.fill({ 'moss-sol': 20 }); __game.save.balance = 19; __game.picker.method = 'single'; __game.picker.reset(); });
await tap('sol');   // redraws the panel
await page.evaluate(() => { __game.save.balance = 19; });
await page.click('#chips .chip[data-c="10"]');   // redraws with the small balance
check('Confirm is off without the coins', await btn('#bet-actions .confirm'), null);
await page.evaluate(() => { __game.save.balance = 2940; });
await page.click('#chips .chip[data-c="10"]');
await page.click('#bet-actions .clear');
same('Clear slip empties the slip only: confirmed stakes stay', await state(), { slip: {}, bets: { 'sol-moss-jam': 20, 'moss-sol': 20 }, bal: 2940 });
const NOTE = "Correct result bets don't win the Best Run jackpot";
await page.click('#bet-method [data-m="exact"]');
const panel = () => page.$eval('#bet-panel', e => e.textContent);
check('Correct result says it does not win the jackpot', (await panel()).includes(NOTE), await panel());
await page.evaluate(() => __game.placeBet('moss-sol', 10));
await page.click('#bet-method [data-m="single"]');
check('Single does not, even with a sequence placed', !(await panel()).includes(NOTE), await panel());
await page.click('#bet-actions .clear');
await tap('moss');
same('Single still adds to the slip with one tap', (await state()).slip, { moss: 10 });
check('the tile shows the confirmed stake and the new one apart', await page.$eval('#balls [data-id="moss"] .stake', e => e.textContent.trim() === '10' && e.querySelector('.new') !== null), null);

// Confirm pulses in the last 5 s, when there is a slip
await page.goto('http://localhost:5199/?mode=local&ts=40&bettime=4');
await page.waitForFunction(() => window.__game && __game.phase === 'betting'); await page.waitForTimeout(500);
check('no pulse with an empty slip', await page.$eval('#bet-actions .confirm', e => !e.classList.contains('pulse')), null);
await page.evaluate(() => __game.placeBet('moss', 10)); await page.waitForTimeout(300);
check('Confirm pulses with a slip in the last 5 s', await page.$eval('#bet-actions .confirm', e => e.classList.contains('pulse')), null);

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

// the race screen. The race clock is stopped at the moments checked (goAt = null, then time is set) and the race
// never ends (duration), so that nothing here depends on how fast the page runs.
await page.goto(`http://localhost:5199/?mode=local&ts=1&bettime=999&result=${order}`);
await page.waitForFunction(() => window.__game);
const frames = n => page.evaluate(n => new Promise(done => { const f = () => (n-- ? requestAnimationFrame(f) : done()); f(); }), n);
// (fresh = false: bet in the round open now, the one ?result= fixed after the page loaded)
const raceWith = async (bets, fresh = true) => {
  await page.evaluate(async ([bets, fresh]) => { const g = __game; if (fresh) g.newRound(); g.save.balance = 1000; for (const [key, stake] of bets) g.placeBet(key, stake); g.confirmBets(); await g.prepared; g.closeBets(); }, [bets, fresh]);
  // (the race screen as the countdown shows it: once the roll is over)
  await page.waitForFunction(() => __game.race.state === 'countdown' && __game.race.time === 0 && !__game.race.rolling(), null, { timeout: 30000, polling: 'raf' });
  await frames(3);
};
const underWay = () => page.waitForFunction(() => { const r = __game.race; if (r.state !== 'racing') return false; r.goAt = null; r.time = 2; r.sim.duration = Infinity; return true; }, null, { timeout: 60000, polling: 'raf' });
const goTo = async t => { await page.evaluate(t => { __game.race.time = t; }, t); await frames(8); };   // (the standings are drawn again every few frames)
const finishOf = place => page.evaluate(place => __game.race.sim.st.map(s => s.time).sort((a, b) => a - b)[place - 1] + 0.001, place);
const timer = () => page.$eval('.race-timer', e => e.textContent);
// each column's sequence, read back from the screen: the numbers of the marbles whose rows have a place beside them, by place
const columns = () => page.$$eval('.seq-col', els => els.map(c => {
  const rows = [...document.querySelectorAll('.standings .st')];
  return [...c.querySelectorAll('span')].map((cell, i) => [+cell.textContent, rows[i].querySelector('.no').textContent]).filter(([place]) => place)
    .sort((a, b) => a[0] - b[0]).map(([, no]) => no).join(' ');
}));
// the cells that are not what they should be: beside each row, the place its marble has in that column's sequence, or nothing
const misplaced = seqs => page.evaluate(seqs => {
  const rows = [...document.querySelectorAll('.standings .st')].map(r => r.dataset.id), out = [];
  document.querySelectorAll('.seq-col').forEach((c, k) => {
    const cells = [...c.querySelectorAll('span')].map(e => e.textContent);
    if (cells.length !== rows.length) out.push(`B${k + 1}: ${cells.length} cells for ${rows.length} rows`);
    rows.forEach((id, i) => { const want = String(seqs[k].indexOf(id) + 1 || ''); if (cells[i] !== want) out.push(`B${k + 1} beside ${id}: "${cells[i]}", not "${want}"`); });
  });
  return out;
}, seqs);
const headers = () => page.$$eval('.seq-col', els => els.map(c => `${c.querySelector('b')?.textContent}, ${c.title}`));
const labels = n => [1, 2, 3].slice(0, n).map(i => `B${i}, Correct result bet ${i}`);
const meRows = () => page.$$eval('.standings .st.me', els => els.map(e => e.dataset.id));
const TWO = /^\d+\.\d\ds$/;
// what is wrong with the layout: columns over the rows, the timer or the camera button, or past their left edge; a cell
// not level with its rank's row; a header over something else, not above rank 1, red, or in the way of a tap; a row or the
// button that can't be tapped; the timer off screen
const faults = () => page.evaluate(() => {
  const box = e => e.getBoundingClientRect(), all = s => [...document.querySelectorAll(s)], out = [];
  const crosses = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const rows = all('.standings .st'), tops = all('.race-timer, .cam-btn:not([hidden])'), cols = all('.seq-col');
  if (!cols.length) out.push('no columns');
  for (const c of cols) {
    for (const e of [...rows, ...tops]) if (crosses(box(c), box(e))) out.push(`column over ${e.className}`);
    if (rows.some(r => box(r).right > box(c).left) || tops.some(t => box(t).left < box(c).right)) out.push('column not between the standings and the timer');
    const mid = e => box(e).top + box(e).height / 2;
    c.querySelectorAll('span').forEach((cell, i) => { if (Math.abs(mid(cell) - mid(rows[i])) > 0.5 || Math.abs(box(cell).height - box(rows[i]).height) > 0.5) out.push(`cell ${i + 1} not level`); });
    const head = c.querySelector('b');
    if (!head) { out.push('no header'); continue; }
    for (const e of [...rows, ...tops, document.getElementById('topbar'), ...c.querySelectorAll('span')]) if (crosses(box(head), box(e))) out.push(`header over ${e.id || e.className || 'a cell'}`);
    if (box(head).bottom > box(rows[0]).top || box(head).height < 8) out.push('header not above rank 1');
    if (getComputedStyle(head).backgroundColor === getComputedStyle(c.querySelector('span:not(:empty)')).backgroundColor) out.push('header as red as a pick');
    const at = document.elementFromPoint(box(head).left + box(head).width / 2, box(head).top + box(head).height / 2);
    if (c.contains(at)) out.push('header takes taps');
  }
  for (const e of [...rows, ...tops.filter(t => t.matches('button'))]) for (const f of [0.02, 0.5, 0.98]) {
    const r = box(e), at = document.elementFromPoint(r.left + r.width * f, r.top + r.height / 2);
    if (!at || !(e === at || e.contains(at))) out.push(`can't tap ${e.className} at ${f}`);
  }
  if (tops.some(t => box(t).right > innerWidth || box(t).bottom > innerHeight) || rows.some(r => box(r).left < 0 || box(r).bottom > innerHeight)) out.push('off screen');
  return out;
});

await raceWith([['moss-sol', 10], ['sol-moss-jam', 20], ['moss', 10]], false);   // finishing sol, moss, jam, ...
check('the timer starts at 0.00s', (await timer()) === '0.00s', await timer());
same('a column for each sequence, biggest stake first', await columns(), ['4 3 5', '3 4']);
same('each column has its header', await headers(), labels(2));
const SEQS = [['sol', 'moss', 'jam'], ['moss', 'sol']];
same('beside each marble, the place it was picked for', await misplaced(SEQS), []);
same("only the Single bet's row is red", await meRows(), ['moss']);
const reds = await page.evaluate(() => [...document.querySelectorAll('.seq-col span:not(:empty), .standings .st.me')].map(e => getComputedStyle(e).backgroundColor));
check("the cells are as red as a Single bet's row", reds.length === 6 && new Set(reds).size === 1, reds);
const blanks = await page.evaluate(() => [...document.querySelectorAll('.seq-col span:empty')].map(e => getComputedStyle(e).backgroundColor));
check('and a marble not in the bet has an empty cell, not red', blanks.length === 2 * 7 - 5 && blanks.every(c => c === 'rgba(0, 0, 0, 0)'), blanks);
same('the columns are between the standings and the timer', await faults(), []);
same('the camera button follows the Single bet', await page.evaluate(() => { document.querySelector('.cam-btn').click(); return __game.race.followId; }), 'moss');
await underWay();
check('off the gate the ramp and its legs are put away', await page.evaluate(() => { const T = __game.race.course.ramp; return !T.group.visible && !T.legs.visible; }), null);
const times = [];
const moved = [], orders = new Set();
for (const t of [0.5, 5, 12.346]) {
  await goTo(t); times.push(await timer());
  moved.push(...await misplaced(SEQS)); orders.add((await page.$$eval('.standings .st', els => els.map(e => e.dataset.id))).join());
}
check('the timer has two decimals while racing', JSON.stringify(times) === JSON.stringify(['0.50s', '5.00s', '12.35s']), times);
check('the places follow their marbles as the standings change', !moved.length && orders.size > 1, { moved, orders: [...orders] });
await goTo(await finishOf(3));
same("sol, moss, jam finished: Sol's row reads 1 and 2, Moss's 2 and 1, Jam's 3 and nothing", await page.$$eval('.seq-col', els => els.map(c => [...c.querySelectorAll('span')].slice(0, 3).map(e => e.textContent))), [['1', '2', '3'], ['2', '1', '']]);
same('and every other cell is beside its marble too', await misplaced(SEQS), []);
const finished = await page.$$eval('.standings .st.fin .t', els => els.map(e => e.textContent));
check("so do the finished rows' times", finished.length >= 3 && finished.every(t => TWO.test(t)), finished);

await raceWith([['moss', 10]]);
same('no sequences: no column', { cols: await columns(), me: await meRows() }, { cols: [], me: ['moss'] });
await underWay();

// the most the screen has to hold: the longest name bet on and followed, every row with its time, three columns
const long = 'sol-moss-jam-ember-riptide-obsidian-aurora', back = 'aurora-obsidian-riptide-ember-jam-moss-sol';
await raceWith([['obsidian', 10], ['sol-jam', 10], [back, 50], ['moss-sol', 10], [long, 50]]);
same('the three biggest stakes; equal stakes in the order bet', await columns(), ['7 6 2 1 5 3 4', '4 3 5 1 2 6 7', '4 5']);
same('with their headers', await headers(), labels(3));
same('beside their marbles', await misplaced([back, long, 'sol-jam'].map(k => k.split('-'))), []);
await page.evaluate(() => document.querySelector('.cam-btn').click());
await underWay();
for (const place of [0, 3, 7]) {
  if (place) await goTo(await finishOf(place));
  same(`${place} finished: still beside their marbles`, await misplaced([back, long, 'sol-jam'].map(k => k.split('-'))), []);
  for (const [width, height] of [[390, 800], [360, 640], [844, 390], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    await frames(3);
    same(`${place} finished, ${width}x${height}: the columns fit`, await faults(), []);
  }
}
await page.setViewportSize({ width: 390, height: 800 });
await raceWith([['jam-sol', 10]]);
same('a column on its own has its header too', { heads: await headers(), faults: await faults() }, { heads: labels(1), faults: [] });
same('a sequence alone: no red row, and the camera button follows its first marble', { me: await meRows(), id: await page.evaluate(() => { const b = document.querySelector('.cam-btn'); return b.hidden ? 'hidden' : (b.click(), __game.race.followId); }) }, { me: [], id: 'jam' });

// median place helper
const med = await page.evaluate(async () => { const m = await import('/src/save.js'); return [m.medianPlace([1, 0, 1]), m.medianPlace([0, 2, 1]), m.medianPlace([3, 0, 0, 0, 0, 0, 2])]; });
check('median place', JSON.stringify(med) === JSON.stringify([2, 2, 1]), med);

// The start (bettime=15): while bets are open every marble waits behind the ramp's bar, in number order, whatever the
// result; once they close the bar drops and each marble rolls straight into its own slot (the one its body starts
// from: body bi, slot bi). From bets closing to GO no marble moves more than 0.6 between frames (per 20th of a second:
// no hop, no jump), and when the countdown starts (the roll slot over) every marble is in its slot.
await page.setViewportSize({ width: 390, height: 844 });
await page.goto('http://localhost:5199/?mode=local&bettime=15');
await page.waitForFunction(() => window.__game?.race?.preview?.length);
const waiting = () => page.evaluate(async () => {
  const { waitSpot } = await import('/src/scenes/pour.js');
  const r = __game.race, n = r.lineup.length, T = r.course.ramp;
  return { phase: __game.phase, inOrder: r.preview.every((p, q) => p.def.id === r.lineup[q].id), off: Math.max(...r.preview.map((p, q) => p.mesh.position.distanceTo(waitSpot(r.course, n, q)))), barUp: T.bar.position.y === T.barY };
});
await page.waitForTimeout(2000);
const w2 = await waiting();
check('2 s into betting: every marble waits behind the bar, in number order, the bar up', w2.phase === 'betting' && w2.inOrder && w2.off < 1e-9 && w2.barUp, w2);
await page.waitForTimeout(10000);
const w12 = await waiting();
check('12 s into betting: still all behind the bar in number order', w12.phase === 'betting' && w12.inOrder && w12.off < 1e-9 && w12.barUp, w12);
// What of the race HUD is over a marble on screen: every element of it shown (the standings' rows, the timer and camera
// button, the caption while it shows, the name tags) whose box meets a marble's disk (its centre and radius, px).
const hudOver = `(() => {
  const r = __game.race, out = [], R = 0.2, v = { x: 0, y: 0 };
  if (!r.camera || !r.hud || r.hud.hidden) return out;
  const els = [...r.hud.querySelectorAll('.race-row .st, .race-row .race-top > *, .caption.show, .tags .tag')].filter(e => {
    for (let o = e; o && o !== r.hud; o = o.parentElement) { const cs = getComputedStyle(o); if (cs.display === 'none' || cs.visibility === 'hidden') return false; }
    return e.getBoundingClientRect().width > 0;
  });
  const meshes = r.marbles ? r.marbles.map(m => [m.def.no, m.mesh]) : r.preview.map(p => [p.def.no, p.mesh]);
  const right = r.camera.position.clone().set(1, 0, 0).applyQuaternion(r.camera.quaternion);
  for (const [no, mesh] of meshes) {
    if (!mesh.visible) continue;
    const c = mesh.position.clone().project(r.camera), e = mesh.position.clone().addScaledVector(right, R).project(r.camera);
    const x = (c.x + 1) / 2 * innerWidth, y = (1 - c.y) / 2 * innerHeight, rad = Math.abs(e.x - c.x) / 2 * innerWidth;
    if (c.z >= 1) continue;
    for (const el of els) { const b = el.getBoundingClientRect(); if (x + rad > b.left && x - rad < b.right && y + rad > b.top && y - rad < b.bottom) out.push(no + ' under ' + (el.className || el.tagName) + ' "' + el.textContent.trim().slice(0, 20) + '"'); }
  }
  return out;
})()`;
// every frame from just before bets close to GO; and, as the scene places the name tags (updateTags, each frame from
// play()), whether the roll still has the scene then and which tags it showed (a tag not shown: its marble's number
// and where the tag's point is on screen, NDC, as the scene works it out)
const { frames: roll, slot, planned, tagCalls } = await page.evaluate(hudOver => new Promise(done => {
  const r = __game.race, out = [], meshes = r.preview.map(p => p.mesh);   // (number order; each stand-in's mesh becomes its marble's)
  const tagCalls = [], place = r.updateTags;
  r.updateTags = function (rolling) {
    place.call(this, rolling);
    const hidden = this.marbles.filter(m => m.tag.style.display === 'none').map(m => { const q = m.mesh.position.clone(); q.y += 0.38; q.project(this.camera); return { no: m.def.no, x: +q.x.toFixed(3), y: +q.y.toFixed(3), z: +q.z.toFixed(4), finished: m.finished }; });
    tagCalls.push({ now: performance.now(), until: this.roll.until, state: this.state, rolling, shown: this.marbles.length - hidden.length, hidden });
  };
  let until = null, slot = null;
  const f = () => {
    const now = performance.now();
    const d = r.cam.pos.clone().sub(r.cam.target).normalize();   // (the camera's line of sight, reversed)
    out.push({ now, phase: __game.phase, state: r.state, s: r.rollS ?? null, until, dir: d.toArray(), over: until !== null && now < until ? eval(hudOver) : [], p: meshes.map(m => m.position.toArray()) });
    if (r.roll && until === null) until = r.roll.until;
    // the first frame of the countdown slot: where each marble is, against its slot
    if (until !== null && now >= until && !slot) slot = { now, until, off: r.marbles ? Math.max(...r.marbles.map(m => m.mesh.position.distanceTo(r.raceSim.slots[m.bi]))) : null };
    if (r.state === 'racing') { r.updateTags = place; done({ frames: out, slot, tagCalls, planned: r.roll && r.roll.castAt !== null ? r.roll.castAt - r.roll.at : null }); }
    else requestAnimationFrame(f);
  };
  f();
}), hudOver);
console.log(`(bets closed to the roll worked out and started: ${planned?.toFixed(0)} ms)`);
const D = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const frames2 = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
let jump = 0, jumpAt = null;
for (let k = 1; k < roll.length - 1; k++) {   // (the last frame is GO, where the race takes over)
  const dt = Math.max((roll[k].now - roll[k - 1].now) / 1000, 0.05);
  roll[k].p.forEach((p, i) => { const d = D(p, roll[k - 1].p[i]) * 0.05 / dt; if (d > jump) { jump = d; jumpAt = { k, i, s: roll[k].s } } });
}
check(`from bets closing to GO no marble moves more than 0.6 in a 20th of a second (${jump.toFixed(3)}, ${roll.length} frames)`, jump < 0.6 && roll.length > 20, { jump, jumpAt });
check('when the countdown starts every marble is in its own slot', slot && slot.off !== null && slot.off < 1e-4, slot);
check('the marbles rolled after bets closed (on the ramp, then in their slots)', roll.some(f => f.s !== null && f.s > 0.5 && f.s < 2), roll.map(f => f.s).filter((s, k) => k % 20 === 0));
// (judged as the scene placed them, not by this page's own clock: a frame's callbacks each read the clock, so at the
// countdown's start this one can be past it while the scene, a moment before, was not)
const rolled = tagCalls.filter(c => c.rolling), counted = tagCalls.filter(c => !c.rolling && c.state === 'countdown');
check(`no name tags over the marbles until the countdown starts (${rolled.filter(c => c.shown).length} of ${rolled.length} placings over the roll with tags)`, rolled.length > 10 && rolled.every(c => !c.shown), rolled.filter(c => c.shown).slice(0, 3));
check(`and from the countdown they are shown (${counted.filter(c => c.shown === 7).length} of ${counted.length} countdown placings with all 7; the first ${(counted[0]?.now - counted[0]?.until).toFixed(1)} ms after it starts)`,
  counted.length > 10 && counted.every(c => c.shown === 7) && counted[0].now >= counted[0].until && tagCalls.indexOf(counted[0]) === rolled.length, counted.filter(c => c.shown !== 7).slice(0, 3));
// as bets close the camera turns from the betting view (three-quarters) to the roll's (straight down the ramp): eased
// over many frames, no frame turning it by much
// (its heading: which way round the ramp it looks from, seen from above)
const heading = d => Math.atan2(d[0], d[2]) * 180 / Math.PI, turn = (a, b) => Math.abs(((a - b + 540) % 360) - 180);   // (the shorter way round)
const toCount = roll.filter(f => f.state !== 'racing' && (f.until === null || f.now < f.until));
let step = 0;
for (let k = 1; k < toCount.length; k++) step = Math.max(step, turn(heading(toCount[k].dir), heading(toCount[k - 1].dir)));
const swing = turn(heading(toCount.at(-1).dir), heading(toCount[0].dir));
check(`as bets close the camera eases round to the roll's view (${swing.toFixed(1)}° round in all, at most ${step.toFixed(1)}° in a frame)`, swing > 13 && step <= 0.4 * swing, { swing, step });
const covered = roll.filter(f => f.over.length);
check(`nothing of the race HUD is over a marble from bets closing to the countdown (${roll.filter(f => f.until !== null && f.now < f.until).length} frames)`, !covered.length, covered.slice(0, 3).map(f => ({ s: f.s, over: f.over })));
check('off the gate the ramp is put away', await page.evaluate(() => !__game.race.course.ramp.group.visible), null);

// (A page that comes to the roll part-way: tools/remote-test.mjs joins a server room's roll with a real page.)

// The same in landscape and on a desktop: from bets closing to the countdown nothing of the race HUD is over a marble.
for (const [width, height] of [[844, 390], [1280, 800]]) {
  await page.setViewportSize({ width, height });
  await page.goto('http://localhost:5199/?mode=local&bettime=6');
  await page.waitForFunction(() => window.__game?.race?.preview?.length);
  const seen = await page.evaluate(hudOver => new Promise(done => {
    const r = __game.race, out = [];
    const f = () => {
      if (r.roll && performance.now() >= r.roll.until) return done(out);
      if (r.roll) out.push({ s: r.rollS ?? null, over: eval(hudOver) });
      requestAnimationFrame(f);
    };
    f();
  }), hudOver);
  const over = seen.filter(f => f.over.length);
  check(`${width}x${height}: nothing of the race HUD is over a marble from bets closing to the countdown (${seen.length} frames)`, seen.length > 10 && !over.length, over.slice(0, 3));
}

console.log(fails ? `${fails} check(s) failed` : 'all checks passed', errs.length ? errs : '');
await browser.close();
process.exit(fails ? 1 : 0);
