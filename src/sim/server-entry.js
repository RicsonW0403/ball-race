// Entry point bundled for the game server (npm run build:sim -> server/sim/dist/sim.mjs).
// The server simulates each round once and sends the recording to every player in the room.
import { RaceSim, drawCourse, raceFits, raceMiss, RACE, TRACKS, TRACK_IDS } from './core.js';
import { encodeRecording } from './recording.js';
import { SHUFFLE_MODULES, courseRun } from '../track.js';
import { rng } from '../rng.js';

export { drawCourse, raceFits, raceMiss, RACE, TRACKS, TRACK_IDS, SHUFFLE_MODULES, courseRun, rng };

// Simulate one race. Returns the encoded recording plus the official results of the simulated bodies, and
// whether the race fits its track's time window (fits) or how far off it is (miss, seconds).
// track: the TRACKS key the course was drawn for (none = the course from before there were tracks).
export async function simulateRace({ seed, order, n = 7, track = null }) {
  const sim = await new RaceSim({ seed, order, n, track }).run({ sliceMs: Infinity });
  const times = sim.st.map(s => s.time);
  return { bytes: encodeRecording(sim), duration: sim.duration, rank: sim.rank, times, wallMs: sim.wallMs,
    fits: raceFits(times, track), miss: raceMiss(times, track) };
}
