// The shell shared by both modes: renderer and frame loop, the race scene, and the room UI
// (top bar, betting panel, results; the menu is in src/menu.js). The UI renders plain view-models, so the local room
// (src/local.js) and the server room (src/remote.js) can share it.
import '@fontsource-variable/inter/wght.css';
import * as THREE from 'three';
import { FIELD, fieldById } from './data.js';
import jackpotArt from './art/jackpot.svg';
import { planetHtml } from './marbles.js';
import { updateTweens } from './anim.js';
import { sfx } from './sfx.js';
import { settings } from './settings.js';
import { coinRain, rollNumber, winTier } from './celebrate.js';
import { RaceScene } from './scenes/race.js';
import { isExact, payoutPct, picksOf, selectionKey } from '../server/bets.ts';
import { betSlip } from './slip.js';
export { betSlip };

// ---------- renderer & loop ----------
const canvas = document.getElementById('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

export const race = new RaceScene(renderer);
function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  race.resize(innerWidth, innerHeight);
}
addEventListener('resize', resize);
resize();

const tickers = new Set();
export const onTick = fn => { tickers.add(fn); return () => tickers.delete(fn); };
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  updateTweens(dt);
  race.update(dt);
  for (const fn of tickers) fn(dt);
  renderer.render(race.scene, race.camera);
});

// ---------- helpers ----------
export const $ = s => document.querySelector(s);
export const ordinal = n => ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th'][n - 1] || `${n}th`;
export const coins = v => (Math.round(v * 100) / 100).toLocaleString(undefined, { maximumFractionDigits: 2 });
export const sum = o => Object.values(o).reduce((a, b) => a + b, 0);
export const ballLabel = d => `<span class="no" style="--c:${d.accent}">${d.no}</span>`;
const money = v => v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// The jackpot badge (src/art/jackpot.svg); cls sets its size.
export const jackpotIcon = (cls = '') => `<img class="jp-icon ${cls}" src="${jackpotArt}" alt="Jackpot">`;
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---------- top bar ----------
// v: { balance (coins; null while the wallet can't tell), label, jackpot (coins; null in the lobby), best: { time (s), id } | null }
let shownJackpot = null;
export function renderTop(v) {
  $('#balance b').textContent = v.balance == null ? '–' : coins(v.balance);
  $('#room-tag').textContent = v.label;
  $('#jackpot').hidden = v.jackpot == null;
  // it counts up to what the pool is now; a pool that was won (or another room's) is shown at once
  if (v.jackpot != null && v.jackpot !== shownJackpot) rollNumber($('#jackpot .jp-n'), v.jackpot > shownJackpot && shownJackpot != null ? shownJackpot : v.jackpot, v.jackpot, 1200, money);
  shownJackpot = v.jackpot;
  $('#jackpot .jp-r').innerHTML = v.best ? `<small>Best Run record</small><b>${v.best.time.toFixed(2)}s</b> <i>${fieldById[v.best.id]?.name ?? esc(v.best.id)}</i>`
    : '<small>Best Run record</small><i>First race sets it</i>';
}

export function flashBalance() {
  const el = $('#balance'); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}

// ---------- betting sheet ----------
// The picker: the method tab, and for Correct result the marbles picked so far, in order. Kept outside the panel,
// which is rebuilt on every change. (betSlip, in slip.js, holds the unconfirmed chips.)
export const picker = {
  method: 'single',
  picks: [],
  toggle(id) { this.picks = this.picks.includes(id) ? this.picks.filter(p => p !== id) : [...this.picks, id]; },
  /** The bet's key, or null until there are two picks. */
  key() { return this.picks.length > 1 ? selectionKey(this.picks, FIELD.map(d => d.id)) : null; },
  reset() { this.picks = []; },
};
const numbers = picks => picks.map(id => fieldById[id].no).join(' - ');

// A set of bets' keys, biggest stake first (equal stakes stay in the order bet).
const byStake = bets => Object.entries(bets).sort((a, b) => b[1] - a[1]).map(([key]) => key);
// The marbles with a Single bet.
export const singlesOf = bets => byStake(bets).filter(key => !isExact(key));
// The sequences the race screen shows: each one's marbles in order, the three biggest stakes at most.
export const sequencesOf = bets => byStake(bets).filter(isExact).slice(0, 3).map(picksOf);
// Every marble in a set of bets: Single bets first (biggest stake first), then the sequences'.
export const marblesOf = bets => [...new Set([...singlesOf(bets), ...byStake(bets).filter(isExact).flatMap(picksOf)])];

