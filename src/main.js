// Picks the mode from GET /api/status (modeOf in launch.js):
// - remote: platform mode with the rooms running. The lobby of shared rooms, played through a game session from the
//   hub's ?launch= token, with the coins in the MINI GAMES wallet.
// - unavailable: platform mode, but the rooms aren't running (starting, stopped or failed), or the status can't be
//   read while in the hub (framed, or opened with ?launch=). Never demo coins inside the hub: the page says to try
//   again, and its button goes back to the hub (closes the game when framed). The launch token is taken out of the
//   address unused.
// - local: no platform; or, outside the hub, no server or ?mode=local. The whole room runs in this browser with demo
//   coins.
import { closeOnClick, inHub } from './hub-bridge.js';
import { launchFrom, modeOf } from './launch.js';

const where = {
  framed: inHub(),
  hasLaunch: launchFrom(location.search).launch !== null,
  forceLocal: new URLSearchParams(location.search).get('mode') === 'local',
};
const hubbed = where.framed || where.hasLaunch;

async function serverStatus() {
  if (where.forceLocal && !hubbed) return null;
  // in the hub, a failed read (a restart, a 5xx) is tried again a few times before the page says it is unavailable
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch('/api/status');
      if (r.ok) return await r.json();
    } catch { /* no answer */ }
    if (!hubbed || attempt >= 2) return null;
    await new Promise(done => setTimeout(done, 1000));
  }
}

function showUnavailable(hub) {
  const { launch, rest } = launchFrom(location.search);
  if (launch !== null) history.replaceState(null, '', location.pathname + rest + location.hash);
  document.querySelector('#hub-msg').textContent = 'Marble Derby is unavailable right now. Try again in a moment.';
  const link = document.querySelector('#to-hub');
  if (hub) {
    link.href = hub;
    closeOnClick(link, hub);
  } else {
    // the hub's address comes with the status: without it, the button tries this page again
    link.href = location.href;
    link.textContent = 'Try again';
  }
  document.querySelector('#open-from-hub').hidden = false;
}

serverStatus().then(s => {
  const mode = modeOf(s, where);
  if (mode === 'remote') return import('./remote.js').then(m => m.startRemote({ hub: s.hub }));
  if (mode === 'unavailable') return showUnavailable(s?.hub ?? null);
  return import('./local.js').then(m => m.startLocal());
});
