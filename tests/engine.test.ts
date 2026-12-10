// The room engine against a real Postgres and the real race simulation (npm test builds it):
// only one engine runs rooms on a database, stopping refunds the round it had open, and rooms run their
// own course.

import { afterAll, beforeAll, expect, it } from 'vitest'
import { join } from 'node:path'
import { DEFAULT_COURSES, defaultCourse } from '../server/courses.ts'
import { connect, migrate, type Sql } from '../server/db.ts'
import { RoomEngine, startEngine } from '../server/engine.ts'
import { ROLL_SECONDS } from '../server/roll.ts'
import { createStore, type Room, type Store } from '../server/store.ts'
import { freshDatabase, root, seedPlayer } from './helpers.ts'

let sql: Sql
let store: Store
const simDir = join(root, 'server', 'sim')

beforeAll(async () => {
  sql = connect(await freshDatabase())
  await migrate(sql)
  store = createStore(sql)
})
afterAll(() => sql.end())

async function until(check: () => boolean | Promise<boolean>, ms = 20_000) {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 100))
  }
}

it('one engine per database; stopping voids and refunds the open round, then the next engine takes over', async () => {
  const a = await startEngine({ store, simDir, initialRooms: 1, workers: 1, log: () => {} })
  await until(() => a.running && [...a.rooms.values()][0]?.round?.phase === 'betting')
  const room = [...a.rooms.values()][0]
  const open = a.openRound(room.id)!
  // the round runs the room's track: its course has the slow zone and boost pads, and the players see the track
  expect(room.track).toBe('short')
  expect(open.round.rules.track).toBe('short')
  expect(open.round.order).toEqual((await store.room(room.id))!.course)
  expect(open.round.order.filter((k) => k === 'slow')).toHaveLength(1)
  expect(a.view(room).round?.rules.track).toBe('short')
  // its race was simulated before the round opened, and the whole race finishes inside the Short window
  expect(open.round.recordingReady).toBe(true)
  const times = open.round.timesByPlace!
  expect(times.every((t) => t !== null && t >= 15_000 && t <= 30_000)).toBe(true)
  expect(open.round.durationMs).toBeLessThanOrEqual(30_000)
  const player = await seedPlayer(sql, 'Rae')
  const { id: slipId } = await store.createSlip({ playerId: player, roomId: room.id, roundId: open.round.id, key: 'engine-void-1', bets: [{ ball: 'moss', amount: 5_000 }], total: 5_000, maxPerRound: 1_000_000 })
  expect(await store.finishSlip(slipId)).toBe('confirmed') // as the wallet leaves it after the debit

  // a second server on the same database waits instead of running the same rooms
  const b = new RoomEngine({ store, simDir, initialRooms: 1, workers: 1, log: () => {} })
  const bStarted = b.start()
  await until(() => b.state === 'waiting')

  await a.stop()
  expect((await store.round(open.round.id))!.phase).toBe('void')
  expect((await store.betsOf(open.round.id, player))[0]).toMatchObject({ status: 'refunded', amount: 5_000 })
  const [{ ref: slipRef }] = await sql<{ ref: string }[]>`select ref from race_stakes where id = ${slipId}`
  expect(await sql`select tx_id, kind, amount, status, ref from race_payouts where player_id = ${player}`).toEqual([
    expect.objectContaining({ tx_id: `void:${slipRef}`, kind: 'void', amount: 5_000, status: 'pending', ref: `void round ${open.round.id}` }),
  ])

  await until(() => b.running)
  await bStarted
  await until(() => [...b.rooms.values()][0]?.round?.phase === 'betting')
  expect([...b.rooms.values()][0].round!.id).not.toBe(open.round.id)
  await b.stop()
  expect((await store.unfinishedRounds()).length).toBe(0)
}, 60_000)

/** What the engine has prepared for a room's next round (private: nothing public shows it). */
type Prepared = { track: string; order: string[] } | null
const preparedOf = (e: RoomEngine) => (e as unknown as { prepared: Map<number, Promise<Prepared>> }).prepared