// v: { confirmed: { key: coins } (a key is a marble, or a sequence: server/bets.ts),
//      slip: { key: coins } (not yet confirmed), pending (coins being confirmed), chips, chip, balance, payouts: [x3, x1.5, ...], exactPayouts: [x for 2, 3 ... 7], lastBets: { key: coins },
//      maxBet (coins), busy, canTopUp,
//      onBet(id), onExact(), onChip(c), onConfirm(), onClear(), onRebet(), onDouble(), onTopUp() }
let hurry = false;
export function renderBetPanel(v) {
  const confirmed = v.confirmed || {}, drafted = v.slip || {}, pending = v.pending || 0;
  const have = sum(confirmed), draft = sum(drafted), exact = picker.method === 'exact', n = picker.picks.length;
  const again = () => renderBetPanel(v);
  $('#bet-method').innerHTML = [['single', 'Single'], ['exact', 'Correct result']].map(([m, label]) =>
    `<button role="tab" data-m="${m}" aria-selected="${picker.method === m}">${label}</button>`).join('');
  $('#bet-method').querySelectorAll('button').forEach(b => b.onclick = () => { sfx.click(); picker.method = b.dataset.m; again(); });
  $('#odds').innerHTML = exact
    ? v.exactPayouts.map((m, i) => `<span class="${n === i + 2 ? 'on' : ''}">${i + 2} <b>×${m}</b></span>`).join('')
    : v.payouts.map((m, i) => `<span class="p${i + 1}">${ordinal(i + 1)} <b>×${m}</b></span>`).join('') + '<em>+ Jackpot</em>';
  $('#odds').classList.toggle('exact', exact);
  $('#bet-note').textContent = exact ? "Correct result bets don't win the Best Run jackpot" : 'Every planet has the same chance each race.';
  // a stake: the confirmed part, then the unconfirmed part set apart
  const stakeTag = key => {
    const c = confirmed[key] || 0, d = drafted[key] || 0;
    return c || d ? `<span class="stake">${c ? coins(c) : ''}${d ? `<span class="new">${c ? '+' : ''}${coins(d)}</span>` : ''}</span>` : '';
  };
  $('#balls').innerHTML = FIELD.map(d => {
    const place = picker.picks.indexOf(d.id) + 1;
    return `
    <button class="ball ${exact ? 'seq ' : ''}${(exact ? place : confirmed[d.id] || drafted[d.id]) ? 'has' : ''}" data-id="${d.id}">
      ${planetHtml(d)}<span class="nm"><i>${d.no}</i> ${d.name}</span>
      ${exact ? (place ? `<span class="stake pos">${ordinal(place)}</span>` : '') : stakeTag(d.id)}
    </button>`;
  }).join('');
  $('#balls').querySelectorAll('.ball').forEach(b => b.onclick = () => {
    if (!exact) return v.onBet(b.dataset.id);
    if (v.busy) return;   // a slip is on its way
    sfx.click(); picker.toggle(b.dataset.id); again();
  });

  const placed = [...new Set([...Object.keys(confirmed), ...Object.keys(drafted)])].filter(isExact);
  const hint = n === 0 ? 'Tap 2 to 7 marbles in finishing order' : n === 1 ? 'Pick at least one more' : `${numbers(picker.picks)} · ×${v.exactPayouts[n - 2]}`;
  $('#slip').hidden = !exact && !placed.length;
  $('#slip').innerHTML = (exact ? `<div class="line"><span>${hint}</span><button class="place" ${picker.key() && !v.busy ? '' : 'disabled'}>Bet ${v.chip}</button></div>` : '') +
    (placed.length ? `<div class="placed">${placed.map(key => `<span>${numbers(picksOf(key))} <b>${stakeTag(key).replace('class="stake"', 'class="amt"')}</b></span>`).join('')}</div>` : '');
  if (exact) $('#slip .place').onclick = () => v.onExact();

  $('#chips').innerHTML = v.chips.map(c => `<button class="chip ${c === v.chip ? 'sel' : ''} ${c > v.balance ? 'poor' : ''}" data-c="${c}">${c}</button>`).join('');
  $('#chips').querySelectorAll('.chip').forEach(b => b.onclick = () => { sfx.click(); v.onChip(+b.dataset.c); });
  const last = sum(v.lastBets);
  const actions = [
    ['clear', 'Clear slip', draft, v.onClear],
    ['rebet', 'Rebet', !draft && last, v.onRebet],
    ['x2', '×2', draft && have + draft * 2 <= v.maxBet, v.onDouble],
    ['confirm', draft ? `Confirm bet ${coins(draft)}` : 'Confirm bet', draft && draft <= v.balance && have + pending + draft <= v.maxBet, v.onConfirm],
  ];
  $('#bet-actions').innerHTML = actions.map(([cls, label, on]) => `<button class="act ${cls}" ${on && !v.busy ? '' : 'disabled'}>${label}</button>`).join('');
  for (const [cls, , , fn] of actions) $(`#bet-actions .${cls}`).onclick = () => fn();
  syncPulse();
  $('#bet-total').innerHTML = [have ? `Confirmed <b>${coins(have)}</b>` : '', pending ? `Confirming <b>${coins(pending)}</b>…` : '', draft ? `Slip <b>${coins(draft)}</b>` : ''].filter(Boolean).join(' · ')
    || (exact ? '' : 'Tap a marble to bet');
  $('#top-up').hidden = !v.canTopUp || v.balance >= Math.min(...v.chips);
  $('#top-up').onclick = () => v.onTopUp?.();
}

