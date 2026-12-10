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