it('a room runs its course; a new one starts with the next round, and a finish on the old one sets no record', async () => {
  const [a, b, c] = DEFAULT_COURSES.short
  const [room] = await store.addRooms(1, { name: 'Courses', jackpot: 20_000, enabled: false })
  await sql`update race_rooms set enabled = (id = ${room.id})` // only this room, so its simulations don't wait
  await store.updateRoom(room.id, { track: 'short', course: a, overrides: { bet_seconds: 5, countdown_seconds: 1, result_seconds: 3 } })
  const engine = await startEngine({ store, simDir, initialRooms: 0, workers: 2, log: () => {} })
  const live = () => engine.rooms.get(room.id)?.round
  /** Wait for a round to open, and have its race end at once. */
  const opened = async (number: number) => {
    await until(() => live()?.number === number && live()!.phase === 'betting')
    const round = live()!
    round.durationMs = 200
    return round
  }
  const settled = (round: { phase: string }) => until(() => round.phase === 'settled')
  try {
    // round 1 runs the room's course and sets the first record on it
    const r1 = await opened(1)
    expect(r1.order).toEqual(a)
    expect((await store.round(r1.id))!.course).toEqual(a)
    await settled(r1)
    expect((await store.room(room.id))!.best_time_ms).toBe(r1.timesByPlace![0])

    // the course changes while round 2 plays: it keeps its own, and the race prepared for round 3 is replaced
    const r2 = await opened(2)
    expect(r2.order).toEqual(a)
    expect(await preparedOf(engine).get(room.id)).toMatchObject({ order: a })
    await store.updateRoom(room.id, { course: b })
    expect(r2.phase).not.toBe('settled')
    await engine.refresh()
    expect(await preparedOf(engine).get(room.id)).toMatchObject({ order: b })
    expect(r2.order).toEqual(a)
    expect(engine.view(engine.rooms.get(room.id)!).round!.order).toEqual(a)
    await settled(r2)
    expect(await store.room(room.id)).toMatchObject({ course: b, best_time_ms: null, best_ball: null, best_round_id: null })
    expect(engine.rooms.get(room.id)!.bestTimeMs).toBeNull()
    expect(r2.settlement!.jackpot).toBeNull()

    // the course changes while round 4's race, prepared on the old one, is still being waited for
    const r3 = await opened(3)
    expect(r3.order).toEqual(b)
    const old = preparedOf(engine).get(room.id)!
    preparedOf(engine).set(room.id, old.then(async (race) => {
      await until(() => r3.phase === 'settled')
      await store.updateRoom(room.id, { course: c })
      return race
    }))
    const r4 = await opened(4)
    expect(r4.order).toEqual(c)

    // a new track, with a stored course that fits no track: the next round runs the track's default
    await store.updateRoom(room.id, { track: 'medium' })
    await sql`update race_rooms set course = '["gone"]' where id = ${room.id}`
    await engine.refresh()
    const medium = (await store.room(room.id))!.course
    expect(await preparedOf(engine).get(room.id)).toMatchObject({ track: 'medium', order: medium })
    expect(r4.order).toEqual(c)
    await settled(r4)
    expect((await store.room(room.id))!.best_time_ms).toBeNull()
    const r5 = await opened(5)
    expect(r5).toMatchObject({ order: medium, rules: { track: 'medium' } })
  } finally {
    await engine.stop()
  }
}, 180_000)

it('the race starts ROLL_SECONDS + countdown after bets close: the marbles roll into their places in between', async () => {
  const [room] = await store.addRooms(1, { name: 'Roll', jackpot: 20_000, enabled: false })
  await sql`update race_rooms set enabled = (id = ${room.id})` // only this room, so its simulations don't wait
  await store.updateRoom(room.id, { track: 'short', course: DEFAULT_COURSES.short[0], overrides: { bet_seconds: 5, countdown_seconds: 2, result_seconds: 3 } })
  const engine = await startEngine({ store, simDir, initialRooms: 0, workers: 2, log: () => {} })
  try {
    await until(() => engine.rooms.get(room.id)?.round?.phase === 'betting')
    const round = engine.rooms.get(room.id)!.round!
    round.durationMs = 200
    await until(() => round.raceStartsAt !== null)
    expect(ROLL_SECONDS).toBe(5)
    // bets close on time here: the race starts the roll slot and the countdown after they do (and no more than a moment
    // later, for the time it took to close them)
    const after = round.raceStartsAt! - round.closesAt
    expect(after).toBeGreaterThanOrEqual((ROLL_SECONDS + 2) * 1000)
    expect(after).toBeLessThan((ROLL_SECONDS + 2) * 1000 + 500)
    // as the players are told, and as it is kept
    const view = engine.view(engine.rooms.get(room.id)!).round!
    expect(view.race_starts_at! - view.closes_at).toBe(after)
    expect((await store.round(round.id))!.race_starts_at!.getTime()).toBe(round.raceStartsAt)
  } finally {
    await engine.stop()
  }
}, 60_000)

