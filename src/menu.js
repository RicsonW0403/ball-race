// The menu: game rules, payouts, settings, the player's bets and the room's statistics; and the top bar's buttons.
// What it says about money comes from the rules the room is played under (info() below), never from text here.
import { FIELD, fieldById } from './data.js';
import { planetHtml } from './marbles.js';
import { ICON } from './icons.js';
import { settings, setSetting } from './settings.js';
import { sfx, isMuted, toggleMute, setVolume } from './sfx.js';
import { $, ballLabel, coins, esc, jackpotIcon, ordinal } from './app.js';

const median = m => (m == null ? '–' : Number.isInteger(m) ? ordinal(m) : m.toFixed(1));
const signed = n => (n >= 0 ? '+' : '−') + coins(Math.abs(n));
const upDown = n => (n > 0 ? 'up' : n < 0 ? 'down' : '');
const SAME_CHANCE = 'Every planet has the same chance in every race. Past results do not change the next one.';

// ---------- rules and payouts ----------
// info: { payouts: [x3, ...], exactPayouts: [x for 2, 3 ... 7], jackpotRate (0 to 1), betSeconds, chips, maxBet (coins, or
//         Infinity), jackpot (coins), best: { time, id } | null, hub (played for the hub's wallet) } | null outside a room
const paneRules = i => `<h2>Game Rules</h2>
  <h3>Overview</h3><p>Marble Derby Galaxy is a race between ${FIELD.length} planet marbles: ${FIELD.map(d => `${d.no} ${d.name}`).join(', ')}. ${SAME_CHANCE}</p>
  <h3>Round flow</h3><ul>
    <li><b>Betting</b>: ${i ? `the window is open for ${i.betSeconds} seconds` : 'the window is open for a few seconds'}. The clock over the track counts it down.</li>
    <li><b>Race</b>: when betting closes the marbles roll to the gate, then race down the track into the golden spiral. The first to drop into the centre wins.</li>
    <li><b>Results</b>: the finishing order and times, and what your bets returned.</li></ul>
  <h3>Bet types</h3><ul>
    <li><b>Single</b>: back one or more marbles. Each is paid for the place it finishes in.</li>
    <li><b>Correct result</b>: pick 2 to ${FIELD.length} marbles in finishing order, from 1st. It pays only if they finish exactly so.</li></ul>
  <h3>Placing a bet</h3><ul>
    <li>Choose a chip${i ? ` (${i.chips.map(coins).join(', ')})` : ''}, then tap a marble. Tap again to add another chip.</li>
    <li><b>Clear slip</b> takes the unconfirmed chips off, <b>Rebet</b> repeats your last bets, <b>×2</b> doubles the slip.</li>
    <li><b>Confirm bet</b> places the bet. Chips you haven't confirmed when betting closes are not staked.</li>
    ${i && Number.isFinite(i.maxBet) ? `<li>At most ${coins(i.maxBet)} per round.</li>` : ''}</ul>
  <h3>Best Run jackpot</h3><ul>
    <li>${i ? `${coins(i.jackpotRate * 100)}% of every bet goes` : 'A share of every bet goes'} into the room's jackpot.</li>
    <li>It is won when the winner beats the room's record time. Everyone with a confirmed Single bet on it shares the jackpot, by stake.</li>
    <li>If nobody backed the winner, the new time still becomes the record and the jackpot stays for the next one.</li></ul>
  <h3>How results are decided</h3><p>The finishing order is drawn at random before betting opens, and revealed when it closes. Speed-ups, slow zones and obstacles are part of the race you see, not of the draw.</p>
  ${i?.hub ? `<h3>If you lose the connection</h3><p>A confirmed bet stays in the race and any winnings go to your balance. A round that can't be finished is cancelled and its stakes are refunded.</p>` : ''}`;

