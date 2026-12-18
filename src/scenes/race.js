// The race is decided before it is shown.
//   1. prepare(): build the course and simulate seven physically identical marbles (src/sim/core.js),
//      recording every body's transform (60 Hz) plus an event timeline (finishes, stalls, clacks).
//   2. cast(result): the bodies are ranked by how they finished in that simulation, and the body that came
//      k-th is given the look of the marble the result says finishes k-th. The result can arrive after the
//      simulation is done (the game server only reveals it when bets close).
//   3. play(): the recording is played back as the race, with camera, commentary and HUD.
// Between prepare() and play() the scene previews the start: through the betting window the marbles wait in a row at
// the top of the ramp behind the start board, in number order, held by its bar (stand-ins: which marble is which body
// is not known yet, and a marble in its own slot would give the result away to anyone reading the recording). Once
// bets are closed (close()) and the result is cast, the roll (src/scenes/pour.js): each stand-in becomes its marble
// where it is, so nothing ever jumps, and each marble's piece of the bar drops as it is let go and it rolls down the
// ramp into its own slot (the one its body starts from in the simulation), on the roll's clock from bets closing,
// played as much faster as it takes to fit the roll slot (rollRate). A page that was there as bets closed but got the
// result late plays the roll from the bar, faster, to end with everyone else's (or by the end of the slot); a result
// after the slot puts the marbles in their slots at once. A page that first sees the round after bets closed shows no
// stand-ins: once it has the result it shows the marbles where the clock has them. Once the last marble is off the
// lip the ramp slides back and fades out (by GO), out of the way of the chase camera off the gate.
// Physics is real, so the race looks natural, but the finishing order is always the given result.
import * as THREE from 'three';
import { MARBLE_R, MODULE_INFO } from '../track.js';
import { RaceSim, REC_DT, F } from '../sim/core.js';
import { makeMarble, planetHtml, studioEnv } from '../marbles.js';
import { sfx } from '../sfx.js';
import { settings } from '../settings.js';
import { wait } from '../anim.js';
import { dotTexture } from '../textures.js';
import { buildSky } from '../space.js';
import { chaseOffset, followCamera, FULL, introView, LeadCalls, StartPhase, standings, startView } from './start.js';
import { AWAY, clearRamp, poseRamp, ROLL_SECONDS, rollPlan, rollPose, rollRate, waitSpot } from './pour.js';

const params = new URLSearchParams(location.search);
const TIME_SCALE = +(params.get('ts') || 1);   // debug: play the recording back faster
const DEBUG = params.has('ts') || params.has('debug');
const log = e => { if (DEBUG) (window.__stalls ||= []).push(e); };   // telemetry for headless tests
const PACE = params.has('pace') ? +params.get('pace') : undefined;   // debug: ?pace=N cruising speed, 0 = governor off
const START_EASE = 1.2;   // seconds the chase camera takes to go from the start view (whole pack) to its usual framing
// The strip along the bottom of the screen (px) that captions keep to over the roll, out of the roll's view (.caption.low
// in src/style.css: 4 px up, 26 px high)
const CAPTION_STRIP = 30;
const HOT = 6;             // the last seconds before the record time, while it can still be beaten: the screen glows for them
const RISE_MS = 1400;      // how long "↑2" stays beside your marble after it gains places
// the banner's icon as the leader comes to a piece of the track
const ICONS = { wedges: '🔺', pegs: '🎯', slalom: '〰️', blocks: '🧱', bridge: '🌉', buffer: '🐢', speed: '⚡', snake: '🐍', spiral: '🌀', jar: '🫙', rods: '🛤️', runin: '🏁', slow: '🐢', boost: '☄️' };
// Seconds: a page less than this before the race's start (play()), or whose frames come back this much after it in
// the countdown, joins the race where the clock has it instead of counting down to GO
const JOIN_LATE = 0.3;

export class RaceScene {
  constructor(renderer) {
    this.renderer = renderer;
    this.scene = new THREE.Scene();
    // Space, as in sword-forging: a deep navy background and a nebula sky (which keeps out of the fog), the far track
    // fading into the dark, and cool light
    this.scene.background = new THREE.Color(0x03030f);
    this.scene.fog = new THREE.Fog(0x070826, 30, 110);
    this.camera = new THREE.PerspectiveCamera(52, 1, 0.05, 200);
    this.sky = buildSky(this.scene);
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.scene.environment = pmrem.fromScene(studioEnv(), 0.04).texture;
    this.scene.environmentIntensity = 0.5;

    this.scene.add(new THREE.HemisphereLight(0xb8b0ff, 0x1a1640, 1.5));
    const sun = new THREE.DirectionalLight(0xeef2ff, 2.6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, near: 0.5, far: 40 });
    sun.shadow.bias = -0.0008;
    this.scene.add(sun, sun.target);
    this.sun = sun;

