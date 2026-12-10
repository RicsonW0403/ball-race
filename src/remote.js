// Server mode: the rooms run on this game's own server (server/). The server draws every round, simulates
// the race once and settles the bets; this client shows the lobby, takes bets, and plays back the server's
// recording in step with the server's clock. Balances are wallets on the server: a guest wallet (a token
// kept in this browser), or, signed in with Neon Auth, the account's wallet on every device. Signing in
// the first time moves this browser's guest coins to the account.
import { FIELD, fieldById } from './data.js';
import { sfx } from './sfx.js';
import { MODULE_INFO } from './track.js';
import { TRACKS } from './sim/core.js';

const trackLabel = id => TRACKS[id]?.name ?? '';
const trackSeconds = id => TRACKS[id] ? `${TRACKS[id].seconds[0]}–${TRACKS[id].seconds[1]}s` : '';
import { decodeRecording } from './sim/recording.js';
import { jackpotShare, picksOf } from '../server/bets.ts';
import { race, picker, marblesOf, singlesOf, sequencesOf, $, onTick, ordinal, sum, renderTop as drawTop, renderBetPanel as drawBetPanel, renderBetClock, showBetPanel, showWait,
  renderResults as drawResults, hideResults, setNextIn, flashBalance, wireChrome, jackpotIcon } from './app.js';

const TOKEN_KEY = 'marble-derby-player';
let SERVER = '';
let token = null;            // guest token
let player = null;           // { id, name, balance (cents) }
let authClient = null;       // Neon Auth client, when the server has accounts
let account = null;          // { email, name } while signed in
let jwt = null, jwtExp = 0;  // Neon Auth token for the API (valid 15 minutes)
let sessionJwtOf = null;     // from auth-client.ts, loaded with the client
let closeHistory = () => {}; // from wireChrome
let offset = 0;              // server clock - local clock (ms)
const serverNow = () => Date.now() + offset;
const toPerf = serverMs => performance.now() + (serverMs - serverNow());   // a server time on the performance clock

// The Neon Auth token for the API: the session's JWT (the SDK refetches the session when it expires).
async function bearer(force = false) {
  if (!force && jwt && Date.now() < jwtExp - 60_000) return jwt;
  jwt = await sessionJwtOf(authClient);
  jwtExp = jwt ? JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp * 1000 : 0;
  return jwt;
}

// Signed in, requests carry the account's token and never the guest token (except `withGuest`, used once
// to move the guest wallet to the account). An expired token is refreshed and the request retried; if
// Neon Auth no longer has the session, the error says so: it never falls back to the guest wallet.
async function api(path, { method = 'GET', body, withGuest = false, asAccount = false, retried = false } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (account || asAccount) {
    const t = await bearer();
    if (!t) {
      // Neon Auth ended the session: ask to sign in again (or play as a guest) rather than switch wallets.
      showAccount('signin', 'You were signed out. Sign in again to play with your account’s coins.');
      throw Object.assign(new Error('You were signed out'), { status: 401, code: 'signed_out' });
    }
    headers.authorization = `Bearer ${t}`;
  }
  if (token && (!account || withGuest)) headers['x-player-token'] = token;
  const r = await fetch(SERVER + path, { method, headers, body: body && JSON.stringify(body) });
  const json = await r.json().catch(() => null);
  if (r.status === 401 && (account || asAccount) && json?.code === 'auth_expired' && !retried) {
    await bearer(true);
    return api(path, { method, body, withGuest, asAccount, retried: true });
  }
  if (!r.ok) throw Object.assign(new Error(json?.error || json?.message || r.statusText), { status: r.status, code: json?.code });
  return json;
}

async function ensureGuest() {
  token = localStorage.getItem(TOKEN_KEY);
  if (token) {
    try { player = (await api('/api/game/me')).player; return; } catch (e) { if (e.status !== 401) throw e; }
  }
  const r = await api('/api/game/players', { method: 'POST', body: {} });
  token = r.token; player = r.player;
  localStorage.setItem(TOKEN_KEY, token);
}