const panePay = i => {
  if (!i) return '<h2>Payouts</h2><p>Open a room to see what it pays.</p>';
  const stake = Math.max(...i.chips);
  return `<h2>Payouts</h2><p class="dim">What a bet returns, your stake included.</p>
  <h3>Single</h3><table class="tbl"><thead><tr><th>Finish</th><th>Pays</th><th>${coins(stake)} returns</th><th>Net</th></tr></thead><tbody>
  ${i.payouts.map((m, k) => `<tr><td>${ordinal(k + 1)}</td><td><b class="money">×${m}</b></td><td>${coins(stake * m)}</td><td class="${upDown(m - 1)}">${signed(stake * (m - 1))}</td></tr>`).join('')}
  ${i.payouts.length < FIELD.length ? `<tr><td>${ordinal(i.payouts.length + 1)} to ${ordinal(FIELD.length)}</td><td>–</td><td>0</td><td class="down">−${coins(stake)}</td></tr>` : ''}</tbody></table>
  <h3>Correct result</h3><table class="tbl"><thead><tr><th>Marbles in order</th><th>Pays</th></tr></thead><tbody>
  ${i.exactPayouts.map((m, k) => `<tr><td>${k + 2}</td><td><b class="money">×${coins(m)}</b></td></tr>`).join('')}</tbody></table>
  <h3>Best Run jackpot</h3><p>Paid on top of a Single bet when your marble wins in a record time. Now <b class="money">${coins(i.jackpot)}</b>${i.best ? `, record ${i.best.time.toFixed(2)}s (${fieldById[i.best.id]?.name ?? esc(i.best.id)})` : ', and the first race sets the record'}.</p>`;
};

// ---------- settings ----------
const toggle = (key, title, text) => `<label class="row"><span><b>${title}</b><small>${text}</small></span><input type="checkbox" class="sw" role="switch" data-k="${key}" ${settings[key] ? 'checked' : ''}></label>`;
const paneSet = () => `<h2>Settings</h2>
  <label class="row"><span><b>Volume</b><small>All game sound</small></span><input type="range" class="sl" min="0" max="100" value="${settings.volume}"></label>
  <div class="row"><span><b>Camera</b><small>What the race camera follows first</small></span><span class="seg" role="radiogroup" aria-label="Camera">${[['leader', 'The leader'], ['mine', 'My marble']].map(([v, t]) =>
    `<button role="radio" data-v="${v}" aria-checked="${settings.camera === v}">${t}</button>`).join('')}</span></div>
  ${toggle('intro', 'Start screen', 'Show it when the game opens')}
  ${toggle('space', 'Space bar confirms bet', 'On a keyboard')}`;
function wireSettings(body) {
  body.querySelector('.sl').oninput = e => setVolume(+e.target.value);
  body.querySelector('.sl').onchange = () => sfx.chip();
  body.querySelectorAll('.sw').forEach(s => s.onchange = () => setSetting(s.dataset.k, s.checked));
  body.querySelectorAll('.seg button').forEach(b => b.onclick = () => {
    setSetting('camera', b.dataset.v);
    body.querySelectorAll('.seg button').forEach(x => x.setAttribute('aria-checked', x === b));
  });
}

