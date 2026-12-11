// The room engine: every enabled room runs its own round loop.
//
//   open      take the race prepared for this round: the room's course with a random seed, simulated in a
//             worker thread and redrawn (the seed only) until its whole race finishes inside the track's
//             time window. Draw the finishing order (crypto RNG, kept secret; its sha256 with a salt is
//             published). The next round's race is prepared in the background while this one plays.
//   betting   players stake on marbles until closes_at
//   closed    bets locked; the result and salt are revealed
//   racing    the race plays from race_starts_at (ROLL_SECONDS, then a countdown) for the simulated duration;
//             every player in the room plays back the same server recording
//   settled   bets paid by place, a share of the stakes added to the room's jackpot, Best Run checked
//   (pause)   result_seconds, then the next round
//
// Live state is kept in memory and written to the database on phase changes. Stopping voids
// and refunds the rounds left open; on start, rounds left unfinished by a crash are voided too.
// Only one engine runs rooms per database at a time (a Postgres advisory lock).

import { createHash, randomBytes, randomInt } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { cpus } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { jackpotSplit } from './bets.ts'
import { roundRules, type RoundRules } from './rules.ts'
import { ROLL_SECONDS } from './roll.ts'
import { SimPool, type SimResult } from './sim-pool.ts'
import { sameCourse, type Room, type Store } from './store.ts'
import type { ReservedSql } from 'postgres'

export interface LiveRound {
  id: number
  number: number
  phase: 'betting' | 'closed' | 'racing' | 'settled' | 'void'
  seed: number
  order: string[]
  rules: RoundRules
  opensAt: number
  closesAt: number
  raceStartsAt: number | null
  endsAt: number | null
  /** Secret until bets close. */
  result: string[]
  salt: string
  resultHash: string
  durationMs: number | null
  timesByPlace: (number | null)[] | null
  recordingReady: boolean
  settlement: Record<string, unknown> | null
}

export interface LiveRoom {
  id: number
  name: string
  position: number
  enabled: boolean
  jackpot: number
  bestTimeMs: number | null
  bestBall: string | null
  track: string
  course: string[]
  round: LiveRound | null
  online: number
  running: boolean
}

export interface EngineOptions {
  store: Store
  /** Folder holding worker.mjs and dist/sim.mjs. */
  simDir: string
  /** Rooms created on the first start (default 40). */
  initialRooms?: number
  workers?: number
  log?: (msg: string) => void
  /** Called after a round is settled or voided (its payouts are rows by then): the wallet should credit them. Must not throw or be awaited. */
  onPayouts?: () => void
}

const SETTLE_MARGIN_MS = 1500 // after the race's end, so every player's playback has finished
/** Seeds tried for a round before settling for the closest; about 9 in 10 fit on the first try. */
const SEED_TRIES = 8

/** A race (seed + course) for a room's next round, already simulated. */
interface PreparedRace {
  track: string
  n: number
  seed: number
  order: string[]
  sim: SimResult
}
const BET_GRACE_MS = 300 // bets arriving this close to closes_at are refused
export { ROLL_SECONDS }

function shuffle<T>(a: T[]): T[] {
  const out = [...a]
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}
export const resultHash = (order: string[], salt: string) => createHash('sha256').update(`${order.join(',')}:${salt}`).digest('hex')

class Stopped extends Error {}

const ACTIVE = Symbol.for('ballrace.engine')
type Global = { [ACTIVE]?: RoomEngine }
/** Session-level Postgres lock held by the one engine allowed to run rooms on this database. */
const LOCK_KEY = 'race_engine'
const LOCK_RETRY_MS = 2000

/**
 * Create the engine and start it in the background. It first takes a database lock, so only
 * one engine runs rooms on a database at a time: during a deploy the new server waits until
 * the old one has stopped (and refunded its open rounds) before running rooms. A second engine
 * in the same process (a dev-server restart) stops the first one.
 */
