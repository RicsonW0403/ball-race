// Who the player is, shared by Marble Derby (src/remote.js) and the games hub (src/hub/hub.js), so
// both act for the same wallet: a guest (a token kept in this browser), or, signed in with Neon
// Auth, the account's wallet on every device. Signing in the first time moves this browser's guest
// coins to the account. (Moved here from src/remote.js unchanged.)
//
//   wallet                 { server, token, player, authClient, account }   player = { id, name, balance (cents) }
//   initWallet(server, status)   status = GET /api/status; loads Neon Auth when it has `auth`
//   api(path, { method, body, withGuest, asAccount })   a request as this player
//   onSignedOut(fn)        fn(note) when Neon Auth ended the session (ask to sign in again)
//   ensureGuest(), useAccount(who), ensurePlayer(), signOutWallet(), clearJwt()

const TOKEN_KEY = 'marble-derby-player';

export const wallet = {
  server: '',
  token: null,        // guest token
  player: null,       // { id, name, balance (cents) }
  authClient: null,   // Neon Auth client, when the server has accounts
  account: null,      // { email, name } while signed in
};
let jwt = null, jwtExp = 0;  // Neon Auth token for the API (valid 15 minutes)
let sessionJwtOf = null;     // from auth-client.ts, loaded with the client
let signedOut = () => {};

export function onSignedOut(fn) { signedOut = fn; }
export function clearJwt() { jwt = null; }

/** Set the server's address; with Neon Auth (status.auth), load the client on demand. */
export async function initWallet(server, status) {
  wallet.server = server.replace(/\/$/, '');
  if (status?.auth && !wallet.authClient) {
    const m = await import('./auth-client.ts').catch(() => null);
    if (m) { wallet.authClient = m.neonAuth(status.auth); sessionJwtOf = m.sessionJwt; }
  }
}

// The Neon Auth token for the API: the session's JWT (the SDK refetches the session when it expires).
async function bearer(force = false) {
  if (!force && jwt && Date.now() < jwtExp - 60_000) return jwt;
  jwt = await sessionJwtOf(wallet.authClient);
  jwtExp = jwt ? JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp * 1000 : 0;
  return jwt;
}

// Signed in, requests carry the account's token and never the guest token (except `withGuest`, used once
// to move the guest wallet to the account). An expired token is refreshed and the request retried; if
// Neon Auth no longer has the session, the error says so: it never falls back to the guest wallet.
export async function api(path, { method = 'GET', body, withGuest = false, asAccount = false, retried = false } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (wallet.account || asAccount) {
    const t = await bearer();
    if (!t) {
      // Neon Auth ended the session: ask to sign in again (or play as a guest) rather than switch wallets.
      signedOut('You were signed out. Sign in again to play with your account’s coins.');
      throw Object.assign(new Error('You were signed out'), { status: 401, code: 'signed_out' });
    }
    headers.authorization = `Bearer ${t}`;
  }
  if (wallet.token && (!wallet.account || withGuest)) headers['x-player-token'] = wallet.token;
  const r = await fetch(wallet.server + path, { method, headers, body: body && JSON.stringify(body) });
  const json = await r.json().catch(() => null);
  if (r.status === 401 && (wallet.account || asAccount) && json?.code === 'auth_expired' && !retried) {
    await bearer(true);
    return api(path, { method, body, withGuest, asAccount, retried: true });
  }
  if (!r.ok) throw Object.assign(new Error(json?.error || json?.message || r.statusText), { status: r.status, code: json?.code });
  return json;
}

export async function ensureGuest() {
  wallet.token = localStorage.getItem(TOKEN_KEY);
  if (wallet.token) {
    try { wallet.player = (await api('/api/game/me')).player; return; } catch (e) { if (e.status !== 401) throw e; }
  }
  const r = await api('/api/game/players', { method: 'POST', body: {} });
  wallet.token = r.token; wallet.player = r.player;
  localStorage.setItem(TOKEN_KEY, wallet.token);
}

// Open the wallet of the account Neon Auth is signed in to (`who`: { email, name }). The first time, it
// takes over this browser's guest wallet, whose token then stops working, so it's dropped here. Only
// once the wallet is open does the game switch to the account (no request can go out signed in but
// without a wallet).
export async function useAccount(who) {
  jwt = null;
  const r = await api('/api/game/account', { method: 'POST', withGuest: true, asAccount: true });
  wallet.player = r.player;
  wallet.account = who;
  if (r.linked === 'guest') { localStorage.removeItem(TOKEN_KEY); wallet.token = null; }
  return r;
}

/** The account's wallet when Neon Auth has a session, otherwise this browser's guest wallet. */
export async function ensurePlayer() {
  wallet.token = localStorage.getItem(TOKEN_KEY);
  if (wallet.authClient) {
    const s = await wallet.authClient.getSession().catch(() => null);
    const u = s?.data?.user;
    if (u) {
      try { await useAccount({ email: u.email, name: u.name }); return; } catch (e) {
        console.warn('[account] could not open the account wallet, playing as a guest:', e.message);
        wallet.account = null; jwt = null;
      }
    }
  }
  await ensureGuest();
}

/** Sign out of Neon Auth and go back to this browser's guest wallet (a new one if it moved to the account). */
export async function signOutWallet() {
  await wallet.authClient.signOut().catch(() => {});
  wallet.account = null; jwt = null;
  await ensureGuest();
}