// ---------- statistics ----------
// v: { rows: [{ id, n, firsts, median }], rounds, best: { time, id, round } | null, jackpot,
//      recent: [{ n, winner, time, net, staked, jackpot }], note, onReset? }
function renderHistory(body, v) {
  const recent = v.recent.slice(0, 10);
  body.innerHTML = `<h2>Statistics</h2><p class="dim">For information only. ${SAME_CHANCE}</p>
    <table class="tbl hist">
      <thead><tr><th>Planet</th><th>Wins</th><th>Win %</th><th>Median</th></tr></thead>
      <tbody>${v.rows.map(r => { const d = fieldById[r.id]; return `<tr><td class="mn">${planetHtml(d)}${d.no} ${d.name}</td>
        <td>${r.firsts}</td><td>${r.n ? Math.round(100 * r.firsts / r.n) + '%' : '–'}</td><td>${median(r.median)}</td></tr>`; }).join('')}</tbody>
    </table>
    <p class="dim">${v.rounds} rounds · median = middle finishing place${v.note ? ' · ' + esc(v.note) : ''}</p>
    <h3>Best Run</h3>
    <p>${v.best ? `Record <b>${v.best.time.toFixed(2)}s</b> by ${fieldById[v.best.id]?.name ?? esc(v.best.id)}${v.best.round ? ` (round ${v.best.round})` : ''}` : 'No record yet'} · jackpot <b class="money">${coins(v.jackpot)}</b></p>
    <h3>Recent rounds</h3>
    <div class="recent">${recent.length ? recent.map(r => `<div class="rc"><span>#${r.n}</span>${planetHtml(fieldById[r.winner])}
      <span class="nm">${fieldById[r.winner].name}</span><span>${r.time != null ? r.time.toFixed(2) + 's' : ''}</span>
      <span class="${upDown(r.net)}">${r.staked ? signed(r.net) : ''}${r.jackpot ? ' ' + jackpotIcon('tiny') : ''}</span></div>`).join('') : '<p>No rounds yet</p>'}</div>
    ${v.onReset ? '<button class="btn small" id="reset-demo">Reset demo balance &amp; history</button>' : ''}`;
  if (v.onReset) body.querySelector('#reset-demo').onclick = v.onReset;
}

// ---------- bet record ----------
// v: { rounds: [{ id, room, n, at (ms), status: 'open' | 'settled' | 'void', net, jackpot,
//      bets: [{ picks, stake, returned, places: [1 = 1st, ...] | null }] }], more, onMore(button) }   (amounts in coins)
function renderRecord(body, v) {
  const result = r => r.status === 'open' ? '<span>Pending</span>' : r.status === 'void' ? '<span>Refunded</span>'
    : `<span class="${upDown(r.net)}">${signed(r.net)}</span>`;
  const bet = (r, b) => {
    const single = b.picks.length === 1;
    const picks = b.picks.map((id, i) => {
      const d = fieldById[id], place = b.places && (b.places[i] ? ordinal(b.places[i]) : '–');
      return `<span class="pk">${!d ? esc(id) : ballLabel(d) + (single ? `${planetHtml(d)}${d.name}` : '')}${place ? ` <i>${esc(place)}</i>` : ''}</span>`;
    }).join('');
    return `<div class="rec-bet">${picks}${r.status === 'open' ? '<i>Pending</i>' : ''}
      <span class="of">${single ? 'Single' : 'Correct result'} · ${coins(b.stake)}${r.status === 'open' ? '' : ` → <b class="${upDown(b.returned - b.stake)}">${coins(b.returned)}</b>`}</span></div>`;
  };
  body.innerHTML = '<h2>Bet History</h2>' + (!v.rounds.length ? '<p>No bets yet</p>' : v.rounds.map(r => `
    <div class="rec-round">
      <div class="rec-head"><span class="nm">${esc(r.room)} · #${esc(r.n)} · ${esc(new Date(r.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))}</span>
        ${r.jackpot ? `<span class="share">${jackpotIcon('tiny')} +${coins(r.jackpot)}</span>` : ''}${result(r)}</div>
      ${r.bets.map(b => bet(r, b)).join('')}
    </div>`).join('') + (v.more ? '<button class="btn small" id="rec-more">Show more</button>' : ''));
  if (v.more) body.querySelector('#rec-more').onclick = e => v.onMore(e.currentTarget);
}