// Confirm pulses in the last 5 s while there is a slip to confirm.
function syncPulse() {
  $('#bet-actions .confirm')?.classList.toggle('pulse', hurry && betSlip.total() > 0);
}

// Countdown on the sheet: secondsLeft of total.
let lastTick = 0;
export function renderBetClock(secondsLeft, total) {
  const left = Math.max(0, secondsLeft);
  $('#bet-timer').textContent = Math.ceil(left);
  $('#bet-clock .arc').style.strokeDashoffset = 1 - Math.min(1, left / total);
  $('#bet-clock').classList.toggle('hurry', left <= 5);
  hurry = left <= 5 && left > 0;
  syncPulse();
  if (left <= 5 && left > 0 && Math.ceil(left) !== lastTick) { lastTick = Math.ceil(left); sfx.tick(); }
}

export function showBetPanel(on) {
  $('#bet-panel').classList.toggle('on', on);
  $('#bet-clock').hidden = !on;
}
// The space bar presses Confirm bet (Settings), unless something else on the page has the focus or is over the panel.
addEventListener('keydown', e => {
  if (e.code !== 'Space' || e.repeat || !settings.space || (document.activeElement && document.activeElement !== document.body)) return;
  if (!$('#bet-panel').classList.contains('on') || !$('#menu').hidden || !$('#intro').hidden) return;
  e.preventDefault();
  $('#bet-actions .confirm')?.click();   // (nothing while it is disabled)
});
export const showWait = text => { $('#wait-note').hidden = !text; if (text) $('#wait-note').textContent = text; };

