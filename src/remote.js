// Platform mode (MINI GAMES): the rooms run on this game's own server (server/), and the coins are the player's
// wallet on the games site. The hub opens this page with ?launch=<one-time token>; the page redeems it once for a
// game session (POST /api/session) and sends its token with every /api/game request (x-session-token). Without a
// live session it shows "Open this game from MINI GAMES" instead of the game.
//
// The server draws every round, simulates the race once and settles the bets; this client shows the lobby, keeps
// the bet slip (taps, ×2 and Rebet only change it), sends it when Confirm bet is pressed (one wallet debit for the
// slip), and plays back the server's recording in step with the server's clock. Framed by the hub, the page tells it
// when the balance changed (hub:balance) and asks it to close the game from the home button (hub:close); it never
// navigates the frame to the hub.
import { FIELD, fieldById } from './data.js';
import { sfx } from './sfx.js';
import { MODULE_INFO } from './track.js';
import { TRACKS } from './sim/core.js';
import { decodeRecording } from './sim/recording.js';
import { jackpotShare, picksOf, selectionKey } from '../server/bets.ts';
import { race, picker, betSlip, marblesOf, singlesOf, sequencesOf, $, onTick, ordinal, sum, renderTop as drawTop, renderBetPanel as drawBetPanel, renderBetClock, showBetPanel, showWait,
  renderResults as drawResults, hideResults, setNextIn, flashBalance, coins, esc } from './app.js';
import { wireChrome } from './menu.js';
import { hideIntro, setIntroJackpot, showIntro } from './intro.js';
import { closeOnClick, closeToHub, inHub, notifyBalance } from './hub-bridge.js';
import { dropToken, launchFrom, SESSION_KEY, storedFallback, storedToken, storeToken } from './launch.js';

export { launchFrom, SESSION_KEY };

const trackLabel = id => TRACKS[id]?.name ?? '';
const trackSeconds = id => TRACKS[id] ? `${TRACKS[id].seconds[0]}–${TRACKS[id].seconds[1]}s` : '';

const POLL_MS = 1000;           // a slip waiting on the wallet is asked about every second ...
const POLL_FOR_MS = 30_000;     // ... for 30 s at most
let resendForMs = 30_000;       // a Confirm that got no answer is sent again (same key) for 30 s at most

let HUB = null;                 // the games site's address (GET /api/status → hub)
let token = null;               // the game session (x-session-token)
let player = null;              // { id, name }
let balance = null;             // cents: the last balance the server gave (a null from it keeps this one)
let ended = false;              // the session is gone: "Open this game from MINI GAMES" is up
let closeMenu = () => {};       // from wireChrome
let offset = 0;                 // server clock - local clock (ms)
const serverNow = () => Date.now() + offset;
const toPerf = serverMs => performance.now() + (serverMs - serverNow());   // a server time on the performance clock
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

// Every request carries the session token: none goes out without one. A 401 means the session is over (it expired,
// or a launch in another tab replaced it): the game gives way to "Open this game from MINI GAMES".
async function api(path, { method = 'GET', body } = {}) {
  if (!token) { noSession(); throw fail(401, 'no_session', 'No game session'); }
  const headers = { 'x-session-token': token };
  if (body !== undefined) headers['content-type'] = 'application/json';
  let r;
  try {
    r = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    throw fail(0, 'network', `Can't reach the game server (${e.message})`);
  }
  const json = await r.json().catch(() => null);
  if (r.status === 401) { noSession(); throw fail(401, 'no_session', json?.error || 'Your game session has ended'); }
  if (!r.ok) throw fail(r.status, json?.code ?? `http_${r.status}`, json?.error || json?.message || r.statusText);
  return json;
}