// Open the wallet of the account Neon Auth is signed in to (`who`: { email, name }). The first time, it
// takes over this browser's guest wallet, whose token then stops working, so it's dropped here. Only
// once the wallet is open does the game switch to the account (no request can go out signed in but
// without a wallet).
async function useAccount(who) {
  jwt = null;
  const r = await api('/api/game/account', { method: 'POST', withGuest: true, asAccount: true });
  player = r.player;
  account = who;
  if (r.linked === 'guest') { localStorage.removeItem(TOKEN_KEY); token = null; }
  return r;
}

async function ensurePlayer() {
  token = localStorage.getItem(TOKEN_KEY);
  if (authClient) {
    const s = await authClient.getSession().catch(() => null);
    const u = s?.data?.user;
    if (u) {
      try { await useAccount({ email: u.email, name: u.name }); renderAccountBtn(); return; } catch (e) {
        console.warn('[account] could not open the account wallet, playing as a guest:', e.message);
        account = null; jwt = null;
      }
    }
  }
  await ensureGuest();
  renderAccountBtn();
}

// ---------- account (Neon Auth) ----------
const renderAccountBtn = () => {
  const b = $('#acct-btn');
  b.hidden = !authClient;
  b.classList.toggle('on', Boolean(account));
  b.title = account ? `Signed in as ${account.email}` : 'Sign in to keep your coins';
};

const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const authCall = async p => { const { data, error } = await p; if (error) throw new Error(error.message || 'Something went wrong'); return data; };

function showAccount(mode = account ? 'me' : 'signin', note = '') {
  const body = $('#account .body');
  $('#history').hidden = true;   // it may show this wallet's bets, and the wallet may be about to change
  $('#account').hidden = false;
  if (mode === 'me') {
    body.innerHTML = `<p style="margin-top:8px">Signed in as <b>${esc(account.name || account.email)}</b> (${esc(account.email)}).</p>
      <p style="margin-top:6px">Your coins are saved to your account: sign in on any device to play with them.</p>
      <div class="acct-form"><button class="btn small" data-act="signout">Sign out</button></div>`;
    body.querySelector('[data-act=signout]').onclick = () => signOut();
    return;
  }
  const coinsNow = (player?.balance ?? 0) / 100;
  const titles = { signin: 'Sign in', signup: 'Create account', forgot: 'Email me a code', reset: 'Set password and sign in' };
  body.innerHTML = `<form class="acct-form">
      <p>${mode === 'signup' || mode === 'signin' ? `Sign in to keep your coins on every device. Your <b>${coinsNow.toLocaleString()}</b> coins here move to your account the first time.`
        : mode === 'forgot' ? 'We\'ll email you a code to choose a new password.' : 'Enter the code we emailed you and a new password.'}</p>
      <input name="email" type="email" placeholder="Email" autocomplete="username" required ${mode === 'reset' ? 'readonly' : ''}>
      ${mode === 'signup' ? '<input name="name" placeholder="Name shown in the game" maxlength="24" autocomplete="nickname">' : ''}
      ${mode === 'reset' ? '<input name="code" placeholder="Code from the email" inputmode="numeric" autocomplete="one-time-code" required>' : ''}
      ${mode !== 'forgot' ? `<input name="password" type="password" placeholder="${mode === 'signin' ? 'Password' : 'Password (8+ characters)'}" minlength="${mode === 'signin' ? 1 : 8}" autocomplete="${mode === 'signin' ? 'current-password' : 'new-password'}" required>` : ''}
      <p class="err" ${note ? '' : 'hidden'}>${esc(note)}</p>
      <button class="btn small primary" type="submit">${titles[mode]}</button>
      <p class="links">${mode === 'signin' ? '<a href="#" data-go="signup">Create an account</a> · <a href="#" data-go="forgot">Forgot password?</a>'
        : '<a href="#" data-go="signin">I have an account</a>'}${account ? ' · <a href="#" data-guest>Play as a guest</a>' : ''}</p>
    </form>`;
  const form = body.querySelector('form');
  if (showAccount.email) form.email.value = showAccount.email;
  form.querySelectorAll('[data-go]').forEach(a => a.onclick = e => { e.preventDefault(); showAccount.email = form.email.value; showAccount(a.dataset.go); });
  form.querySelector('[data-guest]')?.addEventListener('click', e => { e.preventDefault(); signOut(); });
  form.onsubmit = async e => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]'), err = form.querySelector('.err');
    const before = account;
    btn.disabled = true; err.hidden = true;
    const email = form.email.value.trim(), password = form.password?.value;
    showAccount.email = email;
    try {
      if (mode === 'signup') await authCall(authClient.signUp.email({ email, password, name: form.name.value.trim() || email.split('@')[0] }));
      else if (mode === 'signin') await authCall(authClient.signIn.email({ email, password }));
      else if (mode === 'forgot') { await authCall(authClient.emailOtp.sendVerificationOtp({ email, type: 'forget-password' })); showAccount('reset'); return; }
      else {
        await authCall(authClient.emailOtp.resetPassword({ email, otp: form.code.value.trim(), password }));
        await authCall(authClient.signIn.email({ email, password }));
      }
      const s = await authCall(authClient.getSession());
      const r = await useAccount({ email: s.user.email, name: s.user.name });
      renderAccountBtn(); renderTopBar();
      showAccount('me');
      $('#account .body').insertAdjacentHTML('afterbegin', `<p style="margin-top:8px"><b>${r.linked === 'guest' ? 'Your coins are now on your account.' : r.linked === 'new' ? 'Welcome! Your account has its starting coins.' : 'Welcome back!'}</b></p>`);
    } catch (ex) {
      account = before; jwt = null;   // nothing changed: still whatever this browser was before
      const errNow = $('#account .err');
      if (errNow) { errNow.textContent = ex.message; errNow.hidden = false; }
    } finally {
      btn.disabled = false;
    }
  };
}

