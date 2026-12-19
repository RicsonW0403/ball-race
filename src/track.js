// Builds the marble-race course: visual meshes + cannon-es colliders that share one layout.
// The look is the galaxy theme: Milky Way boards with dark metal rails and obstacles, floating in space (no floor or
// legs). Nothing of the look draws from the course's stream (this.rand): that stream is the layout.
// A track's course is one line of tilted boards ("segments"), each carrying one piece (an obstacle module, a
// slow zone or a boost pad), from the start board to the run-in and a spiral funnel with a finish cup below. On Medium
// and Long a few gentle banked bends (15-30°, alternating left and right) sit between pieces, so the line wanders
// but keeps roughly one heading. The old ?modules=N course is a zig-zag tower instead: LEVELS levels alternating
// between two side-by-side columns and directions (-Z, +Z), joined by banked hairpin turns.
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { milkyWayTexture, metalTexture, edgeGlowTexture, feltTexture, makeCanvas } from './textures.js';
import { meteor } from './meteor.js';
import { rng } from './rng.js';
import { bendGaps, DIMS, layout, OBSTACLES } from '../server/courses.ts';

export { courseRun, trackRun, OBSTACLES } from '../server/courses.ts';

export const MARBLE_R = 0.2;
export const TRACK_W = 4.5;   // wide enough that the track fills the camera's view
export const ZONE_W = TRACK_W / 3;   // a speed zone's strip: a third of the track, anywhere across it
const K = TRACK_W / 3;         // modules were first laid out for a 3-unit track; lateral sizes scale by this
const WALL_T = 0.15, WALL_H = 0.75, BOARD_T = 0.2;   // rails clear a marble kicked up at race pace
// The ramp's mounts under the start board (the ramp's frame stands on them): across from its centre line, in from its
// uphill end, how thick, and how far down they reach (the track floats in space: no other legs hold it up)
const DECK_REPEAT = TRACK_W * 40 / 9; // same proportions as the Galaxy 3D demo
const LIGHT_HALF = 0.045;
const LEG = { x: TRACK_W / 2 + 0.25, in: 0.4, w: 0.18, h: 0.8 };
export const GROUP = { BOARD: 1, OBST: 2, MARBLE: 4 };

export const MODULE_INFO = {
  start:  { name: 'Starting Gate' },
  plain:  { name: 'Straight' },
  turn:   { name: 'Hairpin' },
  bend:   { name: 'Bend' },
  wedges: { name: 'Wedge Gauntlet', line: 'Into the wedges — who finds the gap?' },
  pegs:   { name: 'Crystal Belt',     line: 'Thread the gaps between the crystals!' },
  slalom: { name: 'S-Bend Slalom',  line: 'S-bends! Swing left, swing right!' },
  blocks: { name: 'Meteor Shower',    line: 'Meteorites ahead — watch the debris!' },
  bridge: { name: 'Chopstick Bridge', line: 'Chopstick bridge — don\'t fall!' },
  buffer: { name: 'Felt Buffer',    line: 'Felt buffer zone — everyone slows down!' },
  speed:  { name: 'Speedway',       line: 'Speedway! Full throttle!' },
  snake:  { name: 'Snake Grooves',  line: 'Snake grooves! Every lane wiggles!' },
  spiral: { name: 'Spiral Drop',    line: 'Spiral bowl! Round and round and down the hole!' },
  jar:    { name: 'Marble Jar',     line: 'Glass jars on the track — go around!' },
  rods:   { name: 'Steel Rails',    line: 'Steel rails! Ride them across!' },
  runin:  { name: 'Final Chute',    line: 'Final chute — here comes the spiral!' },
  slow:   { name: 'Slow Zone',      line: 'Slow zone! Half speed!' },
  boost:  { name: 'Boost Pad',      line: 'Boost pad! Double speed!' },
};
// Every module a course can be given by hand (?course=... in local mode). 'buffer' and 'speed' are no longer
// drawn (the slow zone and boost pads took their place) but still build, so older rounds replay as they were.
export const SHUFFLE_MODULES = [...OBSTACLES, 'buffer', 'speed', 'slow', 'boost'];
// Speed zones: the pace governor's target is multiplied by this inside the zone's strip.
export const ZONE_PACE = { slow: 0.5, boost: 2 };

export const LEVELS = 5;                 // default level count; odd, so the last level heads -Z like the first
const TURN_R = TRACK_W / 2 + 0.9;        // hairpin centreline radius (inner wall 0.9 from the centre); the columns sit 2R apart
const TURN_DROP = 2.0 * TURN_R / 2.4,   // same descent rate as the original 2.4-radius hairpin
  TURN_BANK = THREE.MathUtils.degToRad(8);
const PLAIN_SLOPE = 14;
// A bend on a track (Course.build): its angle range, and how far its floor is banked up toward the outside mid-bend
// (it drops at PLAIN_SLOPE along its centreline, like a plain board)
const BEND_ANGLE = [THREE.MathUtils.degToRad(15), THREE.MathUtils.degToRad(30)];
const BEND_BANK = THREE.MathUtils.degToRad(4);
export const GATE_Z = -1.2;              // the starting gate's position on the start board (the marbles wait just behind it)
// The start board runs on past the gate as a plain run-up (DIMS.start), so the pack is under way before the
// first piece: about 1.5-1.7 s from the gate with the launch, and the pace drift (src/sim/core.js) only starts to fade in after that (at 3.5 s).
export const START_RUN_UP = DIMS.start[0] + GATE_Z;
const GATE_T = 0.06;                     // half the gate collider's depth: its uphill face is at GATE_Z + GATE_T
const PEN_BACK = 0.025;                  // the back rail's downhill face, the far end of the pen behind the gate
// The pour (Course.layout): the ramp's cups sit evenly from -SPREAD to SPREAD across the start board's centre line (the
// end cups at ±SPREAD), and a marble lands up to DRIFT either side of its cup. A marble that rests behind the gate row
// sits at least NEST behind it: one nestled shallowly in a hollow nearly a marble wide is pinched between the two
// holding it as the pack fans out and squeezed up off the board.
export const SPREAD = 1.75, DRIFT = 0.5;
const NEST = MARBLE_R;
const RAIL_ROOM = 0.1;   // a marble lands at least this much clear of a rail (so an end marble doesn't wait against one)
// The ramp (modRamp), in start-board coordinates: its lip, the front top edge of its floor, z along the board and y
// above it; its slope up from the lip (from the board); how far up it, from the lip, the marbles wait behind the bar;
// its floor's thickness; its rails' height above the floor; how far a marble on it keeps clear of it; the bar's radius.
export const RAMP = { z: -0.1, y: 0.8, tilt: THREE.MathUtils.degToRad(20), travel: 1.8, plank: 0.06, rail: 0.16, clear: 0.003, bar: 0.03 };
const OBST_H = 0.42;                     // obstacle height: taller than a marble (0.4), so marbles can't hop them
// [start, end] of each speed zone's strip, in distance along its board
const ZONE_STRIP = { slow: [1.5, 5.5], boost: [1.5, 6.5] };
// Mid-course spiral bowl: entry board length, bowl radius, hole radius, cone tilt, hole-to-catch-floor drop
const FINAL_IN = 1.1;   // finish bowl: inward drift scale for the spiral governor (higher = fewer laps, quicker finish)
const SPIRAL = { entry: 2.0, radius: TRACK_W / 2 + 0.5, hole: 0.48,   // hole: wide enough that two marbles can't wedge across it
  tilt: THREE.MathUtils.degToRad(13), fall: 0.9 };

// n obstacle modules: every module once and the Spiral Drop twice (shuffled), then random repeats;
// never the same module twice in a row. spirals: if given, the course has exactly that many Spiral Drops.
export function randomCourse(n, rand = Math.random, spirals = null) {
  const pool = spirals === 0 ? OBSTACLES.filter(k => k !== 'spiral') : OBSTACLES;
  for (let tries = 0; tries < 500; tries++) {
    const c = drawCourse(n, rand, pool);
    if (spirals === null || c.filter(k => k === 'spiral').length === spirals) return c;
  }
  return drawCourse(n, rand, pool);
}

function drawCourse(n, rand, pool) {
  const out = [];
  let bag = [];
  while (out.length < n) {
    if (!bag.length) bag = out.length || !pool.includes('spiral') ? [...pool] : [...pool, 'spiral'];
    const ok = bag.filter(k => k !== out[out.length - 1]);
    if (!ok.length) { bag.push(...pool); continue; }   // only a repeat of the last one is left
    const k = ok[Math.floor(rand() * ok.length)];
    bag.splice(bag.indexOf(k), 1);
    out.push(k);
  }
  return out;
}

const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3();
const toCQuat = q => new CANNON.Quaternion(q.x, q.y, q.z, q.w);
const cv = v => new CANNON.Vec3(v.x, v.y, v.z);

export class Course {
  constructor(scene, world, mats, seed = Date.now()) {
    this.scene = scene;
    this.meteors = [];
    this.world = world;
    this.mats = mats;
    // Smooth, low-bounce hairpin walls: marbles ride them round the turn, so grip there would brake them.
    this.slickMat = new CANNON.Material({ friction: 0.12, restitution: 0.3 });
    this.rand = rng(seed);
    this.root = new THREE.Group();
    scene.add(this.root);
    this.segments = [];
    this.bodies = [];
    this.dampZones = [];   // { seg, z0, z1 } in local coords
    this.paceZones = [];   // { seg, z0, z1, x, w, mult }: slow zones and boost pads (see paceAt)
    this.bowls = [];       // spiral bowls (mid-course ones and the final funnel), see bowlAt()
    // Visuals are grouped into bands: band 2i = level i, band 2i+1 = the hairpin from level i to i+1.
    this.bands = [];
    this.band = 0;
    this.cursor = new THREE.Vector3(0, 0, 0);
    this.yaw = 0;          // current heading: 0 = -Z, PI = +Z
    this.dist = 0;         // route distance at the end of the last segment
    this.floorY = -Infinity;

    // The boards: the Milky Way, a little self-lit so its band of stars shines (see boardMat for a board's own repeat)
    const milky = milkyWayTexture();
    this.matBoard = new THREE.MeshStandardMaterial({ map: milky, roughness: 0.65, metalness: 0.08,
      envMapIntensity: 0.16, emissive: 0xffffff, emissiveMap: milky, emissiveIntensity: 0.32 });
    this.glass = new THREE.MeshBasicMaterial({ color: 0x7974de, transparent: true, opacity: 0.16,
      side: THREE.DoubleSide, depthWrite: false });
    this.lights = new Map([-1, 1].map(side => [side, new THREE.MeshBasicMaterial({
      color: side < 0 ? 0x40e8ff : 0xff4ad8, side: THREE.DoubleSide,
    })]));
    // Rails and obstacles: brushed metal with a faint glow along its edges, in sword-forging's violet and cyan
    const metal = (color, glow, edge, more = {}) => new THREE.MeshStandardMaterial({ map: metalTexture(), color, metalness: 0.45, roughness: 0.45,
      emissive: glow, emissiveMap: edgeGlowTexture(), emissiveIntensity: edge, ...more });
    this.matRail = metal(0x253257, 0x65deff, 1.4);
    this.matWhite = metal(0xc4c8f0, 0x5fd8ff, 1.0, { metalness: 0.3, roughness: 0.4 });   // wedges and pegs: pale, to stand out
    this.matFelt = new THREE.MeshStandardMaterial({ map: feltTexture(), roughness: 1, transparent: true, opacity: 0.15, depthWrite: false });
    this.matDark = metal(0x434872, 0x5fd8ff, 0.9);
    this.matStick = metal(0xa6acd8, 0x5fd8ff, 0.9, { metalness: 0.35 });
    this.matSteel = new THREE.MeshStandardMaterial({ color: 0xd4dcf0, metalness: 0.95, roughness: 0.22 });
    this.matSponge = new THREE.MeshStandardMaterial({ color: 0x5639af, emissive: 0x371c78 });
  }

  rnd(a, b) { return a + (b - a) * this.rand(); }

  // Align the lanes with the inside of the rails and carry the texture across joints.
  boardMat(len, start = 0, width = TRACK_W + 2 * WALL_T, center = 0) {
    const m = this.matBoard.clone();
    m.map = this.matBoard.map.clone();
    m.map.repeat.set(width / TRACK_W, len / DECK_REPEAT);
    m.map.offset.set((1 - width / TRACK_W) / 2 + center / TRACK_W, start / DECK_REPEAT);
    m.map.needsUpdate = true;
    m.emissiveMap = m.map;
    return m;
  }

