// Course pieces, the three tracks, and what a room's course may be. No imports: the server, the simulation
// and the admin API all use this file.
//
// A course is a list of piece ids in the order the marbles meet them, for example ['boost', 'pegs', 'slow'].

export interface Piece {
  id: string
  name: string
  kind: 'obstacle' | 'zone'
  detail: string
}

// The obstacles' order is the order courses are drawn from (randomCourse in src/track.js): changing it changes
// what a seed draws. Names match MODULE_INFO in src/track.js.
export const PIECES: Piece[] = [
  { id: 'wedges', name: 'Wedge Gauntlet', kind: 'obstacle', detail: 'Staggered rows of triangle deflectors with no clear lane along the rails.' },
  { id: 'pegs', name: 'Crystal Belt', kind: 'obstacle', detail: 'Six rows of crystal posts set corner first, every gap at least two marbles wide; plates off the rails turn marbles back into the field.' },
  { id: 'slalom', name: 'S-Bend Slalom', kind: 'obstacle', detail: 'Two long baffles, one off each wall at a glancing angle, so marbles swing from side to side; felt at the end calms the swing.' },
  { id: 'blocks', name: 'Meteor Shower', kind: 'obstacle', detail: 'Meteorites with breakaway crusts in four staggered rows of two, every gap at least two marbles wide.' },
  { id: 'bridge', name: 'Chopstick Bridge', kind: 'obstacle', detail: 'Four lanes of chopstick rails over a gap; marbles that miss a lane fall to a slow felt tray and roll on.' },
  { id: 'snake', name: 'Snake Grooves', kind: 'obstacle', detail: 'Five serpentine lanes side by side; each marble follows one to the end.' },
  { id: 'spiral', name: 'Spiral Drop', kind: 'obstacle', detail: 'A spiral bowl marbles lap before they fall through the hole.' },
  { id: 'jar', name: 'Marble Jar', kind: 'obstacle', detail: 'Glass jars in three rows with no clear lane past them.' },
  { id: 'rods', name: 'Steel Rails', kind: 'obstacle', detail: 'Steel rods laid in a diagonal zig-zag that marbles ride across the board.' },
  { id: 'slow', name: 'Slow Zone', kind: 'zone', detail: 'A striped strip where marbles cross at about half speed.' },
  { id: 'boost', name: 'Boost Pad', kind: 'zone', detail: 'A chevron strip where marbles cross at about double speed.' },
]

/** Obstacles a course is drawn from. */
export const OBSTACLES: string[] = PIECES.filter((p) => p.kind === 'obstacle').map((p) => p.id)

/**
 * [length along the board, slope in degrees] of each module ('buffer' and 'speed' only in older rounds). The start
 * board carries the gate 1.2 in and a plain run-up after it (START_RUN_UP in src/track.js).
 */
export const DIMS: Record<string, [number, number]> = {
  start: [8, 12], wedges: [9, 14], pegs: [8, 15], slalom: [10, 16], blocks: [8, 14],
  buffer: [8, 14], speed: [9, 15.5], bridge: [7.5, 13], runin: [6.5, 13], snake: [10, 13], spiral: [8, 12],
  jar: [8, 14], rods: [13, 14.5], slow: [7, 13], boost: [8, 13],
}
const run = (k: string) => DIMS[k][0] * Math.cos(DIMS[k][1] * (Math.PI / 180)) // horizontal length

/**
 * Split the modules into levels (the inner levels take the remainder); every level is then padded with a
 * plain straight to the same length (full), so all hairpins line up at the two ends of the tower.
 */
export function layout(order: string[], nLevels: number): { levels: string[][]; extent: number[]; full: number } {
  const n = order.length
  const counts: number[] = []
  for (let i = 0; i < nLevels; i++) counts.push(Math.floor(n / nLevels) + (i >= 1 && i <= n % nLevels ? 1 : 0))
  const levels: string[][] = []
  for (let i = 0, k = 0; i < nLevels; k += counts[i++]) levels.push(order.slice(k, k + counts[i]))
  const extent = levels.map((lv, i) => lv.reduce((s, k) => s + run(k), 0) + (i === 0 ? run('start') : 0) + (i === nLevels - 1 ? run('runin') : 0))
  return { levels, extent, full: Math.max(...extent) }
}

/** Horizontal length of track a course's levels add up to (padding included, hairpins not): the old ?modules=N course's. */
export function courseRun(order: string[], nLevels: number): number {
  return layout(order, nLevels).full * nLevels
}

/** Horizontal length of a course on a track (a TRACKS key): its one level and its bends. How long its race runs. */
export function trackRun(order: string[], track: string): number {
  const T = TRACKS[track]
  return courseRun(order, T.levels) + T.bends * T.bendRun
}

/** The pieces (indices into order) a course's count bends follow, spread evenly; never after the last piece. */
export function bendGaps(order: string[], count: number): number[] {
  return Array.from({ length: count }, (_, k) => Math.round((k + 1) * order.length / (count + 1)) - 1)
}

export interface TrackShape {
  name: string
  /** The window the whole race finishes in: the winner no sooner than the first, the last marble no later than the second. */
  seconds: [number, number]
  obstacles: number
  spirals: number
  boosts: number
  levels: number
  /** Gentle bends per course, between pieces (see bendGaps), each 15-30°, alternating left and right. */
  bends: number
  /** The horizontal length of each bend, along its centreline. */
  bendRun: number
  /** Cruising speed. */
  pace: number
  /** The course lengths allowed (see trackRun). */
  run?: [number, number]
}

/**
 * The three tracks a room can run. Each has one slow zone and one or two boost pads among its obstacles;
 * the shorter the race, the fewer obstacles. Every course starts with an obstacle. Tuned so most allowed courses race inside the window;
 * a race that doesn't (raceFits in src/sim/core.js) is never used.
 */