// ---------- results ----------
// v: { order, timeOf: { id: s }, bets: { key: coins }, payouts, exactPayouts, staked, returned (the jackpot share included), nextIn (s),
//      jackpot: null | { first, time } | { paid, backers, mine, time, prev } | { rolled, time, prev } }
export function renderResults(v) {
  const w = fieldById[v.order[0]];
  const J = v.jackpot;
  const jackpotHtml = !J ? '' : J.first
    ? `<div class="jp">⏱️ First Best Run record: <b>${J.time.toFixed(2)}s</b></div>`
    : J.paid
      ? `<div class="jp hit">${jackpotIcon('big')}<span>NEW BEST RUN ${J.time.toFixed(2)}s (was ${J.prev.toFixed(2)}s)!<br>` +
        (J.mine ? `Jackpot <b>${coins(J.paid)}</b>: your share <b>${coins(J.mine)}</b> for backing ${w.name}`
                : `Jackpot <b>${coins(J.paid)}</b> shared by stake among ${J.backers} backer${J.backers === 1 ? '' : 's'} of ${w.name}`) + '</span></div>'
      : `<div class="jp">⏱️ New Best Run ${J.time.toFixed(2)}s, but nobody backed ${w.name}: jackpot <b>${coins(J.rolled)}</b> rolls over</div>`;
  const net = v.returned - v.staked, tier = winTier(v), signed = `${net >= 0 ? '+' : '−'}${coins(Math.abs(net))}`;
  const time = id => (v.timeOf[id] != null ? v.timeOf[id].toFixed(2) + 's' : '');
  const mine = Object.keys(v.bets), only = mine.length === 1 && !isExact(mine[0]) ? fieldById[mine[0]] : null;
  const title = { big: 'BIG WIN', win: 'WIN', returned: `Returned ${coins(v.returned)}`, none: `${w.name} wins!`,
    lost: only ? `${only.name} finished ${ordinal(v.order.indexOf(only.id) + 1)}` : 'No win this time' }[tier];
  const podium = [1, 0, 2].filter(i => v.order[i]).map(i => {
    const d = fieldById[v.order[i]];
    return `<div class="step s${i + 1} ${v.bets[d.id] ? 'me' : ''}">${planetHtml(d)}<b>${d.name}</b><small>${time(d.id)}</small><span>${i + 1}</span></div>`;
  }).join('');
  $('#results').innerHTML = `
    <div class="res-panel ${tier}">
      <div class="res-win"><h2 class="${tier === 'big' || tier === 'win' ? 'gold' : ''}">${title}</h2>
        ${tier === 'big' || tier === 'win' ? '<div class="amount"></div>' : ''}
        ${v.staked ? `<p>${tier === 'returned' || tier === 'lost' ? '' : `${w.name} wins the race · `}Net <b class="${net >= 0 ? 'up' : 'down'}">${signed}</b></p>` : ''}</div>
      <div class="podium">${podium}</div>
      <div class="res-list">${v.order.map((id, i) => {
        const d = fieldById[id], stake = v.bets[id], mult = v.payouts[i] || 0;
        return `<div class="res-row ${stake ? 'me' : ''} ${i === 0 ? 'w' : ''}">
          <span class="pl">${i + 1}</span>${planetHtml(d)}
          <span class="nm">${d.no} ${d.name}</span>
          <span class="tm">${time(id)}</span>
          <span class="pay ${stake ? (mult ? 'up' : 'down') : ''}">${stake ? (mult ? `+${coins(stake * mult)}` : `−${coins(stake)}`) : ''}</span>
        </div>`;
      }).join('')}
      ${Object.entries(v.bets).filter(([key]) => isExact(key)).map(([key, stake]) => {
        const mult = payoutPct(key, v.order, { payouts_pct: [], exact_payouts_pct: v.exactPayouts });   // in multipliers here
        return `<div class="seq-row"><span class="nm">${numbers(picksOf(key))}</span> <span>${mult ? `×${mult}` : ''}</span> <span class="pay ${mult ? 'up' : 'down'}">${mult ? `+${coins(stake * mult)}` : `−${coins(stake)}`}</span></div>`;
      }).join('')}</div>
      <div class="res-foot">${jackpotHtml}
        <div class="rewards">${v.staked
          ? `<div><span>Staked</span><b>${coins(v.staked)}</b></div><div><span>Returned</span><b>${coins(v.returned)}</b></div><div><span>Net</span><b class="${net >= 0 ? 'up' : 'down'}">${signed}</b></div>`
          : '<div><span>No bets this round</span></div>'}</div>
        <p class="next">Next round in <b id="next-in">${Math.max(0, Math.ceil(v.nextIn))}</b>s</p></div>
    </div>`;
  $('#results').classList.add('on');
  const celebrate = () => {
    const amount = $('#results .amount');
    if (amount) rollNumber(amount, 0, v.returned, tier === 'big' ? 1600 : 900, n => coins(n === v.returned ? n : Math.round(n)));
    if (tier === 'big') coinRain($('#results'), 140);
  };
  if (J?.mine) { sfx.jackpot(); showJackpot(v, w, celebrate); }
  else { if (tier === 'big' || tier === 'win') sfx.win(); celebrate(); }
}

// Your share of the Best Run jackpot, over the whole screen, then the results under it. A tap puts it away.
function showJackpot({ jackpot: J, nextIn }, winner, then) {
  const el = document.createElement('div');
  el.className = 'jp-show fx';
  el.innerHTML = `<i class="rays" aria-hidden="true"></i><div class="gold big">JACKPOT!</div><div class="won"></div>
    <p>New record <b>${J.time.toFixed(2)}s</b> · ${winner.name} <small>(was ${J.prev.toFixed(2)}s)</small></p>`;
  $('#results').append(el);
  rollNumber(el.querySelector('.won'), 0, J.mine, 1600, money);
  coinRain(el, 200);
  let done = false;
  const close = () => { if (done) return; done = true; const up = el.isConnected; el.remove(); if (up) then(); };
  el.onclick = close;
  setTimeout(close, Math.min(3400, nextIn * 500));   // (never more than half of the time the results are up)
}

export function hideResults() {
  $('#results').classList.remove('on');
  $('#results').querySelectorAll('.fx').forEach(e => e.remove());
}
export const setNextIn = s => { const el = $('#next-in'); if (el) el.textContent = Math.max(0, Math.ceil(s)); };
