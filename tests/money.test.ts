// Bets and settlement against a real Postgres: the cases where a mistake would create or lose coins.
// The wallet is the platform's: what a settlement owes a player is their race_payouts rows (the credits are tested in payouts.test.ts).
// Bets here are seeded rows without slips, so a void owes nothing (payouts.test.ts voids real slips).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_COURSES } from '../server/courses.ts'
import { connect, migrate, type Sql } from '../server/db.ts'
import { createStore, type Store } from '../server/store.ts'
import { roundRules, DEFAULT_RULES } from '../server/rules.ts'
import { jackpotShare } from '../server/bets.ts'
import { resultHash, RoomEngine } from '../server/engine.ts'
import { freshDatabase, seedBet, seedPlayer } from './helpers.ts'

let sql: Sql
let store: Store
let roomId: number

beforeAll(async () => {
  sql = connect(await freshDatabase())
  await migrate(sql)
  store = createStore(sql)
  ;[{ id: roomId }] = await store.addRooms(1, { jackpot: 20_000 })
})
afterAll(() => sql.end())

const ORDER = ['ember', 'riptide', 'moss', 'sol', 'jam', 'obsidian', 'aurora']

async function newRound(number: number, room = roomId) {
  const now = Date.now()
  return store.createRound({
    room_id: room, number, seed: 1, course: ['spiral'], result: ORDER, salt: 'x', result_hash: resultHash(ORDER, 'x'),
    rules: roundRules(DEFAULT_RULES, {}, 'long') as never, opens_at: new Date(now), closes_at: new Date(now + 15_000),
  })
}

const EXACT = [2000, 10100, 36300, 99900, 200000, 400000]
const bet = (playerId: string, roundId: number, ball: string, amount: number, room = roomId) =>
  seedBet(sql, { playerId, roundId, roomId: room, ball, amount })
const stakes = async (roundId: number, playerId: string) => Object.fromEntries((await store.betsOf(roundId, playerId)).map((b) => [b.ball, b.amount]))
/** Play a round to the end with ORDER as the result. */
async function settle(round: number, number: number, extra: object = {}) {
  await store.markPhase(round, ['betting'], 'closed')
  await store.markPhase(round, ['closed'], 'racing')
  return store.settleRound({
    roundId: round, order: ORDER, payoutsPct: [300, 150, 110], exactPayoutsPct: EXACT, jackpotPool: 0, jackpotWinner: null, staked: 0, jackpotAdded: 0,
    room: { id: roomId, jackpot: 20_000, rounds_played: number, best_time_ms: null, best_ball: null, best_round_id: null, ran: (await store.room(roomId))! }, ...extra,
  })
}

/** What the player is owed from settlement (their race_payouts rows): the wallet worker credits it (payouts.test.ts). */
const owed = async (id: string): Promise<number> => Number((await sql`select coalesce(sum(amount), 0) as n from race_payouts where player_id = ${id}`)[0].n)

