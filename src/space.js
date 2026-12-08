// Space round the race (browser only: the race scene, never the course): a nebula sky with three layers of bright
// stars that twinkle out of step, adapted from sword-forging's sky (src/smithy.js nebulaCanvas and buildSky). Both are
// drawn from their own seeded rng, so every page shows the same sky.
//
// buildSky(scene) → { group, update(dt) }
//   group   the sky: keep it on the camera (copy the camera's position onto it each frame), so it is always round it
//   update  advance the twinkle
import * as THREE from 'three';
import { rng } from './rng.js';

const RADIUS = 180;   // the sky sphere: just inside the race camera's far plane (200)

// The sky: deep space with soft nebula clouds and baked faint stars, as an equirectangular canvas.
function nebulaCanvas({ w = 2048, h = 1024, seed = 17 } = {}) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  const r = rng(seed);
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#04051a');
  sky.addColorStop(0.5, '#0a0b2e');
  sky.addColorStop(1, '#03030f');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);
  const band = x => h * (0.5 + Math.sin((x / w) * Math.PI * 2 + 0.8) * 0.16);   // the bright band's middle at x
  // a soft round blob, drawn again a width either side so the sky wraps round
  const blob = (x, y, rad, rgb, a) => {
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, `rgba(${rgb},${a})`);
    gr.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = gr;
    for (const dx of [0, -w, w]) { g.save(); g.translate(dx, 0); g.fillRect(x - rad, y - rad, rad * 2, rad * 2); g.restore(); }
  };
  // nebula: many soft overlapping blobs in a few hues, strongest along a band across the sky
  g.globalCompositeOperation = 'lighter';
  const hues = ['123,92,255', '214,72,200', '63,200,255', '90,60,190'];
  for (let i = 0; i < 260; i++) {
    const x = r() * w, y = band(x) + (r() - 0.5) * h * 0.34;
    blob(x, y, 30 + r() * 170, hues[Math.floor(r() * hues.length)], 0.05 + r() * 0.07);
  }
  // the galaxy's core: a brighter glow on the band
  for (const [rad, a] of [[260, 0.1], [130, 0.14], [50, 0.2]]) blob(w * 0.3, band(w * 0.3), rad, '255,214,240', a);
  // dust lanes: darker streaks through the bright band
  g.globalCompositeOperation = 'source-over';
  for (let i = 0; i < 40; i++) {
    const x = r() * w, y = band(x) + (r() - 0.5) * h * 0.12;
    blob(x, y, 40 + r() * 90, '2,2,12', 0.35);
  }
  // faint stars
  for (let i = 0; i < 4200; i++) {
    const x = r() * w, y = r() * h;
    g.fillStyle = `rgba(${200 + r() * 55 | 0},${200 + r() * 55 | 0},255,${0.15 + r() * 0.55})`;
    g.fillRect(x, y, r() < 0.9 ? 1 : 2, 1);
  }
  return c;
}

export function buildSky(scene) {
  const group = new THREE.Group();
  const tex = new THREE.CanvasTexture(nebulaCanvas());
  tex.colorSpace = THREE.SRGBColorSpace;
  // (dimmed a little from sword-forging's: the race camera looks down into the band, and the track must stand out)
  const sky = new THREE.Mesh(new THREE.SphereGeometry(RADIUS, 48, 24),
    new THREE.MeshBasicMaterial({ map: tex, color: 0xa0a0b4, side: THREE.BackSide, fog: false, depthWrite: false }));
  sky.rotation.set(0.45, 2.2, 0.25);   // (tilted, so the band also runs below the horizon, where the race camera looks)
  group.add(sky);
  // bright stars in front of the sky, in three layers (one Points draw each) that twinkle out of step; sized as in
  // sword-forging for their distance, so they look the same
  const layers = [];
  const r = rng(29), k = RADIUS / 36;
  for (let l = 0; l < 3; l++) {
    const count = 260, pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const u = r() * 2 - 1, a = r() * Math.PI * 2, d = RADIUS * (0.82 + r() * 0.12), s = Math.sqrt(1 - u * u);
      pos.set([Math.cos(a) * s * d, u * d, Math.sin(a) * s * d], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      color: [0xffffff, 0xbfd8ff, 0xffe6c8][l], size: (0.09 + l * 0.03) * k, transparent: true, opacity: 0.9,
      depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
    });
    group.add(new THREE.Points(geo, mat));
    layers.push(mat);
  }
  scene.add(group);
  let t = 0;
  return {
    group,
    update(dt) {
      t += dt;
      layers.forEach((m, l) => { m.opacity = 0.55 + 0.4 * Math.sin(t * (0.9 + l * 0.37) + l * 2.1) ** 2; });
    },
  };
}
