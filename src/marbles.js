import * as THREE from 'three';
import { marbleTexture } from './textures.js';
import { RARITY } from './data.js';

const sphereGeo = new THREE.SphereGeometry(1, 48, 32);
const vaneGeo = new THREE.SphereGeometry(1, 24, 16);

// Builds a marble mesh group of the given radius.
export function makeMarble(def, radius = 0.2) {
  const g = new THREE.Group();
  const map = marbleTexture(def);
  const [c0, c1] = def.colors.map(c => new THREE.Color(c));
  let outer;

  switch (def.pattern) {
    case 'cateye': {
      // tinted clear glass with three inner vanes
      outer = new THREE.MeshPhysicalMaterial({
        color: c0.clone().lerp(new THREE.Color('#ffffff'), 0.3), transparent: true, opacity: 0.45,
        roughness: 0.05, clearcoat: 1, clearcoatRoughness: 0.05, depthWrite: false,
      });
      const vm = new THREE.MeshStandardMaterial({ color: c1, roughness: 0.4, emissive: c0, emissiveIntensity: 0.25 });
      for (let k = 0; k < 3; k++) {
        const v = new THREE.Mesh(vaneGeo, vm);
        v.scale.set(0.12, 0.85, 0.5);
        v.rotation.y = (k * Math.PI) / 3;
        v.scale.multiplyScalar(radius);
        g.add(v);
      }
      const core = new THREE.Mesh(vaneGeo, new THREE.MeshStandardMaterial({ color: c0, roughness: 0.3 }));
      core.scale.setScalar(radius * 0.35);
      g.add(core);
      break;
    }
    case 'glass': {
      outer = new THREE.MeshPhysicalMaterial({
        color: 0xffffff, transparent: true, opacity: 0.28, roughness: 0, metalness: 0,
        clearcoat: 1, iridescence: 1, iridescenceIOR: 1.6, depthWrite: false,
      });
      // twisted rainbow ribbon core
      const colors = ['#ff5ec8', '#ffd84a', '#4affc3', '#4ab0ff'];
      colors.forEach((col, k) => {
        const v = new THREE.Mesh(vaneGeo, new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.55, roughness: 0.2 }));
        v.scale.set(radius * 0.1, radius * 0.8, radius * 0.38);
        v.rotation.y = (k * Math.PI) / colors.length;
        v.rotation.z = 0.35;
        g.add(v);
      });
      break;
    }
    case 'metal':
      outer = new THREE.MeshStandardMaterial({ map, metalness: 1, roughness: 0.18, emissive: c1, emissiveIntensity: 0.18 });
      break;
    case 'galaxy':
      outer = new THREE.MeshPhysicalMaterial({ map, roughness: 0.15, clearcoat: 1, emissive: new THREE.Color('#ffffff'), emissiveMap: map, emissiveIntensity: 0.55 });
      break;
    case 'iris':
      outer = new THREE.MeshPhysicalMaterial({ map, roughness: 0.1, clearcoat: 1, iridescence: 1, iridescenceIOR: 1.8 });
      break;
    case 'crackle':
      outer = new THREE.MeshPhysicalMaterial({ map, roughness: 0.08, clearcoat: 1, metalness: 0.3 });
      break;
    default:
      outer = new THREE.MeshPhysicalMaterial({ map, roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.08 });
  }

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

export const rarityColor = r => new THREE.Color(RARITY[r].color);
