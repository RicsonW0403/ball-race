// Picks the mode. Platform mode (GET /api/status says platform: true and game: true: this page's server runs the
// rooms, with the coins in the MINI GAMES wallet): the lobby of shared rooms, played through a game session from the
// hub's ?launch= token. Otherwise (no platform, the rooms not running, or ?mode=local) the whole room runs locally
// in this browser with demo coins.
const params = new URLSearchParams(location.search);

async function serverStatus() {
  if (params.get('mode') === 'local') return null;
  try {
    const r = await fetch('/api/status');
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

serverStatus().then(s => s?.game === true && s?.platform === true
  ? import('./remote.js').then(m => m.startRemote({ hub: s.hub }))
  : import('./local.js').then(m => m.startLocal()));
