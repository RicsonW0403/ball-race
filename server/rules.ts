// Game rules: the defaults, the validator, and the rules a round is played under.
//
// The global rules are one JSON document, saved as numbered revisions (see store.ts), so
// every change is kept with who made it and can be restored. A room can override any rule
// except the new-player balance. Each round stores a copy of the rules it started with, so
// a change applies from each room's next round.
//
// Money is in cents (integer): 100 = 1 coin. Chips are in coins, because that's what
// players tap.

import { HttpError } from './http.ts'

export interface GameRules {
  /** Seconds players can bet before each race. */
  bet_seconds: number
  /** The 3-2-1 before the gate opens. */
  countdown_seconds: number
  /** How long results stay up before the next round. */
  result_seconds: number
  /** Stake multiplier for 1st, 2nd, 3rd ... place, in percent (300 = ×3). Places after the list lose. */
  payouts_pct: number[]
  /** Correct result bets: stake multiplier for 2, 3 ... 7 marbles in exact order, in percent (2000 = ×20). */
  exact_payouts_pct: number[]
  /** Bet sizes players can tap, in coins. */
  chips: number[]
  /** Cents one player may stake in one round. */
  max_bet_per_round: number
  /** Cents the Best Run jackpot starts at, and resets to after it pays. */
  jackpot_base: number
  /** Basis points of every bet added to the room's jackpot (400 = 4%). */
  jackpot_rate_bp: number
  /** Cents a new guest player starts with. */
  start_balance: number
}

export type RoomOverrides = Partial<Omit<GameRules, 'start_balance'>>

/** The rules one round is played under: global rules, then the room's overrides, plus the field. */
export interface RoundRules extends Omit<GameRules, 'start_balance'> {
  field: string[]
  /** The room's track when the round opened. */
  track: Track
}

/**
 * The tracks a room can run (TRACKS in src/sim/core.js has their layouts): every room runs one, set in
 * the Medusa admin (POST /api/admin/rooms/:id). A room's Best Run only compares races on its track.
 */
export const TRACKS = ['short', 'medium', 'long'] as const
export type Track = (typeof TRACKS)[number]
export const isTrack = (v: unknown): v is Track => typeof v === 'string' && (TRACKS as readonly string[]).includes(v)
/** The track new rooms get: they take turns, by position (Room 1 short, Room 2 medium, Room 3 long, ...). */
export const trackForPosition = (position: number): Track => TRACKS[(((position - 1) % 3) + 3) % 3]

/** The 7 marbles every round races (ids from src/data.js), in number order. */
export const FIELD = ['ember', 'riptide', 'moss', 'sol', 'jam', 'obsidian', 'aurora']

export const DEFAULT_RULES: GameRules = {
  bet_seconds: 15,
  countdown_seconds: 3,
  result_seconds: 7,
  payouts_pct: [300, 150, 110],
  exact_payouts_pct: [2000, 10100, 36300, 99900, 200000, 400000],
  chips: [10, 50, 100, 500],
  max_bet_per_round: 500_000,
  jackpot_base: 20_000,
  jackpot_rate_bp: 400,
  start_balance: 100_000,
}

type Check = (v: unknown, key: string) => unknown

const int = (min: number, max: number): Check => (v, key) => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw new HttpError(400, `${LABELS[key] ?? key} must be a whole number from ${min.toLocaleString('en')} to ${max.toLocaleString('en')}`)
  }
  return v
}

const intList = (min: number, max: number, minLen: number, maxLen: number): Check => (v, key) => {
  if (!Array.isArray(v) || v.length < minLen || v.length > maxLen) {
    throw new HttpError(400, `${LABELS[key] ?? key} must list ${minLen} to ${maxLen} values`)
  }
  v.forEach((x) => int(min, max)(x, key))
  return [...v]
}

