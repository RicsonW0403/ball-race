// Compact binary form of a race recording, so the game server can simulate a race once and every player
// plays back exactly the same race (browsers can't be trusted to re-simulate it bit-for-bit: different
// JavaScript engines round some float operations differently, and the physics amplifies that).
//
// Layout: "MDR1" | u32 header length | header JSON (UTF-8) | Int16 samples split into byte planes
// (all high bytes, then all low bytes).
// Samples are taken at `hz` (30 by default), 7 per marble per sample: position (16-bit over the race's
// bounding box, about 1 mm) and rotation quaternion (16-bit). Each sample is stored as the difference from
// the previous one (wrapping int16 arithmetic). The differences are small, so their high bytes are mostly 0 or
// 255; storing the two byte planes apart lets gzip shrink the high plane to almost nothing.
import { F, REC_DT } from './core.js';

const MAGIC = 'MDR1';

// sim: a RaceSim recording ({ frames, events, st, duration, rank, firstT }). Returns a Uint8Array.
export function encodeRecording(sim, { hz = 30 } = {}) {
  const step = Math.max(1, Math.round(1 / (hz * REC_DT)));
  const src = sim.frames, n = src[0].length / F;
  const pick = [];
  for (let f = 0; f < src.length; f += step) pick.push(f);
  if (pick[pick.length - 1] !== src.length - 1) pick.push(src.length - 1);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const f of pick) for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) {
    const v = src[f][i * F + a]; if (v < min[a]) min[a] = v; if (v > max[a]) max[a] = v;
  }
  const scale = min.map((m, a) => Math.max(1e-6, (max[a] - m) / 65535));
  const header = {
    v: 1, n, frameDt: step * REC_DT, count: pick.length, duration: sim.duration, firstT: sim.firstT, rank: sim.rank,
    times: sim.st.map(s => s.time), finished: sim.st.map(s => s.finished), progress: sim.st.map(s => +s.progress.toFixed(3)),
    min, scale,
    // clacks are only for sound; keep them coarse
    events: sim.events.map(e => [+e.t.toFixed(3), e.type, e.i, e.v ? +e.v.toFixed(2) : 0]),
  };
  const data = new Int16Array(pick.length * n * F);
  const prev = new Int16Array(n * F);
  let o = 0;
  for (const f of pick) {
    for (let i = 0; i < n; i++) for (let c = 0; c < F; c++) {
      const v = src[f][i * F + c];
      const q = c < 3 ? Math.round((v - min[c]) / scale[c]) - 32768 : Math.round(Math.max(-1, Math.min(1, v)) * 32767);
      data[o++] = q - prev[i * F + c];   // wraps like int16
      prev[i * F + c] = q;
    }
  }
  const hbytes = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(8 + hbytes.length + data.length * 2);
  out.set(new TextEncoder().encode(MAGIC), 0);
  new DataView(out.buffer).setUint32(4, hbytes.length, true);
  out.set(hbytes, 8);
  const base = 8 + hbytes.length, L = data.length;
  for (let k = 0; k < L; k++) { const u = data[k] & 0xffff; out[base + k] = u >> 8; out[base + L + k] = u & 0xff; }
  return out;
}

// bytes: ArrayBuffer or Uint8Array. Returns a recording shaped like RaceSim's ({ frames, events, st, ... }),
// with frames as Float32Arrays at frameDt spacing.
export function decodeRecording(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (new TextDecoder().decode(u8.subarray(0, 4)) !== MAGIC) throw new Error('not a race recording');
  const hlen = new DataView(u8.buffer, u8.byteOffset).getUint32(4, true);
  const h = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + hlen)));
  const base = 8 + hlen, L = (u8.length - base) / 2;
  const data = new Int16Array(L);
  for (let k = 0; k < L; k++) data[k] = (u8[base + k] << 8) | u8[base + L + k];   // Int16Array wraps the sign
  const { n, count, min, scale } = h;
  const acc = new Int16Array(n * F);
  const frames = [];
  let o = 0;
  for (let f = 0; f < count; f++) {
    const fr = new Float32Array(n * F);
    for (let k = 0; k < n * F; k++) {
      acc[k] += data[o++];   // wraps like int16, undoing the encoder's differences
      const c = k % F, q = acc[k];
      fr[k] = c < 3 ? min[c] + (q + 32768) * scale[c] : q / 32767;
    }
    frames.push(fr);
  }
  return {
    frames, frameDt: h.frameDt, duration: h.duration, firstT: h.firstT, rank: h.rank,
    st: h.times.map((t, i) => ({ time: t, finished: h.finished[i], progress: h.progress[i] })),
    events: h.events.map(([t, type, i, v]) => ({ t, type, i, v })),
  };
}
