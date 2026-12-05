// Local mode: the whole room runs in this browser with demo coins saved in localStorage.
// Used when no game server is configured (and by the local test tools).
import { FIELD, fieldById } from './data.js';
import { save, persist, resetSave, medianPlace, START_BALANCE, JACKPOT_BASE } from './save.js';
import { anim, clearTweens } from './anim.js';
import { sfx } from './sfx.js';
import { MODULE_INFO, SHUFFLE_MODULES } from './track.js';
import { payoutPct, selectionKey, picksOf } from '../server/bets.ts';
import { drawCourse, raceFits, RACE, TRACKS } from './sim/core.js';
import { rollSlot } from '../server/roll.ts';
import { race, $, onTick, ordinal, sum, renderTop as drawTop, renderBetPanel as drawBetPanel, renderBetClock, showBetPanel, showWait,
  renderResults as drawResults, slip, marblesOf, singlesOf, sequencesOf, hideResults, setNextIn, flashBalance, wireChrome } from './app.js';

const params = new URLSearchParams(location.search);
export const BET_SECONDS = +(params.get('bettime') || 15);
const RESULT_SECONDS = 7;
const COUNTDOWN_SECONDS = 2.5;   // from the end of the roll slot (ROLL_SECONDS after bets close, or after the race is ready) to GO
const PAYOUT = [3, 1.5, 1.1];            // stake multiplier returned for a 1st, 2nd, 3rd place finish; 4th–7th lose
const EXACT_PAYOUT = [20, 101, 363, 999, 2000, 4000];   // Correct result: 2, 3 ... 7 marbles in exact order
const multiplier = (key, order) => payoutPct(key, order, { payouts_pct: PAYOUT, exact_payouts_pct: EXACT_PAYOUT });   // (in multipliers here)
const JACKPOT_RATE = 0.04;                // share of every bet added to the Best Run jackpot
const CHIPS = [10, 50, 100, 500];
const ROOM = 'Room 1';

const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// phase: 'betting' (window open) -> 'starting' (bets locked, waiting for the race to be ready) -> 'racing' -> 'results'
const round = { n: 0, phase: null, result: null, bets: {}, openedAt: 0, endsAt: 0, prepared: null, ready: false, settlement: null };
let chip = CHIPS[0];
const urlResult = params.get('result')?.split(',').map(s => s.trim()).filter(id => fieldById[id]);

function newRound() {
  round.n = save.round + 1;
  // The finishing order is drawn now, before any bet is placed; the race is only its animation.
  // (?result=ember,moss,... fixes the first round's order, for testing)
  const useUrl = urlResult?.length === FIELD.length && new Set(urlResult).size === FIELD.length && !newRound.usedUrl;
  round.result = useUrl ? (newRound.usedUrl = true, [...urlResult]) : shuffle(FIELD.map(d => d.id));
  round.bets = {};
  slip.reset();
  round.settlement = null;
  round.ready = false;
  // the course: a random seed and a module order for the track (?track=short|medium|long, default long; or
  // ?modules=N for the course from before tracks). ?course=spiral,x,snake,... fixes modules by position, for testing.
  // Like the server, a route is only used once its race is known to finish inside the track's time window.
  const forced = (params.get('course') || '').split(',');
  const track = params.get('modules') ? null : (TRACKS[params.get('track')] ? params.get('track') : 'long');
  const mine = round.n;
  round.openedAt = performance.now();   // the betting window opens now
  round.prepared = (async () => {
    for (let i = 0; ; i++) {
      const order = drawCourse(Math.random, { modules: +(params.get('modules') || RACE.modules), track }).map((k, j) => SHUFFLE_MODULES.includes(forced[j]) ? forced[j] : k);
      const ok = await race.prepare({ lineup: FIELD, seed: (Math.random() * 2 ** 32) >>> 0, order, track });
      if (!ok || round.n !== mine) return false;
      if (forced.some(k => SHUFFLE_MODULES.includes(k)) || i >= 7 || raceFits(race.sim.st.map(s => s.time), track)) return true;
    }
  })();
  round.prepared.then(ok => { if (ok) round.ready = true; });
  round.phase = 'betting';
  round.endsAt = round.openedAt + BET_SECONDS * 1000;
  race.hud.hidden = true; race.hud.innerHTML = '';
  hideResults();
  showBetPanel(true);
  renderBetPanel();
  renderTop();
}