/** Redeems the hub's launch token for a game session: { token, player, balance }. 404 bad_launch, 502 unreachable. */
async function startSession(launch) {
  let r;
  try {
    r = await fetch('/api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ launch }) });
  } catch (e) {
    throw fail(0, 'network', `Can't reach the game server (${e.message})`);
  }
  const json = await r.json().catch(() => null);
  if (!r.ok) throw fail(r.status, json?.code ?? `http_${r.status}`, json?.error || r.statusText);
  return json;
}

/** The balance from a reply (cents; null keeps the last one). True when it changed. */
function setBalance(cents) {
  if (cents == null) return false;
  const changed = cents !== balance;
  balance = cents;
  return changed;
}

// The session is over: everything stops, and the page shows "Open this game from MINI GAMES" (its button closes the
// game when framed, else it is a link to the hub).
function noSession() {
  if (ended) return;
  ended = true;
  leaveRoom();
  closeMenu();
  hideIntro();
  dropToken(token);   // (not a newer tab's session)
  token = null;
  $('#lobby').classList.remove('on');
  $('#back-btn').hidden = true;
  $('#home-btn').hidden = true;
  $('#open-from-hub').hidden = false;
}

function showError(message) {
  $('#lobby').classList.add('on');
  $('#lobby-grid').innerHTML = '';
  const p = document.createElement('p');
  p.textContent = message;
  $('#lobby-grid').append(p);
}

// ---------- lobby ----------
let lobbyTimer = null;
async function showLobby() {
  leaveRoom();
  if (ended) return;
  $('#lobby').classList.add('on');
  $('#back-btn').hidden = true;
  $('#home-btn').hidden = false;
  $('#greeting').textContent = `Hi, ${player.name}!`;
  $('#greeting').hidden = false;
  renderTopBar();
  refreshMe();   // (the balance, and whether the session is still live: the room list doesn't need one)
  const draw = async () => {
    try {
      const { rooms, server_time } = await api('/api/game/rooms');
      if (ended) return;
      offset = server_time - Date.now();
      $('#lobby-grid').innerHTML = rooms.map(r => {
        const left = r.phase === 'betting' ? Math.max(0, Math.ceil((r.closes_at - server_time) / 1000)) : null;
        const label = { betting: `Betting · ${left}s`, closed: 'Starting', racing: 'Racing', settled: 'Results', void: 'Restarting' }[r.phase] || 'Opening';
        return `<button class="room-card" data-id="${r.id}">
          <span class="rn">${esc(r.name)}${r.track ? ` <i class="trk ${r.track}">${trackLabel(r.track)} · ${trackSeconds(r.track)}</i>` : ''}</span>
          <span class="ph"><b class="${r.phase}">${label}</b> · round ${r.round}</span>
          <span class="card-jp"><small>Jackpot</small><b class="gold">${coins(r.jackpot / 100)}</b></span>
          <small>👀 ${r.online} watching${r.best_time_ms ? ` · best ${(r.best_time_ms / 1000).toFixed(2)}s` : ''}</small>
        </button>`;
      }).join('');
      if (rooms.length) setIntroJackpot(coins(Math.max(...rooms.map(r => r.jackpot)) / 100));   // (the biggest)
      $('#lobby-grid').querySelectorAll('.room-card').forEach(b => b.onclick = () => { sfx.click(); enterRoom(b.dataset.id); });
    } catch (e) {
      if (e.code !== 'no_session') $('#lobby-grid').innerHTML = `<p>Can't reach the game server (${esc(e.message)}). Retrying…</p>`;
    }
  };
  await draw();
  if (!ended) lobbyTimer = setInterval(draw, 2000);
}

// ---------- room ----------
let es = null;
let view = null;               // latest room view from the server
let rs = null;                 // this client's state for the current round
let chip = null;

function leaveRoom() {
  es?.close(); es = null;
  clearInterval(lobbyTimer); lobbyTimer = null;
  view = null; rs = null;
  betSlip.clear(); picker.reset();
  showBetPanel(false); hideResults(); showWait(null);
  race.hud.hidden = true;
}

function enterRoom(id) {
  leaveRoom();
  if (ended) return;
  $('#lobby').classList.remove('on');
  $('#back-btn').hidden = false;
  $('#home-btn').hidden = true;
  history.replaceState(null, '', `${location.pathname}${location.search}#room=${id}`);
  // (an event stream can't carry a header; the room's events are the same for everyone and need no session)
  es = new EventSource(`/api/game/rooms/${id}/events`);
  es.addEventListener('room', e => onRoom(JSON.parse(e.data)));
  es.onerror = () => showWait('Reconnecting…');
}

function onRoom(v) {
  showWait(null);
  offset = v.server_time - Date.now();
  view = v;
  const r = v.round;
  if (!r) return;
  if (!rs || rs.id !== r.id) startRound(v);
  // the recording reveals nothing about the result, so fetch it as soon as it's ready
  if (r.recording_ready && !rs.recordingP) {
    rs.recordingP = fetch(`/api/game/rounds/${r.id}/recording`, { headers: { 'x-session-token': token } }).then(x => x.arrayBuffer()).then(buf => {
      if (rs?.id === r.id) race.setRecording(decodeRecording(buf));
    });
  }
  // bets closed: the roll slot runs from closes_at to the countdown (race_starts_at less the countdown, once known);
  // the marbles roll into their places in it once the race is cast
  if (r.phase !== 'betting' && r.phase !== 'void') {
    race.close({ at: toPerf(r.closes_at), until: r.race_starts_at ? toPerf(r.race_starts_at - r.rules.countdown_seconds * 1000) : undefined,
      goAt: r.race_starts_at ? toPerf(r.race_starts_at) : null });
  }
  if (r.result && !rs.cast) { rs.cast = true; race.cast(r.result); logResult(v); }
  if (r.phase === 'betting') {
    if (!rs.betting) { rs.betting = true; showBetPanel(true); }
    renderBetPanel();
  } else {
    // the unconfirmed slip is dropped when betting closes: only confirmed bets race
    if (betSlip.total() || picker.picks.length) { betSlip.clear(); picker.reset(); }
    showBetPanel(false);
  }
  if (r.phase === 'closed' && !rs.playing) showWait('Bets closed — setting up the race…');
  if ((r.phase === 'racing' || r.phase === 'settled') && !rs.playing && r.race_starts_at) {
    rs.playing = true;
    const goAt = toPerf(r.race_starts_at);
    // (once the race is ready, the bets are waited for 1.5 s more at most: the race screen shows them)
    rs.recordingP?.then(() => race.ready).then(ok => Promise.race([rs?.betsP, new Promise(done => setTimeout(done, 1500))]).then(() => ok)).then(ok => {
      if (!ok || rs?.id !== r.id) return;
      showWait(null);
      race.play({ picks: singlesOf(rs.bets), follow: marblesOf(rs.bets)[0], sequences: sequencesOf(rs.bets), record: bestOf(view), goAt, onDone: () => { rs.raceDone = true; maybeShowResults(); } });
    });
  }
  if (r.phase === 'settled') { rs.settlement = r.settlement; maybeShowResults(); }
  if (r.phase === 'void' && !rs.voided) { rs.voided = true; showWait('This round was cancelled — stakes refunded'); refreshMe(); }
  renderTopBar();
}

function startRound(v) {
  const r = v.round;
  // pending: this player's slips in the round still waiting on the wallet (slip id → cents); confirming: the Confirm
  // press in progress ({ key, total (coins) }), which locks the slip until it is answered
  rs = { id: r.id, bets: {}, lastBets: {}, pending: new Map(), confirming: null, unsure: null, betting: false, cast: false, playing: false, raceDone: false,
    settlement: null, shown: false, voided: false, recordingP: null, betsP: null };
  picker.reset(); betSlip.clear();
  hideResults();
  race.hud.hidden = true; race.hud.innerHTML = '';
  race.stage({ lineup: FIELD.filter(d => r.rules.field.includes(d.id)), seed: r.seed, order: r.order, track: r.rules.track ?? null });
  if (!chip || !r.rules.chips.includes(chip)) chip = r.rules.chips[0];
  // pick up bets made before a reload (the race screen shows them, so it waits for them, for 1.5 s at most once the
  // race is ready), and the slips still waiting on the wallet, which are asked about until they are answered
  const mine = rs;
  const bets = api(`/api/game/rooms/${v.id}`).then(({ bets, last_bets, pending }) => {
    if (rs !== mine) return;
    mine.bets = stakesOf(bets.filter(b => b.status === 'open' || b.status === 'won' || b.status === 'lost'));
    mine.lastBets = stakesOf(last_bets ?? []);
    for (const p of pending ?? []) if (!mine.pending.has(String(p.id))) { mine.pending.set(String(p.id), p.total); pollSlip(mine, p.id); }
    renderBetPanel();
  }).catch(() => {});
  rs.betsP = bets;
  // joined after the race already ended: just wait for the next round
  if (r.phase === 'settled') { rs.raceDone = true; }
}

onTick(() => {
  const r = view?.round;
  if (!r || r.phase !== 'betting') return;
  renderBetClock((r.closes_at - serverNow()) / 1000, r.rules.bet_seconds);
});

// Bets from the server as { key: coins } (a key is a marble, or a sequence: see server/bets.ts).
const stakesOf = bets => Object.fromEntries(bets.map(b => [b.ball, b.amount / 100]));

// ---------- the bet slip ----------
// Taps, ×2 and Rebet only change the slip, in this page. Confirm bet sends it: the server debits the slip's total from
// the wallet once, and the slip's chips become confirmed bets. While a Confirm is being answered the slip is locked.
const slipOpen = () => view?.round?.phase === 'betting' && rs && !rs.confirming && !ended;

function note(text, ms = 2500) {
  showWait(text);
  const at = note.at = Date.now();
  setTimeout(() => { if (note.at === at) showWait(null); }, ms);
}

// key: a marble, or a sequence (see server/bets.ts)
function placeBet(key, amount = chip) {
  if (!slipOpen() || !selectionKey(picksOf(String(key)), view.round.rules.field)) return false;
  betSlip.add(String(key), amount); sfx.chip(); renderBetPanel();
  return true;
}
// once the sequence is on the slip, the picks start again from 1st
function placeExact() {
  if (!slipOpen() || !picker.key()) return false;
  betSlip.add(picker.key(), chip); picker.reset(); sfx.chip(); renderBetPanel();
  return true;
}
function doubleBets() {
  if (!slipOpen() || !betSlip.total()) return false;
  betSlip.double(); sfx.chip(); renderBetPanel();
  return true;
}
function rebet() {
  if (!slipOpen() || betSlip.total() || !sum(rs.lastBets)) return false;
  betSlip.fill(rs.lastBets); sfx.chip(); renderBetPanel();
  return true;
}
function clearBets() {
  if (!slipOpen()) return false;
  betSlip.clear(); picker.reset(); sfx.click(); renderBetPanel();
  return true;
}

// A confirmed slip: the balance from the reply (less the slip, if the wallet couldn't be read), and the hub hears of
// the debit even if the player has left the room since; the round's bets only while this page still shows it.
function confirmed(mine, res, totalCents) {
  if (res.balance != null) balance = res.balance; else if (balance != null) balance -= totalCents;
  notifyBalance(HUB);
  if (rs === mine) { mine.bets = stakesOf(res.bets); renderBetPanel(); }
  renderTopBar();
}

// The answers that say what became of a slip: the slips route refused it, so it was never staked. Anything else that
// isn't a slip (no reply, a 5xx, a 429 from the rate limiter, a 408, any other 4xx) says nothing about it.
const SLIP_REFUSED = new Set(['insufficient_balance', 'betting_closed', 'over_limit', 'bad_slip']);
const unanswered = e => e.code !== 'no_session' && !SLIP_REFUSED.has(e.code);

// Sends the slip under `key`. A request that gets no answer about the slip is sent again with the same key, which
// the server answers with the slip it made the first time, so the slip is never debited twice.
async function sendSlip(roomId, body) {
  const end = Date.now() + resendForMs;
  for (let wait = 500; ; wait = Math.min(wait * 2, 4000)) {
    try {
      return await api(`/api/game/rooms/${roomId}/slips`, { method: 'POST', body });
    } catch (e) {
      if (!unanswered(e) || Date.now() + wait > end || ended) throw e;
    }
    await sleep(wait);
  }
}

// Takes `bets` ({ key: coins }) off the slip, as far as the slip still has them.
function takeOff(bets) {
  const left = { ...betSlip.bets };
  for (const [key, coins] of Object.entries(bets)) {
    const rest = (left[key] || 0) - coins;
    if (rest > 0) left[key] = rest; else delete left[key];
  }
  betSlip.fill(left);
}

// Confirm bet. A press whose answer never came (rs.unsure: its key, body and chips) is settled first: sent again
// under its own key with its own body (the server answers a known key with the slip that key made, whatever the
// body), and its chips come off the slip if it went through. Only once its outcome is known does the rest of the
// slip go under a new key, so chips are never debited twice, however the slip was changed in between.
async function confirmBets() {
  if (!slipOpen() || !betSlip.total()) return false;
  const mine = rs;
  mine.confirming = { total: betSlip.total() };
  sfx.chip(); renderBetPanel();
  try {
    if (mine.unsure && !(await settleUnsure(mine))) return false;
    if (rs !== mine || view?.round?.phase !== 'betting') return false;
    if (!betSlip.total()) return true;   // the earlier press was all there was, and it went through
    return await sendNew(mine);
  } finally {
    if (rs === mine) { mine.confirming = null; renderBetPanel(); }
  }
}

// The earlier unanswered press, sent again. True once its outcome is known (and its chips are off the slip if it
// went through); false while there is still no answer.
async function settleUnsure(mine) {
  const u = mine.unsure;
  let res;
  try {
    res = await sendSlip(u.roomId, u.body);
  } catch (e) {
    if (unanswered(e) || e.code === 'no_session') {
      if (e.code !== 'no_session' && rs === mine) note("Still no answer about your last bet from the game server. Try again", 4000);
      return false;
    }
    mine.unsure = null;   // refused (not enough coins, betting closed ...): those chips were never staked
    return true;
  }
  mine.unsure = null;
  if (rs === mine) takeOff(u.bets);
  if (res.slip.status === 'confirmed') confirmed(mine, res, u.total * 100);
  else { mine.pending.set(String(res.slip.id), u.total * 100); pollSlip(mine, res.slip.id); }
  return true;
}

// The slip under a new key: one debit for its total.
async function sendNew(mine) {
  const r = view.round, roomId = view.id;
  const lines = betSlip.lines(), drafted = { ...betSlip.bets }, total = betSlip.total();
  const key = crypto.randomUUID();
  const body = { key, round_id: r.id, bets: lines };
  mine.confirming = { key, total };
  renderBetPanel();
  let res;
  try {
    res = await sendSlip(roomId, body);
  } catch (e) {
    if (rs !== mine || e.code === 'no_session') return false;
    if (unanswered(e)) {
      // its outcome is unknown: the next Confirm settles it before anything else is sent
      mine.unsure = { key, roomId, body, bets: drafted, total };
      note("Couldn't confirm your bet (no answer from the game server). Try again", 4000);
      refreshRoom(mine);   // (it may have gone through: show the bets the server has)
    } else {
      if (e.code === 'insufficient_balance') flashBalance();
      note(e.message, 3500);   // insufficient_balance, over_limit and bad_slip keep the slip; betting_closed drops it
    }
    return false;
  }
  if (rs !== mine) {   // left the room meanwhile: the debit still counts
    if (res.slip.status === 'confirmed') confirmed(mine, res, total * 100); else pollSlip(mine, res.slip.id);
    return false;
  }
  betSlip.clear();
  if (res.slip.status === 'confirmed') {
    confirmed(mine, res, total * 100);
    return true;
  }
  // 202: the wallet hasn't answered yet. The slip is now "Confirming…" until it does (asked every second, 30 s at most).
  mine.pending.set(String(res.slip.id), total * 100);
  renderBetPanel();
  const status = await pollSlip(mine, res.slip.id);
  if (rs !== mine) return false;
  // refused by the wallet: the chips go back on the slip (while betting is open) to change and try again
  if (status === 'rejected' && view?.round?.phase === 'betting' && !betSlip.total()) betSlip.fill(drafted);
  return status === 'confirmed';
}

// Asks about a slip waiting on the wallet every second (30 s at most) until it is answered; returns its status.
async function pollSlip(mine, id) {
  const end = Date.now() + POLL_FOR_MS;
  while (Date.now() < end) {
    await sleep(POLL_MS);
    if (ended) return null;   // (it goes on after the player leaves the room: a debit that lands still updates the balance)
    let res;
    try { res = await api(`/api/game/slips/${id}`); } catch (e) {
      if (e.code === 'no_session' || e.code === 'no_slip') return null;
      continue;   // a failed poll isn't the slip's outcome
    }
    const status = res.slip.status;
    if (status === 'debiting') continue;
    mine.pending.delete(String(id));
    if (status === 'confirmed') confirmed(mine, res, res.slip.total);
    if (rs !== mine) return status;
    if (status === 'rejected') { flashBalance(); note("You don't have enough coins for this bet", 3500); }
    else if (status === 'late') note('Betting closed before your bet was confirmed. It will be refunded.', 4000);
    renderBetPanel();
    return status;
  }
  if (rs === mine && !ended) note('Your bet is still being confirmed. It is in My bets once it is', 4000);
  return 'debiting';
}

// The round's confirmed bets and waiting slips as the server has them.
async function refreshRoom(mine) {
  try {
    const { room, bets, pending } = await api(`/api/game/rooms/${view.id}`);
    if (rs !== mine || String(room.round?.id) !== String(mine.id)) return;
    mine.bets = stakesOf(bets.filter(b => b.status === 'open' || b.status === 'won' || b.status === 'lost'));
    for (const p of pending ?? []) if (!mine.pending.has(String(p.id))) { mine.pending.set(String(p.id), p.total); pollSlip(mine, p.id); }
    renderBetPanel();
  } catch { /* the next Confirm sends the same key */ }
}

async function refreshMe() {
  try {
    const me = await api('/api/game/me');
    if (setBalance(me.balance)) notifyBalance(HUB);
    renderTopBar();
  } catch { /* keep the last balance */ }
}

// Results appear once this client's playback has finished and the server has settled.
async function maybeShowResults() {
  if (!rs || rs.shown || !rs.raceDone || !rs.settlement) return;
  rs.shown = true;
  const S = rs.settlement, r = view.round, rules = r.rules;
  let mine = { bets: [], balance: null };
  try { mine = await api(`/api/game/rounds/${r.id}/mine`); } catch { /* show without payouts */ }
  const changed = setBalance(mine.balance);
  const placed = mine.bets.filter(b => b.status !== 'refunded');
  const bets = stakesOf(placed);
  const staked = sum(bets);
  const returned = mine.bets.reduce((a, b) => a + b.payout, 0) / 100;
  const J = S.jackpot;
  const onWinner = placed.reduce((a, b) => a + (b.ball === S.order[0] ? b.amount : 0), 0);   // cents
  const myShare = J?.paid ? jackpotShare(J.pool, onWinner, J.total) / 100 : 0;
  const jackpot = !J ? null : J.first ? { first: true, time: J.time_ms / 1000 }
    : J.paid ? { paid: J.paid / 100, backers: J.backers, mine: myShare, time: J.time_ms / 1000, prev: J.prev_ms / 1000 }
    : { rolled: J.rolled / 100, time: J.time_ms / 1000, prev: J.prev_ms / 1000 };
  const nextAt = performance.now() + rules.result_seconds * 1000;
  drawResults({ order: S.order, timeOf: Object.fromEntries(S.order.map((id, i) => [id, S.times_ms?.[i] != null ? S.times_ms[i] / 1000 : null])),
    bets, payouts: rules.payouts_pct.map(p => p / 100), exactPayouts: rules.exact_payouts_pct.map(p => p / 100), staked, returned: returned + myShare, nextIn: rules.result_seconds, jackpot });
  race.hud.hidden = true;
  renderTopBar();
  if (changed) notifyBalance(HUB);   // the winnings were credited
  const tick = () => { if (!rs?.shown || rs.id !== r.id) return; setNextIn((nextAt - performance.now()) / 1000); setTimeout(tick, 250); };
  tick();
}

function logResult(v) {
  const r = v.round;
  console.log([`[Marble Derby] ${v.name}, round ${r.number}: result revealed when bets closed (sha256 ${r.result_hash.slice(0, 16)}…, salt ${r.salt})`,
    ...r.result.map((id, i) => `  ${ordinal(i + 1).padEnd(4)} #${fieldById[id].no} ${fieldById[id].name}${rs?.bets[id] ? `  ← bet ${rs.bets[id]}` : ''}`),
    `  Course: ${r.order.map(m => MODULE_INFO[m].name).join(' → ')}`].join('\n'));
}

const bestOf = v => v?.best_time_ms ? { time: v.best_time_ms / 1000, id: v.best_ball } : null;

const renderTopBar = () => drawTop({ balance: balance == null ? null : balance / 100,
  label: view ? `${view.name} · ${trackLabel(view.track)} · #${view.round?.number ?? ''} · 👀 ${view.online}` : 'Lobby', jackpot: view ? view.jackpot / 100 : null, best: bestOf(view) });

function renderBetPanel() {
  const r = view?.round;
  if (!r || !rs || r.phase !== 'betting') return;
  drawBetPanel({
    confirmed: rs.bets, slip: betSlip.bets, pending: sum(Object.fromEntries(rs.pending)) / 100, chips: r.rules.chips, chip,
    // (a balance the wallet couldn't tell leaves Confirm to the server)
    balance: balance == null ? Infinity : balance / 100, payouts: r.rules.payouts_pct.map(p => p / 100), canTopUp: false,
    exactPayouts: r.rules.exact_payouts_pct.map(p => p / 100), lastBets: rs.lastBets, maxBet: r.rules.max_bet_per_round / 100, busy: Boolean(rs.confirming),
    onBet: id => placeBet(id), onExact: placeExact, onChip: c => { chip = c; renderBetPanel(); },
    onConfirm: confirmBets, onClear: clearBets, onRebet: rebet, onDouble: doubleBets,
  });
}

async function loadHistory(roomId) {
  const h = await api(`/api/game/rooms/${roomId}/history`);
  return {
    rows: FIELD.map(d => ({ id: d.id, firsts: h.balls[d.id]?.firsts ?? 0, n: h.balls[d.id]?.races ?? 0, median: h.balls[d.id]?.median_place ?? null })),
    rounds: h.rounds_counted, jackpot: h.jackpot / 100,
    best: h.best.time_ms ? { time: h.best.time_ms / 1000, id: h.best.ball } : null,
    recent: h.recent.map(x => ({ n: x.number, winner: x.order[0], time: x.winner_time_ms != null ? x.winner_time_ms / 1000 : null, jackpot: x.jackpot_paid > 0 })),
    note: 'this room, last 500 rounds',
  };
}

// The rules of the room on screen, as the menu tells them.
const info = () => {
  const rules = view?.round?.rules;
  return rules ? { payouts: rules.payouts_pct.map(p => p / 100), exactPayouts: rules.exact_payouts_pct.map(p => p / 100), jackpotRate: rules.jackpot_rate_bp / 10000,
    betSeconds: rules.bet_seconds, chips: rules.chips, maxBet: rules.max_bet_per_round / 100, jackpot: view.jackpot / 100, best: bestOf(view), hub: true } : null;
};

// A page of the player's bet record: the newest rounds, or the ones before round `before`.
async function loadRecord(before) {
  const r = await api(`/api/game/me/bets${before ? `?before=${before}` : ''}`);
  return {
    more: r.more,
    rounds: r.rounds.map(x => ({
      id: x.round_id, room: x.room_name, n: x.number, at: x.at, status: x.status, net: x.net === null ? null : x.net / 100, jackpot: x.jackpot / 100,
      bets: x.bets.map(b => ({ picks: b.picks, stake: b.amount / 100, returned: (b.status === 'refunded' ? b.amount : b.payout) / 100, places: b.places })),
    })),
  };
}

// hub: the games site's address (GET /api/status → hub).
export async function startRemote({ hub }) {
  HUB = hub;
  $('#balance').title = 'Your MINI GAMES coins';
  // "Open this game from MINI GAMES": framed, its button asks the hub to close the game; else it is a link to the hub
  $('#to-hub').href = hub ?? '/';
  closeOnClick($('#to-hub'), hub);
  // home: framed, ask the hub to close the game (never navigate the frame to the hub); else go to the hub
  $('#home-btn').onclick = () => { sfx.click(); if (inHub()) closeToHub(hub); else if (hub) location.href = hub; };
  const leave = button => ({ label: button === '#back-btn' ? 'Exit to lobby' : 'Exit the game', go: () => $(button).onclick(),
    text: 'Your balance is kept. A race you have confirmed a bet on still runs, and pays, if you leave.' });
  ({ closeMenu } = wireChrome({ info, history: () => loadHistory(view.id), record: loadRecord, inRoom: () => Boolean(view), exit: () => leave(view ? '#back-btn' : '#home-btn') }));
  $('#back-btn').onclick = () => { sfx.click(); history.replaceState(null, '', location.pathname + location.search); showLobby(); };
  window.__game = {
    mode: 'remote', race, enterRoom, showLobby, placeBet, placeExact, doubleBets, rebet, clearBets, confirmBets, picker, betSlip,
    me: () => api('/api/game/me'), get ended() { return ended; },
    get resendForMs() { return resendForMs; }, set resendForMs(ms) { resendForMs = ms; },   // (tests: shorter resends)
    get player() { return player; }, get balance() { return balance; }, get view() { return view; }, get round() { return rs; }, get offset() { return offset; },
  };

  // The session: a launch from the hub (?launch=, taken out of the address at once) replaces the stored one. A used
  // or expired launch (say, a reload of the launch address) falls back to the stored session.
  const { launch, rest } = launchFrom(location.search);
  if (launch !== null) {
    history.replaceState(null, '', location.pathname + rest + location.hash);
    try {
      const s = await startSession(launch);
      token = s.token;      // kept in memory first: storage may be blocked in the hub's frame
      storeToken(s.token);
    } catch (e) {
      if (e.code !== 'bad_launch') {
        return showError(e.code === 'unreachable' ? `Can't reach MINI GAMES right now (${e.message}). Try again in a moment.` : e.message);
      }
      // refused: never fall back to the stored session (a shared device's other player); drop it
      const old = storedToken();
      if (old) dropToken(old);
    }
  }
  token ??= storedFallback(launch, storedToken());
  if (!token) return noSession();
  try {
    const me = await api('/api/game/me');
    player = me.player;
    setBalance(me.balance);
  } catch (e) {
    if (e.code !== 'no_session') showError(`Can't reach the game server (${e.message}).`);
    return;
  }
  const deep = location.hash.match(/room=([\w]+)/);
  if (deep) return enterRoom(deep[1]);   // (a reload in a room: straight back to it)
  showIntro();
  await showLobby();   // (awaited: the rooms are listed when this resolves)
}