const LABELS: Record<string, string> = {
  bet_seconds: 'Betting window',
  countdown_seconds: 'Countdown',
  result_seconds: 'Results pause',
  payouts_pct: 'Payouts',
  exact_payouts_pct: 'Correct result payouts',
  chips: 'Chips',
  max_bet_per_round: 'Max stake per round',
  jackpot_base: 'Jackpot start',
  jackpot_rate_bp: 'Jackpot share',
  start_balance: 'New player coins',
}

const CHECKS: Record<keyof GameRules, Check> = {
  bet_seconds: int(5, 120),
  countdown_seconds: int(1, 10),
  result_seconds: int(3, 60),
  payouts_pct: intList(0, 10_000, 1, FIELD.length),
  exact_payouts_pct: intList(0, 500_000, FIELD.length - 1, FIELD.length - 1), // max × the largest stake stays a safe integer
  chips: intList(1, 1_000_000, 1, 8),
  max_bet_per_round: int(1, 100_000_000_00),
  jackpot_base: int(0, 100_000_000_00),
  jackpot_rate_bp: int(0, 5000),
  start_balance: int(0, 100_000_000_00),
}

const KEYS = Object.keys(CHECKS) as (keyof GameRules)[]

/**
 * Full rules from an admin save: every field required and in range; unknown fields refused.
 * The correct result payouts may be missing (an admin page from before them): `current`'s are kept.
 */
export function parseRules(input: unknown, current: GameRules): GameRules {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new HttpError(400, 'rules must be an object')
  const o = input as Record<string, unknown>
  for (const k of Object.keys(o)) if (!(k in CHECKS)) throw new HttpError(400, `Unknown rule: ${k}`)
  const out = {} as Record<string, unknown>
  for (const k of KEYS) {
    if (!(k in o) && k !== 'exact_payouts_pct') throw new HttpError(400, `${LABELS[k]} is missing`)
    out[k] = k in o ? CHECKS[k](o[k], k) : current[k]
  }
  return out as unknown as GameRules
}

/** A room's overrides: any subset of the rules except the new-player balance. null or {} clears them. */
export function parseOverrides(input: unknown): RoomOverrides {
  if (input === null || input === undefined) return {}
  if (typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'overrides must be an object')
  const o = input as Record<string, unknown>
  const out = {} as Record<string, unknown>
  for (const [k, v] of Object.entries(o)) {
    if (k === 'start_balance' || !(k in CHECKS)) throw new HttpError(400, `Rooms can't override ${k}`)
    out[k] = CHECKS[k as keyof GameRules](v, k)
  }
  return out as RoomOverrides
}

/** Rules read back from storage: anything missing falls back to `missing`'s value, anything out of range to the default. */
export function storedRules(input: unknown, missing: GameRules = DEFAULT_RULES): GameRules {
  const o = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const out = {} as Record<string, unknown>
  for (const k of KEYS) {
    try {
      out[k] = k in o ? CHECKS[k](o[k], k) : missing[k]
    } catch {
      out[k] = DEFAULT_RULES[k]
    }
  }
  return out as unknown as GameRules
}

/** Stored overrides with anything invalid dropped. */
export function storedOverrides(input: unknown): RoomOverrides {
  const o = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const out = {} as Record<string, unknown>
  for (const [k, v] of Object.entries(o)) {
    if (k === 'start_balance' || !(k in CHECKS)) continue
    try {
      out[k] = CHECKS[k as keyof GameRules](v, k)
    } catch {
      // skip a bad value: the global rule applies
    }
  }
  return out as RoomOverrides
}

export function roundRules(rules: GameRules, overrides: RoomOverrides, track: Track): RoundRules {
  const { start_balance: _unused, ...base } = rules
  return { ...base, ...overrides, field: [...FIELD], track }
}

/** Average share of a stake paid back, with every marble equally likely (before jackpots). */
export const expectedReturn = (payoutsPct: number[]) => payoutsPct.reduce((a, b) => a + b, 0) / 100 / FIELD.length