async function signOut() {
  await authClient.signOut().catch(() => {});
  account = null; jwt = null;
  closeHistory();               // it may show the account's bets
  await ensureGuest();          // back to this browser's guest wallet (a new one if it moved to the account)
  renderAccountBtn(); renderTopBar();
  $('#account').hidden = true;
}

// ---------- lobby ----------
let lobbyTimer = null;
async function showLobby() {
  leaveRoom();
  $('#lobby').classList.add('on');
  $('#back-btn').hidden = true;
  $('#home-btn').hidden = false;
  drawTop({ balance: player.balance / 100, label: 'Lobby' });
  const draw = async () => {
    try {
      const { rooms, server_time } = await api('/api/game/rooms');
      offset = server_time - Date.now();
      $('#lobby-grid').innerHTML = rooms.map(r => {
        const left = r.phase === 'betting' ? Math.max(0, Math.ceil((r.closes_at - server_time) / 1000)) : null;
        const label = { betting: `Betting · ${left}s`, closed: 'Starting', racing: 'Racing', settled: 'Results', void: 'Restarting' }[r.phase] || 'Opening';
        return `<button class="room-card" data-id="${r.id}">
          <span class="rn">${r.name}${r.track ? ` <i class="trk ${r.track}">${trackLabel(r.track)} · ${trackSeconds(r.track)}</i>` : ''}</span>
          <span class="ph"><b class="${r.phase}">${label}</b> · round ${r.round}</span>
          <span class="card-jp">${jackpotIcon('card')}<b>${(r.jackpot / 100).toLocaleString()}</b></span>
          <small>👀 ${r.online} watching${r.best_time_ms ? ` · best ${(r.best_time_ms / 1000).toFixed(2)}s` : ''}</small>
        </button>`;
      }).join('');
      $('#lobby-grid').querySelectorAll('.room-card').forEach(b => b.onclick = () => { sfx.click(); enterRoom(b.dataset.id); });
    } catch (e) {
      $('#lobby-grid').innerHTML = `<p style="color:#fff">Can't reach the game server (${e.message}). Retrying…</p>`;
    }
  };
  await draw();
  lobbyTimer = setInterval(draw, 2000);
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
  showBetPanel(false); hideResults(); showWait(null);
  race.hud.hidden = true;
}

function enterRoom(id) {
  leaveRoom();
  $('#lobby').classList.remove('on');
  $('#back-btn').hidden = false;
  $('#home-btn').hidden = true;
  history.replaceState(null, '', `#room=${id}`);
  es = new EventSource(`${SERVER}/api/game/rooms/${id}/events`);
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
    rs.recordingP = fetch(`${SERVER}/api/game/rounds/${r.id}/recording`).then(x => x.arrayBuffer()).then(buf => {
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
      race.play({ picks: singlesOf(rs.bets), follow: marblesOf(rs.bets)[0], sequences: sequencesOf(rs.bets), goAt, onDone: () => { rs.raceDone = true; maybeShowResults(); } });
    });
  }
  if (r.phase === 'settled') { rs.settlement = r.settlement; maybeShowResults(); }
  if (r.phase === 'void') { showWait('This round was cancelled — stakes refunded'); refreshMe(); }
  renderTopBar();
}