export async function startEngine(opts: EngineOptions): Promise<RoomEngine> {
  const g = globalThis as Global
  if (g[ACTIVE]) await g[ACTIVE].stop()
  const engine = new RoomEngine(opts)
  g[ACTIVE] = engine
  engine.start().catch((err) => {
    if (!(err instanceof Stopped)) engine.fail(err)
  })
  return engine
}

export type EngineState = 'starting' | 'waiting' | 'running' | 'stopped' | 'failed'

export class RoomEngine {
  readonly rooms = new Map<number, LiveRoom>()
  /** room:<id> carries a room's view on every change; "rooms" fires when any room changes. */
  readonly bus = new EventEmitter()
  private store: Store
  private opts: EngineOptions
  private recordings = new Map<number, Buffer>() // round id -> gzipped recording (recent rounds only)
  private prepared = new Map<number, Promise<PreparedRace | null>>() // room id -> its next round's race
  private pool: SimPool | null = null
  private stopped = false
  private stopping: Promise<void> | null = null
  private abort = new AbortController()
  private loops = new Set<Promise<void>>()
  private lock: ReservedSql | null = null
  private heartbeat: ReturnType<typeof setInterval> | undefined
  private log: (msg: string) => void
  state: EngineState = 'starting'
  error: string | null = null
  startedAt: number | null = null

  constructor(opts: EngineOptions) {
    this.opts = opts
    this.store = opts.store
    this.log = opts.log ?? ((m) => console.log(`[engine] ${m}`))
    this.bus.setMaxListeners(0)
  }

  get running() {
    return this.state === 'running'
  }

  fail(err: unknown) {
    this.state = 'failed'
    this.error = err instanceof Error ? err.message : String(err)
    this.log(`could not start: ${(err as Error)?.stack || err}`)
    void this.stop().then(() => (this.state = 'failed'))
  }

  async start() {
    await import(pathToFileURL(join(this.opts.simDir, 'dist', 'sim.mjs')).href) // not built: fail here, not over and over in the workers
    await this.takeLock()
    const size = this.opts.workers ?? Math.max(1, Math.min(4, cpus().length - 1))
    this.pool = new SimPool(join(this.opts.simDir, 'worker.mjs'), size)

    for (const r of await this.store.unfinishedRounds()) {
      const n = await this.store.voidRound(r.id)
      this.log(`voided unfinished round ${r.id} (${n} bets refunded)`)
      this.kickPayouts()
    }

    // The server this one replaces may have gone on settling rounds after the migration gave the rooms their
    // courses, or cleared the records set before the courses' current version. It has stopped now, so whatever
    // record it left on another course, or on the old geometry, goes before any round here.
    await this.store.clearOtherCourseRecords().then(
      (cleared) => cleared.length && this.log(`cleared Best Run records set on another course or an older version of it: ${cleared.map((r) => r.name).join(', ')}`),
      (err) => this.log(`could not check the Best Run records: ${err?.stack || err}`),
    )

    const { rules } = await this.store.rules()
    let rooms = await this.store.rooms()
    if (!rooms.length && (this.opts.initialRooms ?? 40) > 0) {
      await this.store.addRooms(this.opts.initialRooms ?? 40, { jackpot: rules.jackpot_base })
      rooms = await this.store.rooms()
    }
    if (this.stopped) throw new Stopped()
    this.state = 'running'
    this.startedAt = Date.now()
    rooms.forEach((r, i) => this.adopt(r, i * 2000)) // stagger the rooms' rounds
    this.log(`running: ${rooms.filter((r) => r.enabled).length} rooms, ${size} simulation workers`)
  }

