// Synthesized sound effects (no audio files).
import { settings, setSetting } from './settings.js';

let ctx, master;
// (storage may be blocked, in the hub's frame say: then the setting just isn't kept)
let muted = (() => { try { return localStorage.getItem('marble-gacha-muted') === '1'; } catch { return false; } })();

const level = () => 0.5 * settings.volume / 100;
/** The volume of every sound, 0 to 100 (Settings). */
export function setVolume(v) {
  setSetting('volume', v);
  if (master) master.gain.value = level();
}

function ac() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = level();
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

export const isMuted = () => muted;
export function toggleMute() {
  muted = !muted;
  try { localStorage.setItem('marble-gacha-muted', muted ? '1' : '0'); } catch { /* storage blocked */ }
  return muted;
}

function tone(freq, dur, { type = 'sine', vol = 0.3, slide = 0, delay = 0 } = {}) {
  if (muted || !ac()) return;
  const t = ctx.currentTime + delay;
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t); o.stop(t + dur + 0.05);
}

export const sfx = {
  click: () => tone(660, 0.08, { type: 'triangle', vol: 0.2 }),
  clack: (v = 1) => tone(1800 + Math.random() * 1200, 0.04, { type: 'square', vol: Math.min(0.12, 0.02 * v) }),
  go: () => { tone(440, 0.2, { vol: 0.25 }); tone(880, 0.4, { vol: 0.25, delay: 0.2 }); },
  beep: () => tone(440, 0.15, { vol: 0.2 }),
  finish: () => [0, 4, 7, 12].forEach((n, i) => tone(523 * Math.pow(2, n / 12), 0.25, { type: 'square', vol: 0.08, delay: i * 0.1 })),
  chip: () => { tone(1250, 0.05, { type: 'triangle', vol: 0.18 }); tone(1650, 0.06, { type: 'triangle', vol: 0.12, delay: 0.03 }); },
  tick: () => tone(980, 0.05, { type: 'sine', vol: 0.12 }),
  heart: () => { tone(62, 0.16, { vol: 0.5 }); tone(52, 0.2, { vol: 0.4, delay: 0.18 }); },
  win: () => [0, 7, 12, 16, 19].forEach((n, i) => tone(660 * Math.pow(2, n / 12), 0.18, { type: 'triangle', vol: 0.14, delay: i * 0.07 })),
  jackpot: () => [0, 4, 7, 12, 16, 19, 24].forEach((n, i) => tone(523 * Math.pow(2, n / 12), 0.3, { type: 'square', vol: 0.09, delay: i * 0.09 })),
};
