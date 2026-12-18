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

// The Milky Way board's base colour, under its band of stars and haze. Every planet's accent stands out from it.
export const BOARD_BASE = '#040915';

// Soft round blobs painted straight into a buffer of pixels (W×H, RGB, 0-255), each fading linearly from its centre
// out to rad, as a two-stop radial gradient does. (Canvas gradients are dithered, and many faint ones laid over each
// other show the dither as a fine grid.) add: true adds its colour times its weight ('lighter'), false mixes toward
// it ('source-over'). wrapX, wrapY: drawn again a width or a height over, so the picture wraps that way.
export function softBlob(px, W, H, x, y, rad, rgb, a, { add = true, wrapX = false, wrapY = false } = {}) {
  for (const dx of wrapX ? [0, -W, W] : [0]) for (const dy of wrapY ? [0, -H, H] : [0]) {
    const cx = x + dx, cy = y + dy;
    const x0 = Math.max(0, Math.floor(cx - rad)), x1 = Math.min(W - 1, Math.ceil(cx + rad));
    const y0 = Math.max(0, Math.floor(cy - rad)), y1 = Math.min(H - 1, Math.ceil(cy + rad));
    const rad2 = rad * rad;
    // (squared distances first: a square root only for the pixels inside the circle)
    for (let j = y0; j <= y1; j++) {
      const ey = j + 0.5 - cy, ey2 = ey * ey;
      if (ey2 >= rad2) continue;
      for (let i = x0; i <= x1; i++) {
        const ex = i + 0.5 - cx, d2 = ex * ex + ey2;
        if (d2 >= rad2) continue;
        const w = a * (1 - Math.sqrt(d2) / rad), k = (j * W + i) * 3;
        for (let n = 0; n < 3; n++) px[k + n] += add ? rgb[n] * w : (rgb[n] - px[k + n]) * w;
      }
    }
  }
}