    this.hud = document.getElementById('race-hud');
    this.cam = { target: new THREE.Vector3(), pos: new THREE.Vector3() };   // where the camera looks, where it is (eased)
    this.camFwd = new THREE.Vector3(0, 0, -1);
  }

  // ---------- 1. the race ----------
  // stage(): build the course (same seed + order = same course everywhere) and put the marbles behind the ramp's bar.
  // The recording then comes either from simulating here (prepare, local mode) or from the game server
  // (setRecording). `ready` resolves true once there is a recording.
  // track: the TRACKS key the course was drawn for (null for rounds from before there were tracks).
  stage({ lineup, seed, order, track = null }) {
    this.cleanup();
    const token = (this.token = {});
    this.lineup = lineup;
    this.result = null;
    this.order = order;
    this.raceSim = new RaceSim({ seed, order, track, n: lineup.length, scene: this.scene, log, ...(PACE !== undefined && { pace: PACE }) });
    this.course = this.raceSim.course;
    this.world = this.raceSim.world;
    this.state = 'intro';   // preview the line-up while the race is simulated and bets are placed
    this.introT = 0;
    this.roll = null;
    this.stagedAt = performance.now();
    // stand-ins, waiting behind the bar in number order until the race is cast
    this.preview = lineup.map((def, q) => {
      const mesh = makeMarble(def, MARBLE_R);
      mesh.position.copy(waitSpot(this.course, lineup.length, q));
      this.scene.add(mesh);
      return { def, mesh };
    });
    poseRamp(this.course, -Infinity);
    this.ready = new Promise(resolve => { this.resolveReady = resolve; });
    return token;
  }

  // Bets are closed: at (performance.now() time) they closed, the roll slot ends at until (the countdown starts then)
  // and the race starts at goAt (if known). Called again once later times are known, it moves them; how the roll is
  // played, once settled, stays. A page staged after bets closed (present: false) shows no stand-ins.
  close({ at, until = at + ROLL_SECONDS * 1000, goAt = null }) {
    if (!this.course) return;
    if (this.roll) { Object.assign(this.roll, { until, goAt: goAt ?? this.roll.goAt }); return; }
    this.roll = { at, until, goAt, present: this.stagedAt < at, castAt: this.castAt ?? null, rate: null, origin: null, placed: false, offAt: null };
    if (!this.roll.present) for (const p of this.preview) p.mesh.visible = false;
    this.settle();
  }

  // How the roll is played, once bets are closed and the race cast (see the top): from origin (performance.now()
  // time), rate times as fast as its own clock; or placed (the marbles in their slots at once). offAt: when the last
  // marble leaves the lip (the ramp slides away from then).
  settle() {
    const R = this.roll;
    if (!R || R.castAt === null || R.rate !== null || R.placed) return;
    const P = rollPlan(this.course, this.lineup.length, this.slotOf), slot = (R.until - R.at) / 1000, late = (R.castAt - R.at) / 1000;
    const rate = R.present && late > 0 ? rollRate(P, late, (R.until - R.castAt) / 1000, slot) : rollRate(P, 0, 0, slot);
    if (rate === null) { R.placed = true; R.offAt = R.castAt; return; }
    R.rate = rate;
    R.origin = R.present && late > 0 ? R.castAt : R.at;   // (a page there as bets closed starts from the bar)
    R.offAt = R.origin + P.off / rate * 1000;
  }

  // Seconds into the roll at now (see src/scenes/pour.js): -Infinity before it starts (bets open, or the race not yet
  // cast), Infinity once the marbles have been put in their slots at once.
  rollClock(now = performance.now()) {
    const R = this.roll;
    if (!R || R.placed) return R?.placed ? Infinity : -Infinity;
    if (R.rate === null) return -Infinity;
    return (now - R.origin) / 1000 * R.rate;
  }

  // Whether the roll still has the scene: bets closed, and its slot not yet over or the marbles not yet in place.
  rolling(now = performance.now()) {
    const R = this.roll;
    if (!R) return false;
    if (now < R.until || (R.rate === null && !R.placed)) return true;
    return !R.placed && this.rollClock(now) < rollPlan(this.course, this.lineup.length, this.slotOf).last;
  }

  // Local mode: stage, then simulate the race here.
  prepare({ lineup, seed, order, track = null }) {
    const token = this.stage({ lineup, seed, order, track });
    this.raceSim.run({ shouldStop: () => token !== this.token }).then(sim => {
      if (sim && token === this.token) this.setRecording(sim);
      else if (token === this.token) this.resolveReady(false);
    });
    return this.ready;
  }

  // A recording (from prepare, or decoded from the server) for the staged course.
  setRecording(sim) {
    if (!this.raceSim || this.sim) return;
    this.sim = sim;
    for (const rock of this.course.meteors) rock.prepare(sim.frames, sim.frameDt || REC_DT, F, MARBLE_R);
    this.raceSim.free();
    if (this.pendingResult) this.cast(this.pendingResult);
    this.resolveReady(true);
  }

  // ---------- 2. cast the result onto the simulated bodies ----------
  // result: marble ids in finishing order. Can be called before the simulation is done; it applies when it is.
  cast(result) {
    if (!this.sim) { this.pendingResult = result; return; }
    this.pendingResult = null;
    if (this.marbles) return;
    this.result = result;
    const { st, rank } = this.sim;
    const byIdL = Object.fromEntries(this.lineup.map(d => [d.id, d]));
    this.marbles = rank.map((bi, k) => ({ def: byIdL[result[k]], bi, place: k + 1, time: st[bi].time, finished: false, progress: 0, isPick: false }));
    this.byBody = [];
    for (const m of this.marbles) this.byBody[m.bi] = m;
    // each marble is its stand-in from here on, where it is (body bi starts from slot bi, so marble q, in number
    // order, goes to slot slotOf[q]); home: where its body starts
    const f0 = this.sim.frames[0];
    this.slotOf = [];
    for (const m of this.marbles) {
      m.q = this.lineup.findIndex(d => d.id === m.def.id);
      this.slotOf[m.q] = m.bi;
      m.home = new THREE.Vector3(f0[m.bi * F], f0[m.bi * F + 1], f0[m.bi * F + 2]);
      m.mesh = this.preview[m.q].mesh;
    }
    this.preview = [];
    // the roll into their slots (worked out at once); from here on the race is cast
    rollPlan(this.course, this.lineup.length, this.slotOf);
    this.castAt = performance.now();
    if (this.roll) { this.roll.castAt = this.castAt; this.settle(); }
    this.placeMarbles();
  }

  // Put the cast marbles and the bar where the roll has them now (see rollClock); once the last is off the lip, the
  // ramp slides back and fades, gone by GO.
  placeMarbles(now = performance.now()) {
    const s = this.rollClock(now), n = this.lineup.length, R = this.roll, shown = !R || R.present || R.rate !== null || R.placed;
    for (const m of this.marbles) {
      if (s === Infinity) m.mesh.position.copy(this.raceSim.slots[m.bi]);
      else m.mesh.position.copy(rollPose(this.course, n, this.slotOf, m.q, s));
      m.mesh.visible = shown;
    }
    if (s === -Infinity || s === Infinity) poseRamp(this.course, s);
    else poseRamp(this.course, s, rollPlan(this.course, n, this.slotOf));
    this.rollS = s; this.rollNow = now;   // (the roll's time of the last pose, and when: for the test tools)
    if (!R || R.offAt === null || now < R.offAt) { clearRamp(this.course, 0); return; }
    const time = R.goAt === null ? AWAY.time : Math.max(0.05, Math.min(AWAY.time, (R.goAt - R.offAt) / 1000));
    clearRamp(this.course, (now - R.offAt) / 1000 * AWAY.time / time);
  }

  // Set every mesh to the recorded transform at time t (interpolated between 60 Hz frames).
  pose(t) {
    for (const rock of this.course.meteors) rock.pose(t);
    const { frames } = this.sim;
    const f = Math.min(t / (this.sim.frameDt || REC_DT), frames.length - 1);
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
  // picks: ids of the marbles the player has a Single bet on (gold rows and name tags).
  // follow: id of the marble the camera button jumps to, if the player has a bet.
  // sequences: the player's Correct result bets, ids in order, biggest stake first (a labelled column each beside the standings,
  // with the place each marble was picked for beside its row).
  // record: { time (s), id } to beat for the Best Run jackpot, or null before the first one.
  // goAt: performance.now() time the gate should open (the server's race start); the countdown is timed to
  // end then. If it's already past, the countdown is skipped and playback jumps to the right moment.
  play({ picks = [], follow = null, sequences = [], record = null, onDone, goAt = null }) {
    this.onDone = onDone;
    if (!this.roll) this.close({ at: performance.now(), until: goAt ?? performance.now() + ROLL_SECONDS * 1000, goAt });   // (bets are closed by now)
    else if (goAt !== null) this.roll.goAt = goAt;
    // the chase camera takes the direction of travel at once: someone joining mid-race may land on a level
    // that runs the other way from the start
    this.camSnap = true;
    this.mine = follow;
    for (const m of this.marbles) m.isPick = picks.includes(m.def.id);

    this.sequences = sequences;
    this.record = record;
    this.backed = picks.length > 0;   // (only a Single bet wins the jackpot)
    this.lastBeat = null;
    this.hud.innerHTML = `
      <div class="race-row ${sequences.length ? 'labelled' : ''}">
        <div class="standings"></div>
        ${sequences.map((ids, i) => `<div class="seq-col" title="Correct result bet ${i + 1}"><b>B${i + 1}</b></div>`).join('')}
        <div class="race-top">
          <div class="race-time"><small>Race time</small><span class="race-timer">0.00s</span>
            ${record ? `<small>Record ${record.time.toFixed(2)}s</small><span class="race-gap"></span>` : ''}</div>
          <button class="cam-btn"></button>
        </div>
      </div>
      <div class="glow" aria-hidden="true"></div>
      <div class="countdown"></div>
      <div class="caption"></div>
      <div class="tags"></div>`;
    this.hud.hidden = false;
    this.$standings = this.hud.querySelector('.standings');
    this.$seqCols = [...this.hud.querySelectorAll('.seq-col')];
    this.$timer = this.hud.querySelector('.race-timer');
    this.$gap = this.hud.querySelector('.race-gap');
    this.$glow = this.hud.querySelector('.glow');
    this.$count = this.hud.querySelector('.countdown');
    this.$caption = this.hud.querySelector('.caption');
    this.$tags = this.hud.querySelector('.tags');
    this.$row = this.hud.querySelector('.race-row');
    this.$row.style.visibility = 'hidden';   // (until update() shows it: from the countdown)
    // The camera follows the leader, or the ball whose row in the standings was tapped (tap it again, or
    // the camera button, to go back to the leader). With a bet on, the button jumps to your ball.
    this.followId = null;
    this.$camBtn = this.hud.querySelector('.cam-btn');
    this.$camBtn.onclick = () => this.follow(this.followId === null ? follow : null);
    this.$standings.onpointerdown = e => {   // (not click: the rows are rebuilt 4× a second, which can swallow a click)
      const id = e.target.closest('.st')?.dataset.id;
      if (id) this.follow(id === this.followId ? null : id);
    };
    for (const m of this.marbles) {
      const tag = document.createElement('div');
      tag.className = 'tag' + (m.isPick ? ' me' : '');
      tag.textContent = `${m.isPick ? '★ YOU · ' : ''}${m.def.no} ${m.def.name}`;
      m.rank = null; m.roseAt = -Infinity; m.rose = 0;
      tag.style.setProperty('--c', m.def.accent);
      tag.style.display = 'none';   // (until updateTags places it)
      this.$tags.appendChild(tag);
      m.tag = tag;
    }

    this.time = 0;
    this.evIdx = 0;
    this.state = 'countdown';
    this.finishOrder = [];
    this.captionQ = [];
    this.captionT = 0;
    // off the gate, on the run-up: the whole pack in view and gate order in the standings; no lead calls
    this.start = new StartPhase(this.course.segments[1].startDist);
    this.leadCalls = new LeadCalls();
    this.startW = 1;
    this.startZoom = null;
    this.leaderSeg = -1;
    this.standT = 0;
    this.particles = [];
    for (const m of this.marbles) m.progress = this.course.progress(m.mesh.position);
    this.follow(settings.camera === 'mine' ? follow : null, true);
    this.goAt = null;
    this.targetGoAt = goAt;
    const lead = goAt === null ? null : (goAt - performance.now()) / 1000;
    if (lead !== null && lead < JOIN_LATE) this.startAt(-Math.min(lead, 0));
    else this.runCountdown();
  }

  // Join a race already under way at t seconds: everything before t happens silently.
  startAt(t) {
    for (const m of this.marbles) m.mesh.visible = true;
    clearRamp(this.course, Infinity);
    this.course.openGate();
    this.state = 'racing';
    this.goAt = performance.now() - t * 1000 / TIME_SCALE;
    this.time = t;
    const ev = this.sim.events;
    while (this.evIdx < ev.length && ev[this.evIdx].t <= t) {
      const e = ev[this.evIdx++];
      if (e.type === 'finish') { const m = this.byBody[e.i]; m.finished = true; this.finishOrder.push(m); }
    }
    this.pose(t);
    for (const m of this.marbles) if (!m.finished) m.progress = this.course.progress(m.mesh.position);
    this.startW = this.start.update(this.marbles, t) ? 1 : 0;
    this.caption(t > 1 ? 'Joining the race…' : 'And they\'re off!', 1.6, 3);
  }

  // The count to the gate's opening (targetGoAt; without one, after half a second): '3', '2' and '1' at 1.95, 1.3 and
  // 0.65 s before it, then GO. It keeps to the clock, not frame time (frames lag on a slow device and stop in a hidden
  // tab): a count already over when the frames come back is skipped, and a page whose frames come back JOIN_LATE or
  // more after the gate's time joins the race where the clock has it (startAt, as play() does), without a GO.
  async runCountdown() {
    this.caption('Bets are closed!', 1.6, 3, '🔒');
    const beats = 0.65;   // one count
    const goAt = this.targetGoAt ?? performance.now() + (0.5 + 3 * beats) * 1000;
    const until = async t => { while (performance.now() < t) await wait(0); };   // (checked every frame)
    for (const [i, n] of ['3', '2', '1'].entries()) {
      const from = goAt - (3 - i) * beats * 1000, to = from + beats * 1000;
      await until(from);
      if (performance.now() >= to) continue;
      this.$count.textContent = n; this.$count.className = 'countdown pop';
      sfx.beep();
      await until(to - 50);
      this.$count.className = 'countdown';
    }
    await until(goAt);
    const late = (performance.now() - goAt) / 1000;
    if (late >= JOIN_LATE) { this.startAt(late); return; }
    this.$count.textContent = 'GO!'; this.$count.className = 'countdown pop go';
    sfx.go();
    for (const m of this.marbles) { m.mesh.position.copy(m.home); m.mesh.visible = true; }
    clearRamp(this.course, Infinity);
    this.course.openGate();
    this.state = 'racing';
    this.time = 0;
    // race time is measured from the gate's time (the server's race start), not from the frame GO came on
    this.goAt = goAt;
    this.caption('And they\'re off!', 2, 5);
    await wait(0.8);
    this.$count.className = 'countdown';
  }

  // tone: the banner's colour ('' | 'lead' | 'gold')
  caption(text, dur = 1.8, prio = 1, icon = '🚀', tone = '') {
    // Commentary queue: higher priority interrupts, lower ones wait their turn.
    if (this.captionCur && prio > this.captionCur.prio) this.captionT = 0;
    this.captionQ.push({ text, dur, prio, icon, tone });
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
        this.$caption.innerHTML = '<span class="ban"><i aria-hidden="true"></i><b></b></span>';
        this.$caption.querySelector('.ban').className = `ban ${next.tone}`;
        this.$caption.querySelector('i').textContent = next.icon;
        this.$caption.querySelector('b').textContent = next.text;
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
    if (!this.course) return;
    dt = Math.min(dt, 0.05);
    this.course.update(dt * TIME_SCALE);
    // until GO: the cast marbles where the roll has them
    if (this.marbles && (this.state === 'intro' || this.state === 'countdown')) this.placeMarbles();
    if (this.state === 'racing' || this.state === 'ending') {
      // race time follows the clock (not frame deltas), so playback stays in step with the server's race
      this.time = this.goAt === null ? this.time : Math.min((performance.now() - this.goAt) / 1000 * TIME_SCALE, this.sim.duration);
      this.pose(this.time);
      this.playbackLogic(dt * TIME_SCALE);
    }
    this.updateParticles(dt);
    this.updateCamera(dt);
    this.sky.group.position.copy(this.camera.position);
    this.sky.update(dt);
    if (!this.$timer) return;   // grid preview: no race HUD yet
    // over the roll: no standings, timer or name tags (they come with the countdown), and captions in the strip along
    // the bottom that the roll's view leaves free (CAPTION_STRIP)
    const rolling = this.state === 'countdown' && this.rolling();
    this.$row.style.visibility = rolling ? 'hidden' : '';
    this.$caption.classList.toggle('low', rolling);
    this.updateCaption(dt);
    this.updateTags(rolling);
    this.$timer.textContent = `${this.time.toFixed(2)}s`;
    this.updateRecord();
  }

  // The race against the Best Run record: the time left to beat it; then, once the winner is in, whether it did.
  // While it can still be beaten in the last seconds the screen glows and, with a Single bet on, a heart beats.
  updateRecord() {
    if (!this.record) return;
    const ms = s => Math.round(s * 1000);   // (the server compares records in whole milliseconds)
    const first = this.finishOrder[0], left = this.record.time - this.time;
    const beaten = first && ms(first.time) < ms(this.record.time);
    this.$gap.textContent = first ? (beaten ? 'New record!' : `+${(first.time - this.record.time).toFixed(2)}s`) : left > 0 ? `${left.toFixed(1)}s left` : 'Record safe';
    const hot = this.state === 'racing' && !first && left > 0 && left <= HOT;
    this.$gap.parentElement.classList.toggle('hot', hot || Boolean(beaten));
    this.$glow.classList.toggle('on', hot && this.backed);
    const beat = Math.ceil(left);
    if (hot && this.backed && beat !== this.lastBeat) { this.lastBeat = beat; sfx.heart(); }
  }

  playbackLogic(dt) {
    if (this.state !== 'racing') return;
    for (const m of this.marbles) if (!m.finished) m.progress = this.course.progress(m.mesh.position);
    this.start.update(this.marbles, this.time);

    // replay the recorded event timeline
    const ev = this.sim.events;
    let clacks = 0;
    while (this.evIdx < ev.length && ev[this.evIdx].t <= this.time) {
      const e = ev[this.evIdx++], m = this.byBody[e.i];
      if (e.type === 'clack') { if (clacks++ < 3) sfx.clack(e.v); }
      else if (e.type === 'finish') { m.finished = true; this.finishOrder.push(m); this.onFinishCross(m); }
      else if (e.type === 'stuck') this.caption(`${m.def.name} is stuck! Come on!`, 1.6, 2, '😱');
    }

    // leader / commentary
    const ranked = this.ranking();
    const lead = ranked[0];
    if (lead && !lead.finished) {
      // (none while the pack is level: its "leader" would only be ahead by millimetres)
      if (this.leadCalls.update(this.time, lead.def.id, this.start.callsOpen(this.time))) {
        const lines = ['{n} takes the lead!', '{n} pulls ahead!', 'Overtake! {n} is in front!', '{n} — what a move!'];
        this.caption(lines[Math.floor(Math.random() * lines.length)].replace('{n}', lead.def.name), 1.8, 2, lead.isPick ? '🔥' : '⚡', lead.isPick ? 'gold' : 'lead');
      }
      const segIdx = this.course.locate(lead.mesh.position).index;
      if (segIdx > this.leaderSeg && segIdx < this.course.segments.length) {
        this.leaderSeg = segIdx;
        const kind = this.course.segments[segIdx]?.kind, line = MODULE_INFO[kind]?.line;
        if (line && segIdx > 0) this.caption(line, 1.8, 1, ICONS[kind]);
      }
      if (lead.progress > this.course.funnelProgress && !this.spiralSaid) { this.spiralSaid = true; this.caption('Golden spiral! Who drops first?', 2, 2, '🌀', 'gold'); }
    }

    this.standT -= dt;
    if (this.standT <= 0) { this.standT = 0.25; this.renderStandings(ranked); }

    if (this.time >= this.sim.duration) this.endRace();
  }

  // Standings: by how far each marble has got; while the start is held, in gate order (by number).
  ranking() { return standings(this.marbles, this.start?.hold); }

  onFinishCross(m) {
    sfx.finish();
    this.burst(m.mesh.position, new THREE.Color(m.def.accent), 50);
    const ord = ['1st', '2nd', '3rd'][m.place - 1] ?? `${m.place}th`;   // any field size (7 marbles today)
    this.caption(m.place === 1 ? `${m.def.name} wins it!!` : `${m.def.name} takes ${ord}`, m.place === 1 ? 2.5 : 1.4, m.place === 1 ? 6 : 4,
      ['🥇', '🥈', '🥉'][m.place - 1] ?? '🏁', m.place === 1 || m.isPick ? 'gold' : 'lead');
    this.renderStandings(this.ranking());
  }

  async endRace() {
    this.state = 'ending';
    const token = this.token;
    const ranked = [...this.marbles].sort((a, b) => a.place - b.place);   // the predetermined result
    this.renderStandings(ranked);
    await wait(1.2);
    if (token !== this.token) return;   // the next round was staged meanwhile: leave its state alone
    this.state = 'done';
    this.onDone?.({
      ranking: ranked.map(m => ({ def: m.def, place: m.place, time: m.time, isPick: m.isPick })),
      modules: this.order,
      levels: this.course.levels,
    });
  }

  // Point the camera at a ball (id), or back at the leader (null).
  follow(id, quiet = false) {
    if (id !== this.followId) this.camSnap = true;   // a marble on another level may run the other way
    this.followId = id;
    const m = id && this.marbles.find(b => b.def.id === id);
    this.$camBtn.textContent = m ? `🎥 ${m.def.name} ✕` : '🎥 Leader';
    this.$camBtn.hidden = !m && !this.mine;
    this.$camBtn.title = m ? 'Back to the leader' : 'Follow your ball';
    for (const b of this.marbles) b.tag?.classList.toggle('cam', b === m);
    this.renderStandings(this.state === 'ending' || this.state === 'done' ? [...this.marbles].sort((a, b) => a.place - b.place) : this.ranking());
    if (!quiet) sfx.click();
  }

  renderStandings(ranked) {
    const now = performance.now();
    // your marbles' gains since the last time, once the pack has left the start
    for (const [i, m] of ranked.entries()) {
      if (m.isPick && m.rank !== null && i < m.rank && this.state === 'racing' && !this.start?.hold) { m.rose = (now - m.roseAt < RISE_MS ? m.rose : 0) + m.rank - i; m.roseAt = now; }
      else if (m.rank !== null && i > m.rank) m.roseAt = -Infinity;
      m.rank = i;
    }
    this.$standings.innerHTML = ranked.map((m, i) => `
      <div class="st ${m.isPick ? 'me' : ''} ${m.finished ? 'fin' : ''} ${m.def.id === this.followId ? 'cam' : ''}" data-id="${m.def.id}" title="Watch ${m.def.name}">
        <span class="pos">${i + 1}</span>${planetHtml(m.def)}<span class="no">${m.def.no}</span><span class="nm">${m.def.name}</span>
        ${now - m.roseAt < RISE_MS ? `<em class="rise">↑${m.rose}</em>` : m.isPick && !m.finished ? '<em>YOU</em>' : ''}${m.finished ? `<span class="t">${m.time.toFixed(2)}s</span>` : ''}
      </div>`).join('');
    // beside each row, the place its marble was picked for in each Correct result bet (empty if it isn't in that bet)
    this.$seqCols.forEach((col, k) => {
      col.innerHTML = `<b>B${k + 1}</b>` + ranked.map(m => `<span>${this.sequences[k].indexOf(m.def.id) + 1 || ''}</span>`).join('');
    });
  }

  // The name tags over the marbles: on every marble on screen and not finished; none over the roll.
  updateTags(rolling) {
    const w = this.renderer.domElement.clientWidth, h = this.renderer.domElement.clientHeight;
    const v = new THREE.Vector3();
    for (const m of this.marbles) {
      v.copy(m.mesh.position); v.y += 0.38; v.project(this.camera);
      const vis = !rolling && !m.finished && v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
      m.tag.style.display = vis ? '' : 'none';
      if (vis) m.tag.style.transform = `translate(${(v.x * 0.5 + 0.5) * w}px, ${(-v.y * 0.5 + 0.5) * h}px) translate(-50%, -100%)`;
    }
  }

  updateCamera(dt) {
    const C = this.course.funnel.center;
    let target = new THREE.Vector3(), offset, orbit = false;
    const aspect = this.camera.aspect;
    const back = aspect < 1 ? 1 : 0.8;
    if (this.state === 'intro' || this.state === 'countdown') {
      this.introT += dt;
      const betting = this.state === 'intro' || this.rolling();   // (the betting view until the marbles are in place)
      // (the betting view while bets are open, the roll's once they close: eased from one to the other below)
      ({ target, offset } = introView(this.course, this.camera, betting, this.introT, this.raceSim.slots, betting ? this.freeView() : FULL, this.roll !== null));
    } else {
      const ranked = this.ranking();
      const active = ranked.filter(m => !m.finished);
      const followed = this.followId && this.marbles.find(m => m.def.id === this.followId);
      const focus = followed || active[0] || ranked[0];
      const inBowl = focus.finished || focus.progress > this.course.funnelProgress - 0.5;
      const focusLoc = focus.finished ? null : this.course.locate(focus.mesh.position);
      if (inBowl) {
        target.copy(C); target.y += 0.2;
        // above the bowl and back along the run-in's heading (the bends leave the line on any heading)
        const f = this.course.funnel.fwd;
        offset = new THREE.Vector3(-f.x * 3.6 * back, 6.5 * back + 1, -f.z * 3.6 * back);
      } else {
        target.copy(focus.mesh.position);
        // keep a bit of the chasing pack in view
        const chase = active[1] && !followed ? active[1].mesh.position : null;
        if (chase && chase.distanceTo(target) < 5) target.lerp(chase, 0.3);
        // chase from behind along the direction of travel; it swings round smoothly through hairpins
        const fwd = focusLoc.fwd;
        if (this.camSnap) { this.camFwd.copy(fwd); this.camSnap = false; }
        // ease the heading (not the vector: a lerp between opposite vectors never turns), and at least half a turn a second
        const a = Math.atan2(this.camFwd.x, this.camFwd.z);
        let d = Math.atan2(fwd.x, fwd.z) - a;
        d = Math.atan2(Math.sin(d), Math.cos(d));   // the shorter way round, -pi..pi
        const step = Math.sign(d) * Math.min(Math.abs(d), Math.max(Math.abs(d) * (1 - Math.exp(-dt * 2.5)), Math.PI * dt));
        this.camFwd.set(Math.sin(a + step), 0, Math.cos(a + step));
        // stay near the track's centreline (follow only a quarter of the marble's sideways position), so the
        // track fills the frame and the neighbouring column stays outside it
        target.addScaledVector(focusLoc.right, -0.75 * focusLoc.x);
        offset = chaseOffset(this.camFwd, aspect);
        target.addScaledVector(this.camFwd, 0.8);
        // Off the gate: while the start is held (the leader on the run-up, before the drift is in), aim at the
        // middle of the pack and stand back so all of it is in view (on a phone; in landscape it already is).
        // Then ease into the usual chase over START_EASE seconds. (the pull-back is kept from the end of the hold)
        const hold = this.start.hold;
        this.startW = hold ? 1 : Math.max(0, this.startW - dt / START_EASE);
        if (this.startW > 0 && active.length) {
          orbit = true;   // swing round the pack from the countdown view, not across it
          const w = this.startW * this.startW * (3 - 2 * this.startW);
          const v = startView(this.course, active.map(m => m.mesh.position), this.camFwd, this.camera, hold ? null : this.startZoom ?? null);
          if (hold) this.startZoom = v.zoom;
          target.lerp(v.target, w);
          offset.lerp(v.offset, w);
        }
      }
    }
    const k = 1 - Math.exp(-dt * (this.state === 'intro' || this.state === 'countdown' ? 8 : 3.2));
    if (!this.camInit) { this.cam.target.copy(target); this.cam.pos.copy(target).add(offset); this.camInit = true; }
    followCamera(this.cam, target, offset, k, orbit);
    this.camera.position.copy(this.cam.pos);
    this.camera.lookAt(this.cam.target);
    this.sun.position.copy(this.cam.target).add(new THREE.Vector3(4, 10, 3));
    this.sun.target.position.copy(this.cam.target);
  }

  // The part of the screen the betting panel and the top bar leave free, in NDC (the betting view frames the ramp and
  // the pen in it): above the sheet on a phone, beside it in landscape (whichever leaves more room); once bets are
  // closed and the panel is away, all of it below the top bar and above the captions' strip (the roll's view: the
  // standings come with the countdown).
  freeView() {
    const W = innerWidth, H = innerHeight, panel = document.getElementById('bet-panel');
    const top = document.getElementById('topbar')?.getBoundingClientRect().bottom ?? 0, r = { left: 0, right: W, top, bottom: H };
    if (panel?.classList.contains('on')) {
      const p = panel.getBoundingClientRect();
      if (W * (p.top - top) >= p.left * (H - top)) r.bottom = p.top; else r.right = p.left;
    } else if (this.roll) r.bottom = H - CAPTION_STRIP;
    if (r.right - r.left < 40 || r.bottom - r.top < 40) return FULL;   // (no room left: the whole screen)
    return { left: r.left / W * 2 - 1, right: r.right / W * 2 - 1, top: 1 - r.top / H * 2, bottom: 1 - r.bottom / H * 2 };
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
    for (const p of this.preview || []) this.scene.remove(p.mesh);
    this.preview = [];
    for (const p of this.particles || []) this.scene.remove(p.pts);
    this.particles = [];
    this.course = null;
    this.world = null;
    this.raceSim = null;
    this.goAt = null;
    this.marbles = null;
    this.sim = null;
    this.pendingResult = null;
    this.castAt = null;
    this.roll = null;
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
