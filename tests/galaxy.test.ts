// The galaxy theme is visual only: the races stay exactly as they were (pinned fingerprints, recorded before the
// theme), and the field is the seven planets on the same ids and betting numbers, each with its own accent colour
// that stands out from the Milky Way board.

import { expect, it } from 'vitest'
// @ts-expect-error no types for three
import * as THREE from 'three'
// @ts-expect-error plain JS module
import { drawCourse, fingerprint, RaceSim } from '../src/sim/core.js'
// @ts-expect-error plain JS module
import { rng } from '../src/rng.js'
// @ts-expect-error plain JS module
import { FIELD } from '../src/data.js'
// @ts-expect-error plain JS module
import { BOARD_BASE, planetTexture, softBlob } from '../src/textures.js'
// @ts-expect-error plain JS module
import { makeMarble } from '../src/marbles.js'
import { FIELD as SERVER_FIELD } from '../server/rules.ts'
import { readFileSync } from 'node:fs'

/** fingerprint() of the race for this seed and track: the course drawn from rng(seed), simulated in one go. */
const fp = async (seed: number, track: string) =>
  fingerprint(await new RaceSim({ seed, order: drawCourse(rng(seed), { track }), track }).run({ sliceMs: Infinity }))

// Recorded at f7e62f5 (the code before the galaxy theme) with the fp() above.
const PINNED = {
  short: { frames: 1254, duration: 20.8833, times: [17.6, 19.6, 20.8833, 16.5667, 17.9833, 16.2667, 20.1833], rank: [5, 3, 0, 4, 1, 6, 2], hash: 'd1658960' },
  medium: { frames: 2391, duration: 39.8333, times: [39.1, 37.4, 39.5167, 35.1667, 39.8333, 39.5833, 38.3167], rank: [3, 1, 6, 0, 2, 5, 4], hash: '2cebc458' },
  long: { frames: 3293, duration: 54.8667, times: [48.1833, 52.5667, 54.2667, 49.9667, 51.45, 51.8833, 54.8667], rank: [0, 3, 4, 5, 1, 2, 6], hash: '602bac82' },
}

it('the races are the same as before the galaxy theme (pinned fingerprints)', async () => {
  expect(await fp(3, 'short')).toEqual(PINNED.short)
  expect(await fp(7, 'medium')).toEqual(PINNED.medium)
  expect(await fp(11, 'long')).toEqual(PINNED.long)
}, 120_000)

it('the field is the seven planets in order from the Sun, on the same ids and numbers', () => {
  expect(FIELD.map((m: any) => [m.no, m.id, m.name])).toEqual([[1, 'ember', 'Mercury'], [2, 'riptide', 'Venus'], [3, 'moss', 'Earth'], [4, 'sol', 'Mars'], [5, 'jam', 'Jupiter'], [6, 'obsidian', 'Saturn'], [7, 'aurora', 'Neptune']])
  expect(FIELD.map((m: any) => m.id)).toEqual(SERVER_FIELD)
})

const HEX = /^#[0-9a-f]{6}$/i
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
/** WCAG relative luminance of an sRGB colour. */
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
/** WCAG contrast ratio of two colours (1 to 21). */
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

it('every planet has its own tag accent, and each accent stands out from the board', () => {
  expect(BOARD_BASE).toMatch(HEX)
  for (const m of FIELD) {
    expect(m.accent, m.name).toMatch(HEX)
    expect(m.look?.base, m.name).toMatch(HEX)
    expect(contrast(m.accent, BOARD_BASE), m.name).toBeGreaterThanOrEqual(3)
  }
  for (const [i, a] of FIELD.entries()) {
    for (const b of FIELD.slice(i + 1)) {
      const [p, q] = [rgb(a.accent), rgb(b.accent)]
      expect(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]), `${a.name} vs ${b.name}`).toBeGreaterThanOrEqual(60)
    }
  }
})

// The globes read through their land, cloud and clearcoat and the name tag, so their base colour only has to clear a
// lower floor against the board: 2.0 (Earth's is 2.30 and Neptune's 2.67, the two nearest it).
it('each planet\'s base colour clears the board at 2.0', () => {
  for (const m of FIELD) expect(contrast(m.look.base, BOARD_BASE), m.name).toBeGreaterThanOrEqual(2)
})

it('no rarity is left in the field data', () => {
  for (const m of FIELD) expect(m).not.toHaveProperty('rarity')
})

it('each planet is painted without a DOM (as on the server), once per planet', () => {
  for (const m of FIELD) {
    const tex = planetTexture(m)
    expect(planetTexture(m)).toBe(tex)
    expect(makeMarble(m, 0.2).userData.def).toBe(m)
  }
})