/** Give a room a record and a jackpot; with a course, the record was set by a round that ran it. Returns the record. */
async function setRecord(room: Room, course: string[] | null, roundId: number | null = null) {
  if (course) {
    roundId = await store.createRound({
      room_id: room.id, number: 1, seed: 1, course, result: [], salt: 's', result_hash: 'h', rules: {}, opens_at: new Date(), closes_at: new Date(),
    })
    await store.markPhase(roundId, ['betting'], 'settled')
  }
  const record = { best_time_ms: 15_500, best_ball: 'moss', best_round_id: roundId, jackpot: 55_000 }
  await sql`update race_rooms set ${sql(record)} where id = ${room.id}`
  return record
}

it('a record set on another course is cleared when the engine starts: the old server was still playing after the migration', async () => {
  await sql`update race_rooms set enabled = false` // no rounds: only the start matters
  const [other, own, noRound, goneRound, fallback, gone, unfilled] = await store.addRooms(7, { jackpot: 20_000, enabled: false })
  const NO_RECORD = { best_time_ms: null, best_ball: null, best_round_id: null, jackpot: 55_000 }
  const logs: string[] = []
  // the old server holds the engine lock while the new one has migrated and waits
  const old = await sql.reserve()
  await old`select pg_advisory_lock(hashtext('race_engine'))`
  await migrate(sql)
  const engine = new RoomEngine({ store, simDir, initialRooms: 0, workers: 1, log: (m) => logs.push(m) })
  const started = engine.start()
  try {
    await until(() => engine.state === 'waiting')
    // rounds the old server settles now save "first" records
    await setRecord(other, DEFAULT_COURSES[other.track].find((c) => c.join() !== other.course.join())!)
    const kept = [
      [own, await setRecord(own, own.course)],
      [noRound, await setRecord(noRound, null)],
      [goneRound, await setRecord(goneRound, null, 999_999_999)],
      // a stored course that no longer fits: the room runs its default, so that's what a record is judged by
      [fallback, await setRecord(fallback, defaultCourse(fallback.track, fallback.position))],
    ] as const
    await setRecord(gone, ['gone', 'slow'])
    await sql`update race_rooms set course = '["gone", "slow"]' where id in ${sql([fallback.id, gone.id])}`
    // a room the old server added has no course until the next migration
    await setRecord(unfilled, ['slow', 'snake', 'boost'])
    await sql`update race_rooms set course = null where id = ${unfilled.id}`
    expect(await store.room(other.id)).toMatchObject({ best_time_ms: 15_500 })

    await old`select pg_advisory_unlock(hashtext('race_engine'))`
    await started
    expect(engine.running).toBe(true)
    for (const room of [other, gone, unfilled]) {
      expect(await store.room(room.id), room.name).toMatchObject(NO_RECORD)
      expect(engine.rooms.get(room.id)!.bestTimeMs).toBeNull()
    }
    for (const [room, record] of kept) {
      expect(await store.room(room.id), room.name).toMatchObject(record)
      expect(engine.rooms.get(room.id)!.bestTimeMs).toBe(15_500)
    }
    expect(logs.filter((m) => m.includes('set on another course'))).toEqual([expect.stringContaining(`${other.name}, ${gone.name}, ${unfilled.name}`)])
  } finally {
    await old`select pg_advisory_unlock_all()`
    old.release()
    await engine.stop()
  }
}, 30_000)

