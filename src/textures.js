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

// ---------- Marble surface textures (equirectangular) ----------

function hexToRgb(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

export function marbleTexture(def) {
  const key = 'm_' + def.id;
  if (cache[key]) return cache[key];
  const W = 512, H = 256;
  const [c, g] = canvas(W, H);
  const [a, b] = def.colors.map(hexToRgb);
  const r = rng(def.id.split('').reduce((s, ch) => s * 31 + ch.charCodeAt(0), 7));
  const img = g.createImageData(W, H);
  const d = img.data;
  const set = (i, col, al = 255) => { d[i] = col[0]; d[i + 1] = col[1]; d[i + 2] = col[2]; d[i + 3] = al; };

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const u = x / W, v = y / H;
      const n = Math.sin(u * 40 + v * 13) * 0.04;
      let col;
      switch (def.pattern) {
        case 'swirl': {
          const t = 0.5 + 0.5 * Math.sin((u * 6 + Math.sin(v * 9 + u * 12) * 0.35) * Math.PI * 2);
          col = mix(a, b, Math.pow(t, 2.2));
          break;
        }
        case 'iris': {
          const t = 0.5 + 0.5 * Math.sin((u * 3 + v * 2 + Math.sin(u * 14) * 0.2) * Math.PI * 2);
          col = mix(a, b, t);
          break;
        }
        case 'galaxy': {
          const t = 0.5 + 0.5 * Math.sin((u * 2 + Math.sin(v * 7 + u * 5) * 0.5) * Math.PI * 2);
          col = mix(a, b, Math.pow(t, 3) * 0.8);
          break;
        }
        case 'metal': {
          const t = 0.5 + 0.5 * Math.sin(v * 30 + Math.sin(u * 20) * 2);
          col = mix(a, b, t * 0.35);
          break;
        }
        default:
          col = mix(a, b, Math.max(0, Math.min(1, v * 0.6 + n)));
      }
      set(i, col);
    }
  }
  g.putImageData(img, 0, 0);

  if (def.pattern === 'speckle') {
    for (let i = 0; i < 260; i++) {
      g.fillStyle = def.colors[1];
      g.beginPath(); g.arc(r() * W, r() * H, 2 + r() * 5, 0, 7); g.fill();
    }
  }
  if (def.pattern === 'crackle') {
    g.strokeStyle = def.colors[1]; g.lineWidth = 1.5;
    for (let i = 0; i < 90; i++) {
      let x = r() * W, y = r() * H;
      g.globalAlpha = 0.3 + r() * 0.6;
      g.beginPath(); g.moveTo(x, y);
      for (let k = 0; k < 6; k++) { x += (r() - 0.5) * 50; y += (r() - 0.5) * 30; g.lineTo(x, y); }
      g.stroke();
    }
    g.globalAlpha = 1;
  }
  if (def.pattern === 'galaxy') {
    for (let i = 0; i < 500; i++) {
      g.fillStyle = `rgba(255,255,255,${0.3 + r() * 0.7})`;
      const s = r() < 0.05 ? 2.5 : 1;
      g.fillRect(r() * W, r() * H, s, s);
    }
  }
  if (def.pattern === 'solid' || def.pattern === 'cateye') {
    // subtle highlight band so rolling is readable
    g.fillStyle = 'rgba(255,255,255,0.22)';
    g.fillRect(0, H * 0.47, W, H * 0.06);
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
