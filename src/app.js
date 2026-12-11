// The shell shared by both modes: renderer and frame loop, the race scene, and the room UI
// (top bar, betting sheet, results, history). The UI renders plain view-models, so the local room
// (src/local.js) and the server room (src/remote.js) can share it.
import * as THREE from 'three';
import { FIELD, fieldById } from './data.js';
import jackpotArt from './art/jackpot.svg';
import { marbleThumb } from './marbles.js';
import { updateTweens } from './anim.js';
import { sfx, toggleMute, isMuted } from './sfx.js';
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
const median = m => (m == null ? '–' : Number.isInteger(m) ? ordinal(m) : m.toFixed(1));
// The jackpot badge (src/art/jackpot.svg); cls sets its size.
export const jackpotIcon = (cls = '') => `<img class="jp-icon ${cls}" src="${jackpotArt}" alt="Jackpot">`;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---------- top bar ----------
// v: { balance (coins; null while the wallet can't tell), label }
export function renderTop(v) {
  $('#balance b').textContent = v.balance == null ? '–' : coins(v.balance);
  $('#room-tag').textContent = v.label;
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

// v: { jackpot, best: { time (s), id } | null, confirmed: { key: coins } (a key is a marble, or a sequence: server/bets.ts),
//      slip: { key: coins } (not yet confirmed), pending (coins being confirmed), stats: { id: { firsts, median, n } },
//      chips, chip, balance, payouts: [x3, x1.5, ...], exactPayouts: [x for 2, 3 ... 7], lastBets: { key: coins },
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
    ? `Exact order: ${v.exactPayouts.map((m, i) => n === i + 2 ? `<b>${i + 2} ×${m}</b>` : `${i + 2} ×${m}`).join(' · ')}`
    : `Payout: ${v.payouts.map((m, i) => `<b>${ordinal(i + 1)} ×${m}</b>`).join(' · ')} · ${ordinal(v.payouts.length + 1)}–${ordinal(FIELD.length)} lose`;
  $('#jackpot').innerHTML = `${jackpotIcon('panel')}<span>Best Run jackpot <b>${coins(v.jackpot)}</b>` +
    (v.best ? ` · record <b>${v.best.time.toFixed(2)}s</b> (${fieldById[v.best.id]?.name ?? v.best.id})` : ' · first race sets the record') +
    (exact ? `<div>Correct result bets don't win the Best Run jackpot</div>` : '') + '</span>';
  const statsLine = id => {
    const s = v.stats[id];
    return s?.n ? `🥇 ${s.firsts} · median ${median(s.median)}` : 'no races yet';
  };
  // a stake: the confirmed part, then the unconfirmed part set apart
  const stakeTag = key => {
    const c = confirmed[key] || 0, d = drafted[key] || 0;
    return c || d ? `<span class="stake">${c ? coins(c) : ''}${d ? `<span class="new">${c ? '+' : ''}${coins(d)}</span>` : ''}</span>` : '';
  };
  $('#balls').innerHTML = FIELD.map(d => {
    const place = picker.picks.indexOf(d.id) + 1;
    return `
    <button class="ball ${(exact ? place : confirmed[d.id] || drafted[d.id]) ? 'has' : ''}" data-id="${d.id}">
      ${ballLabel(d)}<img src="${marbleThumb(d)}" alt="">
      <span class="info"><b>${d.name}</b><small>${statsLine(d.id)}</small></span>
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
  $('#bet-bar i').style.transform = `scaleX(${Math.min(1, left / total)})`;
  $('#bet-panel').classList.toggle('hurry', left <= 5);
  hurry = left <= 5 && left > 0;
  syncPulse();
  if (left <= 5 && left > 0 && Math.ceil(left) !== lastTick) { lastTick = Math.ceil(left); sfx.tick(); }
}

export const showBetPanel = on => $('#bet-panel').classList.toggle('on', on);
export const showWait = text => { $('#wait-note').hidden = !text; if (text) $('#wait-note').textContent = text; };

// ---------- results ----------
// v: { order, timeOf: { id: s }, bets: { key: coins }, payouts, exactPayouts, staked, returned, nextIn (s),
//      jackpot: null | { first, time } | { paid, backers, mine, time, prev } | { rolled, time, prev } }
export function renderResults(v) {
  const w = fieldById[v.order[0]];
  const J = v.jackpot;
  const jackpotHtml = !J ? '' : J.first
    ? `<div class="jp">⏱️ First Best Run record: <b>${J.time.toFixed(2)}s</b></div>`
    : J.paid
      ? `<div class="jp hit">${jackpotIcon('big')}<br>NEW BEST RUN ${J.time.toFixed(2)}s (was ${J.prev.toFixed(2)}s)!<br>` +
        (J.mine ? `Jackpot <b>${coins(J.paid)}</b>: your share <b>${coins(J.mine)}</b> for backing ${w.name}`
                : `Jackpot <b>${coins(J.paid)}</b> shared by stake among ${J.backers} backer${J.backers === 1 ? '' : 's'} of ${w.name}`) + '</div>'
      : `<div class="jp">⏱️ New Best Run ${J.time.toFixed(2)}s, but nobody backed ${w.name}: jackpot <b>${coins(J.rolled)}</b> rolls over</div>`;
  const net = v.returned - v.staked;
  $('#results').innerHTML = `
    <div class="res-panel">
      <h2>${ballLabel(w)} ${w.name} wins!</h2>
      <div class="res-list">${v.order.map((id, i) => {
        const d = fieldById[id], stake = v.bets[id], mult = v.payouts[i] || 0;
        return `<div class="res-row ${stake ? 'me' : ''} ${i === 0 ? 'w' : ''}">
          <span class="pl">${['🥇', '🥈', '🥉'][i] || i + 1}</span>${ballLabel(d)}<img src="${marbleThumb(d)}" alt="">
          <span class="nm">${d.name}</span>
          <span class="tm">${v.timeOf[id] != null ? v.timeOf[id].toFixed(2) + 's' : ''}</span>
          <span class="pay ${stake ? (mult ? 'up' : 'down') : ''}">${stake ? (mult ? `+${coins(stake * mult)}` : `−${coins(stake)}`) : ''}</span>
        </div>`;
      }).join('')}</div>
      ${Object.entries(v.bets).filter(([key]) => isExact(key)).map(([key, stake]) => {
        const mult = payoutPct(key, v.order, { payouts_pct: [], exact_payouts_pct: v.exactPayouts });   // in multipliers here
        return `<div class="seq-row"><span class="nm">${numbers(picksOf(key))}</span> <span>${mult ? `×${mult}` : ''}</span> <span class="pay ${mult ? 'up' : 'down'}">${mult ? `+${coins(stake * mult)}` : `−${coins(stake)}`}</span></div>`;
      }).join('')}
      ${jackpotHtml}
      <div class="rewards">${v.staked
        ? `<div><span>Staked</span><span>${coins(v.staked)}</span></div><div><span>Returned</span><span>${coins(v.returned)}</span></div>
           <div class="tot"><span>Net</span><span class="${net >= 0 ? 'up' : 'down'}">${net >= 0 ? '+' : '−'}${coins(Math.abs(net))}</span></div>`
        : '<div><span>No bets this round</span><span></span></div>'}</div>
      <p class="next">Next round in <b id="next-in">${Math.max(0, Math.ceil(v.nextIn))}</b>s</p>
    </div>`;
  $('#results').classList.add('on');
}
export const hideResults = () => $('#results').classList.remove('on');
export const setNextIn = s => { const el = $('#next-in'); if (el) el.textContent = Math.max(0, Math.ceil(s)); };

// ---------- history ----------
// v: { rows: [{ id, n, firsts, median }], rounds, best: { time, id, round } | null, jackpot,
//      recent: [{ n, winner, time, net, staked, jackpot }], note, onReset? }
export function renderHistory(v) {
  const recent = v.recent.slice(0, 10);
  $('#history .body').innerHTML = `
    <table class="hist">
      <thead><tr><th>#</th><th>Marble</th><th>1st</th><th>Win %</th><th>Median</th></tr></thead>
      <tbody>${v.rows.map(r => { const d = fieldById[r.id]; return `<tr><td>${ballLabel(d)}</td><td class="mn"><img src="${marbleThumb(d)}" alt="">${d.name}</td>
        <td>${r.firsts}</td><td>${r.n ? Math.round(100 * r.firsts / r.n) + '%' : '–'}</td><td>${median(r.median)}</td></tr>`; }).join('')}</tbody>
    </table>
    <p class="hist-note">${v.rounds} rounds · median = middle finishing place${v.note ? ' · ' + esc(v.note) : ''}</p>
    <h4>Best Run</h4>
    <p>${v.best ? `Record <b>${v.best.time.toFixed(2)}s</b> by ${fieldById[v.best.id]?.name ?? v.best.id}${v.best.round ? ` (round ${v.best.round})` : ''}` : 'No record yet'} · jackpot <b>${coins(v.jackpot)}</b></p>
    <h4>Recent rounds</h4>
    <div class="recent">${recent.length ? recent.map(r => `<div class="rc"><span>#${r.n}</span>${ballLabel(fieldById[r.winner])}
      <span class="nm">${fieldById[r.winner].name}</span><span>${r.time != null ? r.time.toFixed(2) + 's' : ''}</span>
      <span class="${r.net > 0 ? 'up' : r.net < 0 ? 'down' : ''}">${r.staked ? (r.net >= 0 ? '+' : '−') + coins(Math.abs(r.net)) : ''}${r.jackpot ? ' ' + jackpotIcon('tiny') : ''}</span></div>`).join('') : '<p>No rounds yet</p>'}</div>
    ${v.onReset ? '<button class="btn small" id="reset-demo">Reset demo balance &amp; history</button>' : ''}`;
  if (v.onReset) $('#reset-demo').onclick = v.onReset;
}

// ---------- bet record ----------
// v: { rounds: [{ id, room, n, at (ms), status: 'open' | 'settled' | 'void', net, jackpot,
//      bets: [{ picks, stake, returned, places: [1 = 1st, ...] | null }] }], more, onMore(button) }   (amounts in coins)
function renderRecord(v) {
  const signed = n => (n >= 0 ? '+' : '−') + coins(Math.abs(n));
  const result = r => r.status === 'open' ? '<span>Pending</span>' : r.status === 'void' ? '<span>Refunded</span>'
    : `<span class="${r.net > 0 ? 'up' : r.net < 0 ? 'down' : ''}">${signed(r.net)}</span>`;
  const bet = (r, b) => {
    const single = b.picks.length === 1;
    const picks = b.picks.map((id, i) => {
      const d = fieldById[id], place = b.places && (b.places[i] ? ordinal(b.places[i]) : '–');
      return `<span class="pk">${!d ? esc(id) : ballLabel(d) + (single ? `<img src="${marbleThumb(d)}" alt="">${d.name}` : '')}${place ? ` <i>${esc(place)}</i>` : ''}</span>`;
    }).join('');
    return `<div class="rec-bet">${picks}${r.status === 'open' ? '<i>Pending</i>' : ''}
      <span class="of">${single ? 'Single' : 'Correct result'} · ${coins(b.stake)}${r.status === 'open' ? '' : ` → <b class="${b.returned > b.stake ? 'up' : b.returned < b.stake ? 'down' : ''}">${coins(b.returned)}</b>`}</span></div>`;
  };
  $('#history .body').innerHTML = !v.rounds.length ? '<p>No bets yet</p>' : v.rounds.map(r => `
    <div class="rec-round">
      <div class="rec-head"><span class="nm">${esc(r.room)} · #${esc(r.n)} · ${esc(new Date(r.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))}</span>
        ${r.jackpot ? `<span class="share">${jackpotIcon('tiny')} +${coins(r.jackpot)}</span>` : ''}${result(r)}</div>
      ${r.bets.map(b => bet(r, b)).join('')}
    </div>`).join('') + (v.more ? '<button class="btn small" id="rec-more">Show more</button>' : '');
  if (v.more) $('#rec-more').onclick = e => v.onMore(e.currentTarget);
}

// ---------- chrome ----------
// history(): returns (or resolves to) the history view-model. Server mode also has the player's bet record:
// record(before?) resolves to a page of it, { rounds, more } as renderRecord takes them (`before`: a round's id), and
// inRoom() says whether there is a room to show the stats of. Returns closeHistory(), which closes the dialog
// as its own close button does (what it was still loading is dropped).
export function wireChrome({ history, record, inRoom }) {
  const muteBtn = $('#mute-btn');
  // a speaker, with waves or crossed out (drawn as sword-forging's top bar draws it)
  const drawMute = m => {
    muteBtn.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9z"/>${m ? '<path d="M17 9l5 6M22 9l-5 6"/>' : '<path d="M17 8.5a5 5 0 0 1 0 7M19.5 6a8.5 8.5 0 0 1 0 12"/>'}</svg>`;
    muteBtn.title = m ? 'Sound off' : 'Sound on';
  };
  drawMute(isMuted());
  muteBtn.onclick = () => drawMute(toggleMute());
  // Counts what the dialog is asked to show (and its closing): what arrives for an earlier count is dropped.
  let asked = 0;
  const show = async (load, render) => {
    const mine = ++asked;
    $('#history .body').innerHTML = '<p>Loading…</p>';
    let v;
    try { v = await load(); } catch (e) {
      if (mine === asked) $('#history .body').innerHTML = `<p>Could not load this: ${esc(e.message)}</p>`;
      return;
    }
    if (mine === asked) render(v);
  };
  const showBets = v => renderRecord({ ...v, onMore: async btn => {
    const mine = asked;
    btn.disabled = true;   // until the page is here: this button only ever asks for the one after `v`
    try {
      const next = await record(v.rounds.at(-1).id);
      if (mine === asked) showBets({ rounds: [...v.rounds, ...next.rounds], more: next.more });
    } catch {
      btn.disabled = false; btn.textContent = 'Could not load more. Try again';
    }
  } });
  const open = tab => {
    const tabs = !record ? [] : inRoom() ? [['bets', 'My bets'], ['stats', 'Room stats']] : [['bets', 'My bets']];
    const bar = $('#hist-tabs');
    bar.hidden = !tabs.length;
    bar.innerHTML = tabs.map(([t, label]) => `<button role="tab" data-t="${t}" aria-selected="${t === tab}">${label}</button>`).join('');
    bar.querySelectorAll('button').forEach(b => b.onclick = () => { sfx.click(); open(b.dataset.t); });
    if (tab === 'bets') show(record, showBets); else show(history, renderHistory);
  };
  const close = () => { asked++; $('#history').hidden = true; };
  $('#hist-btn').onclick = () => { sfx.click(); $('#history').hidden = false; open(record ? 'bets' : 'stats'); };
  $('#history .close').onclick = () => { sfx.click(); close(); };
  $('#history').onclick = e => { if (e.target.id === 'history') close(); };
  return { closeHistory: close };
}
