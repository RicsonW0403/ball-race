// The games hub: a grid of games. PLAY asks for confirmation (ENTER_POPUP) before opening the game.
import { SITE, ENTER_POPUP, GAMES } from './games.js';

// Links from before the hub existed (/#room=3) open that room in the marble race.
if (/^#room=/.test(location.hash)) location.replace('/ball-race' + location.hash);

const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

$('#hub-name').textContent = SITE.name;
document.title = SITE.name.replace(/\b\w+/g, w => w[0] + w.slice(1).toLowerCase());
// the ticker text twice in a row, so the scroll loops without a gap
$('#ticker').innerHTML = `<span>${esc(SITE.ticker)}</span><span>${esc(SITE.ticker)}</span>`;

// A game hosted as its own service (`launch`) is playable once this server lists it (GET /api/status → games).
// The grid is drawn at once with such games as Coming soon, and they turn playable when the status answers.
let status = null;
const playable = g => Boolean(g.url || (g.launch && status?.games?.includes(g.launch)));
const playButton = g => playable(g)
  ? `<button type="button" class="play" data-id="${esc(g.id)}" aria-label="Play ${esc(g.title)}">PLAY</button>`
  : '<button type="button" class="play" disabled>COMING SOON</button>';

$('#games').innerHTML = GAMES.map(g => `
  <article class="game${playable(g) ? '' : ' soon'}" data-id="${esc(g.id)}">
    <div class="art" ${g.art ? '' : `style="background: linear-gradient(150deg, ${esc(g.bg[0])}, ${esc(g.bg[1])})"`}>
      ${g.art ? `<img src="${esc(g.art)}" alt="" loading="lazy">` : `<span class="emoji">${esc(g.emoji)}</span>`}
      ${g.tag ? `<span class="tag">${esc(g.tag)}</span>` : ''}
      <span class="live" hidden></span>
      <span class="title">${esc(g.title)}</span>
    </div>
    ${playButton(g)}
  </article>`).join('');

fetch('/api/status').then(r => (r.ok ? r.json() : null)).catch(() => null).then(s => {
  status = s;
  for (const g of GAMES.filter(x => x.launch && playable(x))) {
    const card = document.querySelector(`.game[data-id="${g.id}"]`);
    card.classList.remove('soon');
    card.querySelector('button.play').outerHTML = playButton(g);
  }
});

// ---- the popup before a game opens ----
const pop = $('#enter-pop');
let pending = null;   // the game PLAY was pressed for
let opener = null;
$('#pop-title').textContent = ENTER_POPUP.title;
$('#pop-text').textContent = ENTER_POPUP.text;
$('#pop-cancel').textContent = ENTER_POPUP.cancel;
$('#pop-go').textContent = ENTER_POPUP.confirm;

function ask(game, from) {
  pending = game;
  opener = from;
  pop.hidden = false;
  requestAnimationFrame(() => pop.classList.add('on'));
  $('#pop-go').focus();
}
function close() {
  if (launching) return;
  pending = null;
  showError(null);
  pop.classList.remove('on');
  pop.hidden = true;
  opener?.focus();
}

$('#games').addEventListener('click', e => {
  // the PLAY button, or the picture above it
  const card = e.target.closest('button.play:not([disabled]), .game:not(.soon) .art')?.closest('.game');
  const game = card && GAMES.find(g => g.id === card.dataset.id);
  if (game && playable(game)) ask(game, e.target.closest('.game').querySelector('button.play'));
});
$('#pop-cancel').addEventListener('click', close);
// ---- launching a game hosted as its own service ----
let launching = false;
function showError(text) {
  $('#pop-err').textContent = text ?? '';
  $('#pop-err').hidden = !text;
}
function setBusy(on) {
  launching = on;
  $('#pop-go').disabled = on;
  $('#pop-cancel').disabled = on;
  $('#pop-go').textContent = on ? 'Opening…' : ENTER_POPUP.confirm;
}
async function launch(game) {
  setBusy(true);
  showError(null);
  try {
    // the same player as Marble Derby: this browser's guest wallet, or the signed-in account's
    const { initWallet, ensurePlayer, api } = await import('../wallet.js');
    await initWallet('', status);
    await ensurePlayer();
    const { url } = await api('/api/platform/launch', { method: 'POST', body: { game: game.launch } });
    location.href = url;
  } catch (e) {
    setBusy(false);
    showError(`Couldn't open ${game.title}: ${e.message}`);
  }
}

// Back from a game can restore this page from the browser's page cache, popup and all: start it fresh.
addEventListener('pageshow', e => {
  if (!e.persisted) return;
  setBusy(false);
  close();
});

$('#pop-go').addEventListener('click', () => {
  if (!pending || launching) return;
  if (pending.launch) launch(pending);
  else location.href = pending.url;
});
pop.addEventListener('click', e => { if (e.target === pop) close(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !pop.hidden) close(); });

// ---- live room counts (only when this server runs the rooms; the hub works without them) ----
for (const g of GAMES.filter(g => g.live)) {
  fetch(g.live).then(r => (r.ok ? r.json() : null)).then(d => {
    const n = d?.rooms?.length;
    if (!n) return;
    const watching = d.rooms.reduce((s, r) => s + (r.online || 0), 0);
    const el = document.querySelector(`.game[data-id="${g.id}"] .live`);
    el.textContent = `${n} room${n === 1 ? '' : 's'}${watching ? ` · ${watching} watching` : ''}`;
    el.hidden = false;
  }).catch(() => {});
}
