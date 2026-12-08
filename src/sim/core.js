// The race simulation, shared by the browser and the game server.
// Given the same (seed, course order, marble count) it builds the same course and produces the same
// recording: every draw it makes comes from seeded streams, never Math.random. It has no rendering of its
// own; the course's meshes go into whatever THREE.Scene is passed (on the server, a throwaway one).
//
// The finishing order is not decided here. The simulation ranks anonymous, identical bodies; the caller
// then gives the body that came k-th the look of the marble the drawn result puts k-th (see RaceScene.cast).
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { Course, MARBLE_R, GROUP, TRACK_W, randomCourse } from '../track.js';
import { rng } from '../rng.js';
import { defaultCourse, trackRun, TRACKS } from '../../server/courses.ts';

export { TRACKS };

export const STEP = 1 / 120;
export const REC_EVERY = 2;                 // record (and run race logic) every 2 physics steps = 60 Hz
export const REC_DT = STEP * REC_EVERY;
export const F = 7;                         // floats per body per frame: position xyz + quaternion xyzw

// Race shape. A short course: 7 obstacle modules over 3 levels (2 hairpins), exactly one a Spiral Drop.
// With the pace below, the winner finishes in about 45 s and the last marble within about a minute.
export const RACE = { modules: 7, levels: 3, spirals: 1, timeout: 120, afterFirst: 35, pace: 3.0 };
const PHYS = { mass: 1, grip: 0.3, bounce: 0.3 };
// Pace governor: on the track (not in a bowl) each marble's speed along the direction of travel is
// nudged toward a shared cruising pace every tick, so every section runs at about the same speed.
// Obstacles still deflect marbles; they just can't stall or rocket them. Each marble's target drifts
// a little over time so the pack doesn't move in lockstep and the lead still changes hands.
const PACE_GAIN = 0.1;                       // fraction of the speed gap closed per tick (60 Hz)
const PACE_MAX_DV = 0.12;                    // max speed change per tick (caps the push at about 7 u/s²)
const PACE_DRIFT = 0.12;                     // ± variation in each marble's target
// Off the gate every marble gets the same target: the drift fades in over these seconds of the race (smoothly),
// starting only after the pack has reached the first piece (about 1.5-1.7 s with the launch, see START_RUN_UP),
// so nobody speeds up or slows down for no visible reason on the run-up.
export const DRIFT_IN = [3.5, 6];
// The launch: while a marble is on the start board its target is this many times the pace, and so is its push per
// tick, so the pack shoots off the gate; over the board's last LAUNCH_TAPER units the target eases back to the pace
// (so the pack doesn't hit the first obstacle at full launch speed), and off the board the governor holds the pace.
export const LAUNCH = 2;
export const LAUNCH_TAPER = 2.5;
// On the taper the governor closes the gap to the falling target this much faster (braking at most LAUNCH × PACE_MAX_DV
// a tick), so the pack meets the first piece at about 1.1-1.3 times the pace instead of still at about 2.
const TAPER_GAIN = 0.35;
// The launch's target multiple at a spot (locate()'s answer): LAUNCH on the start board, easing to 1 over its last
// LAUNCH_TAPER units, and 1 everywhere else, including the 0.3 past the board's end that locate() still gives the
// start board (so a marble knocked back off the first obstacle isn't launched again).
export function launchAt(here, launch) {
  if (here.kind !== 'start' || launch === 1) return 1;
  const u = Math.min(1, Math.max(0, (here.seg.L - here.along) / LAUNCH_TAPER));
  return 1 + (launch - 1) * u * u * (3 - 2 * u);
}
const ZONE_GAIN = 0.35, ZONE_MAX_DV = 0.45;  // on a slow zone or boost pad: reach the new pace within a marble's length or so
// Spiral governor (every spiral bowl): hold each marble near orbital speed for its radius and let it
// creep inward at its own rate, so it laps the bowl and drops through at its own point.
// The rate is drawn afresh for each marble in each bowl, so nobody is the slowest in every bowl.
const SPIRAL_IN = [0.3, 0.55];               // inward drift target range (rolling friction eats about 2/3 of it)
const SPIRAL_GAIN = 0.2, SPIRAL_MAX_DV = 0.15;
// Cap on upward speed (a 0.06-unit hop at most), so a knock from another marble or a bounce can't carry a
// marble over an obstacle. The deliberate unstick hop is exempt for a moment.
const MAX_RISE = 1.1;
// No riding on each other: when two touching marbles sit one clearly above the other, they are eased
// apart sideways each tick (equal and opposite, so a marble wedged against a wall pushes the lower one out
// from under itself) and the upper one can't rise further. The pace governor also won't push a marble
// into the one right in front of it, which is how one climbs the other in the first place.
const STACK_DY = 0.1;                        // centre this much higher than the other's = climbing
const STACK_PUSH = 0.35;                     // sideways speed change per tick while stacked
const AHEAD = 0.55;                          // a marble closer than this in front, in the same lane, blocks
// On the start board a marble held back by the one in front follows its speed at this gain (the governor closes the
// gap to the pace at PACE_GAIN): fast enough that the launch (which pushes the front row twice as hard) doesn't leave
// the rows behind, gentle enough that a marble a row back doesn't run up onto the one in front as the taper brakes it.
const FOLLOW_GAIN = 0.2;
// The fan at the gate (fanOut): the line-up's outside marbles are aimed at ±reach from the middle of the track by
// the time the leader reaches the first piece (knocks leave them up to about 15% short), reckoned as the run-up at the
// launch speed (its taper at about the mean of the launch speed and the pace) plus ramp seconds of getting up to it;
// spread is the ± sideways speed (units/s) each marble adds of its own.
const FAN = { reach: 1.9, ramp: 0.3, spread: 0.3 };