onTick(() => {
  if (round.phase !== 'betting') return;
  const left = (round.endsAt - performance.now()) / 1000;
  renderBetClock(left, BET_SECONDS);
  if (left <= 0) closeBets();
});

async function closeBets() {
  if (round.phase !== 'betting') return;
  round.phase = 'starting';
  // the roll slot: the marbles roll into their places in it once the race is cast; it starts as bets close, or once the
  // race is ready if that is later (rollSlot), and lasts ROLL_SECONDS
  const closedAt = performance.now();
  showBetPanel(false);
  // 4% of every bet feeds the Best Run jackpot
  save.jackpot += sum(round.bets) * JACKPOT_RATE;
  persist();
  renderTop();
  if (!round.ready) showWait('Setting up the race…');
  const ok = await round.prepared;
  showWait(null);
  if (!ok || round.phase !== 'starting') return;
  // the race is cast, then the roll slot opens: from bets closing or from now, whichever is later, so the stand-ins on
  // screen (those of the course as finally staged: preparing may stage it again) become the marbles and roll in full
  // from the bar at the roll's own pace; the countdown follows the slot
  race.cast(round.result);
  const { at, until, goAt } = rollSlot(closedAt, performance.now(), COUNTDOWN_SECONDS);
  race.close({ at, until, goAt });
  logResult();
  round.phase = 'racing';
  race.play({ picks: singlesOf(round.bets), follow: marblesOf(round.bets)[0], sequences: sequencesOf(round.bets), goAt, onDone: settle });
}

// Print the finishing order to the console before the race is shown, as proof it is decided up front.
function logResult() {
  const lines = round.result.map((id, i) => `  ${ordinal(i + 1).padEnd(4)} #${fieldById[id].no} ${fieldById[id].name}${round.bets[id] ? `  ← bet ${round.bets[id]}` : ''}`);
  console.log([`[Marble Derby] ${ROOM}, round ${round.n}: result decided before the start`, ...lines,
    `  Course: ${race.course.levels.map(lv => lv.map(m => MODULE_INFO[m].name).join(' → ')).join(' ↩ ')}`].join('\n'));
}

// The stakes of some bets (key -> coins) move from the balance into the round.
function take(bets) {
  if (round.phase !== 'betting') return false;
  if (save.balance < sum(bets)) { flashBalance(); return false; }
  save.balance -= sum(bets);
  for (const [key, stake] of Object.entries(bets)) round.bets[key] = (round.bets[key] || 0) + stake;
  save.pending = { bets: round.bets };
  persist();
  sfx.chip();
  renderBetPanel(); renderTop();
  return true;
}

// key: a marble, or a sequence (see server/bets.ts)
const placeBet = (key, amount = chip) => Boolean(selectionKey(picksOf(String(key)), FIELD.map(d => d.id))) && take({ [key]: amount });
// once the sequence is bet, the picks start again from 1st (a refused bet keeps them, to try again)
const placeExact = () => {
  if (!slip.key() || !take({ [slip.key()]: chip })) return false;
  slip.reset();
  renderBetPanel();
  return true;
};
const doubleBets = () => sum(round.bets) > 0 && take({ ...round.bets });
const rebet = () => !sum(round.bets) && sum(save.lastBets) > 0 && take(save.lastBets);

function clearBets() {
  if (round.phase !== 'betting') return;
  save.balance += sum(round.bets);
  round.bets = {};
  slip.reset();
  save.pending = null;
  persist();
  sfx.click();
  renderBetPanel(); renderTop();
}

