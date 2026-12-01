// Picks the mode: when this page's server runs the rooms (GET /api/status says game: true), the
// client opens the lobby of shared rooms; otherwise (no database, or ?mode=local) the whole room
// runs locally in this browser.
const params = new URLSearchParams(location.search);

async function serverHasRooms() {
  if (params.get('mode') === 'local') return false;
  try {
    const r = await fetch('/api/status');
    return r.ok && (await r.json()).game === true;
  } catch {
    return false;
  }
}

serverHasRooms().then(remote => remote
  ? import('./remote.js').then(m => m.startRemote(''))
  : import('./local.js').then(m => m.startLocal()));