export const TRACK_IDS = Object.keys(TRACKS);

// Did a simulated race fit its track? Every marble finished, the winner not before the window opens and the
// last one not after it closes. (Races from before tracks always fit.)
export function raceFits(times, track) {
  const T = TRACKS[track];
  if (!T) return true;
  if (times.some(t => t === null)) return false;
  return Math.min(...times) >= T.seconds[0] && Math.max(...times) <= T.seconds[1];
}
// How far a race is from fitting, in seconds (an unfinished marble counts as 30): to pick the closest
// route when none of several fit.
export function raceMiss(times, track) {
  const T = TRACKS[track];
  if (!T) return 0;
  const done = times.filter(t => t !== null);
  return (times.length - done.length) * 30 + Math.max(0, T.seconds[0] - Math.min(...done, Infinity)) + Math.max(0, Math.max(...done, -Infinity) - T.seconds[1]);
}

// A random course order (module list) from a random source. With a track: its obstacles plus the slow zone
// and boost pads at random places, always with an obstacle between two of them (so a course may end
// with a zone but never starts with one). If 200 draws don't fit the track's length limits: its default course.
// Without: the course used before there were tracks.
export function drawCourse(rand = Math.random, { modules = RACE.modules, spirals = RACE.spirals, track = null } = {}) {
  const T = TRACKS[track];
  if (!T) return randomCourse(modules, rand, spirals);
  // Obstacles differ in length, so the draw is kept to courses whose length (T.run, see trackRun) races in the
  // track's time window.
  for (let tries = 0; tries < 200; tries++) {
    const out = trackCourse(T, rand);
    if (!T.run || (trackRun(out, track) >= T.run[0] && trackRun(out, track) <= T.run[1])) return out;
  }
  // none of the draws fit the limits: the track's default course (one of its three, by the draw), never a course the
  // track refuses
  return defaultCourse(track, 1 + 3 * Math.floor(rand() * 3));
}

