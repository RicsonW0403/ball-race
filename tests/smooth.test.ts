// The race-smoothness measures (src/sim/smooth.js) on hand-built samples: stalls, stays, backward moves, and the
// share of time spent against the walls; and the same measures on simulated races.

import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JS module
import { passes, roughness, sampleRace, STALL, wallShare } from '../src/sim/smooth.js'
// @ts-expect-error plain JS module
import { drawCourse, RaceSim } from '../src/sim/core.js'
// @ts-expect-error plain JS module
import { rng } from '../src/rng.js'

const DT = 1 / 60

interface Sample { t: number, p: number, seg: number, kind: string, x: number, pos: { x: number, y: number, z: number } }

/** 60 Hz samples for `seconds`, p and position given by functions of the time. */
function samples(seconds: number, p: (t: number) => number, opts: { seg?: number, kind?: string, x?: (t: number) => number, pos?: (t: number) => { x: number, y: number, z: number }, t0?: number } = {}): Sample[] {
  const { seg = 3, kind = 'pegs', x = () => 0, t0 = 0 } = opts
  const out: Sample[] = []
  for (let k = 0; k <= Math.round(seconds * 60); k++) {
    const t = t0 + k * DT
    out.push({ t, p: p(t - t0), seg, kind, x: x(t - t0), pos: opts.pos ? opts.pos(t - t0) : { x: 0, y: 0, z: -p(t - t0) } })
  }
  return out
}
const onePass = (s: Sample[]) => passes(s, ['pegs'])[0]

describe('roughness', () => {
  it('a marble that sits still for 1.2 s inside a pass is one stall of about 1.3 s', () => {
    // p rises 3/s for 1 s, holds for 1.2 s, rises again for 1 s. A sample is stalled when p moved under 0.15 in the last
    // 0.5 s: from t = 1.45 (the ramp has left the window but 0.05 of it) to t = 2.25 (0.05 into the next ramp). The stall
    // runs from half a second before the first stalled sample to the last: 2.25 - 0.95 = 1.3, the hold plus 2 * 0.05.
    const p = (t: number) => t < 1 ? 3 * t : t < 2.2 ? 3 : 3 + 3 * (t - 2.2)
    expect(roughness(onePass(samples(3.2, p))).stall).toBeCloseTo(1.3, 1)
  })

  it('steady progress at pace has no stall, no stay over 0.2 s and no backward move', () => {
    const r = roughness(onePass(samples(4, t => 3 * t)))
    expect(r.stall).toBe(0)
    expect(r.stay).toBeLessThan(0.2)
    expect(r.back).toBe(0)
  })

  it('rolling back 0.3 then on again is a backward move of 0.3', () => {
    const p = (t: number) => t < 1 ? 3 * t : t < 1.1 ? 3 - 3 * (t - 1) : 2.7 + 3 * (t - 1.1)
    expect(roughness(onePass(samples(3, p))).back).toBeCloseTo(0.3, 2)
  })

  it('jiggling inside a 0.3 circle for 2 s is a stay of 2 s', () => {
    const pos = (t: number) => ({ x: 0.15 * Math.cos(20 * t), y: 0, z: 0.15 * Math.sin(20 * t) })
    expect(roughness(onePass(samples(2, () => 5, { pos }))).stay).toBeGreaterThanOrEqual(1.95)
  })
})

describe('passes', () => {
  it('split a marble\'s samples by segment and keep only the listed kinds', () => {
    const all = [
      ...samples(1, t => t, { seg: 2, kind: 'pegs' }),
      ...samples(1, t => 1 + t, { seg: 3, kind: 'plain', t0: 1.1 }),
      ...samples(1, t => 2 + t, { seg: 4, kind: 'pegs', t0: 2.2 }),
    ]
    const ps = passes(all, ['pegs'])
    expect(ps.map((q: { seg: number }) => q.seg)).toEqual([2, 4])
    expect(ps.every((q: { kind: string }) => q.kind === 'pegs')).toBe(true)
    expect(ps[0].samples).toHaveLength(61)
  })
})

