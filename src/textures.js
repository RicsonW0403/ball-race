import * as THREE from 'three';

import { rng } from './rng.js';
export { rng };

// A 2D canvas to paint a texture on. Without a DOM (the race simulation running on the server) it is a
// stand-in that ignores drawing, so the course is built by exactly the same code, just unpainted.
const HEADLESS = typeof document === 'undefined';
const noopCtx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => ({ data: [] })), set: (t, k, v) => { t[k] = v; return true; } });
export function makeCanvas(w, h) {
  if (HEADLESS) return [{ width: w, height: h }, noopCtx];
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}
const canvas = makeCanvas;

function toTex(c, repeat = [1, 1]) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(...repeat);
  t.anisotropy = 4;
  return t;
}

const cache = {};

// Hardboard / MDF like the race board surface.
export function mdfTexture() {
  if (cache.mdf) return cache.mdf;
  const [c, g] = canvas(512, 512);
  g.fillStyle = '#a5794f'; g.fillRect(0, 0, 512, 512);
  const r = rng(7);
  for (let i = 0; i < 9000; i++) {
    const v = r();
    g.fillStyle = v > 0.5 ? `rgba(255,225,180,${r() * 0.12})` : `rgba(70,40,15,${r() * 0.14})`;
    const x = r() * 512, y = r() * 512, l = 1 + r() * 5;
    g.fillRect(x, y, l, 1);
  }
  return (cache.mdf = toTex(c));
}

// Pine planks for the rails and frames.
export function woodTexture(base = '#e3c08f', dark = '#b98a55', seed = 3) {
  const k = `wood${base}${seed}`;
  if (cache[k]) return cache[k];
  const [c, g] = canvas(256, 1024);
  g.fillStyle = base; g.fillRect(0, 0, 256, 1024);
  const r = rng(seed);
  for (let i = 0; i < 70; i++) {
    const x0 = r() * 256, amp = 3 + r() * 10, freq = 0.004 + r() * 0.01, w = 0.5 + r() * 2.5;
    g.strokeStyle = dark; g.globalAlpha = 0.15 + r() * 0.35; g.lineWidth = w;
    g.beginPath();
    for (let y = 0; y <= 1024; y += 8) g.lineTo(x0 + Math.sin(y * freq + i) * amp, y);
    g.stroke();
  }
  g.globalAlpha = 1;
  return (cache[k] = toTex(c));
}

export function feltTexture() {
  if (cache.felt) return cache.felt;
  const [c, g] = canvas(256, 256);
  g.fillStyle = '#3f8f5a'; g.fillRect(0, 0, 256, 256);
  const r = rng(11);
  for (let i = 0; i < 6000; i++) {
    g.fillStyle = r() > 0.5 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.12)';
    g.fillRect(r() * 256, r() * 256, 1, 1 + r() * 2);
  }
  return (cache.felt = toTex(c, [2, 2]));
}

// ---------- Planet surface textures (equirectangular) ----------

// The Milky Way board's base colour, under its band of stars and haze. Every planet's accent stands out from it.
export const BOARD_BASE = '#11123a';

