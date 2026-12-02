// The room engine against a real Postgres and the real race simulation (npm test builds it):
// only one engine runs rooms on a database, stopping refunds the round it had open, and rooms run their
// own course.

import { afterAll, beforeAll, expect, it } from 'vitest'
import { join } from 'node:path'
import { DEFAULT_COURSES } from '../server/courses.ts'
import { connect, migrate, type Sql } from '../server/db.ts'
import { RoomEngine, startEngine } from '../server/engine.ts'
import { createStore, type Store } from '../server/store.ts'
import { freshDatabase, root } from './helpers.ts'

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
  const { player } = await store.createGuest('Rae', 100_000)
  await store.placeBet({ playerId: player.id, roundId: open.round.id, roomId: room.id, ball: 'moss', amount: 5_000, maxPerRound: 500_000 })
  expect((await store.player(player.id))!.balance).toBe(95_000)

  // a second server on the same database waits instead of running the same rooms
  const b = new RoomEngine({ store, simDir, initialRooms: 1, workers: 1, log: () => {} })
  const bStarted = b.start()
  await until(() => b.state === 'waiting')

  await a.stop()
  expect((await store.round(open.round.id))!.phase).toBe('void')
  expect((await store.player(player.id))!.balance).toBe(100_000)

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
