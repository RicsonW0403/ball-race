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
  { id: 'pegs', name: 'Peg Forest', kind: 'obstacle', detail: 'A field of thick pegs with gaps about 1.5 marbles wide.' },
  { id: 'slalom', name: 'S-Bend Slalom', kind: 'obstacle', detail: 'Alternating baffles from each wall, so marbles weave from side to side.' },
  { id: 'blocks', name: 'Block Party', kind: 'obstacle', detail: 'Toy blocks in staggered rows, corners pointing uphill.' },
  { id: 'bridge', name: 'Chopstick Bridge', kind: 'obstacle', detail: 'Four lanes of chopstick rails over a gap; marbles that fall land on a slow felt tray.' },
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

/** Horizontal length of track a course's levels add up to (padding included): how long its race runs. */
export function courseRun(order: string[], nLevels: number): number {
  return layout(order, nLevels).full * nLevels
}

export interface TrackShape {
  name: string
  /** The window the whole race finishes in: the winner no sooner than the first, the last marble no later than the second. */
  seconds: [number, number]
  obstacles: number
  spirals: number
  boosts: number
  levels: number
  /** Cruising speed. */
  pace: number
  /** The course lengths allowed (see courseRun). */
  run?: [number, number]
  /** Courses must start with an obstacle, not a slow zone or a boost pad. */
  obstacleFirst?: boolean
}

/**
 * The three tracks a room can run. Each has one slow zone and one or two boost pads among its obstacles;
 * the shorter the race, the fewer obstacles. Short and Medium courses always start with a zone (an obstacle has
 * to separate two zones); Long ones start with an obstacle. Tuned so most allowed courses race inside the window;
 * a race that doesn't (raceFits in src/sim/core.js) is never used.
 */
export const TRACKS: Record<string, TrackShape> = {
  short:  { name: 'Short',  seconds: [15, 30], obstacles: 1, spirals: 0, boosts: 1, levels: 1, pace: 2.7 },
  medium: { name: 'Medium', seconds: [30, 45], obstacles: 2, spirals: 0, boosts: 2, levels: 3, pace: 3.3, run: [0, 70] },
  long:   { name: 'Long',   seconds: [45, 60], obstacles: 4, spirals: 1, boosts: 2, levels: 3, pace: 3.0, run: [78, 86], obstacleFirst: true },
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
  if (T.obstacleFirst && isZone(course[0])) return `${T.name} courses start with an obstacle`
  const length = courseRun(course, T.levels)
  if (T.run && length > T.run[1]) return `Too long for ${T.name}: its races would run past ${T.seconds[1]} s. Use shorter obstacles or another order`
  if (T.run && length < T.run[0]) return `Too short for ${T.name}: its races would finish before ${T.seconds[0]} s. Use longer obstacles or another order`
  return null
}

/** The courses rooms start with: three for each track. */
export const DEFAULT_COURSES: Record<string, string[][]> = {
  short: [
    ['boost', 'pegs', 'slow'],
    ['slow', 'jar', 'boost'],
    ['slow', 'wedges', 'boost'],
  ],
  medium: [
    ['boost', 'wedges', 'slow', 'blocks', 'boost'],
    ['boost', 'pegs', 'boost', 'bridge', 'slow'],
    ['slow', 'bridge', 'boost', 'jar', 'boost'],
  ],
  long: [
    ['bridge', 'rods', 'boost', 'spiral', 'slow', 'blocks', 'boost'],
    ['pegs', 'boost', 'wedges', 'boost', 'slalom', 'spiral', 'slow'],
    ['rods', 'boost', 'jar', 'slow', 'snake', 'boost', 'spiral'],
  ],
}

/** The course a room on a track starts with. Tracks take turns by position, so a track's rooms are 3 apart. */
export const defaultCourse = (track: string, position: number): string[] =>
  DEFAULT_COURSES[track][((Math.floor((position - 1) / 3) % 3) + 3) % 3]

// When the last marble finishes, in seconds: base + perLength × courseRun + each piece's seconds. Fitted to
// simulated races by `node tools/course-estimate.mjs --fit`; run it again after a change to the physics or to
// a module. range: how far a race usually ends from that. (Every Long course has a spiral: it is in the base.)
const ESTIMATE: Record<string, { base: number; perLength: number; range: number; pieces: Record<string, number> }> = {
  short:  { base: 0.14, perLength: 0.6169, range: 2, pieces: { wedges: -0.24, pegs: 1.61, slalom: 1.97, blocks: -0.22, bridge: -0.74, snake: -0.47, jar: -0.25, rods: -1.52 } },
  medium: { base: 15.23, perLength: 0.2628, range: 2, pieces: { wedges: 3.46, pegs: 4.87, slalom: 6.07, blocks: 3.32, bridge: 3.29, snake: 3.59, jar: 2.89, rods: 2.96 } },
  long:   { base: 11.50, perLength: 0.3727, range: 3, pieces: { wedges: 3.85, pegs: 5.14, slalom: 6.40, blocks: 3.91, bridge: 3.37, snake: 3.92, jar: 3.80, rods: 4.12 } },
}

/** When a valid course's race is expected to end (the last marble home), in whole seconds. */
export function courseEstimate(course: string[], track: string): { end: number; from: number; to: number } {
  const T = TRACKS[track], W = ESTIMATE[track], [lo, hi] = T.seconds
  const raw = course.reduce((s, id) => s + (W.pieces[id] ?? 0), W.base + W.perLength * courseRun(course, T.levels))
  const end = Math.min(hi, Math.max(lo, Math.round(raw)))
  return { end, from: Math.max(lo, end - W.range), to: Math.min(hi, end + W.range) }
}
