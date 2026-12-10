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
 * - inside the hub (framed, or opened with a ?launch=), never demo coins: 'remote' only with the platform's rooms
 *   running (platform and game true), else 'unavailable' (a platform deploy whose database is down says platform:
 *   false; ?mode=local is ignored);
 * - outside the hub: 'local' with ?mode=local (forceLocal), no status (a static preview) or no platform; 'remote'
 *   with the rooms running; else 'unavailable'.
 */
export function modeOf(status, { framed = false, hasLaunch = false, forceLocal = false } = {}) {
  const running = status?.platform === true && status?.game === true;
  if (framed || hasLaunch) return running ? 'remote' : 'unavailable';
  if (forceLocal || status?.platform !== true) return 'local';
  return running ? 'remote' : 'unavailable';
}

/**
 * The unavailable screen's one button, from the hub's address (null when the status couldn't be read) and the page's
 * address as it was opened (`href`). With the hub known the state is final: the button goes back to the hub (closes the
 * game when framed) and the unused launch token leaves the address. Without, nothing is final: the token stays, and
 * "Try again" opens the page as it was, launch token and all.
 */
export function unavailableLink(hub, href) {
  return hub
    ? { href: hub, text: 'Go to MINI GAMES', toHub: true, stripLaunch: true }
    : { href, text: 'Try again', toHub: false, stripLaunch: false };
}

/**
 * The stored session to fall back on: only for a page load without ?launch=. A launch that was present (and refused)
 * never falls back: on a shared device the stored session may be another hub player's.
 */
export function storedFallback(launch, stored) {
  return launch === null ? stored : null;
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
