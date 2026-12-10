// Platform mode: the games site opens this page with ?launch=<one-time token>. The page redeems it once for a game
// session (POST /api/session) and keeps the session token in localStorage under SESSION_KEY. No DOM here, so it can
// be tested alone (remote.js re-exports it).
export const SESSION_KEY = 'marble-derby-session';

/** The launch token in `search` (location.search), and the query without it ('' when nothing is left). */
export function launchFrom(search) {
  const q = new URLSearchParams(search);
  const launch = q.get('launch');
  q.delete('launch');
  const rest = q.toString();
  return { launch, rest: rest ? `?${rest}` : '' };
}

/**
 * The page's mode from GET /api/status (null when it couldn't be read: no server, an error, a 429):
 * - 'remote': platform mode with the rooms running;
 * - 'unavailable': platform mode without the rooms running, or no status while in the hub (framed, or opened with a
 *   ?launch=): never demo coins inside the hub;
 * - 'local': no platform, or no status outside the hub (a static preview). ?mode=local (forceLocal) is honoured only
 *   outside the hub.
 */
export function modeOf(status, { framed = false, hasLaunch = false, forceLocal = false } = {}) {
  const inHub = framed || hasLaunch;
  if (forceLocal && !inHub) return 'local';
  if (!status) return inHub ? 'unavailable' : 'local';
  if (status.platform !== true) return 'local';
  return status.game === true ? 'remote' : 'unavailable';
}

// The session token in localStorage, best effort: storage can be blocked (a cross-site frame, privacy settings),
// and then even reading window.localStorage throws. The page keeps its token in memory either way.

/** The stored session token, or null (none, or storage blocked). */
export function storedToken(w = globalThis) {
  try { return w.localStorage.getItem(SESSION_KEY); } catch { return null; }
}

/** Stores the session token; false when storage is blocked. */
export function storeToken(token, w = globalThis) {
  try { w.localStorage.setItem(SESSION_KEY, token); return true; } catch { return false; }
}

/** Forgets the stored session token, but only if it is `token` (not a newer session from another tab). */
export function dropToken(token, w = globalThis) {
  try { if (w.localStorage.getItem(SESSION_KEY) === token) w.localStorage.removeItem(SESSION_KEY); } catch { /* blocked */ }
}
