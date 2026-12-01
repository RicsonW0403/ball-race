// The room engine against a real Postgres and the real race simulation (npm test builds it):
// only one engine runs rooms on a database, and stopping refunds the round it had open.

import { afterAll, beforeAll, expect, it } from 'vitest'
import { join } from 'node:path'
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
