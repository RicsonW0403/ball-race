// The race is decided before it is shown.
//   1. prepare(): build a course and silently simulate five physically identical marbles,
//      recording every body's transform (60 Hz) plus an event timeline (finishes, stalls, clacks).
//   2. The bodies are ranked by how they finished in that simulation, and the body that came
//      k-th is given the look of the marble the result says finishes k-th.
//   3. play(): the recording is played back as the race, with camera, commentary and HUD.
// Physics is real, so the race looks natural, but the finishing order is always the given result.
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { Course, MARBLE_R, GROUP, MODULE_INFO, SHUFFLE_MODULES, randomCourse } from '../track.js';
import { makeMarble, marbleThumb, studioEnv } from '../marbles.js';
import { RARITY } from '../data.js';
import { sfx } from '../sfx.js';
import { wait } from '../anim.js';
import { dotTexture } from '../textures.js';

const params = new URLSearchParams(location.search);
const TIME_SCALE = +(params.get('ts') || 1);   // debug: play the recording back faster
const DEBUG = params.has('ts') || params.has('debug');
const log = e => { if (DEBUG) (window.__stalls ||= []).push(e); };   // telemetry for headless tests
const STEP = 1 / 120;
const REC_EVERY = 2;                 // record (and run race logic) every 2 physics steps = 60 Hz
const REC_DT = STEP * REC_EVERY;
const SIM_SLICE_MS = 10;             // pre-simulation runs in slices so the UI stays responsive
export const COURSE_MODULES = 18;
const RACE_TIMEOUT = 60 + 15 * COURSE_MODULES;   // hard cap on simulated time
const AFTER_FIRST = 90;              // stragglers get this long after the winner
const PHYS = { mass: 1, grip: 0.3, bounce: 0.3 };
// Pace governor: on the track (not in the spiral) each marble's speed along the direction of travel
// is nudged toward a shared cruising pace every tick, so every section runs at about the same speed.
// Obstacles still deflect marbles; they just can't stall or rocket them. Each marble's target drifts
// a little over time so the pack doesn't move in lockstep and the lead still changes hands.
const PACE = +(params.get('pace') ?? 2.2);   // cruising speed along the track, units/s (debug: ?pace=0 turns it off)
const PACE_GAIN = 0.1;                       // fraction of the speed gap closed per tick (60 Hz)
const PACE_MAX_DV = 0.12;                    // max speed change per tick (caps the push at about 7 u/s²)
const PACE_DRIFT = 0.12;                     // ± variation in each marble's target
// Spiral governor (every spiral bowl): hold each marble near orbital speed for its radius and let it
// creep inward at its own rate, so it laps the bowl several times and drops through at its own point.
// The rate is drawn afresh for each marble in each bowl, so nobody is the slowest in every bowl.
const SPIRAL_IN = [0.3, 0.55];               // inward drift target range (rolling friction eats about 2/3 of it; slower = more laps)
                                             // scaled by each bowl's inScale (the mid-course bowls are smaller)
const SPIRAL_GAIN = 0.2, SPIRAL_MAX_DV = 0.15; // every marble rolls the same; looks are assigned afterwards
const F = 7;                         // floats per body per frame: position xyz + quaternion xyzw

// Yield to the browser without setTimeout's 4 ms clamp.
const chan = new MessageChannel(), waiting = [];
chan.port1.onmessage = () => waiting.shift()?.();
const yieldNow = () => new Promise(r => { waiting.push(r); chan.port2.postMessage(0); });

export class RaceScene {
  constructor(renderer) {
    this.renderer = renderer;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xe9e4da);
    this.scene.fog = new THREE.Fog(0xe9e4da, 18, 60);
    this.camera = new THREE.PerspectiveCamera(52, 1, 0.05, 200);
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.scene.environment = pmrem.fromScene(studioEnv(), 0.04).texture;
    this.scene.environmentIntensity = 0.5;