describe('settlement', () => {
  it('pays by place and the jackpot once per backer, and only once', async () => {
    const a = { id: await seedPlayer(sql, 'Gil') }
    const b = { id: await seedPlayer(sql, 'Hal') }
    const round = await newRound(6)
    for (const ball of ORDER) await bet(a.id, round, ball, 1000)
    // Hal backs the winner twice (two rows can't exist: same marble adds up), and a loser
    await bet(b.id, round, 'ember', 1000)
    await bet(b.id, round, 'aurora', 1000)
    await store.markPhase(round, ['betting'], 'closed')
    await store.markPhase(round, ['closed'], 'racing')
    const input = {
      roundId: round, order: ORDER, payoutsPct: [300, 150, 110], exactPayoutsPct: EXACT, jackpotPool: 1000, jackpotWinner: 'ember', staked: 9000, jackpotAdded: 360,
      room: { id: roomId, jackpot: 20_000, rounds_played: 6, best_time_ms: 40_000, best_ball: 'ember', best_round_id: round, ran: (await store.room(roomId))! },
    }
    const totals = await store.settleRound(input)
    expect(totals).toMatchObject({ returned: 3000 + 1500 + 1100 + 3000, jackpotPaid: 1000, bets: 9 })
    expect(await owed(a.id)).toBe(5600 + 500)
    expect(await owed(b.id)).toBe(3000 + 500)
    expect(await store.settleRound(input)).toBeNull()
    expect(await owed(a.id)).toBe(5600 + 500)
    const room = await store.room(roomId)
    expect(room).toMatchObject({ jackpot: 20_000, best_time_ms: 40_000, best_ball: 'ember', rounds_played: 6 })
  })

  it('shares the jackpot by stake among the Single bets on the winner; what does not divide is not paid', async () => {
    const [a, b, c] = await Promise.all(['Ann', 'Bob', 'Cat'].map(async (n) => await seedPlayer(sql, n)))
    const jackpots = async (round: number) => Object.fromEntries((await sql`select player_id, amount from race_payouts where round_id = ${round} and kind = 'jackpot'`).map((r) => [r.player_id, r.amount]))
    const one = await newRound(9)
    await bet(a, one, 'ember', 1000)
    await bet(b, one, 'ember', 9000)
    await bet(b, one, 'moss', 5000)
    await bet(c, one, 'ember-riptide', 20_000)
    expect(await settle(one, 9, { jackpotPool: 1000, jackpotWinner: 'ember' })).toMatchObject({ jackpotPaid: 1000 })
    expect(await jackpots(one)).toEqual({ [a]: 100, [b]: 900 })
    expect((await store.round(one))!.jackpot_paid).toBe(1000)
    expect(await owed(a)).toBe(3000 + 100)
    expect(await owed(b)).toBe(27_000 + 5500 + 900)
    const two = await newRound(10)
    for (const id of [a, b, c]) await bet(id, two, 'ember', 1000)
    expect(await settle(two, 10, { jackpotPool: 100, jackpotWinner: 'ember' })).toMatchObject({ jackpotPaid: 99 })
    expect(await jackpots(two)).toEqual({ [a]: 33, [b]: 33, [c]: 33 })
    // too small a pool for anyone: nothing is paid, and no empty ledger rows
    const three = await newRound(11)
    for (const id of [a, b, c]) await bet(id, three, 'ember', 1000)
    expect(await settle(three, 11, { jackpotPool: 2, jackpotWinner: 'ember' })).toMatchObject({ jackpotPaid: 0 })
    expect(await jackpots(three)).toEqual({})
  })

  it('the engine publishes what it paid, and leaves the rest in the room', async () => {
    const [a, b, c] = await Promise.all(['Ann', 'Bob', 'Cat'].map(async (n) => await seedPlayer(sql, n)))
    const engine = new RoomEngine({ store, simDir: '', log: () => {} }) // not started: only its settling is used
    /** Bet, then settle as the engine does, with `pool` (stakes included) in the jackpot and a record to beat. */
    const play = async (pool: number, jackpotBase: number, bets: [string, string, number][]) => {
      const [room] = await store.addRooms(1, { jackpot: 0 })
      const id = await newRound(1, room.id)
      for (const [player, ball, amount] of bets) await bet(player, id, ball, amount, room.id)
      const staked = bets.reduce((s, [, , amount]) => s + amount, 0)
      await sql`update race_rooms set best_time_ms = 20000, best_ball = 'sol', jackpot = ${pool - Math.floor(staked * 0.04)} where id = ${room.id}`
      await store.markPhase(id, ['betting'], 'closed')
      await store.markPhase(id, ['closed'], 'racing')
      const live = { id: room.id, round: null }
      const round = { id, number: 1, phase: 'racing', order: room.course, rules: { ...roundRules(DEFAULT_RULES, {}, room.track as never), jackpot_base: jackpotBase }, result: ORDER, timesByPlace: [19_000], settlement: null as any }
      await (engine as any).settle(live, round)
      const credited = (await sql`select player_id, amount from race_payouts where round_id = ${id} and kind = 'jackpot' order by amount`).map((r) => [r.player_id, r.amount])
      return { id, jp: round.settlement.jackpot, credited, left: (await store.room(room.id))!.jackpot, paid: (await store.round(id))!.jackpot_paid }
    }
    const bets: [string, string, number][] = [[a, 'ember', 1000], [b, 'ember', 2000], [a, 'moss', 1000], [c, 'ember-riptide', 5000]]
    const r = await play(20_000, 5000, bets)
    expect(r.jp).toEqual({ paid: 19_999, pool: 20_000, total: 3000, backers: 2, time_ms: 19_000, prev_ms: 20_000 })
    expect(r).toMatchObject({ credited: [[a, 6666], [b, 13_333]], paid: 19_999, left: 5000 + 1 })
    // a player's own share, worked out from what is published, is what they got
    expect([1000, 2000].map((stake) => jackpotShare(r.jp.pool, stake, r.jp.total))).toEqual([6666, 13_333])
    // nobody backed the winner, or the jackpot is empty: it rolls over
    const rolled = { paid: 0, time_ms: 19_000, prev_ms: 20_000 }
    const none = await play(20_000, 5000, [[a, 'moss', 1000], [c, 'ember-riptide', 5000]])
    expect(none).toMatchObject({ jp: { ...rolled, rolled: 20_000 }, credited: [], paid: 0, left: 20_000 })
    const empty = await play(1, 0, [[a, 'ember', 10], [b, 'ember', 10]])
    expect(empty).toMatchObject({ jp: { ...rolled, rolled: 1 }, credited: [], paid: 0, left: 1 })
  })

  it('a record is not saved once the room runs another course, even when that changes while the round settles', async () => {
    const [room] = await store.addRooms(1, { jackpot: 20_000 })
    const number = room.rounds_played + 1
    const play = async (ran: { track: string; course: string[] }, best_time_ms: number) => {
      const round = await newRound(number, room.id)
      return settle(round, number, { room: { id: room.id, jackpot: 21_000, rounds_played: number, best_time_ms, best_ball: 'ember', best_round_id: round, ran } })
    }
    expect(await play(room, 19_000)).toMatchObject({ best_time_ms: 19_000, best_ball: 'ember' })
    expect(await store.room(room.id)).toMatchObject({ best_time_ms: 19_000, jackpot: 21_000 })
    // the admin saves between the engine's read of the room and this write
    const course = DEFAULT_COURSES[room.track].find((c) => c.join() !== room.course.join())!
    await store.updateRoom(room.id, { course })
    expect(await play(room, 18_000)).toMatchObject({ best_time_ms: null, best_ball: null })
    expect(await store.room(room.id)).toMatchObject({ best_time_ms: null, best_ball: null, best_round_id: null, rounds_played: number, jackpot: 21_000 })
  })

  it('a voided round refunds open bets once and can no longer settle', async () => {
    const player = { id: await seedPlayer(sql, 'Ivy') }
    const round = await newRound(7)
    await bet(player.id, round, 'moss', 5000)
    expect(await store.voidRound(round)).toBe(1)
    expect(await store.voidRound(round)).toBe(0)
    expect(await owed(player.id)).toBe(0)
    expect(await store.markPhase(round, ['betting'], 'closed')).toBe(false)
  })

  it('unfinished rounds are listed for voiding on start', async () => {
    const round = await newRound(8)
    expect((await store.unfinishedRounds()).map((r) => r.id)).toContain(round)
    await store.voidRound(round)
    expect((await store.unfinishedRounds()).map((r) => r.id)).not.toContain(round)
  })
})

