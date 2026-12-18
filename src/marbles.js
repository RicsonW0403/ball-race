import * as THREE from 'three';
import { planetTexture } from './textures.js';

const sphereGeo = new THREE.SphereGeometry(1, 48, 32);

// Builds a planet marble of the given radius: its painted surface under a little clearcoat, so it reads as a
// marble, and faintly lit by its own surface, so the darker planets still read in space.
export function makeMarble(def, radius = 0.2) {
  const g = new THREE.Group();
  const map = planetTexture(def);
  const outer = new THREE.MeshPhysicalMaterial({
    map, roughness: 0.5, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.12,
    emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.12,
  });
  const shell = new THREE.Mesh(sphereGeo, outer);
  shell.scale.setScalar(radius);
  shell.castShadow = true;
  shell.renderOrder = 2;
  g.add(shell);
  g.userData.def = def;
  return g;
}

// ---------- Thumbnails (rendered once, cached as data URLs) ----------
let thumbR, thumbScene, thumbCam;
const thumbCache = {};

export function marbleThumb(def) {
  if (thumbCache[def.id]) return thumbCache[def.id];
  if (!thumbR) {
    thumbR = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    thumbR.setSize(160, 160);
    thumbR.toneMapping = THREE.ACESFilmicToneMapping;
    thumbScene = new THREE.Scene();
    thumbScene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
    const d = new THREE.DirectionalLight(0xffffff, 2.5); d.position.set(2, 3, 4); thumbScene.add(d);
    const pmrem = new THREE.PMREMGenerator(thumbR);
    thumbScene.environment = pmrem.fromScene(studioEnv(), 0.04).texture;
    thumbCam = new THREE.PerspectiveCamera(30, 1, 0.1, 10);
    thumbCam.position.set(0, 0.25, 4.2); thumbCam.lookAt(0, 0, 0);
  }
  const m = makeMarble(def, 1);
  m.rotation.set(0.3, -0.6, 0.1);
  thumbScene.add(m);
  thumbR.render(thumbScene, thumbCam);
  thumbScene.remove(m);
  return (thumbCache[def.id] = thumbR.domElement.toDataURL());
}

/** A planet's picture for the page, `--s` wide (1.2em unless set in CSS); Saturn wears its rings. */
export const planetHtml = def => `<span class="planet ${def.look.style === 'ringed' ? 'ringed' : ''}" style="--c:${def.accent}"><img src="${marbleThumb(def)}" alt=""></span>`;

// A simple procedural "studio" for reflections on glossy marbles.
export function studioEnv() {
  const s = new THREE.Scene();
  const box = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshBasicMaterial({ color: 0x2a2a35, side: THREE.BackSide }));
  s.add(box);
  const panel = (x, y, z, w, h, c, i) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(i), side: THREE.DoubleSide }));
    m.position.set(x, y, z); m.lookAt(0, 0, 0); s.add(m);
  };
  panel(0, 4.9, 0, 6, 6, 0xffffff, 3);
  panel(4.9, 1, 2, 3, 5, 0xfff1dd, 2);
  panel(-4.9, 0, -1, 3, 4, 0xd8e8ff, 1.5);
  panel(0, -1, 4.9, 6, 1, 0xffffff, 1.2);
  return s;
}
