import * as THREE from 'three';
import { rng } from './rng.js';

// Each facet of the crust is a separate shard. The hot rock underneath stays solid.
export function meteor(mesh, seed) {
  const random = rng(seed);
  mesh.geometry.dispose();
  mesh.geometry = new THREE.DodecahedronGeometry(0.251, 0);
  const geo = new THREE.IcosahedronGeometry(0.292, 1);
  const pos = geo.attributes.position;
  const colors = [], shards = [];
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    const center = new THREE.Vector3();
    for (let j = i; j < i + 3; j++) center.add(v.fromBufferAttribute(pos, j));
    center.divideScalar(3);
    const shade = new THREE.Color().setHSL(0.64, 0.18, 0.08 + random() * 0.28);
    for (let j = i; j < i + 3; j++) {
      v.fromBufferAttribute(pos, j).lerp(center, 0.085);
      pos.setXYZ(j, v.x, v.y, v.z);
      colors.push(shade.r, shade.g, shade.b);
    }
    const velocity = center.clone().multiplyScalar(3 + random() * 4);
    velocity.y += 1.6;
    shards.push({ center, velocity, spin: random() * 18 - 9 });
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const shell = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
    vertexColors: true, flatShading: true, side: THREE.DoubleSide, roughness: 0.86,
  }));
  shell.castShadow = true;
  shell.frustumCulled = false;
  mesh.add(shell);
  const rest = pos.array.slice();
  let hit = Infinity, previous = 0;
  return {
    // Scan the recording once so skipping frames or joining late gives the same impact.
    prepare(frames, step, stride, radius) {
      mesh.updateWorldMatrix(true, false);
      const inverse = mesh.matrixWorld.clone().invert();
      const box = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3().setScalar(0.42));
      for (let i = 0; i < frames.length; i++) {
        const frame = frames[i];
        for (let j = 0; j < frame.length; j += stride) {
          v.fromArray(frame, j).applyMatrix4(inverse);
          if (box.distanceToPoint(v) <= radius + 0.005) {
            hit = i * step;
            return;
          }
        }
      }
    },
    pose(time) {
      const t = Math.max(0, time - hit);
      shell.visible = t < 0.58;
      if (!shell.visible || t === previous) return;
      previous = t;
      const scale = 1 - (t / 0.58) ** 2;
      for (let i = 0; i < shards.length; i++) {
        const { center, velocity, spin } = shards[i];
        for (let j = i * 3; j < i * 3 + 3; j++) {
          v.fromArray(rest, j * 3).sub(center).multiplyScalar(scale)
            .applyAxisAngle(THREE.Object3D.DEFAULT_UP, spin * t).add(center).addScaledVector(velocity, t);
          pos.setXYZ(j, v.x, v.y - 4.8 * t * t, v.z);
        }
      }
      pos.needsUpdate = true;
    },
  };
}