  /** Wait until no other engine runs rooms on this database, then hold the lock until stop(). */
  private async takeLock() {
    let told = false
    for (;;) {
      if (this.stopped) throw new Stopped()
      const conn = await this.store.sql.reserve()
      const [{ ok }] = await conn<{ ok: boolean }[]>`select pg_try_advisory_lock(hashtext(${LOCK_KEY})) as ok`
      if (ok) {
        this.lock = conn
        // If the lock's connection drops, Postgres releases the lock and another server may
        // start rooms: stop rather than run two engines at once.
        this.heartbeat = setInterval(() => {
          conn`select 1`.catch((err) => this.fail(new Error(`lost the database lock: ${err?.message ?? err}`)))
        }, 30_000)
        if (this.stopped) throw new Stopped()
        return
      }
      conn.release()
      if (!told) {
        this.log('another server is running the rooms on this database; waiting for it to stop')
        told = true
      }
      this.state = 'waiting'
      await this.sleep(LOCK_RETRY_MS)
    }
  }

  /**
   * Stops every room loop promptly, voids and refunds the rounds it had open, and lets the
   * next engine take over. Safe to call more than once.
   */
  stop(): Promise<void> {
    this.stopping ??= (async () => {
      this.stopped = true
      if (this.state !== 'failed') this.state = 'stopped'
      this.abort.abort()
      await this.pool?.close()
      await Promise.allSettled([...this.loops])
      for (const room of this.rooms.values()) {
        const r = room.round
        if (r && r.phase !== 'settled' && r.phase !== 'void') {
          const n = await this.store.voidRound(r.id).catch(() => 0)
          if (n) this.log(`voided round ${r.id} in ${room.name} on stop (${n} bets refunded)`)
          if (n) this.kickPayouts()
          r.phase = 'void'
        }
      }
      this.bus.removeAllListeners()
      clearInterval(this.heartbeat)
      if (this.lock) {
        await this.lock`select pg_advisory_unlock(hashtext(${LOCK_KEY}))`.catch(() => {})
        this.lock.release()
        this.lock = null
      }
      const g = globalThis as Global
      if (g[ACTIVE] === this) delete g[ACTIVE]
    })()
    return this.stopping
  }