it('a course update clears every Best Run record once when it goes live, and a record set after it survives later starts', async () => {
  await sql`update race_rooms set enabled = false`
  const rooms = await store.addRooms(3, { jackpot: 20_000, enabled: false })
  expect(rooms.map((r) => r.track).sort()).toEqual(['long', 'medium', 'short'])
  const ids = sql(rooms.map((r) => r.id))
  const NO_RECORD = { best_time_ms: null, best_ball: null, best_round_id: null, jackpot: 55_000 }
  // rooms from before the update, with records set by the old server's rounds (which carry no version)
  for (const room of rooms) await setRecord(room, room.course)
  await sql`update race_rounds set course_version = null where id in (select best_round_id from race_rooms where id in ${ids})`
  await sql`update race_rooms set course_version = null where id in ${ids}`
  await migrate(sql)
  for (const room of rooms) expect(await store.room(room.id), room.name).toMatchObject(NO_RECORD)
  // records set on the new courses stay, through the next start's migration and engine start
  const records = new Map<number, object>()
  for (const room of rooms) records.set(room.id, await setRecord(room, room.course))
  await migrate(sql)
  const engine = await startEngine({ store, simDir, initialRooms: 0, workers: 1, log: () => {} })
  try {
    await until(() => engine.running)
    for (const room of rooms) {
      expect(await store.room(room.id), room.name).toMatchObject(records.get(room.id)!)
      expect(engine.rooms.get(room.id)!.bestTimeMs).toBe(15_500)
    }
  } finally {
    await engine.stop()
  }
}, 30_000)

it('a record an older server sets after the course update is cleared when the engine starts; one from this server stays', async () => {
  await sql`update race_rooms set enabled = false`
  const [none, older, current] = await store.addRooms(3, { jackpot: 20_000, enabled: false })
  const NO_RECORD = { best_time_ms: null, best_ball: null, best_round_id: null, jackpot: 55_000 }
  const logs: string[] = []
  // the old server holds the engine lock while the new one has migrated and waits
  const old = await sql.reserve()
  await old`select pg_advisory_lock(hashtext('race_engine'))`
  await migrate(sql)
  const engine = new RoomEngine({ store, simDir, initialRooms: 0, workers: 1, log: (m) => logs.push(m) })
  const started = engine.start()
  try {
    await until(() => engine.state === 'waiting')
    // rounds the old server settles now: the same course, on the old geometry (no version, or an older one)
    for (const [room, version] of [[none, null], [older, 1]] as const) {
      const { best_round_id } = await setRecord(room, room.course)
      await sql`update race_rounds set course_version = ${version} where id = ${best_round_id}`
    }
    const kept = await setRecord(current, current.course)
    expect(await store.room(none.id)).toMatchObject({ best_time_ms: 15_500 })

    await old`select pg_advisory_unlock(hashtext('race_engine'))`
    await started
    for (const room of [none, older]) {
      expect(await store.room(room.id), room.name).toMatchObject(NO_RECORD)
      expect(engine.rooms.get(room.id)!.bestTimeMs).toBeNull()
    }
    expect(await store.room(current.id)).toMatchObject(kept)
    expect(engine.rooms.get(current.id)!.bestTimeMs).toBe(15_500)
    expect(logs.filter((m) => m.includes('cleared Best Run records'))).toEqual([expect.stringContaining(`${none.name}, ${older.name}`)])
  } finally {
    await old`select pg_advisory_unlock_all()`
    old.release()
    await engine.stop()
  }
}, 30_000)

it('the engine starts even when those records can not be checked', async () => {
  await sql`update race_rooms set enabled = false`
  const logs: string[] = []
  const failing = { ...store, clearOtherCourseRecords: () => Promise.reject(new Error('no such luck')) }
  const engine = await startEngine({ store: failing, simDir, initialRooms: 0, workers: 1, log: (m) => logs.push(m) })
  try {
    await until(() => engine.running)
    expect(engine.rooms.size).toBeGreaterThan(0)
    expect(logs.some((m) => m.includes('no such luck'))).toBe(true)
  } finally {
    await engine.stop()
  }
}, 30_000)