// A buffer of pixels (see softBlob) onto a canvas, at its top left.
export function putPixels(g, px, W, H) {
  const img = g.createImageData(W, H), d = img.data;
  for (let i = 0; i < W * H; i++) {
    d[i * 4] = px[i * 3]; d[i * 4 + 1] = px[i * 3 + 1]; d[i * 4 + 2] = px[i * 3 + 2]; d[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
}

// Adapted from the Galaxy 3D demo. Wrap the clouds along the course and
// use a separate seed so the artwork never changes a race.
export function milkyWayTexture() {
  if (cache.milky) return cache.milky;
  const W = 512, H = 2048, [c, g] = canvas(W, H);
  if (HEADLESS) return (cache.milky = toTex(c));
  const rand = rng(41), pixels = new Float32Array(W * H * 3);
  const base = hexToRgb(BOARD_BASE);
  for (let i = 0; i < pixels.length; i++) pixels[i] = base[i % 3];
  const band = y => {
    const a = 2 * Math.PI * y / H;
    return W * (0.5 + 0.19 * Math.sin(a) + 0.08 * Math.sin(3 * a + 1));
  };
  const spread = () => rand() + rand() + rand() - 1.5;
  const cloud = (x, y, radius, color, strength, add = true) =>
    softBlob(pixels, W, H, x, y, radius, color, strength, { wrapY: true, add });
  const hues = [[44, 85, 163], [90, 80, 156], [31, 115, 170]];
  for (let i = 0; i < 400; i++) {
    const y = rand() * H;
    cloud(band(y) + spread() * 230, y, 35 + 120 * rand(), hues[i % 3], 0.044);
  }
  // Star clouds and a winding dark dust lane down the galactic plane.
  for (let i = 0; i < 550; i++) {
    const y = rand() * H;
    cloud(band(y) + spread() * 70, y, 8 + 36 * rand(), [152, 195, 236], 0.062);
  }
  for (let y = 0; y < H; y += 8) {
    cloud(band(y) + 16 * Math.sin(y * Math.PI / 128) + spread() * 9,
      y, 12 + rand() * 23, [3, 7, 16], 0.38, false);
  }
  const stars = [];
  for (let i = 0; i < 10500; i++) {
    const y = rand() * H, x = i % 2 ? band(y) + spread() * 135 : rand() * W;
    const bright = i % 85 === 0;
    if (bright) cloud(x, y, 7, [149, 210, 255], 0.55);
    stars.push([x, y, bright ? 2.4 : 0.7 + rand(), bright ? 1 : rand() * 0.7]);
  }
  putPixels(g, pixels, W, H);
  g.fillStyle = '#effaff';
  for (const [x, y, size, opacity] of stars) {
    g.globalAlpha = opacity;
    g.fillRect(x, y, size, size);
  }
  g.globalAlpha = 1;
  g.fillStyle = 'rgba(109,224,255,0.38)';
  for (const x of [W / 3, W * 2 / 3]) {
    for (let y = 0; y < H; y += 128) g.fillRect(x - 2, y, 4, 72);
  }
  for (const x of [0, W - 8]) {
    g.shadowColor = '#ff36cf';
    g.shadowBlur = 18;
    g.fillStyle = '#ff78dd';
    g.fillRect(x, -30, 8, H + 60);
  }
  return (cache.milky = toTex(c));
}

// Dark brushed metal for the rails and obstacles: a neutral grain the material's colour tints (as its map).
export function metalTexture() {
  if (cache.metal) return cache.metal;
  const [c, g] = canvas(256, 256);
  g.fillStyle = '#9c9c9c'; g.fillRect(0, 0, 256, 256);
  const r = rng(53);
  for (let i = 0; i < 900; i++) {
    g.fillStyle = r() > 0.5 ? `rgba(255,255,255,${r() * 0.1})` : `rgba(0,0,0,${r() * 0.14})`;
    g.fillRect(r() * 256, r() * 256, 10 + r() * 60, 1);
  }
  return (cache.metal = toTex(c));
}

// The edge glow (as an emissive map): black, with a bright line round the border, so each face of a box or the ends
// of a cylinder glow along their edges in the material's emissive colour.
export function edgeGlowTexture() {
  if (cache.edge) return cache.edge;
  const [c, g] = canvas(256, 256);
  g.fillStyle = '#000'; g.fillRect(0, 0, 256, 256);
  for (const [w, a] of [[14, 0.12], [9, 0.3], [5, 0.7], [2, 1]]) {
    g.strokeStyle = `rgba(255,255,255,${a})`; g.lineWidth = w * 2; g.strokeRect(0, 0, 256, 256);
  }
  return (cache.edge = toTex(c));
}

// Dark violet nebula felt (the slow catch trays and buffers).
export function feltTexture() {
  if (cache.felt) return cache.felt;
  const [c, g] = canvas(256, 256);
  g.fillStyle = '#35206a'; g.fillRect(0, 0, 256, 256);
  const r = rng(11);
  for (let i = 0; i < 6000; i++) {
    g.fillStyle = r() > 0.5 ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.14)';
    g.fillRect(r() * 256, r() * 256, 1, 1 + r() * 2);
  }
  for (let i = 0; i < 120; i++) {
    g.fillStyle = r() > 0.5 ? 'rgba(214,120,255,0.22)' : 'rgba(95,216,255,0.2)';
    g.fillRect(r() * 256, r() * 256, 1, 1);
  }
  return (cache.felt = toTex(c, [2, 2]));
}

// ---------- Planet surface textures (equirectangular) ----------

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

// The surface of one planet of the field, painted by its look's style: Mercury grey and cratered, Venus yellow
// cloud swirls, Earth blue with land, ice and cloud, Mars rust with dark patches and polar caps, Jupiter cream and
// orange bands with the red spot, Saturn gold bands with its rings as a band round the middle, Neptune deep
// blue with the dark spot. Each is drawn from its own seeded rng, so every page paints the same planet. The
// texture is small (256×128): a planet is some 40 px across in a race and 24–32 px in a thumbnail.
export function planetTexture(def) {
  const key = 'p_' + def.id;
  if (cache[key]) return cache[key];
  const W = 256, H = 128;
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
      const x = r() * W, y = H * (0.12 + r() * 0.76), rad = 1 + r() ** 3 * 8;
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
      const x = r() * W, y = H * (0.2 + r() * 0.6), len = 10 + r() * 30;
      g.globalAlpha = 0.25 + r() * 0.35;
      const h = 0.75 + r() * 0.75;   // (once per streak, so its three copies across the seam match)
      for (const dx of [0, -W, W]) { g.beginPath(); g.ellipse(x + dx, y, len, h, 0, 0, Math.PI * 2); g.fill(); }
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