// The course stream's next draw once a course is built (seed 5), recorded at f7e62f5 (track.js is unchanged up to the
// Task 1 commit) before the galaxy look: the look draws nothing from it, so every layout draw stays where it was.
const PINNED_NEXT: Record<string, number> = { short: 0.8202850001398474, medium: 0.6769686639308929, long: 0.9803690132685006 }

it('the course draws nothing from its own stream for looks: same layout and fingerprints', () => {
  for (const track of ['short', 'medium', 'long']) {
    const sim = new RaceSim({ seed: 5, order: drawCourse(rng(5), { track }), track })
    expect(sim.course.rand(), track).toBe(PINNED_NEXT[track])
  }
})

it('no room floor and no trestle legs are drawn; floorY is still set', () => {
  for (const track of ['short', 'medium', 'long']) {
    const scene = new THREE.Scene()
    const { course } = new RaceSim({ seed: 5, order: drawCourse(rng(5), { track }), track, scene })
    expect(Number.isFinite(course.floorY), track).toBe(true)
    // the track floats in space: nothing reaches down toward the old floor (it lay 2.5 under the finish cup, and the
    // legs and the column under the funnel stood on it)
    course.root.updateMatrixWorld(true)
    let lowest = Infinity
    course.root.traverse((o: any) => { if (o.isMesh) lowest = Math.min(lowest, new THREE.Box3().setFromObject(o).min.y) })
    expect(lowest, track).toBeGreaterThan(course.floorY + 1.5)
  }
})

it('builds headless', () => {
  const order = drawCourse(rng(1), { track: 'long' })
  expect(() => new RaceSim({ seed: 1, order, track: 'long' })).not.toThrow()
})

// softBlob as first written: Math.hypot on every pixel of the blob's square (the painters' output must not change).
function softBlobByHypot(px: Float32Array, W: number, H: number, x: number, y: number, rad: number, rgb: number[], a: number,
  { add = true, wrapX = false, wrapY = false } = {}) {
  for (const dx of wrapX ? [0, -W, W] : [0]) for (const dy of wrapY ? [0, -H, H] : [0]) {
    const cx = x + dx, cy = y + dy
    const x0 = Math.max(0, Math.floor(cx - rad)), x1 = Math.min(W - 1, Math.ceil(cx + rad))
    const y0 = Math.max(0, Math.floor(cy - rad)), y1 = Math.min(H - 1, Math.ceil(cy + rad))
    for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
      const d = Math.hypot(i + 0.5 - cx, j + 0.5 - cy)
      if (d >= rad) continue
      const w = a * (1 - d / rad), k = (j * W + i) * 3
      for (let n = 0; n < 3; n++) px[k + n] += add ? rgb[n] * w : (rgb[n] - px[k + n]) * w
    }
  }
}

it('softBlob paints the same pixels as the plain Math.hypot version', () => {
  const W = 64, H = 48
  const blobs: [number, number, number, number[], number, object][] = [
    [20.3, 17.8, 11.6, [123, 92, 255], 0.3, {}],
    [2.2, 45.1, 9, [63, 200, 255], 0.4, { wrapX: true, wrapY: true }],   // over two edges, wrapping both ways
    [62.5, 3, 14.2, [214, 72, 200], 0.2, { wrapX: true }],
    [31, 0.5, 20, [90, 60, 190], 0.25, { wrapY: true }],
    [40.7, 24.4, 17.3, [2, 2, 12], 0.35, { add: false }],   // a dust lane: mixes toward its colour
    [5, 5, 0.4, [255, 255, 255], 1, {}],   // smaller than a pixel
  ]
  const [p, q] = [new Float32Array(W * H * 3).fill(20), new Float32Array(W * H * 3).fill(20)]
  for (const [x, y, rad, rgb, a, o] of blobs) { softBlob(p, W, H, x, y, rad, rgb, a, o); softBlobByHypot(q, W, H, x, y, rad, rgb, a, o) }
  let worst = 0
  for (let i = 0; i < p.length; i++) worst = Math.max(worst, Math.abs(p[i] - q[i]))
  expect(worst).toBeLessThan(1e-3)
  expect(p.some((v, i) => v !== 20 && q[i] !== 20)).toBe(true)   // (it painted something)
})

it('the stylesheet is galaxy: sword-forging palette and fonts, no old toy colours', () => {
  const css = readFileSync('src/style.css', 'utf8')
  for (const v of ['--accent: #9b8cff', '--glow: #5fd8ff', '--ink: #e8ecff', '--panel: rgba(9, 10, 30, .86)']) expect(css).toContain(v)
  expect(css).toContain('"Orbitron"')
  for (const old of ['#fff7ea', '#e8344e', '"Nunito"']) expect(css).not.toContain(old)
})