describe('correct result bets', () => {
  it('the same sequence adds up; a different order is a different bet', async () => {
    const player = { id: await seedPlayer(sql, 'Jo') }
    const round = await newRound(20)
    await bet(player.id, round, 'moss-sol', 1000)
    await bet(player.id, round, 'moss-sol', 1000)
    await bet(player.id, round, 'sol-moss', 1000)
    expect(await stakes(round, player.id)).toEqual({ 'moss-sol': 2000, 'sol-moss': 1000 })
  })

  it('pay for the exact sequence, and only single bets share the jackpot', async () => {
    const a = { id: await seedPlayer(sql, 'Kit') }
    const b = { id: await seedPlayer(sql, 'Lou') }
    const round = await newRound(21)
    for (const ball of ['ember', 'ember-riptide', 'riptide-ember', 'ember-riptide-moss-sol-jam-obsidian-aurora']) await bet(a.id, round, ball, 1000)
    await bet(b.id, round, 'ember-riptide', 1000)
    const totals = await settle(round, 21, { jackpotPool: 500, jackpotWinner: 'ember' })
    expect(totals).toMatchObject({ returned: 3000 + 20_000 + 0 + 4_000_000 + 20_000, jackpotPaid: 500, bets: 5 })
    expect(await owed(a.id)).toBe(3000 + 20_000 + 4_000_000 + 500)
    expect(await owed(b.id)).toBe(20_000)
    const rows = Object.fromEntries((await store.betsOf(round, a.id)).map((r) => [r.ball, r]))
    expect(rows['ember']).toMatchObject({ place: 1, status: 'won', payout: 3000 })
    expect(rows['ember-riptide']).toMatchObject({ place: null, status: 'won', payout: 20_000 })
    expect(rows['riptide-ember']).toMatchObject({ place: null, status: 'lost', payout: 0 })
  })

  it('a voided round refunds them', async () => {
    const player = { id: await seedPlayer(sql, 'Mia') }
    const two = await newRound(23)
    await bet(player.id, two, 'moss-sol-jam', 5000)
    expect(await store.voidRound(two)).toBe(1)
    expect(await owed(player.id)).toBe(0)
  })
})

