// Worker thread for the room engine: simulates races off the main thread.
// Messages in: { id, job: { seed, order, n, track } }; out: { id, ok, bytes, duration, rank, times, wallMs, fits, miss } or { id, ok: false, error }.
// dist/sim.mjs is the race simulation bundled from src/sim (npm run build:sim).
import { parentPort } from 'node:worker_threads'
import { simulateRace } from './dist/sim.mjs'

parentPort.on('message', async ({ id, job }) => {
  try {
    const r = await simulateRace(job)
    parentPort.postMessage({ id, ok: true, ...r }, [r.bytes.buffer])
  } catch (e) {
    parentPort.postMessage({ id, ok: false, error: String(e && e.stack ? e.stack : e) })
  }
})
