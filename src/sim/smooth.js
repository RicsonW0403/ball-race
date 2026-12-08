// How smooth a race is, measured on its recording: marbles that stall, stay or roll backward on an obstacle, and
// marbles that hug the walls on the straights and bends. Pure functions over samples (see sampleRace), used by
// tools/race-stats.mjs.
import { F, REC_DT } from './core.js';
import { TRACK_W, MARBLE_R } from '../track.js';

// A sample is stalled when its marble moved less than min along the course in the last window seconds (an average
// speed under 0.3); a pass counts as stalled when its longest stall lasts at least counts seconds.
export const STALL = { window: 0.5, min: 0.15, counts: 0.75 };
/** Limits for the four eased obstacles, pinned so a regression fails: stalled (share of passes that stalled), stall (longest
 *  stall, s), stay (longest stay, s) and back (largest backward move). Each is the value measured by
 *  `node tools/race-stats.mjs --gate obstacles` (60 seeds per track, 180 races) plus about 25%, and never below the spec
 *  (3%, 1.0 s, 1.5 s, 0.2). Measured: pegs 5.2% / 1.63 / 1.87 / 0.24, slalom 0.4% / 0.83 / 0.88 / 0.19,
 *  blocks 1.6% / 1.20 / 1.25 / 0.15, bridge 0% / 0 / 0.43 / 0.02. */
export const EASED_LIMITS = {
  pegs: { stalled: 0.065, stall: 2.05, stay: 2.35, back: 0.30 },
  slalom: { stalled: 0.03, stall: 1.05, stay: 1.5, back: 0.24 },
  blocks: { stalled: 0.03, stall: 1.5, stay: 1.57, back: 0.2 },
  bridge: { stalled: 0.03, stall: 1.0, stay: 1.5, back: 0.2 },
};
export const STAY_R = 0.4;                                   // a stay: every position within this of where it began
export const NEAR_WALL = TRACK_W / 2 - 3 * MARBLE_R;         // beyond this the marble's surface is within 2R of the rail
export const SPREAD_KINDS = ['plain', 'bend', 'turn', 'slow', 'boost'];
export const BEND_KINDS = ['bend', 'turn'];

// One array of samples per marble, at the recording's 60 Hz until that marble finishes (all of them if it didn't).
// A sample: t seconds, p progress, seg and kind of the segment it is on, x across the track, pos the position.
export function sampleRace(sim) {
  const { frames, st } = sim.sim, course = sim.course;
  return st.map((s, i) => {
    const out = [];
    for (let k = 0; k < frames.length; k++) {
      const t = k * REC_DT;
      if (s.time !== null && t > s.time + 1e-9) break;
      const o = i * F, pos = { x: frames[k][o], y: frames[k][o + 1], z: frames[k][o + 2] };
      const loc = course.locate(pos);
      out.push({ t, p: course.progress(pos), seg: loc.index, kind: loc.kind, x: loc.x, pos });
    }
    return out;
  });
}

// One marble's runs on single segments of the listed kinds, from its first sample on the segment to its last.
export function passes(samples, kinds) {
  const out = [];
  let cur = null;
  for (const s of samples) {
    if (cur && cur.seg === s.seg && cur.kind === s.kind) { cur.samples.push(s); continue; }
    cur = kinds.includes(s.kind) ? { kind: s.kind, seg: s.seg, samples: [s] } : null;
    if (cur) out.push(cur);
  }
  return out;
}

// stall: the longest run of stalled samples, from half a second before its first sample to its last (0 if none);
// stay: the longest time every position stays within STAY_R of where it began; back: the largest drop of p below
// its running maximum.
export function roughness({ samples: S }) {
  let stall = 0, back = 0, stay = 0;
  let j = 0, max = -Infinity, runFrom = null, runTo = 0;
  for (let i = 0; i < S.length; i++) {
    max = Math.max(max, S[i].p);
    back = Math.max(back, max - S[i].p);
    while (j < i && S[i].t - S[j + 1].t >= STALL.window - 1e-9) j++;
    const stalled = S[i].t - S[j].t >= STALL.window - 1e-9 && S[i].p - S[j].p < STALL.min;
    if (stalled) {
      if (runFrom === null) runFrom = S[i].t - STALL.window;
      runTo = S[i].t;
      stall = Math.max(stall, runTo - runFrom);
    } else runFrom = null;
  }
  for (let a = 0; a < S.length; a++) {
    const A = S[a].pos;
    let b = a;
    while (b + 1 < S.length && Math.hypot(S[b + 1].pos.x - A.x, S[b + 1].pos.y - A.y, S[b + 1].pos.z - A.z) <= STAY_R) b++;
    stay = Math.max(stay, S[b].t - S[a].t);
    if (b === S.length - 1) break;   // no later start can last longer
  }
  return { stall, stay, back };
}

// The share of samples on SPREAD_KINDS segments that are near a wall, over all marbles, and how many samples that is
// (all). With after: [from, to], only samples taken from to seconds after the marble last left a BEND_KINDS segment.
export function wallShare(samples, { after = null } = {}) {
  let near = 0, all = 0;
  for (const marble of samples) {
    let bendT = null;
    for (const s of marble) {
      if (BEND_KINDS.includes(s.kind)) bendT = s.t;
      if (!SPREAD_KINDS.includes(s.kind)) continue;
      if (after && (bendT === null || s.t - bendT < after[0] || s.t - bendT > after[1])) continue;
      all++;
      if (Math.abs(s.x) > NEAR_WALL) near++;
    }
  }
  return { near: all ? near / all : 0, all };
}
