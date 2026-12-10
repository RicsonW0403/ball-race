// Picks the mode from GET /api/status (modeOf in launch.js):
// - remote: platform mode with the rooms running. The lobby of shared rooms, played through a game session from the
//   hub's ?launch= token, with the coins in the MINI GAMES wallet.
// - unavailable: platform mode, but the rooms aren't running (starting, stopped or failed). Never demo coins inside
//   the hub: the page says to try again, and its button goes back to the hub (closes the game when framed). The
//   launch token is taken out of the address unused.
// - local: no platform (or no server, or ?mode=local). The whole room runs in this browser with demo coins.
import { closeOnClick } from './hub-bridge.js';
import { launchFrom, modeOf } from './launch.js';

async function serverStatus() {
  if (new URLSearchParams(location.search).get('mode') === 'local') return null;
  try {
    const r = await fetch('/api/status');
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

function showUnavailable(hub) {
  const { launch, rest } = launchFrom(location.search);
  if (launch !== null) history.replaceState(null, '', location.pathname + rest + location.hash);
  document.querySelector('#hub-msg').textContent = 'Marble Derby is unavailable right now. Try again in a moment.';
  const link = document.querySelector('#to-hub');
  link.href = hub ?? '/';
  closeOnClick(link, hub);
  document.querySelector('#open-from-hub').hidden = false;
}

serverStatus().then(s => {
  const mode = modeOf(s, location.search);
  if (mode === 'remote') return import('./remote.js').then(m => m.startRemote({ hub: s.hub }));
  if (mode === 'unavailable') return showUnavailable(s.hub);
  return import('./local.js').then(m => m.startLocal());
});