function startRound(v) {
  const r = v.round;
  rs = { id: r.id, bets: {}, lastBets: {}, busy: false, inFlight: 0, betting: false, cast: false, playing: false, raceDone: false, settlement: null, shown: false, recordingP: null, betsP: null };
  picker.reset();
  hideResults();
  race.hud.hidden = true; race.hud.innerHTML = '';
  race.stage({ lineup: FIELD.filter(d => r.rules.field.includes(d.id)), seed: r.seed, order: r.order, track: r.rules.track ?? null });
  if (!chip || !r.rules.chips.includes(chip)) chip = r.rules.chips[0];
  // pick up bets made before a reload (the race screen shows them, so it waits for them, for 1.5 s at most once the
  // race is ready)
  const bets = api(`/api/game/rooms/${v.id}`).then(({ bets, last_bets }) => {
    if (rs?.id !== r.id) return;
    rs.bets = stakesOf(bets.filter(b => b.status === 'open' || b.status === 'won' || b.status === 'lost'));
    rs.lastBets = stakesOf(last_bets ?? []);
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

// One change to this round's bets: the server answers with the new balance and bets. True once it has.
async function changeBets(method, path, body) {
  const r = view?.round, mine = rs;
  if (!r || r.phase !== 'betting' || !mine) return false;
  mine.inFlight++; renderBetPanel();
  let done = false;
  try {
    const res = await api(`/api/game/rooms/${view.id}/bets${path}`, { method, ...(body && { body: { ...body, round_id: r.id } }) });
    player.balance = res.balance;
    mine.bets = stakesOf(res.bets);
    done = true;
  } catch (e) {
    flashBalance();
    showWait(e.message); setTimeout(() => showWait(null), 1500);
    // refused, or the answer was lost: show what the server really has
    await Promise.all([refreshMe(), api(`/api/game/rooms/${view?.id}`).then(({ room, bets }) => {
      if (room.round?.id === r.id) mine.bets = stakesOf(bets);
    }).catch(() => {})]);
  }
  mine.inFlight--;
  renderBetPanel(); renderTopBar();
  return done;
}

async function placeBet(key) {
  if (player.balance < chip * 100) { flashBalance(); return false; }
  sfx.chip();
  return changeBets('POST', '', { picks: picksOf(key), amount: chip });
}

// The buttons act on every bet at once, so one at a time, and not while a tap is still on its way.
async function once(fn) {
  const mine = rs;
  if (!mine || mine.busy || mine.inFlight) return;
  mine.busy = true; renderBetPanel();
  try { await fn(); } finally { mine.busy = false; renderBetPanel(); }
}
// once the server has the sequence, the picks start again from 1st (a refused bet keeps them, to try again)
const placeExact = () => once(async () => {
  const mine = rs;
  if (picker.key() && await placeBet(picker.key()) && rs === mine) picker.reset();
});
const doubleBets = () => once(async () => { sfx.chip(); await changeBets('POST', '/double', { staked: Math.round(sum(rs.bets) * 100) }); });
const rebet = () => once(async () => { sfx.chip(); await changeBets('POST', '/repeat', {}); });
const clearBets = () => once(async () => { sfx.click(); picker.reset(); await changeBets('DELETE', ''); });

async function refreshMe() {
  try { player = (await api('/api/game/me')).player; renderTopBar(); } catch { /* keep the last balance */ }
}

// Results appear once this client's playback has finished and the server has settled.
async function maybeShowResults() {
  if (!rs || rs.shown || !rs.raceDone || !rs.settlement) return;
  rs.shown = true;
  const S = rs.settlement, r = view.round, rules = r.rules;
  let mine = { bets: [], player };
  try { mine = await api(`/api/game/rounds/${r.id}/mine`); } catch { /* show without payouts */ }
  player = mine.player;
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
  if (myShare) sfx.jackpot(); else if (returned > 0) sfx.win();
  race.hud.hidden = true;
  renderTopBar();
  const tick = () => { if (!rs?.shown || rs.id !== r.id) return; setNextIn((nextAt - performance.now()) / 1000); setTimeout(tick, 250); };
  tick();
}

function logResult(v) {
  const r = v.round;
  console.log([`[Marble Derby] ${v.name}, round ${r.number}: result revealed when bets closed (sha256 ${r.result_hash.slice(0, 16)}…, salt ${r.salt})`,
    ...r.result.map((id, i) => `  ${ordinal(i + 1).padEnd(4)} #${fieldById[id].no} ${fieldById[id].name}${rs?.bets[id] ? `  ← bet ${rs.bets[id]}` : ''}`),
    `  Course: ${r.order.map(m => MODULE_INFO[m].name).join(' → ')}`].join('\n'));
}

const renderTopBar = () => drawTop({ balance: player.balance / 100, label: view ? `${view.name} · ${trackLabel(view.track)} · #${view.round?.number ?? ''} · 👀 ${view.online}` : 'Lobby' });

function renderBetPanel() {
  const r = view?.round;
  if (!r || !rs) return;
  const stats = renderBetPanel.stats?.roomId === view.id ? renderBetPanel.stats.balls : {};
  drawBetPanel({
    jackpot: view.jackpot / 100, best: view.best_time_ms ? { time: view.best_time_ms / 1000, id: view.best_ball } : null,
    confirmed: rs.bets, slip: {}, pending: 0, stats, chips: r.rules.chips, chip, balance: player.balance / 100, payouts: r.rules.payouts_pct.map(p => p / 100), canTopUp: false,
    exactPayouts: r.rules.exact_payouts_pct.map(p => p / 100), lastBets: rs.lastBets, maxBet: r.rules.max_bet_per_round / 100, busy: rs.busy || rs.inFlight > 0,
    onBet: id => placeBet(id), onExact: placeExact, onChip: c => { chip = c; renderBetPanel(); }, onCancel: clearBets, onRebet: rebet, onDouble: doubleBets,
  });
  // per-marble stats for the cards, refreshed once per round
  if (renderBetPanel.statsRound !== r.id) {
    renderBetPanel.statsRound = r.id;
    loadHistory(view.id).then(h => {
      renderBetPanel.stats = { roomId: view?.id, balls: Object.fromEntries(h.rows.map(x => [x.id, x])) };
      if (view?.round?.phase === 'betting') renderBetPanel();
    }).catch(() => {});
  }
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

export async function startRemote(server) {
  SERVER = server.replace(/\/$/, '');
  ({ closeHistory } = wireChrome({ history: () => loadHistory(view.id), record: loadRecord, inRoom: () => Boolean(view) }));
  // Accounts: only when the server has Neon Auth (GET /api/status → auth). The client is loaded on demand.
  const status = await fetch(`${SERVER}/api/status`).then(r => r.json()).catch(() => null);
  if (status?.auth) {
    const m = await import('./auth-client.ts').catch(() => null);
    if (m) { authClient = m.neonAuth(status.auth); sessionJwtOf = m.sessionJwt; }
  }
  $('#acct-btn').onclick = () => { sfx.click(); showAccount(); };
  $('#account .close').onclick = () => { sfx.click(); $('#account').hidden = true; };
  $('#account').onclick = e => { if (e.target.id === 'account') $('#account').hidden = true; };
  $('#back-btn').onclick = () => { sfx.click(); history.replaceState(null, '', location.pathname + location.search); showLobby(); };
  try { await ensurePlayer(); } catch (e) {
    $('#lobby').classList.add('on');
    $('#lobby-grid').innerHTML = `<p style="color:#fff">Can't reach the game server${SERVER ? ` at ${SERVER}` : ''} (${e.message}).</p>`;
    return;
  }
  const deep = location.hash.match(/room=([\w]+)/);
  if (deep) enterRoom(deep[1]); else showLobby();
  window.__game = {
    mode: 'remote', race, enterRoom, showLobby, placeBet, placeExact, doubleBets, rebet, clearBets, picker,
    showAccount, signOut, get account() { return account; }, me: () => api('/api/game/me'),
    get player() { return player; }, get view() { return view; }, get round() { return rs; }, get offset() { return offset; },
  };
}
