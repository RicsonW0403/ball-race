// Entry point bundled for the game server (npm run build:sim -> server/sim/dist/sim.mjs).
// The server simulates each round once and sends the recording to every player in the room.
import { RaceSim, drawCourse, RACE } from './core.js';
import { encodeRecording } from './recording.js';
import { SHUFFLE_MODULES } from '../track.js';
import { rng } from '../rng.js';

export { drawCourse, RACE, SHUFFLE_MODULES, rng };

// Simulate one race. Returns the encoded recording plus the official results of the simulated bodies.
export async function simulateRace({ seed, order, n = 7 }) {
  const sim = await new RaceSim({ seed, order, n }).run({ sliceMs: Infinity });
  return { bytes: encodeRecording(sim), duration: sim.duration, rank: sim.rank, times: sim.st.map(s => s.time), wallMs: sim.wallMs };
}
