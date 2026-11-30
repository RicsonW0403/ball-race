import * as THREE from 'three';
import { makeMarble, studioEnv } from '../marbles.js';
import { woodTexture } from '../textures.js';
import { RARITY } from '../data.js';

// Turntable showcase of the current racer; used behind the menu screens.
export class HomeScene {
  constructor(renderer) {
    const scene = (this.scene = new THREE.Scene());
    scene.background = new THREE.Color(0xf3ead8);
    scene.fog = new THREE.Fog(0xf3ead8, 8, 20);
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(studioEnv(), 0.04).texture;
    scene.environmentIntensity = 0.8;
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
    scene.add(new THREE.HemisphereLight(0xfff6e8, 0x9a8a70, 1.4));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(3, 6, 4); key.castShadow = true; key.shadow.mapSize.set(1024, 1024);
    scene.add(key);
    this.rim = new THREE.PointLight(0xffffff, 3, 6);
    this.rim.position.set(-1.5, 1.6, -1.2); scene.add(this.rim);

    const floor = new THREE.Mesh(new THREE.CircleGeometry(30, 64), new THREE.MeshStandardMaterial({ color: 0xe8dcc4, roughness: 0.95 }));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
    const wood = woodTexture('#d9ad78', '#a8743f', 13);
    this.table = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.35, 0.3, 64), new THREE.MeshStandardMaterial({ map: wood, roughness: 0.5 }));
    this.table.position.y = 0.15; this.table.receiveShadow = true; this.table.castShadow = true; scene.add(this.table);
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(1.3, 0.035, 8, 80), new THREE.MeshStandardMaterial({ color: 0xffc94a, metalness: 0.8, roughness: 0.3, emissive: 0x000000 }));
    this.ring.rotation.x = Math.PI / 2; this.ring.position.y = 0.3; scene.add(this.ring);
    this.t = 0;
  }

  setRacer(def) {
    if (this.hero) this.scene.remove(this.hero);
    this.hero = makeMarble(def, 0.55);
    this.hero.position.y = 0.88;
    this.hero.traverse(o => { o.castShadow = true; });
    this.scene.add(this.hero);
    const c = new THREE.Color(RARITY[def.rarity].color);
    this.rim.color.copy(c);
    this.ring.material.emissive.copy(c).multiplyScalar(0.4);
  }

  update(dt) {
    this.t += dt;
    if (this.hero) {
      this.hero.rotation.y += dt * 0.8;
      this.hero.position.y = 0.88 + Math.sin(this.t * 1.6) * 0.04;
    }
    this.table.rotation.y += dt * 0.15;
    const a = this.t * 0.08;
    this.camera.position.set(Math.sin(a) * 0.6, this.portrait ? 2.1 : 1.6, this.portrait ? 4.6 : 3.6);
    this.camera.lookAt(0, this.portrait ? 0.45 : 0.75, 0);
  }

  resize(w, h) {
    this.portrait = w < h;
    this.camera.aspect = w / h;
    this.camera.fov = this.portrait ? 55 : 40;
    this.camera.updateProjectionMatrix();
  }
}