  private sleep(ms: number) {
    return new Promise<void>((resolve, reject) => {
      if (this.stopped) return reject(new Stopped())
      const t = setTimeout(() => {
        this.abort.signal.removeEventListener('abort', onAbort)
        resolve()
      }, Math.max(0, ms))
      const onAbort = () => {
        clearTimeout(t)
        reject(new Stopped())
      }
      this.abort.signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  /** Load or refresh a room from the database; start its loop if it's enabled and not running. */
  private adopt(row: Room, delayMs = 0) {
    const live = this.rooms.get(row.id) ?? ({ id: row.id, round: null, online: 0, running: false } as unknown as LiveRoom)
    const moved = live.course !== undefined && (live.track !== row.track || !sameCourse(live.course, row.course))
    Object.assign(live, { name: row.name, position: row.position, enabled: row.enabled, track: row.track, course: row.course, jackpot: row.jackpot, bestTimeMs: row.best_time_ms, bestBall: row.best_ball })
    this.rooms.set(row.id, live)
    // a race prepared on the old track or course can't be used: prepare another, so the next round needn't wait
    if (moved && live.running && this.prepared.has(row.id)) this.prepareNext(row.id)
    if (live.enabled && !live.running && !this.stopped) {
      live.running = true
      const loop = this.sleep(delayMs)
        .then(() => this.loop(live))
        .catch((e) => {
          if (!(e instanceof Stopped)) this.log(`room ${live.name} loop crashed: ${e?.stack || e}`)
        })
        .finally(() => {
          live.running = false
          this.loops.delete(loop)
        })
      this.loops.add(loop)
    }
    this.emit(live)
    return live
  }

  /** Called after an admin changes rooms or rules. */
  async refresh() {
    if (this.stopped) return
    const rows = await this.store.rooms()
    for (const r of rows) this.adopt(r)
    for (const id of [...this.rooms.keys()]) {
      if (!rows.find((r) => r.id === id)) {
        this.rooms.get(id)!.enabled = false
        this.rooms.delete(id)
      }
    }
  }

  /** The rules a new round in this room is played under: global rules, then the room's overrides. */
  private async rulesFor(room: Room): Promise<RoundRules> {
    const { rules } = await this.store.rules()
    return roundRules(rules, room.overrides, room.track)
  }

  // ---------- the round loop ----------

  private async loop(room: LiveRoom) {
    while (!this.stopped && room.enabled && this.rooms.get(room.id) === room) {
      try {
        await this.playRound(room)
      } catch (e) {
        if (e instanceof Stopped || this.stopped) return
        this.log(`round in ${room.name} failed: ${(e as Error)?.stack || e}`)
        if (room.round && room.round.phase !== 'settled') {
          await this.store.voidRound(room.round.id).catch(() => {})
          this.kickPayouts()
          room.round.phase = 'void'
          this.emit(room)
        }
        await this.sleep(5000)
      }
    }
  }

  /**
   * Draw a seed for the room's course and simulate it, until one races inside the track's time window: every
   * marble finishes, the winner no sooner than the window opens and the last no later than it closes. A race is
   * only shown to players once it's known to fit, so it never has to be cut off.
   */
  private async prepareRace(rules: RoundRules, course: string[]): Promise<PreparedRace> {
    let best: PreparedRace | null = null
    for (let i = 0; i < SEED_TRIES; i++) {
      if (this.stopped) throw new Stopped()
      const seed = randomInt(0, 2 ** 32 - 1)
      const sim = await this.pool!.run({ seed, order: course, n: rules.field.length, track: rules.track })
      const race = { track: rules.track, n: rules.field.length, seed, order: course, sim }
      if (sim.fits) return race
      if (!best || sim.miss < best.sim.miss) best = race
    }
    this.log(`no race on ${course.join(', ')} fit the ${rules.track} track's time window in ${SEED_TRIES} tries; using the closest (off by ${best!.sim.miss.toFixed(1)} s)`)
    return best!
  }

  /** Start preparing a room's next race in the background (while this round plays). */
  private prepareNext(roomId: number) {
    const prepare = async () => {
      const room = await this.store.room(roomId)
      return room && this.prepareRace(await this.rulesFor(room), room.course)
    }
    this.prepared.set(roomId, prepare().catch(() => null))
  }

  /** A race for the room as it is now: the prepared one, unless its track, course or field changed since. */
  private async nextRace(roomId: number) {
    let race: PreparedRace | null = null
    for (;;) {
      const room = await this.store.room(roomId)
      if (!room) throw new Error('room was deleted')
      const rules = await this.rulesFor(room)
      if (race && race.track === room.track && race.n === rules.field.length && sameCourse(race.order, room.course)) return { room, rules, race }
      // waiting for a race takes seconds, so the room is read again after it
      const ready = this.prepared.get(roomId)
      this.prepared.delete(roomId)
      race = ready ? await ready : await this.prepareRace(rules, room.course)
    }
  }

  private async playRound(room: LiveRoom) {
    const { room: dbRoom, rules, race } = await this.nextRace(room.id)
    const number = dbRoom.rounds_played + 1
    if (this.stopped) throw new Stopped()
    const { seed, order, sim } = race
    const result = shuffle(rules.field)
    const salt = randomBytes(16).toString('hex')
    const now = Date.now()
    const closesAt = now + rules.bet_seconds * 1000
    const hash = resultHash(result, salt)
    const id = await this.store.createRound({
      room_id: room.id, number, seed, course: order, result, salt, result_hash: hash,
      rules: rules as unknown as Record<string, unknown>, opens_at: new Date(now), closes_at: new Date(closesAt),
    })
    const round: LiveRound = {
      id, number, phase: 'betting', seed, order, rules, opensAt: now, closesAt, raceStartsAt: null, endsAt: null,
      result, salt, resultHash: hash, durationMs: null, timesByPlace: null, recordingReady: false, settlement: null,
    }
    // the race is already simulated: players can fetch the recording while they bet (it shows anonymous bodies)
    this.recordings.set(round.id, gzipSync(sim.bytes, { level: 6 }))
    this.trimRecordings()
    round.durationMs = Math.round(sim.duration * 1000)
    // finishing times by place: the body that came k-th plays the marble the result puts k-th
    round.timesByPlace = sim.rank.map((bi) => (sim.times[bi] === null ? null : Math.round(sim.times[bi]! * 1000)))
    round.recordingReady = true
    room.round = round
    this.emit(room)
    // and the next round's race is prepared while this one plays
    this.prepareNext(room.id)

    await this.sleep(closesAt - Date.now())
    round.phase = 'closed' // in memory first: from here on the bet route refuses bets
    await this.store.markPhase(round.id, ['betting'], 'closed')
    this.emit(room) // reveals the result and salt
    if (this.stopped) throw new Stopped()
    const raceStartsAt = Math.max(Date.now(), closesAt) + ROLL_SECONDS * 1000 + rules.countdown_seconds * 1000
    const endsAt = raceStartsAt + round.durationMs!
    round.raceStartsAt = raceStartsAt
    round.endsAt = endsAt
    await this.store.markPhase(round.id, ['closed'], 'racing', {
      race_starts_at: new Date(raceStartsAt), ends_at: new Date(endsAt), duration_ms: round.durationMs!, times: round.timesByPlace!,
    })
    round.phase = 'racing'
    this.emit(room)

    await this.sleep(endsAt + SETTLE_MARGIN_MS - Date.now())
    await this.settle(room, round)
    await this.sleep(rules.result_seconds * 1000)
  }

  private async settle(room: LiveRoom, round: LiveRound) {
    const rules = round.rules
    const bets = await this.store.openBets(round.id)
    const staked = bets.reduce((s, b) => s + b.amount, 0)
    const dbRoom = (await this.store.room(room.id))!
    const added = Math.floor((staked * rules.jackpot_rate_bp) / 10000)
    let jackpot = dbRoom.jackpot + added
    const winner = round.result[0]
    const t = round.timesByPlace?.[0] ?? null

    // Best Run: a new fastest winning time in this room pays the jackpot, shared by stake among the Single bets on the winner.
    // (Only on the room's track and course: a round that started before an admin changed them doesn't count.)
    let jp: Record<string, unknown> | null = null
    let jackpotPool = 0
    const best = { best_time_ms: dbRoom.best_time_ms, best_ball: dbRoom.best_ball, best_round_id: dbRoom.best_round_id }
    if (t !== null && rules.track === dbRoom.track && sameCourse(round.order, dbRoom.course) && (dbRoom.best_time_ms === null || t < dbRoom.best_time_ms)) {
      const prev = dbRoom.best_time_ms
      Object.assign(best, { best_time_ms: t, best_ball: winner, best_round_id: round.id })
      if (prev === null) jp = { first: true, time_ms: t }
      else {
        const { paid, total, backers } = jackpotSplit(jackpot, bets, winner)
        if (paid) {
          jackpotPool = jackpot
          jp = { paid, pool: jackpotPool, total, backers, time_ms: t, prev_ms: prev }
          jackpot = rules.jackpot_base + (jackpotPool - paid) // the rounding remainder stays in the pool
        } else jp = { paid: 0, rolled: jackpot, time_ms: t, prev_ms: prev }
      }
    }

    const totals = await this.store.settleRound({
      roundId: round.id, order: round.result, payoutsPct: rules.payouts_pct, exactPayoutsPct: rules.exact_payouts_pct, jackpotPool, jackpotWinner: winner,
      staked, jackpotAdded: added,
      room: { id: room.id, jackpot, rounds_played: round.number, ...best, ran: { track: rules.track, course: round.order } },
    })
    if (!totals) return // someone else settled or voided it
    this.kickPayouts()
    if (jp?.paid) jp.paid = totals.jackpotPaid // what was really credited
    room.jackpot = jackpot
    room.bestTimeMs = totals.best_time_ms
    room.bestBall = totals.best_ball
    round.phase = 'settled'
    round.settlement = { order: round.result, times_ms: round.timesByPlace, staked, returned: totals.returned, jackpot: jp }
    this.emit(room)
  }

  /** Tell the wallet there are payouts to credit; never waits for it and never throws into the round loop. */
  private kickPayouts() {
    try {
      this.opts.onPayouts?.()
    } catch (e) {
      this.log(`payout kick failed: ${e}`)
    }
  }

  private trimRecordings() {
    const keep = new Set<number>()
    for (const r of this.rooms.values()) if (r.round) keep.add(r.round.id)
    for (const id of this.recordings.keys()) {
      if (!keep.has(id) && this.recordings.size > this.rooms.size * 2) this.recordings.delete(id)
    }
  }

  recording(roundId: number) {
    return this.recordings.get(roundId) ?? null
  }

  // ---------- views ----------

  /** What players see of a room. The result and salt only appear once bets are closed. */
  view(room: LiveRoom) {
    const r = room.round
    const revealed = r && r.phase !== 'betting'
    return {
      id: String(room.id), name: room.name, position: room.position, enabled: room.enabled, online: room.online,
      track: room.track, jackpot: room.jackpot, best_time_ms: room.bestTimeMs, best_ball: room.bestBall,
      server_time: Date.now(),
      round: r && {
        id: String(r.id), number: r.number, phase: r.phase, seed: r.seed, order: r.order,
        rules: {
          bet_seconds: r.rules.bet_seconds, countdown_seconds: r.rules.countdown_seconds, result_seconds: r.rules.result_seconds,
          payouts_pct: r.rules.payouts_pct, exact_payouts_pct: r.rules.exact_payouts_pct, chips: r.rules.chips, max_bet_per_round: r.rules.max_bet_per_round, field: r.rules.field,
          jackpot_rate_bp: r.rules.jackpot_rate_bp, track: r.rules.track ?? null,
        },
        opens_at: r.opensAt, closes_at: r.closesAt, race_starts_at: r.raceStartsAt, ends_at: r.endsAt,
        result_hash: r.resultHash, recording_ready: r.recordingReady,
        result: revealed ? r.result : null, salt: revealed ? r.salt : null,
        times_ms: r.phase === 'racing' || r.phase === 'settled' ? r.timesByPlace : null,
        settlement: r.settlement,
      },
    }
  }

  list() {
    return [...this.rooms.values()].sort((a, b) => a.position - b.position || a.id - b.id).map((room) => {
      const v = this.view(room)
      return {
        id: v.id, name: v.name, position: v.position, enabled: v.enabled, online: v.online, track: v.track, jackpot: v.jackpot,
        best_time_ms: v.best_time_ms, phase: v.round?.phase ?? null, round: v.round?.number ?? 0,
        closes_at: v.round?.closes_at ?? null, ends_at: v.round?.ends_at ?? null,
      }
    })
  }

  private emit(room: LiveRoom) {
    this.bus.emit(`room:${room.id}`, this.view(room))
    this.bus.emit('rooms', room.id)
  }

  /** Is this room's round open for bets right now? */
  openRound(roomId: number) {
    const room = this.rooms.get(roomId)
    const r = room?.round
    if (!room || !room.enabled || !r || r.phase !== 'betting' || Date.now() > r.closesAt - BET_GRACE_MS) return null
    return { room, round: r }
  }

  watch(roomId: number, delta: number) {
    const room = this.rooms.get(roomId)
    if (!room) return
    room.online = Math.max(0, room.online + delta)
    this.bus.emit('rooms', room.id)
  }
}