describe('wallShare', () => {
  const at = (kind: string, x: number, t: number): Sample => ({ t, p: t, seg: 1, kind, x, pos: { x, y: 0, z: -t } })

  it('counts |x| > 1.65 on straights and bends only', () => {
    const marble = [at('plain', 0, 0), at('plain', 1.7, 0.1), at('plain', -1.6, 0.2), at('bend', 0.5, 0.3), at('runin', 2, 0.4), at('pegs', -2, 0.5)]
    const s = wallShare([marble])
    expect(s.near).toBeCloseTo(0.25, 5)
    expect(s.all).toBe(4)
  })

  it('the after-bend share only counts samples 2-4 s after leaving a bend', () => {
    const marble = [at('bend', 0, 0), at('bend', 0, 1), at('plain', 1.8, 2), at('plain', 1.8, 3), at('plain', 0, 4.5), at('plain', 0, 5), at('plain', 1.8, 7)]
    // the marble left the bend at t = 1: t = 2 is 1 s after (ignored), t = 3 is near, t = 4.5 and 5 are not, t = 7 is too late
    const s = wallShare([marble], { after: [2, 4] })
    expect(s.all).toBe(3)
    expect(s.near).toBeCloseTo(1 / 3, 5)
  })

  it('does not count a sample 2-4 s after a bend when it is no longer on a straight', () => {
    const marble = [at('bend', 0, 0), at('pegs', 1.8, 3), at('plain', 0, 3.5)]
    expect(wallShare([marble], { after: [2, 4] }).all).toBe(1)
  })
})

describe('the rails', () => {
  it('bounce marbles back toward the middle: on Short straights and zones they spend at most a quarter of the time near a wall', async () => {
    const samples = []
    for (let seed = 1; seed <= 6; seed++) {
      const sim = new RaceSim({ seed, order: drawCourse(rng(seed), { track: 'short' }), track: 'short' })
      await sim.run({ sliceMs: Infinity })
      samples.push(...sampleRace(sim))
    }
    expect(wallShare(samples).near).toBeLessThanOrEqual(0.25)
  }, 60_000)
})

describe('the eased obstacles', () => {
  /** The first `n` seeds (from 1) whose Short course, drawn from rng(seed), holds the obstacle. */
  const seedsWith = (id: string, n: number) => {
    const out: number[] = []
    for (let seed = 1; out.length < n; seed++) if (drawCourse(rng(seed), { track: 'short' }).includes(id)) out.push(seed)
    return out
  }
  type Measures = { stalled: number, stall: number, stay: number, back: number }
  /** An obstacle over 12 Short races that hold it, 7 marbles each: the share of its passes that stalled, the longest
   *  stall, the longest stay and the largest backward move. */
  async function measure(id: string): Promise<Measures> {
    const ps: { stall: number, stay: number, back: number }[] = []
    for (const seed of seedsWith(id, 12)) {
      const sim = new RaceSim({ seed, order: drawCourse(rng(seed), { track: 'short' }), track: 'short' })
      await sim.run({ sliceMs: Infinity })
      for (const marble of sampleRace(sim)) for (const p of passes(marble, [id])) ps.push(roughness(p))
    }
    expect(ps.length).toBeGreaterThanOrEqual(12 * 7)
    return {
      stalled: ps.filter((p) => p.stall >= STALL.counts).length / ps.length,
      stall: Math.max(...ps.map((p) => p.stall)),
      stay: Math.max(...ps.map((p) => p.stay)),
      back: Math.max(...ps.map((p) => p.back)),
    }
  }
  // The smooth references, measured the same way: an eased obstacle passes a measure at the spec's value or when it
  // is no worse than the worst of them (as tools/race-stats.mjs --gate obstacles does).
  let refs: Promise<Measures[]> | null = null
  const worst = async (key: keyof Measures) => Math.max(...(await (refs ??= Promise.all(['wedges', 'snake', 'jar', 'rods'].map(measure)))).map((m) => m[key]))
  const SPEC: Measures = { stalled: 0.03, stall: 1.0, stay: 1.5, back: 0.2 }

  it.each(['pegs', 'slalom', 'blocks', 'bridge'])('%s runs smoothly: stalls ≤ 3%, none over 1 s, no stay over 1.5 s, nothing back over 0.2 (or no worse than the smooth references)', async (id) => {
    const m = await measure(id)
    for (const key of ['stalled', 'stall', 'stay', 'back'] as const) {
      const limit = m[key] <= SPEC[key] ? SPEC[key] : Math.max(SPEC[key], await worst(key))
      expect(m[key], `${id} ${key}`).toBeLessThanOrEqual(limit)
    }
  }, 180_000)
})
