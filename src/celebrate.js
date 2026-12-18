// How a round's result is celebrated, and the effects it uses. winTier has no DOM, so it can be tested alone.

const BIG = 2;     // a net win of at least this many times the stake (a winner at ×3) is a big win
const WIN = 0.4;   // and of at least this share of it a win (a 2nd at ×1.5); less is only shown as returned (a 3rd at ×1.1)

/** How loudly to show a round: { staked, returned } in coins, the jackpot share included in returned.
 *  'big' | 'win' | 'returned' (something came back, but it is no win to speak of) | 'lost' | 'none' (no bets). */
export function winTier({ staked, returned }) {
  if (!staked) return 'none';
  const net = (returned - staked) / staked;
  return net >= BIG ? 'big' : net >= WIN ? 'win' : returned > 0 ? 'returned' : 'lost';
}

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Counts the element's text from one number to another; a later call on the same element takes over. */
export function rollNumber(el, from, to, ms, format) {
  const mine = el.rolling = {};
  if (from === to || still()) { el.textContent = format(to); return; }
  const t0 = performance.now();
  const frame = () => {
    if (el.rolling !== mine) return;
    const k = Math.min(1, (performance.now() - t0) / ms);
    el.textContent = format(k === 1 ? to : from + (to - from) * (1 - (1 - k) ** 3));
    if (k < 1) requestAnimationFrame(frame);
  };
  frame();
}

/** Throws n gold coins up from the middle of `parent`; the canvas takes itself away once they have fallen. */
export function coinRain(parent, n) {
  if (still()) return;
  const c = document.createElement('canvas');
  c.className = 'fx';
  const W = c.width = innerWidth, H = c.height = innerHeight, u = Math.min(W, H) / 900;
  parent.append(c);
  const x = c.getContext('2d');
  const coins = Array.from({ length: n }, () => ({ x: W / 2 + (Math.random() - 0.5) * W * 0.25, y: H * 0.45,
    vx: (Math.random() - 0.5) * W * 0.9, vy: -(0.3 + Math.random() * 1.1) * H, r: Math.random() * 6, s: (9 + Math.random() * 12) * Math.max(u, 0.55) }));
  let last = performance.now();
  const frame = () => {
    if (!c.isConnected) return;
    const t = performance.now(), dt = Math.min(0.05, (t - last) / 1000);
    last = t;
    x.clearRect(0, 0, W, H);
    let left = 0;
    for (const p of coins) {
      p.vy += H * 1.5 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.r += dt * 8;
      if (p.y > H + 40) continue;
      left++;
      x.fillStyle = '#ffd34a'; x.strokeStyle = '#b06a10'; x.lineWidth = 2;
      x.beginPath(); x.ellipse(p.x, p.y, Math.abs(Math.cos(p.r)) * p.s + 1, p.s, 0, 0, 7); x.fill(); x.stroke();
    }
    if (left) requestAnimationFrame(frame); else c.remove();
  };
  frame();
}