  // ---------- segment scaffolding ----------
  // Every board starts flush with where the one before ends (its `exit`: the end of its top, or for the
  // Chopstick Bridge and the Spiral Drop the end of the catch floor their marbles roll on from), so there is
  // no step to drop down and no slot under the joint. The meshes that reach a joint (seg.joinStart and
  // seg.joinEnd) are cut to meet the neighbour's exactly once the course is built (see joinUp).
  addSegment(kind, L, slopeDeg, wallBottom = -BOARD_T) {
    const prev = this.segments[this.segments.length - 1];
    const origin = prev ? (prev.exit ?? prev.end).clone() : this.cursor.clone();
    const slope = THREE.MathUtils.degToRad(slopeDeg);
    const quat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.yaw)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -slope));
    const end = origin.clone().add(new THREE.Vector3(0, 0, -L).applyQuaternion(quat));
    const group = new THREE.Group();
    group.position.copy(origin); group.quaternion.copy(quat);
    this.addVis(group, this.segments.length);

    // (restitution comes from the bodies' materials, not the shapes', so the side rails have a body of their own)
    const mk = (grp, material) => {
      const b = new CANNON.Body({ type: CANNON.Body.STATIC, material, collisionFilterGroup: grp, collisionFilterMask: GROUP.MARBLE });
      b.position.copy(cv(origin)); b.quaternion.copy(toCQuat(quat));
      this.world.addBody(b); this.bodies.push(b);
      return b;
    };
    const seg = { kind, L, slope, origin, quat, inv: quat.clone().invert(), end, group, band: this.band, board: mk(GROUP.BOARD, this.mats.board), obst: mk(GROUP.OBST, this.mats.obst),
      rail: mk(GROUP.BOARD, this.mats.rail),
      index: this.segments.length, startDist: this.dist, joinStart: [], joinEnd: [],
      fwd: new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)), right: new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw)) };
    this.segments.push(seg);
    this.dist += L;

    // floor + side rails
    const fm = this.boardMat(L, seg.startDist);
    // bridge and run-in build their own (partial) floors and rails
    const custom = ['bridge', 'runin', 'snake', 'spiral'].includes(kind);
    if (!custom) {
      const floor = this.box(seg, 0, -BOARD_T / 2, -L / 2, TRACK_W + WALL_T * 2, BOARD_T, L, { mat: fm, body: 'board' });
      seg.joinStart.push(floor); seg.joinEnd.push(floor);
    }
    const wallH = WALL_H - wallBottom;
    for (const s of [-1, 1]) {
      if ((kind === 'runin' && s > 0) || kind === 'snake' || kind === 'spiral') continue;
      // The colliders overhang each end by 0.25, so a marble running along a rail never meets a rail's end;
      // the visible rail is cut to meet its neighbour's (see joinUp). They're on the rail body (mats.rail).
      const x = s * (TRACK_W + WALL_T) / 2;
      this.box(seg, x, wallBottom + wallH / 2, -L / 2, WALL_T, wallH, L + 0.5, { body: 'rail' });
      if (kind !== 'bridge') this.sideRail(seg, s, [[x, 0], [x, -L]]);
    }
    return seg;
  }

  // Open-ended strips share an edge. Keep glass out of the light and omit
  // internal end faces so neighbouring pieces never draw over each other.
  sideRail(seg, side, pts, joinEnd = true) {
    // Fractional snake steps can leave two samples at the same endpoint.
    pts = pts.filter((p, i) => i === pts.length - 1 || Math.abs(p[1] - pts[i + 1][1]) > 1e-6);
    const glass = this.sweepWall(seg, pts, WALL_T, -BOARD_T, WALL_H - LIGHT_HALF, this.glass);
    const light = this.sweepWall(seg, pts, WALL_T, WALL_H - LIGHT_HALF, WALL_H + LIGHT_HALF, this.lights.get(side));
    glass.castShadow = light.castShadow = false;
    seg.joinStart.push(glass, light);
    if (joinEnd) seg.joinEnd.push(glass, light);
  }

  // Make every joint seamless once all the pieces are in place. Two boards meet in a mitre: the plane
  // that halves the angle between their directions, so where the slope changes, the end faces of both
  // floors (and both rails) are cut alike and match exactly, leaving no wedge of a gap above or below.
  // Next to a hairpin, whose cross-sections stand upright, the board is cut in the upright plane across
  // the track (and the hairpin is made as deep as the board is there). Colliders keep their box ends: a
  // marble only touches the tops, which meet flush.
  joinUp() {
    const dir = s => new THREE.Vector3(0, 0, -1).applyQuaternion(s.quat);
    for (let k = 0; k + 1 < this.segments.length; k++) {
      const a = this.segments[k], b = this.segments[k + 1];
      const J = b.turn ? b.S : b.origin;
      const n = a.turn || b.turn ? (a.turn ? b.fwd : a.fwd).clone() : dir(a).add(dir(b)).normalize();
      if (!a.turn) this.cutTo(a, a.joinEnd, 'end', J, n);
      if (!b.turn) this.cutTo(b, b.joinStart, 'start', J, n);
    }
    for (const s of this.segments) if (s.turn) this.turnVisuals(s);
  }

  // Cut to the plane through J with normal n. Opaque boards overlap by
  // 2 mm on each side to hide rounding errors. Glass must meet exactly.
  cutTo(seg, meshes, which, J, n) {
    const past = J.clone().addScaledVector(n, which === 'end' ? 0.002 : -0.002);
    const m = n.clone().applyQuaternion(seg.inv);
    for (const mesh of meshes) {
      const rail = mesh.material === this.glass || mesh.material === this.lights.get(1) || mesh.material === this.lights.get(-1);
      const p = (rail ? J : past).clone().sub(seg.origin).applyQuaternion(seg.inv);
      const pos = mesh.geometry.attributes.position, o = mesh.position;
      let zEnd = which === 'start' ? -Infinity : Infinity;
      for (let i = 0; i < pos.count; i++) zEnd = which === 'start' ? Math.max(zEnd, pos.getZ(i)) : Math.min(zEnd, pos.getZ(i));
      for (let i = 0; i < pos.count; i++) {
        if (Math.abs(pos.getZ(i) - zEnd) > 1e-3) continue;
        const x = pos.getX(i) + o.x, y = pos.getY(i) + o.y;
        pos.setZ(i, p.z - (m.x * (x - p.x) + m.y * (y - p.y)) / m.z - o.z);
      }
      pos.needsUpdate = true;
      mesh.geometry.computeVertexNormals();
      mesh.geometry.computeBoundingBox(); mesh.geometry.computeBoundingSphere();
    }
  }

  // Box in segment-local coords; body: 'board' | 'obst' | 'rail' | a body from chunkBody() | null. mat: null = collider only.
  box(seg, x, y, z, w, h, d, { mat, body = null, rot = [0, 0, 0], cast = true } = {}) {
    let m = null;
    if (mat) {
      m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z); m.rotation.set(...rot);
      m.castShadow = cast; m.receiveShadow = true;
      seg.group.add(m);
    }
    if (body) {
      _q.setFromEuler(_e.set(...rot));
      const b = typeof body === 'string' ? seg[body] : body, o = b.localOrigin;
      b.addShape(new CANNON.Box(new CANNON.Vec3(w / 2, h / 2, d / 2)), new CANNON.Vec3(x - (o?.x ?? 0), y - (o?.y ?? 0), z - (o?.z ?? 0)), toCQuat(_q));
    }
    return m;
  }

  // An extra static body in a segment's frame, centred at local z. Long runs of small colliders are split
  // over several of these, so the broadphase only tests a marble against the shapes near it.
  chunkBody(seg, z, material = this.mats.board) {
    const b = new CANNON.Body({ type: CANNON.Body.STATIC, material, collisionFilterGroup: GROUP.BOARD, collisionFilterMask: GROUP.MARBLE });
    b.localOrigin = new THREE.Vector3(0, 0, z);
    b.position.copy(cv(b.localOrigin.clone().applyQuaternion(seg.quat).add(seg.origin)));
    b.quaternion.copy(toCQuat(seg.quat));
    this.world.addBody(b); this.bodies.push(b);
    return b;
  }

  // Sweep a wall along local [x, z, optional height offset] samples.
  sweepWall(seg, pts, t, y0, y1, mat) {
    const pos = [], uv = [], ind = [];
    const n = pts.map((p, i) => {
      // The snake walls ease into straight neighbours. Pin their endpoint
      // normals to the track axis instead of estimating from the last chord.
      if ((i === 0 || i === pts.length - 1) && t === WALL_T) return [-1, 0];
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
      return [dz / l, -dx / l];
    });
    let run = 0;
    const strip = (fa, fb) => {   // one face: two edges per sample
      const base = pos.length / 3;
      run = 0;
      pts.forEach((p, i) => {
        if (i) run += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]);
        for (const [side, y, u] of [fa, fb]) pos.push(p[0] + n[i][0] * side * t / 2, y + (p[2] ?? 0), p[1] + n[i][1] * side * t / 2), uv.push(u, run / 3);
        if (i < pts.length - 1) { const a = base + i * 2; ind.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
      });
    };
    strip([-1, y0, 0], [-1, y1, 0.1]);
    if (mat !== this.glass) strip([-1, y1, 0], [1, y1, 0.1]);
    if (mat.isMeshBasicMaterial && mat !== this.glass) strip([1, y0, 0], [-1, y0, 0.1]);
    strip([1, y1, 0], [1, y0, 0.1]);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(ind); g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat); m.castShadow = true; m.receiveShadow = true;
    seg.group.add(m);
    return m;
  }

  cyl(seg, x, y, z, r, h, n, { mat, body = 'obst', rot = [0, 0, 0] } = {}) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, n), mat);
    m.position.set(x, y, z); m.rotation.set(...rot); m.castShadow = true; m.receiveShadow = true;
    seg.group.add(m);
    if (body) {
      _q.setFromEuler(_e.set(...rot));
      seg[body].addShape(new CANNON.Cylinder(r, r, h, n), new CANNON.Vec3(x, y, z), toCQuat(_q));
    }
    return m;
  }

  // The visuals group for a band (default: the band being built).
  vis(band = this.band) {
    if (!this.bands[band]) { this.bands[band] = new THREE.Group(); this.root.add(this.bands[band]); }
    return this.bands[band];
  }

  // Add a visual to a band, tagged with the segment (module) it belongs to (default: the latest one).
  addVis(obj, seg = this.segments.length - 1, band = this.band) {
    obj.userData.seg = seg;
    this.vis(band).add(obj);
    return obj;
  }

  // ---------- modules ----------
  // order: obstacle modules in course order; nLevels: how many levels (odd) the tower has; bends: how many gentle
  // bends of bendRun (horizontal, along the centreline) go between the pieces (after the ones bendGaps names), each
  // BEND_ANGLE[0]..[1] and turning the other way from the one before, the first either way. The draws for them come
  // from the course's stream as they are built (the first bend's side, then each bend's angle), none if there are none.
  build(order, nLevels = LEVELS, { bends = 0, bendRun = 0 } = {}) {
    const { levels, extent, full } = layout(order, nLevels);
    this.levels = levels;
    const after = new Set(bendGaps(order, bends));
    let side = 0, piece = 0;

    this.band = 0;
    this.modStart();
    levels.forEach((lv, i) => {
      this.band = 2 * i;
      for (const k of lv) {
        this['mod_' + k]();
        if (after.has(piece++)) {
          side = side ? -side : this.rand() < 0.5 ? -1 : 1;
          const a = this.rnd(...BEND_ANGLE);
          this.modBend(a, side, bendRun / a, bendRun * Math.tan(THREE.MathUtils.degToRad(PLAIN_SLOPE)), BEND_BANK, 'bend');
        }
      }
      const pad = full - extent[i];
      if (pad > 0.2) this.mod_plain(pad / Math.cos(THREE.MathUtils.degToRad(PLAIN_SLOPE)));
      this.band = 2 * i + 1;
      if (i < nLevels - 1) this.modBend(Math.PI, 1, TURN_R, TURN_DROP, TURN_BANK, 'turn');
    });
    this.band = 2 * (nLevels - 1);
    this.modRunIn();
    this.modFunnel();
    this.joinUp();
    this.totalLen = this.runIn.startDist + this.runIn.L;
    this.funnelProgress = this.totalLen + 10;   // progress values past this are inside the bowl
    // The course starts at y=0 and runs downhill. floorY: a level a little below the finish cup, where a marble that
    // fell off the course is caught (src/sim/core.js); nothing is drawn there, the track floats in space.
    this.floorY = this.funnel.cupY - 2.5;
    this.addMounts();
    this.modRamp();
    // A static body left without shapes (a segment with nothing in its obstacle body) has no bounding box: the SAP
    // broadphase sorts it as if at the world origin but ends its sweep at it by its position, so two marbles either
    // side of x = 0 would never be tested against each other and could pass into one another. They collide with
    // nothing, so they leave the world.
    for (const b of this.bodies) if (!b.shapes.length) this.world.removeBody(b);
    this.bodies = this.bodies.filter(b => b.shapes.length);
  }

  // The ramp's two mounts: short upright dark metal posts hanging under the start board's uphill end, beside its rails,
  // that the ramp's frame stands on (see modRamp). Their tops are level with the board's top.
  addMounts() {
    const seg = this.startSeg;
    for (const s of [-1, 1]) {
      const top = new THREE.Vector3(s * LEG.x, 0, -LEG.in).applyQuaternion(seg.quat).add(seg.origin);
      const m = new THREE.Mesh(new THREE.BoxGeometry(LEG.w, LEG.h, LEG.w), this.matDark);
      m.position.set(top.x, top.y - LEG.h / 2, top.z); m.name = 'ramp mount'; m.castShadow = true;
      this.addVis(m, seg.index, seg.band);
    }
  }

  modStart() {
    const seg = this.addSegment('start', ...DIMS.start);
    this.box(seg, 0, 0.25, PEN_BACK + 0.075, TRACK_W, 0.5, 0.15, { mat: this.matRail, body: 'board' });
    // "START" block behind the pen
    this.box(seg, 0, 0.45, 0.35, 2.2, 0.7, 0.35, { mat: [this.matStick, this.matStick, this.matStick, this.matStick, signMat('START'), this.matStick] });
    // the gate rod the marbles wait behind (physics body kept separate so it can be lifted)
    const gate = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, TRACK_W + 0.4, 10), this.matStick);
    gate.rotation.z = Math.PI / 2; gate.position.set(0, 0.2, GATE_Z); gate.castShadow = true;
    seg.group.add(gate);
    const gb = new CANNON.Body({ type: CANNON.Body.STATIC, material: this.mats.board, collisionFilterGroup: GROUP.BOARD, collisionFilterMask: GROUP.MARBLE });
    gb.addShape(new CANNON.Box(new CANNON.Vec3(TRACK_W / 2, 0.3, GATE_T)), new CANNON.Vec3(0, 0.3, GATE_Z));
    gb.position.copy(cv(seg.origin)); gb.quaternion.copy(toCQuat(seg.quat));
    this.world.addBody(gb); this.bodies.push(gb);
    this.gate = { mesh: gate, body: gb };
    this.startSeg = seg;
  }

  // The pen the marbles wait in: the start board between the gate's uphill face and the back rail, rail to rail.
  // center: its middle at a waiting marble's height (world coordinates); halfWidth across, depth along the board.
  startPen() {
    const seg = this.startSeg, front = GATE_Z + GATE_T;
    return { center: new THREE.Vector3(0, MARBLE_R + 0.01, (front + PEN_BACK) / 2).applyQuaternion(seg.quat).add(seg.origin),
      halfWidth: TRACK_W / 2, depth: PEN_BACK - front };
  }

  // Where n marbles wait: spread across the board behind the gate, as poured off the ramp. See layout().
  // The same slots every time it is asked (fresh vectors).
  pileSlots(n) {
    const seg = this.startSeg;
    return this.layout(n).slots.map(p => new THREE.Vector3(p.x, MARBLE_R + 0.01, p.z).applyQuaternion(seg.quat).add(seg.origin));
  }

  // How n marbles are poured off the ramp onto the start board, in start-board coordinates:
  // { cups, drops, sides, slots }. The ramp has n cups evenly from -SPREAD to SPREAD; which cup each marble pours from
  // is a shuffle. Slot i's marble pours from the cup at x = cups[i], lands at drops[i] (up to DRIFT either side of it,
  // RAIL_ROOM clear of the rails), slides down the board toward the gate, and on meeting a marble already there rolls
  // round it downhill until it rests against two marbles, or a marble and the gate or a rail (settle(); off one it
  // meets dead centre it rolls to sides[i], -1 or 1); it settles at slots[i] = { x, z }. So the line-up spans the
  // board rail to rail, mostly on the gate, now and then a marble a row back, none balanced on a single neighbour. A
  // line-up that doesn't fit the pen, or has a marble less than NEST behind the gate row but not on it, is poured
  // again (at most 10 times). Slot i is the i-th marble poured. Computed once per course and field size from the
  // course's stream (the first time it is asked, which RaceSim does right after build); only + - * /, sqrt, floor, min, max and abs,
  // so every engine agrees.
  layout(n) {
    this.layouts ??= new Map();
    if (this.layouts.has(n)) return this.layouts.get(n);
    const back = PEN_BACK - MARBLE_R - 0.005, W = TRACK_W / 2 - MARBLE_R - 0.005, front = GATE_Z + GATE_T + MARBLE_R + 0.005;
    let L = null;
    for (let tries = 0; tries < 10; tries++) {
      const cups = Array.from({ length: n }, (_, k) => n > 1 ? -SPREAD + k * 2 * SPREAD / (n - 1) : 0);
      for (let k = n - 1; k > 0; k--) {   // which slot takes which cup
        const j = Math.floor(this.rand() * (k + 1)), c = cups[k];
        cups[k] = cups[j]; cups[j] = c;
      }
      const drops = [], sides = [], slots = [];
      for (let i = 0; i < n; i++) {
        const x = Math.min(W - RAIL_ROOM, Math.max(-W + RAIL_ROOM, cups[i] + this.rnd(-DRIFT, DRIFT))), side = this.rand() < 0.5 ? -1 : 1;
        drops.push(x); sides.push(side);
        slots.push(this.settle(slots, x, side));
      }
      L = { cups, drops, sides, slots };
      if (slots.every(p => p.z <= back && (p.z - front < 1e-9 || p.z - front >= NEST))) break;
    }
    this.layouts.set(n, L);
    return L;
  }

  // Where a marble dropped at x comes to rest among the placed ones ([{ x, z }], start-board coordinates).
  // side: which way it rolls off a marble it lands dead centre on. trace: null, or an array that gets the way its
  // centre takes ({ x, z }; straight from one to the next): from where it first meets a marble or the gate on its way
  // down, round each marble it rolls round (a point every 0.05 rad), to where it rests.
  settle(placed, x, side, trace = null) {
    const R = MARBLE_R, D = 2 * R + 0.005, DD = D * D, EPS = 1e-9;   // D: centre to centre when touching (a hair of clearance)
    const front = GATE_Z + GATE_T + R + 0.005, W = TRACK_W / 2 - R - 0.005;
    // slide straight down from x to the first marble in the way, or the gate
    const fall = x => {
      let z = front;
      for (const q of placed) {
        const dx = x - q.x;
        if (dx * dx < DD - EPS) z = Math.max(z, q.z + Math.sqrt(DD - dx * dx));
      }
      return z;
    };
    let z = fall(x);
    const at = () => trace?.push({ x, z });
    at();
    for (let step = 0; step < 60 && z > front; step++) {
      // what it touches here, and a marble it can roll down round without pushing into another or a rail
      const touch = placed.filter(q => { const dx = x - q.x, dz = z - q.z; return dx * dx + dz * dz < DD + 1e-7; });
      let pivot = null, s = 0;
      for (const q of touch) {
        const rx = x - q.x, rz = z - q.z;
        if (rz < EPS) continue;   // level with it or below: it holds nothing up
        const sq = rx > EPS ? 1 : rx < -EPS ? -1 : side, tx = sq * rz, tz = -sq * rx;   // tangent, downhill
        const blocked = touch.some(o => o !== q && tx * (o.x - x) + tz * (o.z - z) > EPS) || (Math.abs(x) >= W - EPS && tx * x > EPS);
        if (!blocked) { pivot = q; s = sq; break; }
      }
      if (!pivot) {
        if (touch.some(q => z - q.z >= EPS)) break;   // held by two (or a marble and a rail): it rests here
        z = fall(x); at(); continue;                  // only level neighbours: it slides on down
      }
      // roll round the pivot along x = p.x + s*u, z = p.z + sqrt(D² - u²) from here to level with it, stopping at the
      // first marble or rail on the way
      const p = pivot, u0 = s * (x - p.x);
      let best = D, hit = false;
      const uWall = W - s * p.x;
      if (uWall > u0 + EPS && uWall < best) { best = uWall; hit = true; }
      for (const q of placed) {
        if (q === p || touch.includes(q)) continue;
        const mx = (q.x - p.x) / 2, mz = (q.z - p.z) / 2, m2 = mx * mx + mz * mz;
        if (m2 >= DD) continue;
        const h = Math.sqrt((DD - m2) / m2);   // half-chord over half the distance between the centres
        for (const k of [-1, 1]) {
          const ix = mx - k * h * mz, iz = mz + k * h * mx, u = s * ix;   // a point at D from both, relative to p
          if (iz >= 0 && u > u0 + EPS && u <= best) { best = u; hit = true; }
        }
      }
      if (trace) {
        const a = Math.asin(Math.min(1, Math.max(-1, u0 / D))), b = Math.asin(Math.min(1, best / D)), k = Math.ceil((b - a) / 0.05);
        for (let j = 1; j < k; j++) { const f = a + (b - a) * j / k; trace.push({ x: p.x + s * D * Math.sin(f), z: p.z + D * Math.cos(f) }); }
      }
      x = p.x + s * best;
      z = p.z + Math.sqrt(Math.max(0, DD - best * best));
      at();
      if (!hit) { z = fall(x); at(); }   // rolled off its side: slides on down
    }
    z = Math.max(z, front);
    at();
    return { x, z };
  }

  // The ramp the marbles roll down onto the start board while bets are placed (see src/scenes/pour.js): a short, gentle
  // piece of track, its floor and rails the board's own, set RAMP.tilt up from the board behind the pen, its lip (the
  // front top edge of its floor) over the back of the pen (RAMP), its top end behind the START block. The marbles wait
  // across it at its cups, from -SPREAD to SPREAD, RAMP.travel up from the lip, held by a steel bar across it just
  // downhill of them, which drops into a slot across the floor to let them go (two rods under it run down through the
  // slot). It stands on a frame each side, outside the start
  // board's rails, resting on the start board's mount there (addMounts): a sill from the top of the mount back under the
  // ramp, a post on it under the lip pinned to the ramp's side, a post on it under the top end carrying a crossbeam
  // under the ramp, and a brace from the mount up to the sill. Nothing of it comes near the board, the rails, the
  // gate (even lifted, as the race starts), the back rail or the START block. Only a picture: plain meshes, no
  // colliders, no draws from the course's stream, the same for every field size.
  // this.ramp: group: the ramp, a child of the start board's group placed at the lip, its rotation.x = -RAMP.tilt (its
  // own frame: x across, y square to the floor, 0 on it, z up it from the lip). legs: what it stands on (start-board
  // coordinates). bar: the bar (in the ramp's frame, its rods its children); its position.y is barY up, holding the
  // marbles, and barDown down in the slot, its top just under the floor (src/scenes/pour.js poseRamp). hinge: the lip.
  // cupY, cupZ: where a waiting marble's centre is (start-board coordinates: y above the board, z along it). lip: its
  // height above the board and the floor's thickness.
  modRamp() {
    const seg = this.startSeg, R = MARBLE_R, { z: HZ, y: HY, tilt, travel, plank: P, rail: H, bar: rb } = RAMP, Rc = R + RAMP.clear;
    const half = SPREAD + R + 0.04, RT = WALL_T;   // the inside's half-width; the rails' thickness
    const backZ = travel + Rc + 0.05, len = backZ + RT;   // the top end's inner face; the length of the ramp
    const barZ = travel - Rc - rb, slot = rb + 0.005;   // the bar just downhill of the waiting marbles; the slot's half-width
    const hinge = new THREE.Vector3(0, HY, HZ);
    const onBoard = (y, z) => new THREE.Vector3(0, y, z).applyAxisAngle(new THREE.Vector3(1, 0, 0), -tilt).add(hinge);   // ramp frame to start board
    const cup = onBoard(Rc, travel);
    const part = (parent, name, mat, x, y, z, w, h, d) => {   // a box centred at (x, y, z) in parent's frame
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z); m.name = name; m.castShadow = true; m.receiveShadow = true;
      parent.add(m);
      return m;
    };
    const group = new THREE.Group();
    group.name = 'ramp';
    group.position.copy(hinge);
    group.rotation.x = -tilt;
    // the floor, in two with the slot between them
    for (const [z0, z1] of [[0, barZ - slot], [barZ + slot, len]]) {
      part(group, 'ramp floor', this.boardMat(z1 - z0), 0, -P / 2, (z0 + z1) / 2, 2 * (half + RT), P, z1 - z0);
    }
    for (const s of [-1, 1]) part(group, 'ramp rail', this.matRail, s * (half + RT / 2), (H - P) / 2, len / 2, RT, H + P, len);
    part(group, 'ramp back', this.matRail, 0, H / 2, backZ + RT / 2, 2 * half, H, RT);
    // the bar, rail to rail, and the rods under it
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(rb, rb, 2 * half - 0.004, 12), this.matSteel);
    bar.rotation.z = Math.PI / 2; bar.position.set(0, Rc, barZ); bar.name = 'ramp bar'; bar.castShadow = true;
    group.add(bar);
    const rodL = 0.3;
    for (const s of [-1, 1]) {   // (in the bar's frame: its x is the ramp's y, its y the ramp's -x)
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, rodL, 8), this.matSteel);
      rod.rotation.z = -Math.PI / 2; rod.position.set(-rodL / 2, -s * (half - 0.4), 0); rod.name = 'ramp bar rod'; rod.castShadow = true;
      bar.add(rod);
    }
    // the crossbeam under its top end
    const postX = LEG.x, topZ = len - 0.12;
    part(group, 'ramp beam', this.matDark, 0, -P - 0.04, topZ, 2 * (postX + 0.04), 0.08, 0.08);
    seg.group.add(group);
    // the frames it stands on, one each side over the start board's mount (its top face level, at the board's top,
    // so a hair under the sill's foot)
    const legs = new THREE.Group();
    legs.name = 'ramp legs';
    const pin = onBoard(0.05, 0.15), beam = onBoard(-P - 0.04, topZ), sillY = 0.02, sillT = 0.08, sill0 = -LEG.in - LEG.w / 2 + 0.02;
    const toSeg = w => w.clone().sub(seg.origin).applyQuaternion(seg.inv);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(seg.inv);   // the world's up, in start-board coordinates
    for (const s of [-1, 1]) {
      const x = s * postX, top = sillY + sillT;
      part(legs, 'ramp sill', this.matDark, x, sillY + sillT / 2, (sill0 + beam.z + 0.04) / 2, 0.08, sillT, beam.z + 0.04 - sill0);
      part(legs, 'ramp leg', this.matDark, x, (top + pin.y + 0.06) / 2, pin.z, 0.08, pin.y + 0.06 - top, 0.08);
      part(legs, 'ramp leg', this.matDark, x, (top + beam.y) / 2, beam.z, 0.08, beam.y - top, 0.08);
      const a = half + RT, b = postX - 0.04;
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, b - a, 10), this.matSteel);
      p.rotation.z = Math.PI / 2; p.position.set(s * (a + b) / 2, pin.y, pin.z); p.name = 'ramp pin'; p.castShadow = true;
      legs.add(p);
      // the brace: from the mount's uphill face, 0.5 down it, up to the sill's underside 0.7 along the board;
      // its square end clear of the leg's face by a hair at its nearest corner
      const legTop = new THREE.Vector3(x, 0, -LEG.in).applyQuaternion(seg.quat).add(seg.origin), head = new THREE.Vector3(x, sillY, 0.7);
      let foot = null, dir = null;
      for (let k = 0, m = 0.03; k < 3; k++) {
        foot = toSeg(legTop.clone().add(new THREE.Vector3(0, -0.5, LEG.w / 2 + m)));
        dir = head.clone().sub(foot).normalize();
        m = 0.035 * Math.abs(dir.dot(up)) + 0.003;   // (the end's corners reach this far toward the face)
      }
      const L = head.distanceTo(foot), brace = part(legs, 'ramp brace', this.matDark, x, (foot.y + head.y) / 2, (foot.z + head.z) / 2, 0.07, 0.07, L);
      brace.rotation.x = Math.atan2(-(head.y - foot.y), head.z - foot.z);
    }
    seg.group.add(legs);
    this.ramp = { group, legs, bar, hinge, cupY: cup.y, cupZ: cup.z, barY: Rc, barDown: -rb - 0.005, lip: { height: HY, thickness: P } };
  }

  // Physics and visuals are split: the pre-simulation drops the collider at t=0, playback lifts the stick at GO.
  removeGateBody() {
    if (this.gate?.body) { this.world.removeBody(this.gate.body); this.gate.body = null; }
  }

  openGate() {
    if (!this.gate) return;
    this.removeGateBody();
    this.gateOpen = 0.0001;
  }

  update(dt) {
    if (this.gateOpen && this.gateOpen < 1) {
      this.gateOpen = Math.min(1, this.gateOpen + dt * 2.5);
      this.gate.mesh.position.y = 0.2 + this.gateOpen * 1.2;
      this.gate.mesh.rotation.y = this.gateOpen * 0.5;
    }
    for (const s of this.spinners || []) s.rotation.y += dt * 1.2;
  }

  mod_wedges() {
    const [L, sl] = DIMS.wedges, seg = this.addSegment('wedges', L, sl);
    for (let row = 0, z = -1.4; z > -L + 1; row++, z -= 1.35) {
      const xs = row % 2 ? [-0.68, 0.68] : [-1.35, 0, 1.35];
      for (const x of xs) {
        // a tip points uphill (+z), slightly askew so marbles never balance on it
        const rot = [0, this.rnd(0.12, 0.3) * (this.rand() < 0.5 ? -1 : 1), 0];
        this.cyl(seg, x + this.rnd(-0.05, 0.05), OBST_H / 2, z, 0.3, OBST_H, 3, { mat: this.matWhite, rot });
      }
      // wall deflector plates: inner end points downhill so nothing gets pinned against the rail
      if (row % 2) for (const s of [-1, 1]) this.box(seg, s * (TRACK_W / 2 - 0.22), OBST_H / 2, z + 0.15, 0.08, OBST_H, 0.55, { mat: this.matDark, body: 'obst', rot: [0, Math.atan2(-s * 0.45, -0.3), 0] });
    }
    this.dampZones.push({ seg, z0: 0, z1: -L, damp: 0.06 });
  }

  mod_pegs() {
    const [L, sl] = DIMS.pegs, seg = this.addSegment('pegs', L, sl);
    const crystal = new THREE.MeshStandardMaterial({ color: 0x7052ef, emissive: 0x301175, flatShading: true });
    const tip = new THREE.MeshStandardMaterial({ color: 0x76ffff, emissive: 0x138bbd, flatShading: true });
    // Six rows 1.1 apart: three pegs 1.2 apart, then two in their gaps. Every gap is at least 0.8 (two marbles
    // abreast) after the jitter, across a row and diagonally between rows, and no peg stands near a rail, so there
    // is no pocket to wait in. The pegs are square, set corner first: a marble that meets one glances off a face at
    // 45 degrees (on a round peg's nearly square-on face it could come to a stop).
    // In the first and the last row of two, a plate off each rail (inner end downhill, 0.6 across over 1.0 along)
    // turns marbles running beside the rail back into the field: nothing else reaches them there, and without the
    // plates the pegs would sort the field out to the rails.
    for (let row = 0, z = -1.3; z > -L + 0.8; row++, z -= 1.1) {
      const xs = row % 2 ? [-0.6, 0.6] : [-1.2, 0, 1.2];
      if (row % 4 === 1) for (const s of [-1, 1]) {
        const dx = -s * 0.6, dz = -1.0;
        this.box(seg, s * (TRACK_W / 2 - 0.3), OBST_H / 2, z + 0.4, 0.08, OBST_H, Math.hypot(dx, dz), { mat: this.matDark, body: 'obst', rot: [0, Math.atan2(dx, dz), 0] });
      }
      for (const x0 of xs) {
        const x = x0 + this.rnd(-0.05, 0.05);
        this.cyl(seg, x, OBST_H / 2, z, 0.1, OBST_H, 4, { mat: crystal });
        const cap = new THREE.Mesh(new THREE.OctahedronGeometry(0.145), tip);
        cap.scale.y = 1.65; cap.position.set(x, OBST_H, z); seg.group.add(cap);
      }
    }
  }

  mod_slalom() {
    const [L, sl] = DIMS.slalom, seg = this.addSegment('slalom', L, sl);
    // Two baffles, the first off the left rail, the second off the right, each 30 degrees off the line of the
    // track (inner end downhill) and reaching 2.0 across, so they stop 0.25 short of the centreline: a marble that
    // meets one glances along it toward the middle, and a clear lane 0.5 wide runs straight down the middle.
    const a = THREE.MathUtils.degToRad(30), reach = 2.0, dz = reach / Math.tan(a), len = reach / Math.sin(a);
    for (let i = 0, z = -1.2; i < 2; i++, z -= dz + 1.0) {
      const s = i % 2 ? 1 : -1;
      this.box(seg, s * (TRACK_W / 2 - reach / 2), 0.2, z - dz / 2, len, 0.4, 0.14, { mat: this.matRail, body: 'obst', rot: [0, -s * (Math.PI / 2 - a), 0] });
    }
    // Felt over the last 3 units, from beside the second baffle: it soaks up the sideways swing the baffle gave, so
    // marbles leave near the middle instead of running on across to the far rail.
    const felt = new THREE.Mesh(new THREE.PlaneGeometry(TRACK_W, 3), this.matFelt);
    felt.rotation.x = -Math.PI / 2; felt.position.set(0, 0.006, -L + 1.5); felt.receiveShadow = true;
    seg.group.add(felt);
    this.dampZones.push({ seg, z0: -L + 3, z1: -L, damp: 0.9 });
  }

  mod_blocks() {
    const [L, sl] = DIMS.blocks, seg = this.addSegment('blocks', L, sl);
    const mat = new THREE.MeshStandardMaterial({ color: 0x902814, emissive: 0xff5010, flatShading: true });
    // Four staggered rows of two blocks, 1.5 apart, each pair off-centre to the other side from the one before
    // (which side comes first is drawn), turned so a corner points uphill. Every gap is at least 0.8 after the
    // jitter (two marbles abreast): 0.9 to the near rail, 1.1 between the pair and to the far rail, and 0.8 or more
    // diagonally between rows. Across the rows the blocks cover about 0.45-1.35 from the centreline on each side, so
    // three straight lanes about 0.9 wide stay open: one down the middle and one along each rail.
    const size = 0.42, first = this.rand() < 0.5 ? -1 : 1;
    let n = 0;
    for (let row = 0, z = -1.5; z > -L + 1.1; row++, z -= 1.5) {
      const s = row % 2 ? -first : first;
      for (const x0 of [s * 1.0, -s * 0.8]) {
        // a corner uphill: marbles glance off instead of stopping dead on a face
        const rock = this.box(seg, x0 + this.rnd(-0.05, 0.05), size / 2, z + this.rnd(-0.05, 0.05), size, size, size, { mat, body: 'obst', rot: [0, Math.PI / 4 + this.rnd(-0.15, 0.15), 0] });
        if (typeof document !== 'undefined') this.meteors.push(meteor(rock, ++n));
      }
    }
  }

  mod_buffer() {
    const [L, sl] = DIMS.buffer, seg = this.addSegment('buffer', L, sl);
    const felt = new THREE.Mesh(new THREE.PlaneGeometry(TRACK_W, 3.2), this.matFelt);
    felt.rotation.x = -Math.PI / 2; felt.position.set(0, 0.006, -3.6); felt.receiveShadow = true;
    seg.group.add(felt);
    this.dampZones.push({ seg, z0: -2.0, z1: -5.2, damp: 0.5 });
    // a V of planks after the felt, funnelling toward the centre (outer ends uphill, touching the rails)
    for (const s of [-1, 1]) this.box(seg, s * 0.98 * K, OBST_H / 2, -6.4, 1.1 * K, OBST_H, 0.1, { mat: this.matStick, body: 'obst', rot: [0, -s * 0.5, 0] });
  }

  // A steeper straight with nothing on it: the fast stretch between obstacle modules.
  mod_speed() {
    this.addSegment('speed', ...DIMS.speed);
  }

  // Speed zones: a painted strip across a plain board where the cruising pace is halved (slow) or doubled
  // (boost). Nothing to hit: every marble crosses it, so it changes the race's tempo, not the order.
  mod_slow() { this.zone('slow'); }
  mod_boost() { this.zone('boost'); }
  zone(kind) {
    const [L, sl] = DIMS[kind], seg = this.addSegment(kind, L, sl), [a, b] = ZONE_STRIP[kind];
    const x = this.rnd(-1, 1) * (TRACK_W - ZONE_W) / 2;
    const strip = new THREE.Mesh(new THREE.PlaneGeometry(ZONE_W, b - a), new THREE.MeshStandardMaterial({ map: zoneTex(kind, ZONE_W, b - a), roughness: 0.7 }));
    strip.rotation.x = -Math.PI / 2; strip.position.set(x, 0.006, -(a + b) / 2); strip.receiveShadow = true;
    seg.group.add(strip);
    this.paceZones.push({ seg, z0: -a, z1: -b, x, w: ZONE_W, mult: ZONE_PACE[kind] });
    // a sign arch over the start of the strip: posts at the walls, a thin beam between them, the board above the strip
    const post = (px) => this.box(seg, px, 0.55, -a + 0.1, 0.1, 1.1, 0.1, { mat: this.matDark });
    post(-TRACK_W / 2 - 0.02); post(TRACK_W / 2 + 0.02);
    this.box(seg, 0, 1.12, -a + 0.1, TRACK_W + 0.1, 0.06, 0.05, { mat: this.matDark });
    this.box(seg, x, 1.2, -a + 0.1, ZONE_W, 0.5, 0.08, { mat: [this.matStick, this.matStick, this.matStick, this.matStick, zoneSign(kind), zoneSign(kind)] });
  }

  // Carved snake grooves: fixed serpentine lanes side by side (three on a 3-unit track, five on 4.5). Each marble picks a lane at the mouth
  // and has to follow its wiggle to the end. The outer walls double as rails; the wiggle fades in and out
  // so they meet the neighbouring rails, and the walls are slick so the curves steer without braking.
  mod_snake() {
    const [L, sl] = DIMS.snake, seg = this.addSegment('snake', L, sl);
    const lanes = Math.round(TRACK_W / 0.9), gap = (TRACK_W - 0.4) / lanes, A = this.rnd(0.22, 0.27), lambda = this.rnd(2.7, 3.2), ramp = 1.4, ds = 0.2;
    const ss = u => { u = THREE.MathUtils.clamp(u, 0, 1); return u * u * (3 - 2 * u); };
    const env = d => ss(d / ramp) * ss((L - d) / ramp);
    const wig = d => A * env(d) * Math.sin(2 * Math.PI * (d - ramp * 0.5) / lambda);
    const floor = this.box(seg, 0, -BOARD_T / 2, -L / 2, TRACK_W + WALL_T * 2, BOARD_T, L, { mat: this.boardMat(L, seg.startDist), body: 'board' });
    seg.joinStart.push(floor); seg.joinEnd.push(floor);
    const chunks = [];
    const chunk = d => chunks[Math.floor(d / 2.5)] ||= this.chunkBody(seg, -(Math.floor(d / 2.5) + 0.5) * 2.5, this.slickMat);
    const wallMat = this.matStick.clone(); wallMat.side = THREE.DoubleSide;
    for (let j = 0; j <= lanes; j++) {
      const outer = j === 0 || j === lanes, x0 = (j - lanes / 2) * gap, xr = Math.sign(x0) * (TRACK_W / 2 + WALL_T / 2);
      const d0 = outer ? 0 : 0.6, d1 = outer ? L : L - 0.6;
      const t = outer ? WALL_T : 0.1, y0 = outer ? -BOARD_T : 0, y1 = outer ? WALL_H : 0.3;
      const pts = [];
      for (let d = d0; d <= d1 + 1e-6; d += ds) {
        const x = outer ? THREE.MathUtils.lerp(xr, x0 + wig(d), env(d)) : x0 + wig(d);
        pts.push([x, -Math.min(d, d1)]);
      }
      if (pts[pts.length - 1][1] !== -d1) pts.push([outer ? xr : x0 + wig(d1), -d1]);
      if (outer) this.sideRail(seg, Math.sign(xr), pts);
      else this.sweepWall(seg, pts, t, y0, y1, wallMat);
      for (let i = 0; i < pts.length - 1; i++) {
        const [xa, za] = pts[i], [xb, zb] = pts[i + 1], len = Math.hypot(xb - xa, zb - za);
        this.box(seg, (xa + xb) / 2, (y0 + y1) / 2, (za + zb) / 2, t, y1 - y0, len * 1.15,
          { mat: null, body: chunk(-(za + zb) / 2), rot: [0, Math.atan2(xb - xa, zb - za), 0] });
      }
      // rounded noses on the dividers, so a marble arriving dead-centre glances off into a lane
      if (!outer) for (const [x, z] of [pts[0], pts[pts.length - 1]]) this.cyl(seg, x, 0.15, z, 0.06, 0.3, 10, { mat: this.matStick });
    }
  }

  // A mid-course spiral bowl, like the finish but smaller: a guide wall sends everyone into the left lane,
  // the lane drops them tangentially into a cone, they lap it and fall through the hole onto a
  // catch board below, which carries on to the next module.
  mod_spiral() {
    const [L, sl] = DIMS.spiral, { entry, radius: Rb, hole, tilt, fall } = SPIRAL;
    const depth = (Rb - hole) * Math.tan(tilt);
    const seg = this.addSegment('spiral', L, sl);
    // bowl centre: one radius past the end of the entry board, rim a little below the board edge
    const edge = new THREE.Vector3(0, 0, -entry).applyQuaternion(seg.quat).add(seg.origin);
    const C = edge.clone().addScaledVector(seg.fwd, Rb); C.y = edge.y - 0.12 - depth;
    const holeLocal = C.clone().sub(seg.origin).applyQuaternion(seg.inv);
    const drop = fall - holeLocal.y;   // catch floor, segment-local depth below the board plane
    const PH = Rb + 0.2;   // half-size of the square plate the bowl is carved into (the rim sits fully on it)
    const farZ = -entry - (Rb + PH) * Math.cos(seg.slope);   // local z of the plate's far edge

    // entry board, rails, and the guide wall into the left lane
    const W = TRACK_W + WALL_T * 2;
    seg.joinStart.push(this.box(seg, 0, -BOARD_T / 2, -entry / 2, W, BOARD_T, entry, { mat: this.boardMat(entry, seg.startDist), body: 'board' }));
    for (const s of [-1, 1]) seg.joinStart.push(this.box(seg, s * (TRACK_W / 2 + WALL_T / 2), WALL_H / 2 - BOARD_T / 2, -entry / 2, WALL_T, WALL_H + BOARD_T, entry + 0.25, { mat: this.matRail, body: 'board' }));
    const xa = TRACK_W / 2, za = -0.1, xb = -0.15, zb = -entry;
    const glen = Math.hypot(xa - xb, za - zb), gang = Math.atan2(xb - xa, zb - za);
    this.box(seg, (xa + xb) / 2, 0.25, (za + zb) / 2, 0.12, 0.5, glen, { mat: this.matRail, body: 'board', rot: [0, gang, 0] });

    // catch board below: full length under the bowl, low side walls under it, full rails after it. It runs on
    // until it is right under the end of the entry board's plane, and the next board starts flush with it there.
    const exitZ = -L - drop * Math.tan(seg.slope);
    seg.exit = new THREE.Vector3(0, -drop, exitZ).applyQuaternion(seg.quat).add(seg.origin);
    seg.joinEnd.push(this.box(seg, 0, -drop - BOARD_T / 2, (exitZ - entry) / 2, W, BOARD_T, -exitZ - entry, { mat: this.boardMat(-exitZ - entry, seg.startDist + L + exitZ + entry), body: 'board' }));
    for (const s of [-1, 1]) {
      const x = s * (TRACK_W / 2 + WALL_T / 2);
      this.box(seg, x, -drop + 0.2, (-entry + farZ) / 2, WALL_T, 0.4 + BOARD_T * 2, -farZ - entry, { mat: this.matRail, body: 'board' });
      seg.joinEnd.push(this.box(seg, x, (WALL_H - drop - BOARD_T) / 2, (farZ + exitZ) / 2, WALL_T, WALL_H + drop + BOARD_T, -exitZ + farZ + 0.25, { mat: this.matRail, body: 'board' }));
    }

    // the bowl: rim open along the whole near side between the rails. Lane marbles come in on the left;
    // the right is open too, so a stray that hops the guide wall rolls into the bowl instead of sitting there.
    const rel = a => { const v = new THREE.Vector3(Math.cos(a), 0, Math.sin(a)); return [v.dot(seg.right), -v.dot(seg.fwd)]; };
    const open = a => { const [x, z] = rel(a); return z > 0 && Math.abs(x * Rb) < TRACK_W / 2 + 0.12; };
    const body = this.bowlBody(C, { radius: Rb, hole, tilt, N: 28, M: 4, rimY: depth + 0.05, rimHalf: 0.3, skipRim: open });
    // flat collar at rim height round the opening, so the lane meets the cone with no gap
    for (let i = 0; i < 28; i++) {
      const a = (i + 0.5) / 28 * Math.PI * 2;
      if (!open(a) && !open(a - 0.25) && !open(a + 0.25)) continue;
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -a);
      body.addShape(new CANNON.Box(new CANNON.Vec3(0.35, 0.05, Math.PI * (Rb + 0.35) / 28 * 1.2)), new CANNON.Vec3((Rb + 0.33) * Math.cos(a), depth - 0.05, (Rb + 0.33) * Math.sin(a)), toCQuat(q));
    }
    const [ex, ez] = [-0.85, Rb];   // where the lane meets the bowl, in (right, back) coords from the centre
    const P = C.clone().addScaledVector(seg.right, ex).addScaledVector(seg.fwd, -ez);
    const spin = Math.sign((P.z - C.z) * seg.fwd.x - (P.x - C.x) * seg.fwd.z) || 1;
    const bowl = { center: C, radius: Rb, hole, depth, tilt, spin, seg, along0: entry, inScale: 1.0, lipBrake: 0.04,
      bottom: C.y - 0.25, top: C.y + depth + 0.8, half: PH };
    this.bowls.push(bowl);
    seg.bowl = bowl;

    // Visuals, in a level frame at the bowl centre: x = right of travel, -z = forward (the plate is level,
    // the boards around it slope). A square dark metal plate with the cone carved into it, a solid rim wall on
    // it, and panels boxing it in down to the catch board, with a tunnel mouth where marbles roll out.
    const group = new THREE.Group(); group.position.copy(C); group.rotation.y = this.yaw; this.addVis(group);
    const yawQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.yaw);
    // (extruded shapes take their UVs from world units, so these go without the edge glow, which would grid them)
    const matPlate = new THREE.MeshStandardMaterial({ color: 0x2c3056, metalness: 0.45, roughness: 0.5, emissive: 0x9b8cff, emissiveIntensity: 0.04 });
    const rimMat = this.matRail.clone(); rimMat.emissiveMap = null; rimMat.emissiveIntensity = 0.12;
    const front = Rb;   // the plate's near edge is where the entry board ends
    // catch board's top surface height (relative to the bowl centre) at plate-frame z
    const fA = new THREE.Vector3(0, -drop, -entry).applyQuaternion(seg.quat).add(seg.origin);
    const fB = new THREE.Vector3(0, -drop, -L).applyQuaternion(seg.quat).add(seg.origin);
    const dA = fA.clone().sub(C).dot(seg.fwd), dB = fB.clone().sub(C).dot(seg.fwd);
    const floorAt = gz => fA.y + (fB.y - fA.y) * (-gz - dA) / (dB - dA) - C.y;
    // solid panel from a 2D outline extruded by thickness t; axis 'x' = panel runs along z, 'z' = along x
    const panel = (outline, t, axis, at, mat = matPlate) => {
      const sh = new THREE.Shape(outline.map(([u, v]) => new THREE.Vector2(u, v)));
      const m = new THREE.Mesh(new THREE.ExtrudeGeometry(sh, { depth: t, bevelEnabled: false }), mat);
      if (axis === 'x') { m.rotation.y = Math.PI / 2; m.position.x = at; } else m.position.z = at;
      m.castShadow = true; m.receiveShadow = true; group.add(m);
    };

    const plateShape = new THREE.Shape();
    plateShape.moveTo(-PH, -front); plateShape.lineTo(PH, -front); plateShape.lineTo(PH, PH); plateShape.lineTo(-PH, PH); plateShape.lineTo(-PH, -front);
    plateShape.holes.push(new THREE.Path().absarc(0, 0, Rb, 0, Math.PI * 2, true));
    const plate = new THREE.Mesh(new THREE.ExtrudeGeometry(plateShape, { depth: 0.16, bevelEnabled: false, curveSegments: 48 }), matPlate);
    plate.rotation.x = -Math.PI / 2; plate.position.y = depth - 0.16; plate.castShadow = true; plate.receiveShadow = true;
    group.add(plate);
    const pts = [];
    for (let i = 0; i <= 16; i++) { const r = hole + (Rb - hole) * (i / 16); pts.push(new THREE.Vector2(r, (r - hole) * Math.tan(tilt))); }
    pts.push(new THREE.Vector2(Rb, depth - 0.16), new THREE.Vector2(hole, -0.25));
    const cone = new THREE.Mesh(new THREE.LatheGeometry(pts, 64), new THREE.MeshStandardMaterial({ map: spiralTex(), roughness: 0.55, side: THREE.DoubleSide }));
    cone.receiveShadow = true; cone.castShadow = true; group.add(cone);

    // panels: both sides full depth; the front under the entry board's end; the back split round a tunnel mouth
    const T = WALL_T, laneHalf = TRACK_W / 2 + T, mouth = 0.75;
    const side = [[PH, floorAt(-PH) - BOARD_T], [-front, floorAt(front) - BOARD_T], [-front, depth], [PH, depth]];   // (u = -z, v = y)
    panel(side, T, 'x', -PH); panel(side, T, 'x', PH - T);
    panel([[-PH, floorAt(front) - BOARD_T], [PH, floorAt(front) - BOARD_T], [PH, depth - 0.16], [-PH, depth - 0.16]], T, 'z', front - T);
    const yb = floorAt(-PH) - BOARD_T;
    for (const s of [-1, 1]) panel([[s * laneHalf, yb], [s * PH, yb], [s * PH, depth], [s * laneHalf, depth]], T, 'z', -PH);
    panel([[-laneHalf, floorAt(-PH) + mouth], [laneHalf, floorAt(-PH) + mouth], [laneHalf, depth], [-laneHalf, depth]], T, 'z', -PH);

    // solid rim wall on the plate, open between the rails; its ends bury into the rail stubs below.
    // Rim and stubs are as tall as the entry board's rails where they meet (the plate sits 0.12 lower).
    const RH = WALL_H + 0.12;
    const openV = a => { const [x, z] = rel(a); return z > 0 && Math.abs(x * Rb) < TRACK_W / 2; };
    const openA = [], step = Math.PI * 2 / 360;
    for (let a = 0; a < Math.PI * 2; a += step) if (openV(a)) openA.push(a);
    const a0 = Math.max(...openA) + step, a1 = Math.min(...openA) + Math.PI * 2 - step;   // closed arc, world angles
    const rimShape = new THREE.Shape();   // world angle a is shape angle -a once laid flat
    rimShape.absarc(0, 0, Rb + 0.16, -a1, -a0, false);
    rimShape.absarc(0, 0, Rb, -a0, -a1, true);
    const rim = new THREE.Mesh(new THREE.ExtrudeGeometry(rimShape, { depth: RH, bevelEnabled: false, curveSegments: 64 }), rimMat);
    rim.rotation.x = -Math.PI / 2; rim.position.copy(C); rim.position.y += depth; rim.castShadow = true; rim.receiveShadow = true;
    this.addVis(rim);
    // short level rails on the plate carry the track's rails from the entry board to the rim
    const railEnd = Math.sqrt(Rb ** 2 - (TRACK_W / 2 + T) ** 2);   // where the stub's outer face meets the cone's edge
    for (const s of [-1, 1]) {
      const x = s * (TRACK_W / 2 + T / 2), len = front - railEnd, gz = (front + railEnd) / 2;
      const m = new THREE.Mesh(new THREE.BoxGeometry(T, RH, len), this.matRail);
      m.position.set(x, depth + RH / 2, gz); m.castShadow = true; m.receiveShadow = true; group.add(m);
      const off = new THREE.Vector3(x, depth + RH / 2, gz).applyQuaternion(yawQ);
      body.addShape(new CANNON.Box(new CANNON.Vec3(T / 2, RH / 2, len / 2)), cv(off), toCQuat(yawQ));
    }
    const ring = new THREE.Mesh(new THREE.TorusGeometry(hole + 0.03, 0.035, 8, 40), new THREE.MeshStandardMaterial({ color: 0xffc94a, metalness: 0.9, roughness: 0.25 }));
    ring.rotation.x = Math.PI / 2; ring.position.y = 0.01; group.add(ring);
  }

  // Static collider for a cone-shaped bowl centred on C (world): rings of tilted boards from the hole out
  // to the rim, plus a rim wall (skipping the angles skipRim(a) returns true for).
  bowlBody(C, { radius: Rb, hole, tilt, N, M, rimY, rimHalf, skipRim = () => false }) {
    const body = new CANNON.Body({ type: CANNON.Body.STATIC, material: this.mats.board, collisionFilterGroup: GROUP.BOARD, collisionFilterMask: GROUP.MARBLE });
    body.position.copy(cv(C));
    const th = 0.14, nrm = new THREE.Vector3();
    for (let j = 0; j < M; j++) {
      const r0 = hole + (Rb - hole) * (j / M), r1 = hole + (Rb - hole) * ((j + 1) / M), rm = (r0 + r1) / 2;
      const radialLen = (r1 - r0) / Math.cos(tilt) * 1.06;
      const tang = (2 * Math.PI * r1) / N * 1.12;
      for (let i = 0; i < N; i++) {
        const a = (i / N) * Math.PI * 2;
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -a)
          .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), tilt));
        nrm.set(0, 1, 0).applyQuaternion(q);
        const p = new THREE.Vector3(rm * Math.cos(a), (rm - hole) * Math.tan(tilt), rm * Math.sin(a)).addScaledVector(nrm, -th / 2);
        body.addShape(new CANNON.Box(new CANNON.Vec3(radialLen / 2, th / 2, tang / 2)), cv(p), toCQuat(q));
      }
    }
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      if (skipRim(a)) continue;
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -a);
      const p = new THREE.Vector3((Rb + 0.1) * Math.cos(a), rimY, (Rb + 0.1) * Math.sin(a));
      body.addShape(new CANNON.Box(new CANNON.Vec3(0.1, rimHalf, (2 * Math.PI * Rb) / N * 0.6)), cv(p), toCQuat(q));
    }
    this.world.addBody(body); this.bodies.push(body);
    return body;
  }

  // Glass jars full of marbles standing on the board; the racers have to go round them. Each jar is set
  // off-centre, leaving a gap of at least 1.5 marbles on its narrow side, so nobody gets pinned.
  mod_jar() {
    const [L, sl] = DIMS.jar, seg = this.addSegment('jar', L, sl);
    const R = 0.55, H = 0.8;
    const glass = new THREE.MeshStandardMaterial({ color: 0xe8f4f0, transparent: true, opacity: 0.22, roughness: 0.05, metalness: 0.1, depthWrite: false, side: THREE.DoubleSide });
    const lip = new THREE.MeshStandardMaterial({ color: 0xf2fbf8, transparent: true, opacity: 0.55, roughness: 0.05 });
    const palette = [[0xd8252a, 0x2e9a3e], [0x2f6fe0, 0xf2c419], [0xd8252a, 0xf4f2ee]][Math.floor(this.rand() * 3)];
    // Three rows: a pair of jars, one jar in the middle with angled deflectors off both walls, then a pair
    // again. Every gap is about two marbles wide (beside the walls: 2.25 - 0.95 - 0.55 = 0.75; between a pair:
    // 1.9 - 1.1 = 0.8), so there's no clear lane past them and nobody gets pressed into a rail.
    const half = TRACK_W / 2, pair = () => this.rnd(0.92, 0.98);
    for (const s of [-1, 1]) {   // middle row's deflectors: from the wall, inner end downhill (nothing gets pinned)
      const dx = -s * 0.85, dz = -0.55;
      this.box(seg, s * (half - 0.425), 0.2, -4.15 + 0.275, 0.1, 0.4, Math.hypot(dx, dz), { mat: this.matDark, body: 'obst', rot: [0, Math.atan2(dx, dz), 0] });
    }
    [[-pair(), -1.9], [pair(), -1.9], [this.rnd(-0.1, 0.1), -4.15], [-pair(), -6.4], [pair(), -6.4]].forEach(([x, z]) => {
      this.cyl(seg, x, H / 2, z, R, H, 20, { mat: glass, body: 'obst' });
      const rim = new THREE.Mesh(new THREE.TorusGeometry(R - 0.02, 0.03, 8, 32), lip);
      rim.rotation.x = Math.PI / 2; rim.position.set(x, H, z); seg.group.add(rim);
      // the marbles inside: a loose pile, drawn as one instanced mesh
      const n = 28, mini = new THREE.InstancedMesh(new THREE.SphereGeometry(0.085, 12, 8), new THREE.MeshStandardMaterial({ roughness: 0.15, metalness: 0.05 }), n);
      const m4 = new THREE.Matrix4(), col = new THREE.Color();
      for (let i = 0; i < n; i++) {
        const layer = Math.floor(i / 9), a = this.rnd(0, Math.PI * 2), r = Math.sqrt(this.rand()) * (R - 0.13);
        m4.setPosition(x + r * Math.cos(a), 0.09 + layer * 0.14 + this.rnd(0, 0.04), z + r * Math.sin(a));
        mini.setMatrixAt(i, m4); mini.setColorAt(i, col.set(palette[this.rand() < 0.55 ? 0 : 1]));
      }
      mini.castShadow = true; seg.group.add(mini);
    });
  }

  // Steel rods propped on sponge cubes, laid diagonally across the board in a zig-zag. Each rod runs from
  // one rail to a little past the centre, so marbles ride along it, roll off its open end and get caught
  // by the next one heading back. The rods sit at marble-centre height (a wall, not a bump to hop) and
  // are slick, so the ride is fast.
  mod_rods() {
    const [L, sl] = DIMS.rods, seg = this.addSegment('rods', L, sl);
    const first = this.rand() < 0.5 ? -1 : 1, y = 0.2, rr = 0.05, depth = 2.4 * K;
    for (let i = 0, z = -1.1; z - depth > -L + 0.8; i++, z -= depth + 0.25) {
      const s = i % 2 ? -first : first;
      // from just inside the rail (so there is no notch at the wall) to a little past the centre
      const xa = s * (TRACK_W / 2 + 0.06), xb = -s * 0.45 * K, za = z, zb = z - depth;
      const len = Math.hypot(xb - xa, zb - za), dir = new THREE.Vector3(xb - xa, 0, zb - za).normalize();
      const back = new THREE.Vector3(-dir.z, 0, dir.x); if (back.z > 0) back.negate();   // the rod's downhill side
      const body = this.chunkBody(seg, (za + zb) / 2, this.slickMat);
      this.box(seg, (xa + xb) / 2, y, (za + zb) / 2, 0.11, 0.12, len, { mat: null, body, rot: [0, Math.atan2(xb - xa, zb - za), 0] });
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(rr, rr, len, 12), this.matSteel);
      rod.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      rod.position.set((xa + xb) / 2, y, (za + zb) / 2); rod.castShadow = true; seg.group.add(rod);
      // sponge cubes holding it up, tucked in behind the rod (never a ledge on the side marbles ride)
      for (const t of [0.22, 0.92]) {
        const px = xa + (xb - xa) * t + back.x * 0.1, pz = za + (zb - za) * t + back.z * 0.1;
        this.box(seg, px, 0.07, pz, 0.2, 0.14, 0.2, { mat: this.matSponge, body: 'obst', rot: [0, Math.atan2(dir.x, dir.z), 0] });
      }
    }
  }

  mod_bridge() {
    // Board, then chopstick lanes over a gap (three on a 3-unit track, four on 4.5); fallers drop to a felt
    // catch-tray (slow) and rejoin.
    const [L, sl] = DIMS.bridge, gapZ = -2.4, drop = 0.85, trayY = -drop + 0.02;
    // the rails reach down to the tray's underside
    const seg = this.addSegment('bridge', L, sl, trayY - BOARD_T);
    const fm = this.boardMat(-gapZ, seg.startDist);
    seg.joinStart.push(this.box(seg, 0, -BOARD_T / 2, gapZ / 2, TRACK_W + WALL_T * 2, BOARD_T, -gapZ, { mat: fm, body: 'board' }));
    // catch tray under the gap. It runs on until it is right under the end of the bridge's plane, and the
    // next board starts flush with it there (lane riders drop onto that board, tray riders roll on).
    const exitZ = -L + trayY * Math.tan(seg.slope);
    // Follow the drop to the catch floor so the next rail starts at the same height.
    for (const side of [-1, 1]) {
      const x = side * (TRACK_W + WALL_T) / 2;
      this.sideRail(seg, side, [[x, 0], [x, gapZ], [x, exitZ, trayY]]);
    }
    seg.exit = new THREE.Vector3(0, trayY, exitZ).applyQuaternion(seg.quat).add(seg.origin);
    seg.joinEnd.push(this.box(seg, 0, trayY - BOARD_T / 2, (gapZ + 0.3 + exitZ) / 2, TRACK_W, BOARD_T, gapZ + 0.3 - exitZ, { mat: this.boardMat(gapZ + 0.3 - exitZ, seg.startDist + L - (gapZ + 0.3 - exitZ), TRACK_W), body: 'board' }));
    this.dampZones.push({ seg, z0: gapZ, z1: exitZ, yBelow: -0.35, damp: 0.9 });
    // lanes with funnel guides
    const nl = Math.round(TRACK_W / 1.1), lanes = Array.from({ length: nl }, (_, i) => (i - (nl - 1) / 2) * 1.05);
    for (const xc of lanes) {
      const spreadEnd = Math.abs(xc) < 1 ? 0.11 : 0.15; // outer lanes slowly widen — risky!
      for (const s of [-1, 1]) {
        const x0 = xc + s * 0.11, x1 = xc + s * spreadEnd, len = L + gapZ + 0.5;
        const ang = Math.atan2(x1 - x0, len);
        this.box(seg, (x0 + x1) / 2, -0.04, gapZ - len / 2 + 0.3, 0.07, 0.07, len, { mat: this.matStick, body: 'board', rot: [0, -ang, 0] });
      }
    }
    // Guides on the board leading into each lane. Neighbouring lanes' guides start from one shared point
    // (with a rounded nose, so a marble arriving dead-centre glances off), and the outer guides start flush with
    // the rail, so there's no pocket for a marble to stop in. They barely narrow: each channel is still 0.88 wide
    // where it meets the gap, so two marbles abreast never wedge in it; the one that isn't on the chopsticks falls.
    const half = lanes.length > 1 ? (lanes[1] - lanes[0]) / 2 : 0.5, za = -0.5, zb = gapZ + 0.05;
    for (const xc of lanes) for (const s of [-1, 1]) {
      const outer = Math.abs(xc + s * half) > TRACK_W / 2 - 0.3;
      const xa = outer ? s * (TRACK_W / 2 + 0.04) : xc + s * half, xb = xc + s * 0.48;
      const len = Math.hypot(xa - xb, za - zb), ang = Math.atan2(xb - xa, zb - za);
      this.box(seg, (xa + xb) / 2, 0.15, (za + zb) / 2, 0.08, 0.3, len, { mat: this.matRail, body: 'obst', rot: [0, ang, 0] });
    }
    for (let i = 0; i < lanes.length - 1; i++) this.cyl(seg, (lanes[i] + lanes[i + 1]) / 2, 0.15, za, 0.07, 0.3, 10, { mat: this.matRail });
    this.bridgeDrop = drop;
  }

  mod_plain(L) {
    this.addSegment('plain', L, PLAIN_SLOPE);
  }

  // A banked, descending turn of sweep radians on a centreline of radius R, to the right (side 1) or the left (-1),
  // flush with the board before; the board after starts flush with its end. kind 'turn': the 180° hairpin to the
  // other column of the ?modules=N tower (always right: from column 0 heading -Z the other column is to the right, and
  // from column 1 heading +Z it is too), its walls slick. kind 'bend': a gentle bend between pieces on a track, its
  // walls the side rails' frictionless, springy material (mats.rail).
  // Floor: a smooth trimesh (helicoid) that drops evenly over the turn, banked up toward the outside mid-turn (bank:
  // rise per unit out from the centreline) and level across at both ends; walls: short boxes along both arcs.
  modBend(sweep, side, R, drop, bank, kind) {
    const prev = this.segments[this.segments.length - 1];
    const S = (prev.exit ?? prev.end).clone();
    const f = prev.fwd.clone(), right = prev.right.clone();
    const seg = { kind, turn: true, sweep, side, S, origin: S.clone(), f, right, R, drop, bank: Math.tan(bank),
      center: S.clone().addScaledVector(right, side * R), L: sweep * R, index: this.segments.length, startDist: this.dist, slope: 0, band: this.band,
      inSlope: prev.slope };
    seg.end = this.turnPoint(seg, sweep, R);
    this.segments.push(seg);
    this.dist += seg.L;
    // heading: yaw grows to the left (fwd = -Z turning toward -X); a half turn is the same either way round
    this.yaw += sweep === Math.PI ? Math.PI : -side * sweep;

    const ri = R - TRACK_W / 2, ro = R + TRACK_W / 2;   // walls on the same line as the straights' rails
    // physics floor
    // Physics is split into sectors (6 for a hairpin, fewer for less of a turn), each centred on its own arc piece, so a
    // marble is only tested against the few shapes near it (a body's shapes are all checked once its bounds overlap).
    // Each sector has NS floor quads and MS wall boxes a side, the boxes no longer than a hairpin's (about 0.6).
    const SECTORS = Math.max(1, Math.round(6 * sweep / Math.PI)), NS = 7, N = SECTORS * NS;
    const MS = Math.max(5, Math.ceil(sweep * ro / SECTORS / 0.6));
    const wallMat = kind === 'turn' ? this.slickMat : this.mats.rail;
    for (let k = 0; k < SECTORS; k++) {
      const O = this.turnPoint(seg, sweep * (k + 0.5) / SECTORS, seg.R);
      const verts = [], idx = [];
      for (let i = k * NS; i <= (k + 1) * NS; i++) for (const r of [ri, ro]) { const p = this.turnPoint(seg, sweep * i / N, r).sub(O); verts.push(p.x, p.y, p.z); }
      for (let i = 0; i < NS; i++) { const a = i * 2, b = a + 1, c = a + 2, d = a + 3; idx.push(a, c, b, b, c, d); }
      const v = j => new THREE.Vector3(verts[j * 3], verts[j * 3 + 1], verts[j * 3 + 2]);
      if (v(idx[1]).sub(v(idx[0])).cross(v(idx[2]).sub(v(idx[0]))).y < 0)   // make the floor face up
        for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]];
      const body = new CANNON.Body({ type: CANNON.Body.STATIC, material: this.mats.board, collisionFilterGroup: GROUP.BOARD, collisionFilterMask: GROUP.MARBLE });
      body.position.copy(cv(O));
      body.addShape(new CANNON.Trimesh(verts, idx));
      const walls = new CANNON.Body({ type: CANNON.Body.STATIC, material: wallMat, collisionFilterGroup: GROUP.BOARD, collisionFilterMask: GROUP.MARBLE });
      walls.position.copy(cv(O));
      // walls: short boxes along the outer and inner arcs
      for (const [rc, edge] of [[ro + WALL_T / 2, ro], [ri - WALL_T / 2, ri]]) {
        for (let i = 0; i < MS; i++) {
          const phi = sweep * (k * MS + i + 0.5) / (SECTORS * MS);
          const p = this.turnPoint(seg, phi, rc).sub(O);
          const t = this.turnTangent(seg, phi);
          const len = (sweep * edge / (SECTORS * MS)) * 1.25;
          const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(-t.x, -t.z));
          walls.addShape(new CANNON.Box(new CANNON.Vec3(WALL_T / 2, (WALL_H + 0.3) / 2, len / 2)), new CANNON.Vec3(p.x, p.y + (WALL_H - 0.3) / 2, p.z), toCQuat(q));
        }
      }
      this.world.addBody(body); this.bodies.push(body);
      this.world.addBody(walls); this.bodies.push(walls);
    }
  }

  // A turn's visuals (built once the board after it is known): swept cross-sections, floor board and two rails, open
  // at both ends, where the boards' cut ends close them. A board cut upright is deeper than it is thick (1 / cos of its
  // slope), so the turn's cross-section grows or shrinks along it to match the board at each end exactly.
  turnVisuals(seg) {
    const R = seg.R, ri = R - TRACK_W / 2, ro = R + TRACK_W / 2, N = Math.max(8, Math.round(42 * seg.sweep / Math.PI));
    const k0 = 1 / Math.cos(seg.inSlope), k1 = 1 / Math.cos(this.segments[seg.index + 1].slope);
    const sweep = (poly, mat) => {
      const pos = [], uv = [], ind = [];
      for (let e = 0; e < poly.length; e++) {
        if (mat === this.glass && e % 2) continue;
        const [r0, h0] = poly[e], [r1, h1] = poly[(e + 1) % poly.length];
        const base = pos.length / 3;
        for (let i = 0; i <= N; i++) {
          const phi = seg.sweep * i / N, k = k0 + (k1 - k0) * i / N;
          for (const [r, h] of [[r0, h0], [r1, h1]]) { const p = this.turnPoint(seg, phi, r); pos.push(p.x, p.y + h * k, p.z); }
          const v = (seg.startDist + phi * R) / DECK_REPEAT;
          const left = seg.side > 0 ? 1 : 0;
          uv.push(left, v, 1 - left, v);
          if (i < N) { const a = base + i * 2; ind.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(ind); g.computeVertexNormals();
      const m = new THREE.Mesh(g, mat); m.castShadow = mat === matFloor; m.receiveShadow = true;
      this.addVis(m, seg.index, seg.band);
    };
    const matFloor = this.matBoard.clone(); matFloor.side = THREE.DoubleSide;
    sweep([[ri, 0], [ro, 0], [ro, -BOARD_T], [ri, -BOARD_T]], matFloor);
    for (const [r, side] of [[ro, -seg.side], [ri - WALL_T, seg.side]]) {
      const strip = (lo, hi, mat) => sweep([[r, lo], [r, hi], [r + WALL_T, hi], [r + WALL_T, lo]], mat);
      strip(-BOARD_T, WALL_H - LIGHT_HALF, this.glass);
      strip(WALL_H - LIGHT_HALF, WALL_H + LIGHT_HALF, this.lights.get(side));
    }
  }

  // Point on a turn at angle phi (0..sweep) and radius rho from its centre, on the floor surface.
  turnPoint(seg, phi, rho) {
    const p = seg.center.clone().addScaledVector(seg.right, -seg.side * rho * Math.cos(phi)).addScaledVector(seg.f, rho * Math.sin(phi));
    p.y = this.turnFloorY(seg, phi, rho);
    return p;
  }

  // The floor's height on a turn: it descends evenly with phi and is banked (outer edge higher) mid-turn, level across
  // at both ends.
  turnFloorY(seg, phi, rho) {
    return seg.S.y - seg.drop * phi / seg.sweep + seg.bank * Math.sin(phi * (Math.PI / seg.sweep)) * (rho - seg.R);
  }

  // The direction of travel on a turn at angle phi.
  turnTangent(seg, phi) {
    return seg.right.clone().multiplyScalar(seg.side * Math.sin(phi)).addScaledVector(seg.f, Math.cos(phi));
  }

  modRunIn() {
    const [L, sl] = DIMS.runin, seg = this.addSegment('runin', L, sl);
    // diagonal funnel wall shoving everyone into the left lane (0.9 wide, against the left rail)
    const laneWall = -TRACK_W / 2 + 0.9;
    const xa = TRACK_W / 2, za = -0.3, xb = laneWall - 0.05, zb = -4.9;
    const len = Math.hypot(xa - xb, za - zb), ang = Math.atan2(xb - xa, zb - za);
    this.box(seg, (xa + xb) / 2, 0.3, (za + zb) / 2, 0.15, 0.6, len, { mat: this.matRail, body: 'board', rot: [0, ang, 0] });
    this.box(seg, laneWall, 0.3, (zb - L) / 2, 0.15, 0.6, L + zb + 0.2, { mat: this.matRail, body: 'board' });
    // full-width floor up to the diagonal, then only the lane continues out over the spiral bowl
    const W = TRACK_W + WALL_T * 2;
    seg.joinStart.push(this.box(seg, 0, -BOARD_T / 2, zb / 2, W, BOARD_T, -zb, { mat: this.boardMat(-zb, seg.startDist, W), body: 'board' }));
    const laneW = TRACK_W / 2 + WALL_T + laneWall + 0.075;   // outer edge of left rail → right face of lane wall
    this.box(seg, -W / 2 + laneW / 2, -BOARD_T / 2, (zb - L) / 2, laneW, BOARD_T, L + zb, { mat: this.boardMat(L + zb, seg.startDist - zb, laneW, (laneW - W) / 2), body: 'board' });
    const right = (TRACK_W + WALL_T) / 2;
    this.box(seg, right, 0.3 - BOARD_T / 2, zb / 2 + 0.25, WALL_T, 0.6 + BOARD_T, -zb + 0.5, { body: 'board' });
    this.sideRail(seg, 1, [[right, 0], [right, zb]], false);
    this.runIn = seg;
  }

  // The finish: a spiral funnel off the end of the run-in, set out in the run-in's own heading (fwd, right: the bends
  // leave the line on any heading), with the finish cup under its hole.
  modFunnel() {
    const E = this.runIn.end, fwd = this.runIn.fwd.clone(), right = this.runIn.right.clone();
    const laneX = -TRACK_W / 2 + 0.4;   // centre of the run-in's lane
    const Rb = 3.0, hole = 0.5, tilt = THREE.MathUtils.degToRad(13);
    const depth = (Rb - hole) * Math.tan(tilt);
    const C = E.clone().addScaledVector(right, laneX + 2.3).addScaledVector(fwd, 0.8);
    C.y = E.y - 0.9 - depth;
    // spin: orbit direction, the sign of the angular momentum about +Y of a marble leaving the lane heading fwd:
    // L_y = rz*vx - rx*vz (r: from the bowl centre to the lane)
    const lane = E.clone().addScaledVector(right, laneX), rx = lane.x - C.x, rz = lane.z - C.z;
    const spin = Math.sign(rz * fwd.x - rx * fwd.z) || 1;
    this.funnel = { center: C, radius: Rb, hole, depth, tilt, spin, final: true, inScale: FINAL_IN, lipBrake: 0.04, bottom: -Infinity, top: E.y - 0.4, fwd, right };
    this.bowls.push(this.funnel);

    this.bowlBody(C, { radius: Rb, hole, tilt, N: 36, M: 6, rimY: depth + 0.1, rimHalf: 0.45 });
    const group = new THREE.Group(); group.position.copy(C); group.rotation.y = Math.atan2(-fwd.x, -fwd.z); this.addVis(group);

    // Visual: a smooth lathe bowl (dark metal, faintly aglow). Physics: ring of tilted boxes.
    const pts = [];
    for (let i = 0; i <= 20; i++) { const r = hole + (Rb - hole) * (i / 20); pts.push(new THREE.Vector2(r, (r - hole) * Math.tan(tilt))); }
    pts.push(new THREE.Vector2(Rb, depth + 0.5), new THREE.Vector2(Rb + 0.2, depth + 0.5), new THREE.Vector2(Rb + 0.2, -0.3), new THREE.Vector2(hole, -0.3));
    const bowl = new THREE.Mesh(new THREE.LatheGeometry(pts, 72), new THREE.MeshStandardMaterial({ map: metalTexture(), color: 0x3a3f6c, metalness: 0.5,
      roughness: 0.4, emissive: 0x9b8cff, emissiveIntensity: 0.06, side: THREE.DoubleSide }));
    bowl.receiveShadow = true; bowl.castShadow = true;
    group.add(bowl);
    // golden ring on the rim
    const ring = new THREE.Mesh(new THREE.TorusGeometry(Rb + 0.1, 0.06, 8, 72), new THREE.MeshStandardMaterial({ color: 0xffc94a, metalness: 0.9, roughness: 0.25 }));
    ring.rotation.x = Math.PI / 2; ring.position.y = depth + 0.5; group.add(ring);


    // Finish cup below the hole
    const cupY = -1.5;
    const cup = new CANNON.Body({ type: CANNON.Body.STATIC, material: this.mats.board, collisionFilterGroup: GROUP.BOARD, collisionFilterMask: GROUP.MARBLE });
    cup.position.copy(cv(C));
    cup.addShape(new CANNON.Box(new CANNON.Vec3(1.1, 0.1, 1.1)), new CANNON.Vec3(0, cupY - 0.1, 0));
    for (const [x, z, w, d] of [[1.1, 0, 0.1, 1.2], [-1.1, 0, 0.1, 1.2], [0, 1.1, 1.2, 0.1], [0, -1.1, 1.2, 0.1]]) {
      cup.addShape(new CANNON.Box(new CANNON.Vec3(w, 0.4, d)), new CANNON.Vec3(x, cupY + 0.3, z));
    }
    this.world.addBody(cup); this.bodies.push(cup);
    const tray = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.0, 0.25, 40), this.matDark);
    tray.position.set(0, cupY - 0.12, 0); tray.receiveShadow = true; group.add(tray);
    const trayWall = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, 0.8, 40, 1, true), new THREE.MeshStandardMaterial({ color: 0xffc94a, metalness: 0.6, roughness: 0.3, side: THREE.DoubleSide, transparent: true, opacity: 0.35 }));
    trayWall.position.set(0, cupY + 0.3, 0); group.add(trayWall);
    // FINISH flag
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.2, 8), this.matStick);
    pole.position.set(Rb + 0.3, depth + 1.4, -0.6); group.add(pole);
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.7), new THREE.MeshStandardMaterial({ map: checkerTex(), side: THREE.DoubleSide }));
    flag.position.set(Rb + 0.85, depth + 2.15, -0.6); group.add(flag);
    this.funnel.cupY = C.y + cupY;
  }

  // Distance along the route, used for rankings, commentary and the camera.
  // In a bowl it grows as the marble spirals in (and, in the finish bowl, as it drops), not as it laps.
  progress(pos) {
    const B = this.bowlAt(pos);
    if (B?.final) {
      const C = B.center, r = Math.hypot(pos.x - C.x, pos.z - C.z);
      return this.funnelProgress + (B.radius - r) * 3 + (C.y - pos.y) * 5;
    }
    const loc = this.locate(pos);
    return loc.seg.startDist + THREE.MathUtils.clamp(loc.along, -0.3, loc.seg.L + 0.3);
  }

  // The segment a world position is on (best match), with segment-local coords:
  // x = right of travel, y = height above the floor, z = -distance along; fwd/right are world directions.
  // Inside a bowl, `bowl` is set and fwd is the bowl segment's heading (not the orbit), so the camera stays calm.
  locate(pos) {
    const B = this.bowlAt(pos);
    if (B?.final) {
      const C = B.center;
      const dx = pos.x - C.x, dz = pos.z - C.z;   // (x across the run-in's heading, z back along it)
      return { kind: 'funnel', index: this.segments.length, x: dx * B.right.x + dz * B.right.z, y: pos.y - C.y, z: -(dx * B.fwd.x + dz * B.fwd.z), along: 0,
        fwd: B.fwd.clone(), right: B.right.clone(), score: 0, bowl: B };
    }
    if (B) {
      const seg = B.seg, v = _v.set(pos.x, pos.y, pos.z).sub(seg.origin).applyQuaternion(seg.inv);
      const r = Math.hypot(pos.x - B.center.x, pos.z - B.center.z);
      const along = B.along0 + THREE.MathUtils.clamp(B.radius - r, 0, B.radius - B.hole);
      return { seg, kind: seg.kind, index: seg.index, x: v.x, y: v.y, z: v.z, along, fwd: seg.fwd, right: seg.right, score: 0, bowl: B };
    }
    let best = null, bestScore = Infinity;
    const v = _v;
    for (const seg of this.segments) {
      let x, y, along, fwd, right;
      if (seg.turn) {
        // a: out from the centre toward the turn's start, b: along its first heading; phi clamped to 0..sweep (by the
        // nearer end), and past an end along runs on along that end's heading
        v.set(pos.x - seg.center.x, 0, pos.z - seg.center.z);
        const a = -seg.side * v.dot(seg.right), b = v.dot(seg.f), sw = seg.sweep;
        const rho = Math.hypot(a, b), phi = Math.atan2(b, a), round = phi < 0 ? phi + 2 * Math.PI : phi;
        const phiC = phi >= 0 && phi <= sw ? phi : round < Math.PI + sw / 2 ? sw : 0;
        along = phiC === phi ? phi * seg.R : phiC === 0 ? b : seg.L + b * Math.cos(sw) - a * Math.sin(sw);
        x = seg.side * (seg.R - rho);
        y = pos.y - this.turnFloorY(seg, phiC, rho);
        fwd = this.turnTangent(seg, phiC);
        right = seg.right.clone().multiplyScalar(Math.cos(phiC)).addScaledVector(seg.f, -seg.side * Math.sin(phiC));
      } else {
        v.set(pos.x, pos.y, pos.z).sub(seg.origin).applyQuaternion(seg.inv);
        x = v.x; y = v.y; along = -v.z; fwd = seg.fwd; right = seg.right;
      }
      const score = Math.max(0, -along - 0.3, along - seg.L - 0.3) + Math.max(0, Math.abs(x) - (TRACK_W / 2 + 0.3)) + Math.max(0, Math.abs(y - 0.2) - 1.2);
      if (score < bestScore) { bestScore = score; best = { seg, kind: seg.kind, index: seg.index, x, y, z: -along, along, fwd, right, score }; }
    }
    return best;
  }

  // The spiral bowl a position is inside, if any: within the rim (plus a margin) and between the bowl's
  // height bounds. The lower bound keeps a mid-course bowl from claiming marbles that already dropped
  // onto the catch board beneath it; the finish bowl has none (falling through is the finish). Part of
  // each bowl lies past the end of its feeding lane, so this is checked before any segment.
  bowlAt(pos) {
    for (const B of this.bowls) {
      if (pos.y < B.bottom || pos.y > B.top) continue;
      if (Math.hypot(pos.x - B.center.x, pos.z - B.center.z) < B.radius + 0.4) return B;
    }
    return null;
  }

  inBowl(pos) { return !!this.bowlAt(pos)?.final; }

  // Compact, rounded location for test telemetry.
  where(pos) {
    const l = this.locate(pos);
    return { kind: l.kind, x: +l.x.toFixed(2), y: +l.y.toFixed(2), z: +l.z.toFixed(2) };
  }

  // Pace multiplier at a point: on a slow zone or a boost pad (on its board: not above it, and not on the
  // level below, which runs under it in the same column), else 1.
  paceAt(pos) {
    const local = _v;
    for (const z of this.paceZones) {
      local.copy(pos).sub(z.seg.origin).applyQuaternion(z.seg.inv);
      if (local.z <= z.z0 && local.z >= z.z1 && Math.abs(local.x - z.x) < z.w / 2 && local.y < 0.6 && local.y > -0.6) return z.mult;
    }
    return 1;
  }

  // Extra damping for marbles inside a felt/buffer zone.
  dampingAt(pos) {
    if (this.bowlAt(pos)) return 0.04;   // a bowl's pace is set by the spiral governor
    const local = _v;
    for (const z of this.dampZones) {
      local.copy(pos).sub(z.seg.origin).applyQuaternion(z.seg.inv);
      if (local.z <= z.z0 && local.z >= z.z1 && Math.abs(local.x) < TRACK_W / 2 + 0.1) {
        if (z.yBelow !== undefined && local.y > z.yBelow) continue;
        if (local.y > 1) continue;
        return z.damp;
      }
    }
    return null;
  }

  dispose() {
    for (const b of this.bodies) this.world.removeBody(b);
    this.scene.remove(this.root);
    this.root.traverse(o => { if (o.geometry) o.geometry.dispose(); });
  }
}