    this.scene.add(new THREE.HemisphereLight(0xfff6e8, 0x8a7a66, 1.3));
    const sun = new THREE.DirectionalLight(0xfff1dc, 2.4);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, near: 0.5, far: 40 });
    sun.shadow.bias = -0.0008;
    this.scene.add(sun, sun.target);
    this.sun = sun;

    this.hud = document.getElementById('race-hud');
    this.camTarget = new THREE.Vector3();
    this.camPos = new THREE.Vector3();
    this.camFwd = new THREE.Vector3(0, 0, -1);
  }

  // ---------- 1. pre-simulation ----------
  // lineup: marble defs; result: their ids in finishing order. Resolves true once the race is ready to play.
  prepare({ lineup, result }) {
    this.cleanup();
    const token = (this.token = {});
    this.result = result;
    const world = (this.world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.82, 0) }));
    world.broadphase = new CANNON.SAPBroadphase(world);
    world.broadphase.useBoundingBoxes = true;   // AABB pre-check: much tighter than bounding spheres for long boards
    world.allowSleep = false;
    world.solver.iterations = 12;
    const mats = { board: new CANNON.Material({ friction: 1, restitution: 0.4 }), obst: new CANNON.Material({ friction: 0.5, restitution: 0.85 }) };

    // debug: ?course=spiral,x,snake,... fixes the module at each position (anything else stays random)
    const forced = (params.get('course') || '').split(',');
    this.order = randomCourse(COURSE_MODULES).map((k, i) => SHUFFLE_MODULES.includes(forced[i]) ? forced[i] : k);
    this.course = new Course(this.scene, world, mats, (Math.random() * 1e9) | 0);
    this.course.build(this.order);

    const ballMat = new CANNON.Material({ friction: PHYS.grip, restitution: PHYS.bounce * 1.8 });
    this.bodies = this.course.startSlots(lineup.length).map(pos => {
      const body = new CANNON.Body({
        mass: PHYS.mass, material: ballMat, shape: new CANNON.Sphere(MARBLE_R),
        linearDamping: 0.03, angularDamping: 0.08,
        collisionFilterGroup: GROUP.MARBLE, collisionFilterMask: GROUP.BOARD | GROUP.OBST | GROUP.MARBLE,
      });
      body.position.set(pos.x, pos.y, pos.z);
      world.addBody(body);
      return body;
    });
    this.ready = this.simulate(token).then(ok => {
      if (!ok || token !== this.token) return false;
      this.assign(lineup);
      return true;
    });
    return this.ready;
  }

  async simulate(token) {
    const { world, course, bodies } = this;
    const n = bodies.length;
    const frames = [], events = [];
    const st = bodies.map(b => ({ still: 0, stuckCount: 0, stuckSame: 0, stuckProg: -9, finished: false, time: null,
      progress: course.progress(b.position), lastSafe: b.position.clone(), lastSafeFwd: new CANNON.Vec3(0, 0, -1), safeT: 0, lastClack: -1,
      paceF: 0.15 + Math.random() * 0.25, paceP: Math.random() * Math.PI * 2, spiralIn: new Map() }));
    let t = 0;
    bodies.forEach((b, i) => b.addEventListener('collide', e => {
      const v = Math.abs(e.contact.getImpactVelocityAlongNormal());
      if (v > 0.8 && t - st[i].lastClack > 0.06) { st[i].lastClack = t; events.push({ t, type: 'clack', i, v }); }
    }));
    const record = () => {
      const f = new Float32Array(n * F);
      bodies.forEach((b, i) => { f.set([b.position.x, b.position.y, b.position.z, b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w], i * F); });
      frames.push(f);
    };
    this.sim = { frames, events, st, duration: 0, firstT: null };

    course.removeGateBody();
    record();
    const wall0 = performance.now();
    let sliceStart = wall0;
    for (;;) {
      for (let k = 0; k < REC_EVERY; k++) world.step(STEP);
      t += REC_DT;
      this.simLogic(st, events, t);
      record();
      const allDone = st.every(s => s.finished);
      const firstT = this.sim.firstT;
      if (allDone || t > RACE_TIMEOUT || (firstT !== null && t - firstT > AFTER_FIRST)) break;
      if (performance.now() - sliceStart > SIM_SLICE_MS) {
        await yieldNow();
        if (token !== this.token) return false;
        sliceStart = performance.now();
      }
    }
    this.sim.duration = t;
    this.sim.wallMs = Math.round(performance.now() - wall0);   // how long the pre-simulation took
    return true;
  }

  // Course rules applied during the silent simulation (one tick = REC_DT).
  simLogic(st, events, t) {
    const course = this.course, C = course.funnel.center, dt = REC_DT;
    const clamp = (v, m) => Math.max(-m, Math.min(m, v));
    this.bodies.forEach((b, i) => {
      const s = st[i];
      if (s.finished) return;
      s.progress = course.progress(b.position);

      // buffer / felt zones
      b.linearDamping = course.dampingAt(b.position) ?? 0.03;

      // pace governor (only while rolling on a board or a catch tray, never mid-hop or in a bowl)
      const here = course.locate(b.position), bowl = here.bowl;
      if (PACE > 0 && !bowl && here.y > -1.2 && here.y < 0.6) {
        const target = PACE * (1 + PACE_DRIFT * Math.sin(t * s.paceF + s.paceP));
        const F = here.fwd, vf = b.velocity.x * F.x + b.velocity.z * F.z;
        const dv = Math.max(-PACE_MAX_DV, Math.min(PACE_MAX_DV, (target - vf) * PACE_GAIN));
        b.velocity.x += F.x * dv; b.velocity.z += F.z * dv;
      }

      if (bowl) {
        const Bc = bowl.center, rb = Math.hypot(b.position.x - Bc.x, b.position.z - Bc.z);
        // spiral governor: orbit the bowl, creeping inward
        if (rb > bowl.hole + 0.35 && rb < bowl.radius + 0.2 && b.position.y > Bc.y - 0.3) {
          if (!s.spiralIn.has(bowl)) s.spiralIn.set(bowl, bowl.inScale * (SPIRAL_IN[0] + Math.random() * (SPIRAL_IN[1] - SPIRAL_IN[0])));
          const rx = (b.position.x - Bc.x) / rb, rz = (b.position.z - Bc.z) / rb;   // outward unit
          const tx = bowl.spin * rz, tz = -bowl.spin * rx;                          // tangent in the orbit direction
          const vOrbit = Math.sqrt(9.82 * Math.tan(bowl.tilt) * rb);                // circular speed on a cone
          const vt = b.velocity.x * tx + b.velocity.z * tz, vr = b.velocity.x * rx + b.velocity.z * rz;
          const dt_ = clamp((vOrbit - vt) * SPIRAL_GAIN, SPIRAL_MAX_DV), dr = clamp((-s.spiralIn.get(bowl) - vr) * SPIRAL_GAIN, SPIRAL_MAX_DV);
          b.velocity.x += tx * dt_ + rx * dr; b.velocity.z += tz * dt_ + rz * dr;
        }
        // the bowl steepens near the hole (like a real spiral funnel), so nobody circles the lip forever
        if (rb < bowl.hole + 0.35 && b.position.y > Bc.y - 0.3 && b.position.y < Bc.y + 0.6 && rb > 0.01) {
          const k = 5 * b.mass;
          b.applyForce(new CANNON.Vec3((Bc.x - b.position.x) / rb * k, 0, (Bc.z - b.position.z) / rb * k));
          // mid-course bowls have a tighter hole: bleed off orbit speed at the lip so nobody circles it for long
          if (bowl.lipBrake) {
            const tx = (b.position.z - Bc.z) / rb, tz = -(b.position.x - Bc.x) / rb, vt = b.velocity.x * tx + b.velocity.z * tz;
            b.velocity.x -= tx * vt * bowl.lipBrake; b.velocity.z -= tz * vt * bowl.lipBrake;
          }
        }
      }
      // finish: dropped through the final spiral's hole
      const r = Math.hypot(b.position.x - C.x, b.position.z - C.z);
      if (b.position.y < C.y - 0.3 && r < 1.3) {
        s.finished = true; s.time = t;
        if (this.sim.firstT === null) this.sim.firstT = t;
        events.push({ t, type: 'finish', i });
        return;
      }

      // stall detection: marbles get wedged against obstacles on real tracks too
      if (b.velocity.length() < 0.18) s.still += dt; else s.still = Math.max(0, s.still - dt * 2);
      if (s.still > 1.5) {
        // Unstick: hop over the obstacle; if it keeps failing at the same spot, bump it forward.
        s.still = 0; s.stuckCount++;
        const loc = course.locate(b.position), F = loc.fwd, Rt = loc.right;
        log({ i, t: +t.toFixed(1), ...course.where(b.position) });
        s.stuckSame = s.progress - s.stuckProg < 0.6 ? s.stuckSame + 1 : 0;
        s.stuckProg = s.progress;
        if (s.stuckSame >= 2) {
          b.position.set(b.position.x + F.x * 0.9, b.position.y + 0.7, b.position.z + F.z * 0.9);
          b.velocity.set(F.x * 1.5, 0, F.z * 1.5); s.stuckSame = 0;
        } else {
          // hop toward the centre of the board, never over a rail
          const side = -Math.sign(loc.x) * (0.3 + Math.random() * 0.6);
          b.velocity.set(Rt.x * side + F.x * 1.8, 3.6, Rt.z * side + F.z * 1.8);
        }
        if (s.stuckCount === 1) events.push({ t, type: 'stuck', i });
      }

      // safety net: fell off the course somehow
      s.safeT += dt;
      if (s.safeT > 0.5) {
        s.safeT = 0;
        const loc = course.locate(b.position);   // only remember points sitting on a board, inside the rails
        if (!loc.bowl && loc.y > 0.1 && loc.y < 0.35 && Math.abs(loc.x) < 1.2) { s.lastSafe.copy(b.position); s.lastSafeFwd.set(loc.fwd.x, 0, loc.fwd.z); }
      }
      if (b.position.y < course.floorY + 0.6) {
        log({ i, t: +t.toFixed(1), kind: 'RESPAWN', ...course.where(s.lastSafe) });
        b.position.copy(s.lastSafe); b.position.y += 0.3; b.velocity.copy(s.lastSafeFwd.scale(0.5)); b.angularVelocity.setZero();
      }
    });
  }

  // ---------- 2. cast the result onto the simulated bodies ----------
  assign(lineup) {
    const { st } = this.sim;
    const rank = st.map((s, i) => i).sort((a, b) => {
      const A = st[a], B = st[b];
      if (A.finished && B.finished) return A.time - B.time;
      if (A.finished !== B.finished) return A.finished ? -1 : 1;
      return B.progress - A.progress;
    });
    const byIdL = Object.fromEntries(lineup.map(d => [d.id, d]));
    this.marbles = rank.map((bi, k) => {
      const def = byIdL[this.result[k]];
      const mesh = makeMarble(def, MARBLE_R);
      this.scene.add(mesh);
      return { def, bi, mesh, place: k + 1, time: st[bi].time, finished: false, progress: 0, isPick: false };
    });
    this.byBody = [];
    for (const m of this.marbles) this.byBody[m.bi] = m;
    for (const b of this.bodies) this.world.removeBody(b);   // physics is done; free the world
    this.pose(0);
  }

  // Set every mesh to the recorded transform at time t (interpolated between 60 Hz frames).
  pose(t) {
    const { frames } = this.sim;
    const f = Math.min(t / REC_DT, frames.length - 1);
    const i0 = Math.floor(f), i1 = Math.min(i0 + 1, frames.length - 1), a = f - i0;
    const A = frames[i0], B = frames[i1];
    for (const m of this.marbles) {
      const o = m.bi * F;
      m.mesh.position.set(A[o] + (B[o] - A[o]) * a, A[o + 1] + (B[o + 1] - A[o + 1]) * a, A[o + 2] + (B[o + 2] - A[o + 2]) * a);
      THREE.Quaternion.slerpFlat(_qa, 0, A, o + 3, B, o + 3, a);
      m.mesh.quaternion.fromArray(_qa);
    }
  }

  // ---------- 3. playback ----------
  play({ prediction, onDone }) {
    this.onDone = onDone;
    this.prediction = prediction;
    for (const m of this.marbles) m.isPick = m.def.id === prediction;

    this.hud.innerHTML = `
      <div class="standings"></div>
      <div class="race-top"><span class="race-timer">0.0s</span>${prediction ? '<button class="cam-btn">🎥 Leader</button>' : ''}</div>
      <div class="countdown"></div>
      <div class="caption"></div>
      <div class="tags"></div>`;
    this.hud.hidden = false;
    this.$standings = this.hud.querySelector('.standings');
    this.$timer = this.hud.querySelector('.race-timer');
    this.$count = this.hud.querySelector('.countdown');
    this.$caption = this.hud.querySelector('.caption');
    this.$tags = this.hud.querySelector('.tags');
    this.followPick = false;
    const camBtn = this.hud.querySelector('.cam-btn');
    if (camBtn) camBtn.onclick = () => { this.followPick = !this.followPick; camBtn.textContent = this.followPick ? '🎥 My pick' : '🎥 Leader'; sfx.click(); };
    for (const m of this.marbles) {
      const tag = document.createElement('div');
      tag.className = 'tag' + (m.isPick ? ' me' : '');
      tag.textContent = m.isPick ? `★ ${m.def.name}` : m.def.name;
      tag.style.setProperty('--c', RARITY[m.def.rarity].color);
      this.$tags.appendChild(tag);
      m.tag = tag;
    }

    this.time = 0;
    this.evIdx = 0;
    this.state = 'intro';
    this.finishOrder = [];
    this.captionQ = [];
    this.captionT = 0;
    this.leaderId = null;
    this.leaderSince = 0;
    this.lastLeadCaption = -10;
    this.leaderSeg = -1;
    this.standT = 0;
    this.introT = 0;
    this.particles = [];
    for (const m of this.marbles) m.progress = this.course.progress(m.mesh.position);
    this.renderStandings(this.ranking());
    this.runCountdown();
  }

  async runCountdown() {
    this.caption('Who will roll the fastest?', 3);
    await wait(1.6);
    for (const n of ['3', '2', '1']) {
      this.$count.textContent = n; this.$count.className = 'countdown pop';
      sfx.beep();
      await wait(0.7);
      this.$count.className = 'countdown';
      await wait(0.05);
    }
    this.$count.textContent = 'GO!'; this.$count.className = 'countdown pop go';
    sfx.go();
    this.course.openGate();
    this.state = 'racing';
    this.time = 0;
    this.caption('And they\'re off!', 2, 5);
    await wait(0.8);
    this.$count.className = 'countdown';
  }

  caption(text, dur = 1.8, prio = 1) {
    // Commentary queue: higher priority interrupts, lower ones wait their turn.
    if (this.captionCur && prio > this.captionCur.prio) this.captionT = 0;
    this.captionQ.push({ text, dur, prio });
    this.captionQ.sort((a, b) => b.prio - a.prio);
    if (this.captionQ.length > 3) this.captionQ.length = 3;
  }

  updateCaption(dt) {
    this.captionT -= dt;
    if (this.captionT <= 0) {
      const next = this.captionQ.shift();
      if (next) {
        this.captionCur = next;
        this.captionT = next.dur;
        this.$caption.textContent = next.text;
        this.$caption.classList.remove('show'); void this.$caption.offsetWidth; this.$caption.classList.add('show');
      } else if (this.captionCur) {
        this.captionCur = null;
        this.$caption.classList.remove('show');
      }
    }
  }

  burst(pos, color, n = 30) {
    const geo = new THREE.BufferGeometry();
    const P = new Float32Array(n * 3), V = [];
    for (let i = 0; i < n; i++) {
      P.set([pos.x, pos.y, pos.z], i * 3);
      V.push(new THREE.Vector3((Math.random() - 0.5) * 3, Math.random() * 3, (Math.random() - 0.5) * 3));
    }
    geo.setAttribute('position', new THREE.BufferAttribute(P, 3));
    const pts = new THREE.Points(geo, new THREE.PointsMaterial({ color, size: 0.12, map: dotTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.scene.add(pts);
    this.particles.push({ pts, V, life: 1 });
  }

  updateParticles(dt) {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt * 1.4;
      const a = p.pts.geometry.attributes.position;
      p.V.forEach((v, k) => { v.y -= 6 * dt; a.array[k * 3] += v.x * dt; a.array[k * 3 + 1] += v.y * dt; a.array[k * 3 + 2] += v.z * dt; });
      a.needsUpdate = true;
      p.pts.material.opacity = Math.max(0, p.life);
      if (p.life <= 0) { this.scene.remove(p.pts); p.pts.geometry.dispose(); this.particles.splice(i, 1); }
    }
  }

  // ---------- main update ----------
  update(dt) {
    if (!this.marbles || !this.$timer) return;   // still preparing
    dt = Math.min(dt, 0.05);
    this.course.update(dt * TIME_SCALE);
    if (this.state === 'racing' || this.state === 'ending') {
      this.time = Math.min(this.time + dt * TIME_SCALE, this.sim.duration);
      this.pose(this.time);
      this.playbackLogic(dt * TIME_SCALE);
    }
    this.updateParticles(dt);
    this.updateCaption(dt);
    this.updateCamera(dt);
    this.updateTags();
    this.$timer.textContent = `${this.time.toFixed(1)}s`;
  }

  playbackLogic(dt) {
    if (this.state !== 'racing') return;
    for (const m of this.marbles) if (!m.finished) m.progress = this.course.progress(m.mesh.position);

    // replay the recorded event timeline
    const ev = this.sim.events;
    let clacks = 0;
    while (this.evIdx < ev.length && ev[this.evIdx].t <= this.time) {
      const e = ev[this.evIdx++], m = this.byBody[e.i];
      if (e.type === 'clack') { if (clacks++ < 3) sfx.clack(e.v); }
      else if (e.type === 'finish') { m.finished = true; this.finishOrder.push(m); this.onFinishCross(m); }
      else if (e.type === 'stuck') this.caption(`${m.def.name} is stuck! Come on!`, 1.6, 2);
    }

    // leader / commentary
    const ranked = this.ranking();
    const lead = ranked[0];
    if (lead && !lead.finished) {
      if (this.leaderId !== lead.def.id) { this.leaderId = lead.def.id; this.leaderSince = this.time; this.leadAnnounced = false; }
      if (!this.leadAnnounced && this.time - this.leaderSince > 0.6 && this.time - this.lastLeadCaption > 2.8 && this.time > 2) {
        this.leadAnnounced = true; this.lastLeadCaption = this.time;
        const lines = ['{n} takes the lead!', '{n} pulls ahead!', 'Overtake! {n} is in front!', '{n} — what a move!'];
        this.caption(lines[Math.floor(Math.random() * lines.length)].replace('{n}', lead.def.name), 1.8, 2);
      }
      const segIdx = this.course.locate(lead.mesh.position).index;
      if (segIdx > this.leaderSeg && segIdx < this.course.segments.length) {
        this.leaderSeg = segIdx;
        const line = MODULE_INFO[this.course.segments[segIdx]?.kind]?.line;
        if (line && segIdx > 0) this.caption(line, 1.8, 1);
      }
      if (lead.progress > this.course.funnelProgress && !this.spiralSaid) { this.spiralSaid = true; this.caption('Golden spiral! Who drops first?', 2, 2); }
    }

    this.standT -= dt;
    if (this.standT <= 0) { this.standT = 0.25; this.renderStandings(ranked); }

    if (this.time >= this.sim.duration) this.endRace();
  }

  ranking() {
    return [...this.marbles].sort((a, b) => {
      if (a.finished && b.finished) return a.place - b.place;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return b.progress - a.progress;
    });
  }

  onFinishCross(m) {
    sfx.finish();
    this.burst(m.mesh.position, new THREE.Color(RARITY[m.def.rarity].color), 50);
    const ord = ['', 'WINS IT', 'takes 2nd', 'takes 3rd', 'takes 4th', 'takes 5th'][m.place];
    this.caption(m.place === 1 ? `${m.def.name} wins it!!` : `${m.def.name} ${ord}`, m.place === 1 ? 2.5 : 1.4, m.place === 1 ? 6 : 4);
    this.renderStandings(this.ranking());
  }

  async endRace() {
    this.state = 'ending';
    const ranked = [...this.marbles].sort((a, b) => a.place - b.place);   // the predetermined result
    this.renderStandings(ranked);
    await wait(1.8);
    this.state = 'done';
    this.onDone?.({
      ranking: ranked.map(m => ({ def: m.def, place: m.place, time: m.time, isPick: m.isPick })),
      modules: this.order,
      levels: this.course.levels,
    });
  }

  renderStandings(ranked) {
    this.$standings.innerHTML = ranked.map((m, i) => `
      <div class="st ${m.isPick ? 'me' : ''} ${m.finished ? 'fin' : ''}">
        <span class="pos">${i + 1}</span><img src="${marbleThumb(m.def)}"><span class="nm">${m.def.name}</span>
        ${m.finished ? `<span class="t">${m.time.toFixed(1)}s</span>` : ''}
      </div>`).join('');
  }

  updateTags() {
    const w = this.renderer.domElement.clientWidth, h = this.renderer.domElement.clientHeight;
    const v = new THREE.Vector3();
    for (const m of this.marbles) {
      v.copy(m.mesh.position); v.y += 0.38; v.project(this.camera);
      const vis = !m.finished && v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
      m.tag.style.display = vis ? '' : 'none';
      if (vis) m.tag.style.transform = `translate(${(v.x * 0.5 + 0.5) * w}px, ${(-v.y * 0.5 + 0.5) * h}px) translate(-50%, -100%)`;
    }
  }

  updateCamera(dt) {
    const C = this.course.funnel.center;
    const ranked = this.ranking();
    const target = new THREE.Vector3();
    let offset;
    const aspect = this.camera.aspect;
    const back = aspect < 1 ? 1 : 0.8;
    if (this.state === 'intro') {
      // look back up at the starting grid from downhill, slowly arcing across
      this.introT += dt;
      const s = this.course.startSeg.origin;
      target.set(s.x, s.y + 0.1, s.z - 0.5);
      const a = 0.7 - this.introT * 0.3;
      offset = new THREE.Vector3(Math.sin(a) * 2.6, 1.3, -Math.cos(a) * 2.6);
    } else {
      const active = ranked.filter(m => !m.finished);
      const focus = this.followPick ? this.marbles.find(m => m.isPick) : (active[0] || ranked[0]);
      const inBowl = focus.finished || focus.progress > this.course.funnelProgress - 0.5;
      if (inBowl) {
        target.copy(C); target.y += 0.2;
        offset = new THREE.Vector3(0, 6.5 * back + 1, 3.6 * back);
      } else {
        target.copy(focus.mesh.position);
        // keep a bit of the chasing pack in view
        const chase = active[1] && !this.followPick ? active[1].mesh.position : null;
        if (chase && chase.distanceTo(target) < 5) target.lerp(chase, 0.3);
        // chase from behind along the direction of travel; it swings round smoothly through hairpins
        const fwd = this.course.locate(focus.mesh.position).fwd;
        this.camFwd.lerp(fwd, 1 - Math.exp(-dt * 2.5)).normalize();
        offset = new THREE.Vector3(0, 3.6 * back + 0.6, 0).addScaledVector(this.camFwd, -(3.2 * back + 0.4));
        target.addScaledVector(this.camFwd, 0.8);
      }
    }
    const k = 1 - Math.exp(-dt * (this.state === 'intro' ? 8 : 3.2));
    if (!this.camInit) { this.camTarget.copy(target); this.camPos.copy(target).add(offset); this.camInit = true; }
    this.camTarget.lerp(target, k);
    this.camPos.lerp(target.clone().add(offset), k);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camTarget);
    this.sun.position.copy(this.camTarget).add(new THREE.Vector3(4, 10, 3));
    this.sun.target.position.copy(this.camTarget);
  }

  resize(w, h) {
    this.camera.aspect = w / h;
    this.camera.fov = w < h ? 62 : 48;
    this.camera.updateProjectionMatrix();
  }

  cleanup() {
    this.token = null;   // aborts a pre-simulation still in progress
    if (this.course) this.course.dispose();
    if (this.marbles) for (const m of this.marbles) this.scene.remove(m.mesh);
    for (const p of this.particles || []) this.scene.remove(p.pts);
    this.particles = [];
    this.course = null;
    this.world = null;
    this.marbles = null;
    this.sim = null;
    this.state = null;
    this.$timer = null;
    this.camInit = false;
    this.camFwd.set(0, 0, -1);
    this.spiralSaid = false;
    this.captionCur = null;
  }

  exit() {
    this.cleanup();
    this.hud.hidden = true;
    this.hud.innerHTML = '';
  }
}

const _qa = [0, 0, 0, 1];