export const TRACKS: Record<string, TrackShape> = {
  short:  { name: 'Short',  seconds: [15, 30], obstacles: 2, spirals: 0, boosts: 1, levels: 1, bends: 0, bendRun: 0, pace: 3.1 },
  medium: { name: 'Medium', seconds: [30, 45], obstacles: 3, spirals: 0, boosts: 2, levels: 1, bends: 3, bendRun: 17, pace: 3.5, run: [110, 120] },
  long:   { name: 'Long',   seconds: [45, 60], obstacles: 4, spirals: 0, boosts: 2, levels: 1, bends: 4, bendRun: 17, pace: 2.9, run: [135, 146] },
}

const isZone = (id: string) => id === 'slow' || id === 'boost'
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

/** Why a course can't be raced on a track (a TRACKS key), or null if it can. */
export function courseError(course: unknown, track: string): string | null {
  if (!Array.isArray(course)) return 'A course is a list of pieces'
  for (const id of course) if (!PIECES.some((p) => p.id === id)) return `Unknown course piece: ${id}`
  if (course.some((id, i) => i > 0 && isZone(id) && isZone(course[i - 1]))) return "Slow zones and boost pads can't be side by side"
  const obstacles = course.filter((id) => !isZone(id))
  if (new Set(obstacles).size !== obstacles.length) return 'Each obstacle can be used once'
  const T = TRACKS[track]
  const times = (id: string) => course.filter((k) => k === id).length
  if (obstacles.length !== T.obstacles || times('spiral') !== T.spirals || times('slow') !== 1 || times('boost') !== T.boosts) {
    return `${T.name} takes ${count(T.obstacles, 'obstacle')}, ${T.spirals ? 'one' : 'none'} of them a Spiral Drop, 1 slow zone and ${count(T.boosts, 'boost pad')}`
  }
  if (isZone(course[0])) return 'A course starts with an obstacle'
  const length = trackRun(course, track)
  if (T.run && length > T.run[1]) return `Too long for ${T.name}: its races would run past ${T.seconds[1]} s. Use shorter obstacles`
  if (T.run && length < T.run[0]) return `Too short for ${T.name}: its races would finish before ${T.seconds[0]} s. Use longer obstacles`
  return null
}

/**
 * The version of the courses' geometry. Raise it when a change makes races on the same course run differently, so
 * times set before it don't compare: on start the server clears every Best Run record set before it, once (db.ts),
 * and the engine clears one an older server sets afterwards (clearOtherCourseRecords in store.ts). 2: smoother races
 * (one line with gentle bends, springy rails, eased obstacles, no Spiral Drop in Long).
 */
export const COURSE_VERSION = 2

/** The courses rooms start with: three for each track. */
export const DEFAULT_COURSES: Record<string, string[][]> = {
  short: [
    ['pegs', 'slow', 'jar', 'boost'],
    ['wedges', 'boost', 'blocks', 'slow'],
    ['jar', 'slow', 'wedges', 'boost'],
  ],
  medium: [
    ['bridge', 'slow', 'jar', 'boost', 'wedges', 'boost'],
    ['blocks', 'slow', 'bridge', 'boost', 'jar', 'boost'],
    ['bridge', 'boost', 'pegs', 'slow', 'blocks', 'boost'],
  ],
  long: [
    ['bridge', 'rods', 'boost', 'jar', 'slow', 'blocks', 'boost'],
    ['pegs', 'boost', 'wedges', 'boost', 'slalom', 'snake', 'slow'],
    ['rods', 'boost', 'jar', 'slow', 'snake', 'boost', 'wedges'],
  ],
}

/** The course a room on a track starts with. Tracks take turns by position, so a track's rooms are 3 apart. */
export const defaultCourse = (track: string, position: number): string[] =>
  DEFAULT_COURSES[track][((Math.floor((position - 1) / 3) % 3) + 3) % 3]

// When the last marble finishes, in seconds: base + perLength × trackRun + each piece's seconds. Fitted to
// simulated races by `node tools/course-estimate.mjs --fit`; run it again after a change to the physics or to
// a module. range: how far a race usually ends from that. (No track's course has a mid-course Spiral Drop: it has no
// weight. Every course has one slow zone and its track's boost pads, so those are in the base.)
const ESTIMATE: Record<string, { base: number; perLength: number; range: number; pieces: Record<string, number> }> = {
  short:  { base: 0.06, perLength: 0.4916, range: 2, pieces: { wedges: 0.13, pegs: 0.28, slalom: -0.25, blocks: -0.38, bridge: -0.25, snake: 0.47, jar: 0.68, rods: -0.57 } },
  medium: { base: 0.01, perLength: 0.3510, range: 2, pieces: { wedges: 0.29, pegs: 0.25, slalom: -0.12, blocks: -0.54, bridge: -0.36, snake: 0.42, jar: 0.45, rods: -0.37 } },
  long:   { base: 0.00, perLength: 0.3867, range: 3, pieces: { wedges: 0.25, pegs: 0.04, slalom: 0.00, blocks: -0.46, bridge: -0.29, snake: 0.49, jar: 0.20, rods: -0.23 } },
}

/** When a valid course's race is expected to end (the last marble home), in whole seconds. */
export function courseEstimate(course: string[], track: string): { end: number; from: number; to: number } {
  const T = TRACKS[track], W = ESTIMATE[track], [lo, hi] = T.seconds
  const raw = course.reduce((s, id) => s + (W.pieces[id] ?? 0), W.base + W.perLength * trackRun(course, track))
  const end = Math.min(hi, Math.max(lo, Math.round(raw)))
  return { end, from: Math.max(lo, end - W.range), to: Math.min(hi, end + W.range) }
}
