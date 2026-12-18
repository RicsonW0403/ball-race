// Picks the mode from GET /api/status (modeOf in launch.js):
// - remote: platform mode with the rooms running. The lobby of shared rooms, played through a game session from the
//   hub's ?launch= token, with the coins in the MINI GAMES wallet.
// - unavailable: anything else inside the hub (framed, or opened with ?launch=): the rooms not running, a platform
//   deploy whose database is down (platform: false), or no readable status. Never demo coins inside the hub. With the
//   hub's address (a readable status) the button goes back to the hub (closes the game when framed) and the unused
//   launch token leaves the address; without, the token stays and "Try again" reopens the page as it was.
// - local: outside the hub, no platform, no server or ?mode=local. The whole room runs in this browser with demo
//   coins.
import { closeOnClick, inHub, notifyLoading, readyWhenDrawn } from './hub-bridge.js';
import { launchFrom, modeOf, unavailableLink } from './launch.js';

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
  const button = unavailableLink(hub, location.href);
  if (button.stripLaunch) {
    const { launch, rest } = launchFrom(location.search);
    if (launch !== null) history.replaceState(null, '', location.pathname + rest + location.hash);
  }
  document.querySelector('#hub-msg').textContent = 'Marble Derby is unavailable right now. Try again in a moment.';
  const link = document.querySelector('#to-hub');
  link.href = button.href;
  link.textContent = button.text;
  if (button.toHub) closeOnClick(link, hub);
  document.querySelector('#open-from-hub').hidden = false;
}

serverStatus().then(s => {
  const mode = modeOf(s, where);
  // the hub's loading scene stays up until the lobby, or whatever screen takes its place, is drawn
  if (mode === 'remote') {
    notifyLoading(s.hub);
    return import('./remote.js').then(m => m.startRemote({ hub: s.hub })).finally(() => readyWhenDrawn(s.hub));
  }
  if (mode === 'unavailable') {
    showUnavailable(s?.hub ?? null);
    return readyWhenDrawn(s?.hub ?? null);
  }
  return import('./local.js').then(m => m.startLocal());
});