function trackCourse(T, rand) {
  const out = randomCourse(T.obstacles, rand, T.spirals);
  const zones = ['slow', ...Array(T.boosts).fill('boost')];
  for (let i = zones.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [zones[i], zones[j]] = [zones[j], zones[i]]; }
  // one zone in each of zones.length different gaps after the obstacles (the end counts, the start doesn't: a
  // course starts with an obstacle), so an obstacle always separates two zones
  const gaps = Array.from({ length: out.length }, (_, g) => g + 1);
  while (gaps.length > zones.length) gaps.splice(Math.floor(rand() * gaps.length), 1);
  for (let i = gaps.length - 1; i >= 0; i--) out.splice(gaps[i], 0, zones[i]);   // from the end, so earlier gaps keep their place
  return out;
}

// Yield to the event loop without setTimeout's 4 ms clamp (works in browsers and Node).
const chan = new MessageChannel(), waiting = [];
chan.port1.onmessage = () => waiting.shift()?.();
chan.port1.unref?.();   // Node: don't keep the process alive for this
export const yieldNow = () => new Promise(r => { waiting.push(r); chan.port2.postMessage(0); });

export class RaceSim {
  // seed: integer; order: module list; n: marbles; scene: where the course meshes go.
  // log(e): optional telemetry for stalls, respawns and shortcuts.
  // track: the TRACKS key the course was drawn for (sets the levels, the bends, the pace, and the cut-off at the end of
  // its window, which only stops a race that won't fit anyway); none = the old course.
  // launch: the start board's pace multiple (LAUNCH; tests compare against 1).
  constructor({ seed, order, n = 7, track = null, levels = TRACKS[track]?.levels ?? RACE.levels, pace = TRACKS[track]?.pace ?? RACE.pace, scene = new THREE.Scene(), log = null, launch = LAUNCH }) {
    this.seed = seed >>> 0;
    this.launch = launch;
    this.cutoff = TRACKS[track]?.seconds[1] ?? RACE.timeout;
    this.order = order;
    this.pace = pace;
    this.log = log || (() => {});
    this.rand = rng((this.seed ^ 0x5bd1e995) >>> 0);   // the simulation's own stream (the course layout has another)
    const world = (this.world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.82, 0) }));
    world.broadphase = new CANNON.SAPBroadphase(world);
    world.broadphase.useBoundingBoxes = true;   // AABB pre-check: much tighter than bounding spheres for long boards
    world.allowSleep = false;
    world.solver.iterations = 12;
    // obstacles are lively, but at race pace a kick can't launch a marble over a rail; the side rails are frictionless
    // and springy, so a marble that meets one is bounced back toward the middle instead of rolling along it
    const mats = { board: new CANNON.Material({ friction: 1, restitution: 0.4 }), obst: new CANNON.Material({ friction: 0.5, restitution: 0.65 }), rail: new CANNON.Material({ friction: 0, restitution: 1.5 }) };
    this.course = new Course(scene, world, mats, this.seed);
    this.course.build(order, levels, { bends: TRACKS[track]?.bends ?? 0, bendRun: TRACKS[track]?.bendRun ?? 0 });
    this.slots = this.course.pileSlots(n);
    const ballMat = new CANNON.Material({ friction: PHYS.grip, restitution: PHYS.bounce * 1.8 });
    // marble against marble: a soft knock, not a spring, so collisions in the pack don't launch anyone
    world.addContactMaterial(new CANNON.ContactMaterial(ballMat, ballMat, { friction: 0.05, restitution: 0.15 }));
    this.bodies = this.slots.map(pos => {
      const body = new CANNON.Body({
        mass: PHYS.mass, material: ballMat, shape: new CANNON.Sphere(MARBLE_R),
        linearDamping: 0.03, angularDamping: 0.08,
        collisionFilterGroup: GROUP.MARBLE, collisionFilterMask: GROUP.BOARD | GROUP.OBST | GROUP.MARBLE,
      });
      body.position.set(pos.x, pos.y, pos.z);
      world.addBody(body);
      return body;
    });
  }

  // Simulate the whole race. Runs in slices of sliceMs, yielding in between (Infinity = never yield).
  // Resolves to the recording, or null if shouldStop() turned true.
  async run({ sliceMs = 10, shouldStop = () => false } = {}) {
    const { world, course, bodies } = this;
    const n = bodies.length, rand = this.rand;
    const frames = [], events = [];
    const st = bodies.map(b => ({ still: 0, stuckCount: 0, stuckSame: 0, stuckProg: -9, finished: false, time: null,
      progress: course.progress(b.position), lastSafe: b.position.clone(), lastSafeFwd: new CANNON.Vec3(0, 0, -1), safeT: 0, lastClack: -1,
      paceF: 0.15 + rand() * 0.25, paceP: rand() * Math.PI * 2, spiralIn: new Map(), hopUntil: -1 }));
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
    const sim = (this.sim = { frames, events, st, duration: 0, firstT: null, wallMs: 0 });

    course.removeGateBody();
    this.fanOut();
    record();
    const wall0 = performance.now();
    let sliceStart = wall0;
    for (;;) {
      for (let k = 0; k < REC_EVERY; k++) world.step(STEP);
      t += REC_DT;
      this.logic(st, events, t);
      record();
      if (st.every(s => s.finished) || t > this.cutoff || (sim.firstT !== null && t - sim.firstT > RACE.afterFirst)) break;
      if (performance.now() - sliceStart > sliceMs) {
        await yieldNow();
        if (shouldStop()) return null;
        sliceStart = performance.now();
      }
    }
    sim.duration = t;
    sim.wallMs = Math.round(performance.now() - wall0);
    sim.rank = this.rank();
    return sim;
  }

  // The pool break: as the gate opens, each marble is given a sideways speed, rolling, so the pack opens out across
  // the track on the run-up instead of leaving in a knot: the line-up's outside marbles head for ±FAN.reach and the
  // rest in proportion between them, in the time the leader takes down the run-up at the launch speed (so a faster
  // launch fans out faster), plus a little of each marble's own (the simulation's stream). The line-up is poured
  // across the board already (Course.layout), so this scaling barely changes it: mostly the marbles keep their
  // lanes. Aimed, not pushed out from the line-up's middle, so a marble beside a rail is never driven into it (that
  // squeezed it up the rail). Speeds along the track are untouched.
  fanOut() {
    const seg = this.course.startSeg, right = seg.right, up = new THREE.Vector3(0, 1, 0).applyQuaternion(seg.quat);
    const xs = this.bodies.map(b => new THREE.Vector3(b.position.x, b.position.y, b.position.z).sub(seg.origin).dot(right));
    // where each is aimed: the line-up scaled about its middle to span ±reach, centred on the track
    const lo = Math.min(...xs), hi = Math.max(...xs), mid = (lo + hi) / 2, k = hi > lo ? 2 * FAN.reach / (hi - lo) : 0;
    const course = this.course, gap = course.segments[1].startDist - Math.max(...this.bodies.map(b => course.progress(b.position)));
    // (the last LAUNCH_TAPER units at about the mean of the launch speed and the pace)
    const taper = Math.min(LAUNCH_TAPER, gap);
    const T = (gap - taper) / Math.max(this.launch * this.pace, 1) + taper / Math.max((this.launch + 1) / 2 * this.pace, 1) + FAN.ramp;
    this.bodies.forEach((b, i) => {
      const v = (k * (xs[i] - mid) - xs[i]) / T + FAN.spread * (this.rand() - 0.5);
      b.velocity.set(right.x * v, right.y * v, right.z * v);
      // rolling, not sliding: spin = up × velocity / radius
      const w = new THREE.Vector3().crossVectors(up, right).multiplyScalar(v / MARBLE_R);
      b.angularVelocity.set(w.x, w.y, w.z);
    });
  }

  // Body indices in finishing order: finishers by time, then the rest by how far they got.
  rank() {
    const { st } = this.sim;
    return st.map((s, i) => i).sort((a, b) => {
      const A = st[a], B = st[b];
      if (A.finished && B.finished) return A.time - B.time;
      if (A.finished !== B.finished) return A.finished ? -1 : 1;
      return B.progress - A.progress;
    });
  }

  // Course rules applied during the simulation (one tick = REC_DT).
  logic(st, events, t) {
    const course = this.course, C = course.funnel.center, dt = REC_DT, rand = this.rand, log = this.log, PACE = this.pace;
    const clamp = (v, m) => Math.max(-m, Math.min(m, v));
    const u = Math.min(1, Math.max(0, (t - DRIFT_IN[0]) / (DRIFT_IN[1] - DRIFT_IN[0]))), driftIn = u * u * (3 - 2 * u);
    this.unstack(st);
    this.bodies.forEach((b, i) => {
      const s = st[i];
      if (s.finished) return;
      // Shortcut guard: a marble that leaves the track and lands further along the route (on a lower level)
      // is put back where it left, so nobody can win by skipping part of the course.
      const prog = course.progress(b.position);
      if (prog - s.progress > 3 && !course.bowlAt(b.position)) {   // (a bowl's own progress measure jumps on entry)
        log({ i, t: +t.toFixed(1), ...course.where(b.position), kind: 'SHORTCUT' });   // (after where(), whose kind is the piece's)
        b.position.copy(s.lastSafe); b.position.y += 0.3; b.velocity.copy(s.lastSafeFwd.scale(0.5)); b.angularVelocity.setZero();
        s.progress = course.progress(b.position);
        return;
      }
      s.progress = prog;

      // no launching: cap upward speed (except during a deliberate unstick hop)
      if (b.velocity.y > MAX_RISE && t > s.hopUntil) b.velocity.y = MAX_RISE;

      // buffer / felt zones
      b.linearDamping = course.dampingAt(b.position) ?? 0.03;

      // pace governor (only while rolling on a board or a catch tray, never mid-hop or in a bowl)
      const here = course.locate(b.position), bowl = here.bowl;
      if (PACE > 0 && !bowl && here.y > -1.2 && here.y < 0.6) {
        // (a slow zone halves it, a boost pad doubles it)
        // (the launch: its push per tick is LAUNCH times as strong anywhere on the board proper, so the taper can brake)
        const zone = course.paceAt(b.position), board = here.kind === 'start' && here.along < here.seg.L;
        const kick = board ? this.launch : 1;
        const launch = launchAt(here, this.launch);
        let target = PACE * zone * launch * (1 + PACE_DRIFT * driftIn * Math.sin(t * s.paceF + s.paceP));
        const F = here.fwd, vf = b.velocity.x * F.x + b.velocity.z * F.z;
        // don't shove into the marble right in front: match its speed instead
        let inFront = Infinity;
        for (let j = 0; j < this.bodies.length; j++) {
          const o = this.bodies[j];
          if (j === i || st[j].finished) continue;
          const dx = o.position.x - b.position.x, dz = o.position.z - b.position.z;
          const ahead = dx * F.x + dz * F.z, side = Math.abs(dx * F.z - dz * F.x);
          if (ahead > 0 && ahead < AHEAD && side < 2 * MARBLE_R * 0.9 && Math.abs(o.position.y - b.position.y) < 0.3)
            inFront = Math.min(inFront, o.velocity.x * F.x + o.velocity.z * F.z);
        }
        const follow = inFront <= target && board;
        target = Math.min(target, inFront);
        const maxDv = (zone === 1 ? PACE_MAX_DV : ZONE_MAX_DV) * kick;
        const gain = follow ? FOLLOW_GAIN : zone !== 1 ? ZONE_GAIN : board && launch < this.launch ? TAPER_GAIN : PACE_GAIN;
        const dv = Math.max(-maxDv, Math.min(maxDv, (target - vf) * gain));
        b.velocity.x += F.x * dv; b.velocity.z += F.z * dv;
      }

      if (bowl) {
        const Bc = bowl.center, rb = Math.hypot(b.position.x - Bc.x, b.position.z - Bc.z);
        // spiral governor: orbit the bowl, creeping inward
        if (rb > bowl.hole + 0.35 && rb < bowl.radius + 0.2 && b.position.y > Bc.y - 0.3) {
          if (!s.spiralIn.has(bowl)) s.spiralIn.set(bowl, bowl.inScale * (SPIRAL_IN[0] + rand() * (SPIRAL_IN[1] - SPIRAL_IN[0])));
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
          // bleed off orbit speed at the lip so nobody circles it for long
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
          const side = -Math.sign(loc.x) * (0.3 + rand() * 0.6);
          b.velocity.set(Rt.x * side + F.x * 1.8, 3.6, Rt.z * side + F.z * 1.8);
          s.hopUntil = t + 0.5;
        }
        if (s.stuckCount === 1) events.push({ t, type: 'stuck', i });
      }

      // safety net: fell off the course somehow
      s.safeT += dt;
      if (s.safeT > 0.5) {
        s.safeT = 0;
        const loc = course.locate(b.position);   // only remember points sitting on a board, inside the rails
        if (!loc.bowl && loc.y > 0.1 && loc.y < 0.35 && Math.abs(loc.x) < TRACK_W / 2 - 0.3) { s.lastSafe.copy(b.position); s.lastSafeFwd.set(loc.fwd.x, 0, loc.fwd.z); }
      }
      if (b.position.y < course.floorY + 0.6) {
        log({ i, t: +t.toFixed(1), ...course.where(s.lastSafe), kind: 'RESPAWN' });
        b.position.copy(s.lastSafe); b.position.y += 0.3; b.velocity.copy(s.lastSafeFwd.scale(0.5)); b.angularVelocity.setZero();
      }
    });
  }

  // Ease apart any two touching marbles where one sits on the other (see STACK_DY).
  unstack(st) {
    const B = this.bodies, n = B.length, reach = 2 * MARBLE_R + 0.04;
    for (let i = 0; i < n; i++) {
      if (st[i].finished) continue;
      for (let j = i + 1; j < n; j++) {
        if (st[j].finished) continue;
        const a = B[i].position, b = B[j].position;
        const dy = a.y - b.y;
        if (Math.abs(dy) < STACK_DY) continue;
        let hx = a.x - b.x, hz = a.z - b.z;
        if (hx * hx + dy * dy + hz * hz > reach * reach) continue;
        const [up, lo] = dy > 0 ? [B[i], B[j]] : [B[j], B[i]];
        if (dy < 0) { hx = -hx; hz = -hz; }
        let h = Math.hypot(hx, hz);
        if (h < 0.03) {   // dead on top: slide off toward the middle of the board
          const loc = this.course.locate(up.position), side = loc.x > 0 ? -1 : 1;
          hx = loc.right.x * side; hz = loc.right.z * side; h = Math.hypot(hx, hz) || 1;
        }
        hx /= h; hz /= h;
        up.velocity.x += hx * STACK_PUSH; up.velocity.z += hz * STACK_PUSH;
        lo.velocity.x -= hx * STACK_PUSH; lo.velocity.z -= hz * STACK_PUSH;
        if (up.velocity.y > 0) up.velocity.y = 0;
      }
    }
  }

  // Physics is done: free the world (the recording stays).
  free() {
    for (const b of this.bodies) this.world.removeBody(b);
  }
}

// A compact fingerprint of a recording, to check that two runs produced the same race.
export function fingerprint(sim) {
  let h = 2166136261 >>> 0;
  const mix = x => { h = Math.imul(h ^ (x | 0), 16777619) >>> 0; };
  for (let f = 0; f < sim.frames.length; f += 15) for (const v of sim.frames[f]) mix(Math.round(v * 1e4));
  return { frames: sim.frames.length, duration: +sim.duration.toFixed(4), times: sim.st.map(s => s.time === null ? null : +s.time.toFixed(4)), rank: sim.rank, hash: h.toString(16) };
}