// ---------- the menu and the top bar's buttons ----------
// info(): the rules of the room on screen (see paneRules), or null. history(): returns (or resolves to) the statistics
// view-model. Server mode also has the player's bet record: record(before?) resolves to a page of it, { rounds, more } as
// renderRecord takes them (`before`: a round's id); inRoom() says whether there is a room to show the statistics of; and
// exit(): { label, text, go() }, the way out of the room or the game.
// Returns { openMenu(tab), closeMenu() }: closing also drops what the menu was still loading.
export function wireChrome({ info, history, record, inRoom = () => true, exit }) {
  const menu = $('#menu'), body = menu.querySelector('.body'), muteBtn = $('#mute-btn'), fullBtn = $('#full-btn');
  const drawMute = m => { muteBtn.innerHTML = m ? ICON.mute : ICON.sound; muteBtn.title = m ? 'Sound off' : 'Sound on'; };
  drawMute(isMuted());
  muteBtn.onclick = () => drawMute(toggleMute());
  $('#menu-btn').innerHTML = ICON.menu;
  fullBtn.innerHTML = ICON.full;
  fullBtn.hidden = !document.fullscreenEnabled;   // (a frame may not be allowed it)
  fullBtn.onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});

  // Counts what the menu is asked to show (and its closing): what arrives for an earlier count is dropped.
  let asked = 0;
  const show = async (load, render) => {
    const mine = ++asked;
    body.innerHTML = '<p>Loading…</p>';
    let v;
    try { v = await load(); } catch (e) {
      if (mine === asked) body.innerHTML = `<p>Could not load this: ${esc(e.message)}</p>`;
      return;
    }
    if (mine === asked) render(v);
  };
  const showBets = v => renderRecord(body, { ...v, onMore: async btn => {
    const mine = asked;
    btn.disabled = true;   // until the page is here: this button only ever asks for the one after `v`
    try {
      const next = await record(v.rounds.at(-1).id);
      if (mine === asked) showBets({ rounds: [...v.rounds, ...next.rounds], more: next.more });
    } catch {
      btn.disabled = false; btn.textContent = 'Could not load more. Try again';
    }
  } });
  const still = html => { asked++; body.innerHTML = html; };
  const PANES = {
    rules: () => still(paneRules(info())),
    pay: () => still(panePay(info())),
    set: () => { still(paneSet()); wireSettings(body); },
    bets: () => show(record, showBets),
    stats: () => show(history, v => renderHistory(body, v)),
    exit: () => {
      const x = exit();
      still(`<h2>${x.label}?</h2><p>${x.text}</p><div class="ask"><button class="btn primary go">Exit</button><button class="btn stay">Keep playing</button></div>`);
      body.querySelector('.go').onclick = () => { closeMenu(); x.go(); };
      body.querySelector('.stay').onclick = () => { sfx.click(); closeMenu(); };
    },
  };
  const openMenu = tab => {
    const tabs = [['rules', 'Game Rules'], ['pay', 'Payouts'], ['set', 'Settings'], ...(record ? [['bets', 'Bet History']] : []),
      ...(inRoom() ? [['stats', 'Statistics']] : []), ...(exit ? [['exit', exit().label]] : [])];
    if (menu.hidden) { menu.hidden = false; menu.querySelector('.close').focus({ preventScroll: true }); }
    $('#menu-tabs').innerHTML = tabs.map(([t, label]) => `<button role="tab" data-t="${t}" aria-selected="${t === tab}">${ICON[t]}<span>${label}</span></button>`).join('');
    $('#menu-tabs').querySelectorAll('button').forEach(b => b.onclick = () => { sfx.click(); openMenu(b.dataset.t); });
    $('#menu-tabs [aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
    body.parentElement.scrollTop = 0;
    PANES[tab]();
  };
  const closeMenu = () => { asked++; menu.hidden = true; document.activeElement?.blur(); };   // (no focus left behind: Space confirms a bet again)
  $('#menu-btn').onclick = () => { sfx.click(); openMenu('rules'); };
  menu.querySelector('.close').onclick = () => { sfx.click(); closeMenu(); };
  menu.onclick = e => { if (e.target === menu) closeMenu(); };
  addEventListener('keydown', e => { if (e.key === 'Escape' && !menu.hidden) closeMenu(); });
  return { openMenu, closeMenu };
}