function settle({ ranking }) {
  round.phase = 'results';
  const order = ranking.map(r => r.def.id);
  const winner = ranking[0];
  const staked = sum(round.bets);
  // each bet returns stake × its multiplier: a marble's for where it finished, a sequence's if it came in
  let returned = Object.entries(round.bets).reduce((a, [key, stake]) => a + stake * multiplier(key, order), 0);

  // Best Run: a new fastest winning time pays the jackpot, shared by stake among the Single bets on the winner
  // (in this single-player room that is just you, if you did). The first race only sets the record.
  let jackpot = null;
  const t = winner.time;
  if (t != null && (!save.best || t < save.best.time)) {
    const prev = save.best;
    save.best = { time: t, id: winner.def.id, round: round.n };
    if (prev) {
      if (round.bets[winner.def.id]) {
        jackpot = { paid: save.jackpot, mine: save.jackpot, backers: 1, time: t, prev: prev.time };
        returned += save.jackpot;
        save.jackpot = JACKPOT_BASE;
      } else jackpot = { paid: 0, rolled: save.jackpot, time: t, prev: prev.time };
    } else jackpot = { first: true, time: t };
  }

  save.balance += returned;
  save.round = round.n;
  for (const [i, id] of order.entries()) (save.stats[id] ||= { places: Array(FIELD.length).fill(0) }).places[i]++;
  save.rounds.unshift({ n: round.n, order, time: t, net: returned - staked, staked, jackpot: !!jackpot?.paid });
  save.rounds.length = Math.min(save.rounds.length, 30);
  if (staked) save.lastBets = { ...round.bets };
  save.pending = null;
  persist();

  round.settlement = { order, ranking, staked, returned, jackpot };
  if (jackpot?.paid) sfx.jackpot(); else if (returned > 0) sfx.win();
  drawResults({ order, timeOf: Object.fromEntries(ranking.map(r => [r.def.id, r.time])), bets: round.bets, payouts: PAYOUT, exactPayouts: EXACT_PAYOUT,
    staked, returned, nextIn: RESULT_SECONDS, jackpot });
  renderTop();
  race.hud.hidden = true;   // the results panel lists the full order; the race HUD would sit on top of it
  round.nextAt = performance.now() + RESULT_SECONDS * 1000;
  const tick = () => {
    if (round.phase !== 'results') return;
    const left = (round.nextAt - performance.now()) / 1000;
    setNextIn(left);
    if (left <= 0) newRound(); else setTimeout(tick, 250);
  };
  tick();
}

function stats() {
  return Object.fromEntries(FIELD.map(d => {
    const s = save.stats[d.id];
    return [d.id, { firsts: s?.places[0] || 0, n: s ? sum(s.places) : 0, median: s ? medianPlace(s.places) : null }];
  }));
}

const renderTop = () => drawTop({ balance: save.balance, label: `${ROOM} · #${round.n}` });
const renderBetPanel = () => drawBetPanel({
  jackpot: save.jackpot, best: save.best, bets: round.bets, stats: stats(), chips: CHIPS, chip, balance: save.balance, payouts: PAYOUT, canTopUp: true,
  exactPayouts: EXACT_PAYOUT, lastBets: save.lastBets, maxBet: Infinity, busy: false,
  onBet: id => placeBet(id), onExact: placeExact, onChip: c => { chip = c; renderBetPanel(); }, onCancel: clearBets, onRebet: rebet, onDouble: doubleBets,
  onTopUp: () => { save.balance += START_BALANCE; persist(); sfx.win(); renderBetPanel(); renderTop(); },
});

const history = () => {
  const s = stats();
  return {
    rows: FIELD.map(d => ({ id: d.id, ...s[d.id] })), rounds: save.round, best: save.best, jackpot: save.jackpot,
    recent: save.rounds.map(r => ({ n: r.n, winner: r.order[0], time: r.time, net: r.net, staked: r.staked, jackpot: r.jackpot })),
    note: 'demo coins on this device',
    onReset: () => {
      if (!confirm('Reset your demo coins, jackpot and history?')) return;
      resetSave();   // any bets on the open round are dropped along with the old balance
      round.bets = {};
      if (round.phase === 'betting') renderBetPanel();
      renderTop();
      $('#hist-btn').onclick();
    },
  };
};

export function startLocal() {
  wireChrome({ history });
  newRound();
  // Debug/test hooks (used by headless checks; harmless in production).
  window.__game = {
    save, race, anim, clearTweens, placeBet, placeExact, doubleBets, rebet, clearBets, closeBets, newRound, slip,
    get phase() { return round.phase; }, get round() { return round.n; }, get result() { return round.result; },
    get bets() { return { ...round.bets }; }, get prepared() { return round.prepared; }, get settlement() { return round.settlement; },
    rules: { PAYOUT, JACKPOT_RATE, JACKPOT_BASE, BET_SECONDS },
  };
}
