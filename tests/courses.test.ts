// Room courses: the pieces, what a track allows, the default courses and the estimated end.

import { expect, it } from 'vitest'
import { courseError, courseEstimate, DEFAULT_COURSES, defaultCourse, PIECES, TRACKS } from '../server/courses.ts'
// @ts-expect-error plain JS module
import { MODULE_INFO } from '../src/track.js'

it('accepts every default course for its own track only', () => {
  for (const [track, list] of Object.entries(DEFAULT_COURSES)) for (const c of list) {
    expect(courseError(c, track)).toBeNull()
    for (const other of Object.keys(DEFAULT_COURSES)) if (other !== track) expect(courseError(c, other)).not.toBeNull()
  }
})
it('says what is wrong with a course', () => {
  const e = (c: unknown, t = 'short') => courseError(c, t)
  expect(e('pegs')).toBe('A course is a list of pieces')
  expect(e(['slow', 'nope', 'boost'])).toBe('Unknown course piece: nope')
  expect(e(['slow', 'boost', 'pegs'])).toBe("Slow zones and boost pads can't be side by side")
  expect(e(['slow', 'pegs', 'boost', 'pegs', 'boost'], 'medium')).toBe('Each obstacle can be used once')
  expect(e(['pegs', 'slow', 'jar', 'wedges', 'boost'])).toBe('Short takes 2 obstacles, none of them a Spiral Drop, 1 slow zone and 1 boost pad')
  expect(e(['pegs', 'slow'])).toBe('Short takes 2 obstacles, none of them a Spiral Drop, 1 slow zone and 1 boost pad')
  expect(e(['pegs', 'slow', 'spiral', 'boost'])).toBe('Short takes 2 obstacles, none of them a Spiral Drop, 1 slow zone and 1 boost pad')
  expect(e(['pegs', 'slow', 'jar', 'boost', 'blocks'], 'medium')).toBe('Medium takes 3 obstacles, none of them a Spiral Drop, 1 slow zone and 2 boost pads')
  expect(e(['bridge', 'boost', 'slalom', 'wedges', 'slow', 'jar', 'boost'], 'long')).toBe('Long takes 4 obstacles, one of them a Spiral Drop, 1 slow zone and 2 boost pads')
  expect(e(['snake', 'slow', 'bridge', 'boost', 'blocks', 'boost'], 'medium')).toBe('Too long for Medium: its races would run past 45 s. Use shorter obstacles or another order')
  expect(e(['spiral', 'slow', 'blocks', 'slalom', 'boost', 'pegs', 'boost'], 'long')).toBe('Too short for Long: its races would finish before 45 s. Use longer obstacles or another order')
})
it('every course starts with an obstacle, not a zone', () => {
  expect(courseError(['slow', 'pegs', 'boost', 'jar'], 'short')).toBe('A course starts with an obstacle')
  expect(courseError(['boost', 'pegs', 'slow', 'jar'], 'short')).toBe('A course starts with an obstacle')
  expect(courseError(['pegs', 'slow', 'jar', 'boost'], 'short')).toBeNull()
  expect(courseError(['slow', 'pegs', 'boost', 'jar', 'blocks', 'boost'], 'medium')).toBe('A course starts with an obstacle')
  const long = (c: string[]) => courseError(c, 'long')
  expect(long(['slow', 'spiral', 'blocks', 'slalom', 'boost', 'pegs', 'boost'])).toBe('A course starts with an obstacle')
  expect(long(['boost', 'spiral', 'blocks', 'slalom', 'slow', 'pegs', 'boost'])).toBe('A course starts with an obstacle')
  expect(long(['pegs', 'boost', 'wedges', 'boost', 'slalom', 'spiral', 'slow'])).toBeNull()
  // the counts come first
  expect(long(['slow', 'bridge', 'blocks', 'slalom', 'boost', 'pegs', 'boost'])).toBe('Long takes 4 obstacles, one of them a Spiral Drop, 1 slow zone and 2 boost pads')
  for (const list of Object.values(DEFAULT_COURSES)) for (const c of list) expect(['slow', 'boost']).not.toContain(c[0])
})
it('rotates defaults by position, for any position', () => {
  expect([1, 4, 7, 10].map((p) => defaultCourse('short', p))).toEqual([...DEFAULT_COURSES.short, DEFAULT_COURSES.short[0]])
  expect(defaultCourse('long', -2)).toEqual(expect.any(Array))
})
it('estimates the end inside the track window', () => {
  for (const [track, list] of Object.entries(DEFAULT_COURSES)) for (const c of list) {
    const { end, from, to } = courseEstimate(c, track), [lo, hi] = TRACKS[track].seconds
    expect(from <= end && end <= to && from >= lo && to <= hi).toBe(true)
    expect([end, from, to].every(Number.isInteger)).toBe(true)
  }
})
it('a slower obstacle gives a later end', () => {
  expect(courseEstimate(['slow', 'slalom', 'boost'], 'short').end).toBeGreaterThan(courseEstimate(['slow', 'bridge', 'boost'], 'short').end)
})
it('piece names match the race commentary', () => { for (const p of PIECES) expect(MODULE_INFO[p.id].name).toBe(p.name) })