// A sign: a dark panel with a glowing cyan border and glowing lettering.
function signMat(text) {
  const [c, g] = makeCanvas(512, 160);
  g.fillStyle = '#14163e'; g.fillRect(0, 0, 512, 160);
  g.strokeStyle = '#5fd8ff'; g.lineWidth = 8; g.strokeRect(4, 4, 504, 152);
  g.fillStyle = '#c8f1ff'; g.shadowColor = '#5fd8ff'; g.shadowBlur = 18;
  g.font = '900 96px "Orbitron", "Exo 2", "Eurostile", "Segoe UI", system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 256, 84);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshStandardMaterial({ map: t, roughness: 0.6 });
}

// Speed zone strip: red and white bands with SLOW, or yellow chevrons pointing downhill on dark blue.
function zoneTex(kind, w, l) {
  const px = 128, [c, g] = makeCanvas(Math.round(w * px), Math.round(l * px));
  const W = c.width, H = c.height;   // canvas top = downhill end of the strip (the way the marbles go)
  if (kind === 'slow') {
    for (let y = 0, i = 0; y < H; y += 40, i++) { g.fillStyle = i % 2 ? '#f4f1ea' : '#d8262f'; g.fillRect(0, y, W, 40); }
    g.fillStyle = 'rgba(216,38,47,.9)'; g.fillRect(W * 0.06, H * 0.36, W * 0.88, H * 0.28);
    g.fillStyle = '#fff'; g.font = `900 ${Math.round(Math.min(H * 0.2, W * 0.17))}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('SLOW ÷2', W / 2, H / 2);
  } else {
    g.fillStyle = '#1d2f6f'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#ffd21f';
    for (let y = 20; y < H - 40; y += 70) {
      const cx = W / 2, hw = W * 0.3;
      // a chevron pointing to the top of the canvas: forward
      g.beginPath(); g.moveTo(cx - hw, y + 67); g.lineTo(cx, y + 22); g.lineTo(cx + hw, y + 67); g.lineTo(cx + hw, y + 45); g.lineTo(cx, y); g.lineTo(cx - hw, y + 45); g.closePath(); g.fill();
    }
    g.fillStyle = '#ff7a1a'; g.fillRect(0, 0, 12, H); g.fillRect(W - 12, 0, 12, H);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

function zoneSign(kind) {
  const [c, g] = makeCanvas(384, 128);   // the board is ZONE_W x 0.5: three to one
  g.fillStyle = kind === 'slow' ? '#d8262f' : '#1d2f6f'; g.fillRect(0, 0, 384, 128);
  g.fillStyle = kind === 'slow' ? '#fff' : '#ffd21f'; g.font = '900 58px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(kind === 'slow' ? 'SLOW ÷2' : 'BOOST ×2', 192, 68);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshStandardMaterial({ map: t, roughness: 0.6 });
}

// The Milky Way with a three-turn glowing spiral groove for a mid-course bowl's cone (lathe UVs: u round, v outward).
function spiralTex() {
  const [c, g] = makeCanvas(512, 256);
  g.drawImage(milkyWayTexture().image, 0, 0, 512, 256);
  for (const [col, w, dy] of [['rgba(4,4,18,0.6)', 7, 0], ['rgba(155,140,255,0.6)', 3, 6]]) {
    g.strokeStyle = col; g.lineWidth = w;
    for (let k = -3; k <= 0; k++) { g.beginPath(); g.moveTo(k * 512, dy); g.lineTo((k + 3) * 512, 240 + dy); g.stroke(); }
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping;
  return t;
}

function checkerTex() {
  const [c, g] = makeCanvas(128, 80);
  for (let y = 0; y < 5; y++) for (let x = 0; x < 8; x++) { g.fillStyle = (x + y) % 2 ? '#111' : '#fff'; g.fillRect(x * 16, y * 16, 16, 16); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.magFilter = THREE.NearestFilter;
  return t;
}
