// A small pool of worker threads that simulate races (each takes about 1.5-3 s of CPU), so the
// rooms' timers and the HTTP server never wait on physics.

import { Worker } from 'node:worker_threads'

export interface SimJob {
  seed: number
  order: string[]
  n: number
  /** The track the course was drawn for. */
  track?: string
}
export interface SimResult {
  bytes: Uint8Array
  duration: number
  rank: number[]
  times: (number | null)[]
  wallMs: number
  /** The race finished inside its track's window (see raceFits in src/sim/core.js). */
  fits: boolean
  /** Seconds it missed the window by (0 when it fits). */
  miss: number
}

type Slot = { w: Worker; busy: boolean }
type Waiter = { resolve: (r: SimResult) => void; reject: (e: Error) => void }

export class SimPool {
  private file: string
  private workers: Slot[] = []
  private queue: (Waiter & { job: SimJob })[] = []
  private pending = new Map<number, Waiter & { slot: Slot }>()
  private nextId = 1
  private closed = false

  constructor(file: string, size: number) {
    this.file = file
    for (let i = 0; i < size; i++) this.spawn()
  }

  private spawn() {
    const slot: Slot = { w: new Worker(this.file), busy: false }
    slot.w.on('message', (m: { id: number; ok: boolean; error?: string } & SimResult) => {
      const p = this.pending.get(m.id)
      if (!p) return
      this.pending.delete(m.id)
      slot.busy = false
      if (m.ok) p.resolve({ bytes: new Uint8Array(m.bytes), duration: m.duration, rank: m.rank, times: m.times, wallMs: m.wallMs, fits: m.fits, miss: m.miss })
      else p.reject(new Error(m.error))
      this.drain()
    })
    slot.w.on('error', (e) => {
      // fail whatever this worker was doing and replace it
      for (const [id, p] of this.pending) {
        if (p.slot === slot) {
          this.pending.delete(id)
          p.reject(e as Error)
        }
      }
      this.workers = this.workers.filter((s) => s !== slot)
      if (!this.closed) {
        this.spawn()
        this.drain()
      }
    })
    this.workers.push(slot)
  }

  run(job: SimJob): Promise<SimResult> {
    if (this.closed) return Promise.reject(new Error('Simulation pool is closed'))
    return new Promise((resolve, reject) => {
      this.queue.push({ job, resolve, reject })
      this.drain()
    })
  }

  private drain() {
    for (const slot of this.workers) {
      if (slot.busy || !this.queue.length) continue
      const { job, resolve, reject } = this.queue.shift()!
      const id = this.nextId++
      slot.busy = true
      this.pending.set(id, { resolve, reject, slot })
      slot.w.postMessage({ id, job })
    }
  }

  async close() {
    this.closed = true
    for (const q of this.queue.splice(0)) q.reject(new Error('Simulation pool is closed'))
    for (const p of this.pending.values()) p.reject(new Error('Simulation pool is closed'))
    this.pending.clear()
    await Promise.all(this.workers.map((s) => s.w.terminate()))
    this.workers = []
  }
}
