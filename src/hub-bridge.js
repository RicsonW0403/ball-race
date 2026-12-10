// Talks to the games site (MINI GAMES) when Marble Derby runs in its iframe. Messages go to the hub's origin only, never '*'.
// Copied from Plinko (src/hub-bridge.js).

/** True when this page is framed (by the games site). */
export function inHub(w = window) {
  return w.parent !== w;
}

function post(type, hub, w) {
  if (!inHub(w)) return;
  let origin;
  try { origin = new URL(hub).origin; } catch { return; }
  w.parent.postMessage({ type }, origin);
}

/** Tells the games site the player's balance changed (a bet was debited or its win credited). */
export function notifyBalance(hub, w = window) {
  post('hub:balance', hub, w);
}

/** Asks the games site to close this game. */
export function closeToHub(hub, w = window) {
  post('hub:close', hub, w);
}

/** A link to the games site: when framed, a click asks the hub to close the game instead of navigating inside the frame. */
export function closeOnClick(el, hub, w = window) {
  el?.addEventListener('click', e => {
    if (!inHub(w)) return;
    e.preventDefault();
    closeToHub(hub, w);
  });
}
