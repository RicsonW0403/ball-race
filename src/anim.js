// Tiny promise-based tween system driven by the main loop.
const tweens = [];
export const anim = { speed: 1 };

export function updateTweens(dt) {
  const d = dt * anim.speed;
  for (let i = tweens.length - 1; i >= 0; i--) {
    const tw = tweens[i];
    tw.t = Math.min(tw.dur, tw.t + d);
    const p = tw.dur === 0 ? 1 : tw.t / tw.dur;
    tw.fn(tw.ease(p), p);
    if (p >= 1) { tweens.splice(i, 1); tw.resolve(); }
  }
}

export const ease = {
  linear: t => t,
  inOut: t => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  out: t => 1 - Math.pow(1 - t, 3),
  in: t => t * t * t,
  back: t => { const c = 1.9; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); },
  bounce: t => {
    const n = 7.5625, d = 2.75;
    if (t < 1 / d) return n * t * t;
    if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75;
    if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375;
    return n * (t -= 2.625 / d) * t + 0.984375;
  },
};

export function tween(dur, fn, e = ease.inOut) {
  return new Promise(resolve => tweens.push({ t: 0, dur, fn, ease: e, resolve }));
}
export const wait = dur => tween(dur, () => {});
export const lerp = (a, b, t) => a + (b - a) * t;
export function clearTweens() { tweens.length = 0; }