describe('a column a later deploy adds', () => {
  // postgres.js prepares statements; a column added while this version runs changes what `select *` returns, and
  // inside a transaction the failed statement can't be retried, so a round would be voided instead of paid.
  it('does not break the statements run inside transactions', async () => {
    const own = connect(await freshDatabase(), { max: 1 }) // one connection: the second time, every statement is already prepared on it
    try {
      await migrate(own)
      const s = createStore(own)
      const [room] = await s.addRooms(1, { jackpot: 20_000 })
      const player = { id: await seedPlayer(own, 'Uma') }
      const round = (number: number) => s.createRound({
        room_id: room.id, number, seed: 1, course: room.course, result: ORDER, salt: 'x', result_hash: resultHash(ORDER, 'x'),
        rules: roundRules(DEFAULT_RULES, {}, room.track) as never, opens_at: new Date(), closes_at: new Date(Date.now() + 15_000),
      })
      const place = (roundId: number, ball: string) => seedBet(own, { playerId: player.id, roundId, roomId: room.id, ball, amount: 1000 })
      /** Every store operation that runs in a transaction, once; returns the ones that failed. */
      const everyOperation = async (n: number) => {
        const failed: Record<string, string> = {}
        const run = async (name: string, fn: () => Promise<unknown>) => {
          try { if ((await fn()) === null) throw new Error('returned null') } catch (e) { failed[name] = (e as Error).message }
        }
        await run('addRooms', () => s.addRooms(1, { jackpot: 0 }))
        await run('updateRoom', () => s.updateRoom(room.id, { name: `Room ${n}` }))
        await run('clearOtherCourseRecords', () => s.clearOtherCourseRecords())
        const paid = await round(2 * n - 1)
        await place(paid, 'ember')
        await s.markPhase(paid, ['betting'], 'closed')
        await s.markPhase(paid, ['closed'], 'racing')
        await run('settleRound', () => s.settleRound({
          roundId: paid, order: ORDER, payoutsPct: [300, 150, 110], exactPayoutsPct: EXACT, jackpotPool: 0, jackpotWinner: null, staked: 1000, jackpotAdded: 40,
          room: { id: room.id, jackpot: 20_040, rounds_played: n, best_time_ms: 19_000, best_ball: 'ember', best_round_id: paid, ran: room },
        }))
        const voided = await round(2 * n)
        await place(voided, 'moss')
        await run('voidRound', () => s.voidRound(voided))
        return failed
      }
      expect(await everyOperation(1)).toEqual({})
      await own`alter table race_rooms add column extra_test int`
      await own`alter table race_bets add column extra_test int`
      expect(await everyOperation(2)).toEqual({})
      expect((await s.room(room.id))!).toMatchObject({ name: 'Room 2', rounds_played: 2, best_ball: 'ember' })
    } finally {
      await own.end()
    }
  })
})