function hexToRgb(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Fractal value noise in 0..1 over the texture's u, v (0..1), seamless across u = 0/1 (the seam round the planet).
// `cells` lattice cells across the width at the first octave, twice as many at each next one.
function wrapNoise(r) {
  const N = 256, table = Float32Array.from({ length: N * N }, () => r());
  const at = (ix, iy, period) => table[(((ix % period) + period) % period) + (iy & (N - 1)) * N];
  const lerp = (a, b, t) => a + (b - a) * t;
  const value = (x, y, period) => {
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    return lerp(lerp(at(ix, iy, period), at(ix + 1, iy, period), sx), lerp(at(ix, iy + 1, period), at(ix + 1, iy + 1, period), sx), sy);
  };
  return (u, v, cells = 4, octaves = 4) => {
    let sum = 0, amp = 1, norm = 0;
    for (let o = 0; o < octaves; o++, cells *= 2, amp *= 0.5) {
      sum += value(u * cells, v * cells * 0.5, cells) * amp;   // (the canvas is 2:1, so cells stay square)
      norm += amp;
    }
    return sum / norm;
  };
}

// An ellipse's falloff at (u, v): 0 at its centre, 1 at its edge (u wraps round the planet).
const ellipseAt = (u, v, u0, v0, ru, rv) => {
  const du = ((u - u0 + 1.5) % 1) - 0.5, dv = v - v0;
  return Math.sqrt((du / ru) ** 2 + (dv / rv) ** 2);
};

// The surface of one planet of the field, painted by its look's style: Mercury grey and cratered, Venus pale yellow
// cloud swirls, Earth blue with land, ice and cloud, Mars rust with dark patches and polar caps, Jupiter cream and
// orange bands with the red spot, Saturn pale gold bands with its rings as a band round the middle, Neptune deep
// blue with the dark spot. Each is drawn from its own seeded rng, so every page paints the same planet.
export function planetTexture(def) {
  const key = 'p_' + def.id;
  if (cache[key]) return cache[key];
  const W = 512, H = 256;
  const [c, g] = canvas(W, H);
  const L = Object.fromEntries(Object.entries(def.look).filter(([, v]) => v[0] === '#').map(([k, v]) => [k, hexToRgb(v)]));
  const r = rng(def.id.split('').reduce((s, ch) => s * 31 + ch.charCodeAt(0), 7));
  const n1 = wrapNoise(r), n2 = wrapNoise(r), n3 = wrapNoise(r);
  const TAU = Math.PI * 2;
  const img = g.createImageData(W, H);
  const d = img.data;

  for (let y = 0; y < H; y++) {
    const v = (y + 0.5) / H;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      let col;
      switch (def.look.style) {
        case 'cratered': {
          const n = n1(u, v, 4, 5), fine = n2(u, v, 32, 2);
          col = mix(mix(L.dark, L.light, smooth(0.25, 0.75, n)), L.base, 0.35);
          col = mix(col, fine > 0.5 ? L.light : L.dark, Math.abs(fine - 0.5) * 0.5);
          break;
        }
        case 'clouds': {
          const w = n1(u, v, 3, 4);
          const t = 0.5 + 0.5 * Math.sin((v * 6 + (w - 0.5) * 2.4 + Math.sin(u * TAU * 2 + v * 6) * 0.18) * TAU);
          const t2 = smooth(0.1, 0.95, t * 0.6 + n2(u, v, 6, 3) * 0.4);
          col = t2 < 0.5 ? mix(L.dark, L.base, t2 * 2) : mix(L.base, L.light, t2 * 2 - 1);
          break;
        }
        case 'earth': {
          const land = n1(u, v, 3, 5), lat = Math.abs(v - 0.5);
          col = mix(L.base, L.light, smooth(0.44, 0.56, land) * 0.6);
          if (land > 0.56) col = mix(L.land, L.desert, smooth(0.45, 0.65, n2(u, v, 4, 3)));
          if (lat > 0.41 + (n3(u, v, 8, 2) - 0.5) * 0.08) col = [238, 244, 250];
          col = mix(col, L.cloud, smooth(0.56, 0.74, n3(u, v, 5, 4)) * 0.85);
          break;
        }
        case 'mars': {
          const n = n1(u, v, 4, 5), p = n2(u, v, 5, 4);
          col = mix(L.base, L.light, smooth(0.35, 0.8, n) * 0.7);
          col = mix(col, L.dark, smooth(0.47, 0.6, p) * 0.85);
          const edge = (n3(u, v, 10, 2) - 0.5) * 0.03;
          if (v < 0.09 + edge || v > 0.94 + edge) col = mix(col, L.cap, 0.92);
          break;
        }
        case 'bands': {
          const w = n1(u, v, 4, 4);
          const yy = v + (w - 0.5) * 0.035 + Math.sin(u * TAU * 9 + v * 40) * 0.004;
          const t1 = 0.5 + 0.5 * Math.sin(yy * TAU * 7), t2 = 0.5 + 0.5 * Math.sin(yy * TAU * 3 + 1);
          col = mix(L.light, L.base, smooth(0.1, 0.5, t1));
          col = mix(col, L.dark, smooth(0.45, 0.9, t1) * 0.9);
          col = mix(col, L.deep, smooth(0.6, 1, t1 * t2) * 0.6);
          const e = ellipseAt(u, v, 0.3, 0.64, 0.085, 0.055);
          if (e < 1.35) col = mix(col, L.light, smooth(1.35, 1.0, e) * 0.7);
          if (e < 1) col = mix(col, L.spot, smooth(1, 0.55, e) * 0.95);
          break;
        }
        case 'ringed': {
          const w = n1(u, v, 3, 4);
          const t = 0.5 + 0.5 * Math.sin((v * 9 + (w - 0.5) * 0.6) * TAU);
          col = mix(L.light, L.dark, t * 0.55);
          col = mix(col, L.base, 0.3);
          const rv = Math.abs(v - 0.5) / 0.09;   // the rings: a band round the middle
          if (rv < 1) {
            col = mix(L.ring, L.dark, (0.5 + 0.5 * Math.sin(rv * 46)) * 0.25 + rv * 0.2);
            if (rv > 0.48 && rv < 0.58) col = mix(col, L.gap, 0.85);   // the Cassini division
          } else if (rv < 1.3) col = mix(col, L.gap, smooth(1.3, 1, rv) * 0.45);   // the rings' shadow on the globe
          break;
        }
        case 'deep': {
          const n = n1(u, v, 4, 4);
          const t = 0.5 + 0.5 * Math.sin((v * 5 + (n - 0.5) * 0.8) * TAU);
          col = mix(L.dark, L.base, 0.45 + t * 0.4);
          col = mix(col, L.light, smooth(0.6, 0.8, n2(u, v, 3, 4)) * 0.5);
          const e = ellipseAt(u, v, 0.62, 0.4, 0.09, 0.055);
          if (e < 1) col = mix(col, L.spot, smooth(1, 0.5, e) * 0.9);
          const s = ellipseAt(u, v, 0.64, 0.47, 0.08, 0.012);
          if (s < 1) col = mix(col, L.cloud, smooth(1, 0.3, s) * 0.85);
          break;
        }
        default:
          col = L.base;
      }
      const i = (y * W + x) * 4;
      d[i] = col[0]; d[i + 1] = col[1]; d[i + 2] = col[2]; d[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);

  if (def.look.style === 'cratered') {
    // craters, lit from the upper left: a bright rim, then the shadowed floor; drawn wider toward the poles so
    // they are round on the sphere, and again across the seam
    for (let i = 0; i < 110; i++) {
      const x = r() * W, y = H * (0.12 + r() * 0.76), rad = 2 + r() ** 3 * 16;
      const sx = 1 / Math.cos((y / H - 0.5) * Math.PI);
      for (const dx of [0, -W, W]) {
        g.fillStyle = 'rgba(214,208,198,0.55)';
        g.beginPath(); g.ellipse(x + dx, y, rad * sx, rad, 0, 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(52,49,46,0.6)';
        g.beginPath(); g.ellipse(x + dx + rad * 0.14 * sx, y + rad * 0.14, rad * 0.86 * sx, rad * 0.86, 0, 0, Math.PI * 2); g.fill();
      }
    }
  }
  if (def.look.style === 'deep') {
    // thin bright streaks of high cloud
    g.fillStyle = def.look.cloud;
    for (let i = 0; i < 9; i++) {
      const x = r() * W, y = H * (0.2 + r() * 0.6), len = 20 + r() * 60;
      g.globalAlpha = 0.25 + r() * 0.35;
      for (const dx of [0, -W, W]) { g.beginPath(); g.ellipse(x + dx, y, len, 1.5 + r() * 1.5, 0, 0, Math.PI * 2); g.fill(); }
    }
    g.globalAlpha = 1;
  }
  return (cache[key] = toTex(c));
}

// Soft round sprite for particles.
export function dotTexture() {
  if (cache.dot) return cache.dot;
  const [c, g] = canvas(64, 64);
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,0.8)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return (cache.dot = new THREE.CanvasTexture(c));
}
