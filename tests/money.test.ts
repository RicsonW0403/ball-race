// Balances, bets and settlement against a real Postgres: the cases where a mistake would
// create or lose coins.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_COURSES } from '../server/courses.ts'
import { connect, migrate, type Sql } from '../server/db.ts'
import { createStore, type Store } from '../server/store.ts'
import { roundRules, DEFAULT_RULES } from '../server/rules.ts'
import { jackpotShare } from '../server/bets.ts'
import { resultHash, RoomEngine } from '../server/engine.ts'
import { freshDatabase } from './helpers.ts'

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
const LIMIT = 500_000
const bet = (playerId: string, roundId: number, ball: string, amount: number, room = roomId) =>
  store.placeBet({ playerId, roundId, roomId: room, ball, amount, maxPerRound: LIMIT })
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

const balance = async (id: string) => (await store.player(id))!.balance
const ledgerRows = async (id: string) => (await sql`select count(*) as n from race_ledger where player_id = ${id}`)[0].n as number

describe('guest players', () => {
  it('start with the demo balance, recorded in the ledger', async () => {
    const { token, player } = await store.createGuest('Ann', 100_000)
    expect(player.balance).toBe(100_000)
    expect((await store.playerByToken(token))?.id).toBe(player.id)
    expect(await store.playerByToken('nope')).toBeNull()
    const [row] = await store.ledger(player.id, 5)
    expect(row).toMatchObject({ amount: 100_000, balance_after: 100_000, reason: 'signup' })
  })
})

describe('bets', () => {
  it('debit the stake and add up on the same marble', async () => {
    const { player } = await store.createGuest('Bo', 100_000)
    const round = await newRound(1)
    await store.placeBet({ playerId: player.id, roundId: round, roomId, ball: 'moss', amount: 1000, maxPerRound: 500_000 })
    const r = await store.placeBet({ playerId: player.id, roundId: round, roomId, ball: 'moss', amount: 5000, maxPerRound: 500_000 })
    expect(r.balance).toBe(94_000)
    expect(r.bets).toHaveLength(1)
    expect(r.bets[0]).toMatchObject({ ball: 'moss', amount: 6000 })
  })

  it('over the per-round limit leave no trace (the debit rolls back)', async () => {
    const { player } = await store.createGuest('Cy', 100_000)
    const round = await newRound(2)
    const before = await ledgerRows(player.id)
    await expect(store.placeBet({ playerId: player.id, roundId: round, roomId, ball: 'moss', amount: 10_000, maxPerRound: 5_000 })).rejects.toMatchObject({ status: 400 })
    expect(await balance(player.id)).toBe(100_000)
    expect(await ledgerRows(player.id)).toBe(before)
    expect(await store.betsOf(round, player.id)).toHaveLength(0)
  })

  it('beyond the balance are refused', async () => {
    const { player } = await store.createGuest('Di', 1_000)
    const round = await newRound(3)
    await expect(store.placeBet({ playerId: player.id, roundId: round, roomId, ball: 'sol', amount: 5_000, maxPerRound: 500_000 })).rejects.toThrow(/Insufficient/)
    expect(await balance(player.id)).toBe(1_000)
  })

  it('placed at the same moment can never overdraw', async () => {
    const { player } = await store.createGuest('Ed', 10_000)
    const round = await newRound(4)
    const tries = Array.from({ length: 20 }, (_, i) =>
      store.placeBet({ playerId: player.id, roundId: round, roomId, ball: ORDER[i % 7], amount: 1_000, maxPerRound: 500_000 }),
    )
    const results = await Promise.allSettled(tries)
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(10)
    expect(await balance(player.id)).toBe(0)
    const bets = await store.betsOf(round, player.id)
    expect(bets.reduce((s, b) => s + b.amount, 0)).toBe(10_000)
  })

  it('Clear refunds every open stake', async () => {
    const { player } = await store.createGuest('Fi', 100_000)
    const round = await newRound(5)
    await store.placeBet({ playerId: player.id, roundId: round, roomId, ball: 'jam', amount: 1000, maxPerRound: 500_000 })
    await store.placeBet({ playerId: player.id, roundId: round, roomId, ball: 'sol', amount: 5000, maxPerRound: 500_000 })
    expect((await store.clearBets(player.id, round)).balance).toBe(100_000)
    expect(await store.betsOf(round, player.id)).toHaveLength(0)
  })
})

describe('settlement', () => {
  it('pays by place and the jackpot once per backer, and only once', async () => {
    const a = (await store.createGuest('Gil', 100_000)).player
    const b = (await store.createGuest('Hal', 100_000)).player
    const round = await newRound(6)
    for (const ball of ORDER) await store.placeBet({ playerId: a.id, roundId: round, roomId, ball, amount: 1000, maxPerRound: 500_000 })
    // Hal backs the winner twice (two rows can't exist: same marble adds up), and a loser
    await store.placeBet({ playerId: b.id, roundId: round, roomId, ball: 'ember', amount: 1000, maxPerRound: 500_000 })
    await store.placeBet({ playerId: b.id, roundId: round, roomId, ball: 'aurora', amount: 1000, maxPerRound: 500_000 })
    await store.markPhase(round, ['betting'], 'closed')
    await store.markPhase(round, ['closed'], 'racing')
    const input = {
      roundId: round, order: ORDER, payoutsPct: [300, 150, 110], exactPayoutsPct: EXACT, jackpotPool: 1000, jackpotWinner: 'ember', staked: 9000, jackpotAdded: 360,
      room: { id: roomId, jackpot: 20_000, rounds_played: 6, best_time_ms: 40_000, best_ball: 'ember', best_round_id: round, ran: (await store.room(roomId))! },
    }
    const totals = await store.settleRound(input)
    expect(totals).toMatchObject({ returned: 3000 + 1500 + 1100 + 3000, jackpotPaid: 1000, bets: 9 })
    expect(await balance(a.id)).toBe(100_000 - 7000 + 5600 + 500)
    expect(await balance(b.id)).toBe(100_000 - 2000 + 3000 + 500)
    expect(await store.settleRound(input)).toBeNull()
    expect(await balance(a.id)).toBe(100_000 - 7000 + 5600 + 500)
    const room = await store.room(roomId)
    expect(room).toMatchObject({ jackpot: 20_000, best_time_ms: 40_000, best_ball: 'ember', rounds_played: 6 })
  })

  it('shares the jackpot by stake among the Single bets on the winner; what does not divide is not paid', async () => {
    const [a, b, c] = await Promise.all(['Ann', 'Bob', 'Cat'].map(async (n) => (await store.createGuest(n, 100_000)).player.id))
    const jackpots = async (round: number) => Object.fromEntries((await sql`select player_id, amount from race_ledger where round_id = ${round} and reason = 'jackpot'`).map((r) => [r.player_id, r.amount]))
    const one = await newRound(9)
    await bet(a, one, 'ember', 1000)
    await bet(b, one, 'ember', 9000)
    await bet(b, one, 'moss', 5000)
    await bet(c, one, 'ember-riptide', 20_000)
    expect(await settle(one, 9, { jackpotPool: 1000, jackpotWinner: 'ember' })).toMatchObject({ jackpotPaid: 1000 })
    expect(await jackpots(one)).toEqual({ [a]: 100, [b]: 900 })
    expect((await store.round(one))!.jackpot_paid).toBe(1000)
    expect(await balance(a)).toBe(100_000 - 1000 + 3000 + 100)
    expect(await balance(b)).toBe(100_000 - 14_000 + 27_000 + 5500 + 900)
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
    const [a, b, c] = await Promise.all(['Ann', 'Bob', 'Cat'].map(async (n) => (await store.createGuest(n, 100_000)).player.id))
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
      const credited = (await sql`select player_id, amount from race_ledger where round_id = ${id} and reason = 'jackpot' order by amount`).map((r) => [r.player_id, r.amount])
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
    const { player } = await store.createGuest('Ivy', 100_000)
    const round = await newRound(7)
    await store.placeBet({ playerId: player.id, roundId: round, roomId, ball: 'moss', amount: 5000, maxPerRound: 500_000 })
    expect(await store.voidRound(round)).toBe(1)
    expect(await store.voidRound(round)).toBe(0)
    expect(await balance(player.id)).toBe(100_000)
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
    const { player } = await store.createGuest('Jo', 100_000)
    const round = await newRound(20)
    await bet(player.id, round, 'moss-sol', 1000)
    await bet(player.id, round, 'moss-sol', 1000)
    await bet(player.id, round, 'sol-moss', 1000)
    expect(await stakes(round, player.id)).toEqual({ 'moss-sol': 2000, 'sol-moss': 1000 })
  })

  it('pay for the exact sequence, and only single bets share the jackpot', async () => {
    const a = (await store.createGuest('Kit', 100_000)).player
    const b = (await store.createGuest('Lou', 100_000)).player
    const round = await newRound(21)
    for (const ball of ['ember', 'ember-riptide', 'riptide-ember', 'ember-riptide-moss-sol-jam-obsidian-aurora']) await bet(a.id, round, ball, 1000)
    await bet(b.id, round, 'ember-riptide', 1000)
    const totals = await settle(round, 21, { jackpotPool: 500, jackpotWinner: 'ember' })
    expect(totals).toMatchObject({ returned: 3000 + 20_000 + 0 + 4_000_000 + 20_000, jackpotPaid: 500, bets: 5 })
    expect(await balance(a.id)).toBe(100_000 - 4000 + 3000 + 20_000 + 4_000_000 + 500)
    expect(await balance(b.id)).toBe(100_000 - 1000 + 20_000)
    const rows = Object.fromEntries((await store.betsOf(round, a.id)).map((r) => [r.ball, r]))
    expect(rows['ember']).toMatchObject({ place: 1, status: 'won', payout: 3000 })
    expect(rows['ember-riptide']).toMatchObject({ place: null, status: 'won', payout: 20_000 })
    expect(rows['riptide-ember']).toMatchObject({ place: null, status: 'lost', payout: 0 })
  })

  it('Cancel bet and a voided round refund them', async () => {
    const { player } = await store.createGuest('Mia', 100_000)
    const one = await newRound(22)
    await bet(player.id, one, 'moss-sol-jam', 5000)
    expect((await store.clearBets(player.id, one)).balance).toBe(100_000)
    const two = await newRound(23)
    await bet(player.id, two, 'moss-sol-jam', 5000)
    expect(await store.voidRound(two)).toBe(1)
    expect(await balance(player.id)).toBe(100_000)
  })
})

describe('×2', () => {
  it('doubles every stake, once per press', async () => {
    const { player } = await store.createGuest('Nat', 100_000)
    const round = await newRound(30)
    await bet(player.id, round, 'moss', 1000)
    await bet(player.id, round, 'sol-jam', 2000)
    const r = await store.doubleBets({ playerId: player.id, roundId: round, expected: 3000, maxPerRound: LIMIT })
    expect(r.balance).toBe(94_000)
    expect(r.bets.map((b) => [b.ball, b.amount])).toEqual([['moss', 2000], ['sol-jam', 4000]])
    await expect(store.doubleBets({ playerId: player.id, roundId: round, expected: 3000, maxPerRound: LIMIT })).rejects.toMatchObject({ status: 409 })
    expect(await stakes(round, player.id)).toEqual({ moss: 2000, 'sol-jam': 4000 })
    expect(await balance(player.id)).toBe(94_000)
  })

  it('pressed twice at the same moment doubles once', async () => {
    const { player } = await store.createGuest('Ola', 100_000)
    const round = await newRound(31)
    await bet(player.id, round, 'moss', 1000)
    const press = () => store.doubleBets({ playerId: player.id, roundId: round, expected: 1000, maxPerRound: LIMIT })
    const results = await Promise.allSettled([press(), press(), press()])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(await stakes(round, player.id)).toEqual({ moss: 2000 })
    expect(await balance(player.id)).toBe(98_000)
  })

  it('pressed together with Cancel bet never deadlocks or loses coins', async () => {
    const { player } = await store.createGuest('Sue', 100_000)
    for (let i = 0; i < 15; i++) {
      const round = await newRound(100 + i)
      for (const ball of ORDER) await bet(player.id, round, ball, 100)
      const results = await Promise.allSettled([
        store.clearBets(player.id, round),
        store.doubleBets({ playerId: player.id, roundId: round, expected: 700, maxPerRound: LIMIT }),
        store.clearBets(player.id, round),
      ])
      for (const r of results) if (r.status === 'rejected') expect(r.reason.status).toBe(409)
      await store.clearBets(player.id, round)
      expect(await balance(player.id)).toBe(100_000)
    }
  })

  it('pressed while the round is voided never deadlocks or loses coins', async () => {
    const players = await Promise.all(['Tia', 'Uma', 'Vic'].map(async (n) => (await store.createGuest(n, 100_000)).player.id))
    for (let i = 0; i < 12; i++) {
      const round = await newRound(200 + i)
      for (const id of players) for (const ball of ORDER) await bet(id, round, ball, 100)
      const results = await Promise.allSettled([
        ...players.map((id) => store.doubleBets({ playerId: id, roundId: round, expected: 700, maxPerRound: LIMIT })),
        store.voidRound(round),
        ...players.map((id) => store.clearBets(id, round)),
      ])
      for (const r of results) if (r.status === 'rejected') expect([r.reason.status, r.reason.message]).toEqual([409, 'Your bets changed. Try again.'])
      for (const id of players) {
        await store.clearBets(id, round) // whatever a press placed after the void
        expect(await balance(id)).toBe(100_000)
      }
    }
  })

  it('beyond the balance or the limit, or with no bets, changes nothing', async () => {
    const { player } = await store.createGuest('Pam', 5_000)
    const round = await newRound(32)
    await expect(store.doubleBets({ playerId: player.id, roundId: round, expected: 0, maxPerRound: LIMIT })).rejects.toThrow('No bets to double')
    await bet(player.id, round, 'moss', 1000)
    await bet(player.id, round, 'sol', 2000)
    const before = await ledgerRows(player.id)
    await expect(store.doubleBets({ playerId: player.id, roundId: round, expected: 3000, maxPerRound: LIMIT })).rejects.toThrow('Insufficient balance')
    await expect(store.doubleBets({ playerId: player.id, roundId: round, expected: 3000, maxPerRound: 5_999 })).rejects.toThrow(/Bet limit/)
    expect(await stakes(round, player.id)).toEqual({ moss: 1000, sol: 2000 })
    expect(await balance(player.id)).toBe(2_000)
    expect(await ledgerRows(player.id)).toBe(before)
  })
})

describe('Rebet', () => {
  const again = (playerId: string, roundId: number, maxPerRound = LIMIT, room = roomId) => store.repeatBets({ playerId, roundId, roomId: room, maxPerRound })

  it("places the last settled round's bets in that room again", async () => {
    const { player } = await store.createGuest('Quin', 100_000)
    const [other] = await store.addRooms(1, { jackpot: 0 })
    const first = await newRound(40)
    await bet(player.id, first, 'moss', 1000)
    await settle(first, 40)
    const last = await newRound(41)
    await bet(player.id, last, 'aurora', 2000)
    await bet(player.id, last, 'sol-jam', 3000)
    await settle(last, 41)
    const voided = await newRound(42)
    await bet(player.id, voided, 'ember', 4000)
    await store.voidRound(voided)
    const now = await newRound(43)
    expect((await store.lastBets(player.id, roomId, now)).map((b) => [b.ball, b.amount])).toEqual([['aurora', 2000], ['sol-jam', 3000]])
    expect(await store.lastBets(player.id, other.id, now)).toEqual([])
    await expect(again(player.id, now, LIMIT, other.id)).rejects.toThrow('No earlier bets in this room')
    const before = await balance(player.id)
    const r = await again(player.id, now)
    expect(r.balance).toBe(before - 5000)
    expect(r.bets.map((b) => [b.ball, b.amount])).toEqual([['aurora', 2000], ['sol-jam', 3000]])
    await expect(again(player.id, now)).rejects.toThrow('You already have bets in this round')
    expect(await balance(player.id)).toBe(before - 5000)
  })

  it('pressed twice at the same moment places once; unaffordable or over the limit places nothing', async () => {
    const { player } = await store.createGuest('Ray', 10_000)
    const last = await newRound(44)
    await bet(player.id, last, 'aurora', 4000)
    await bet(player.id, last, 'obsidian', 2000)
    await settle(last, 44)
    const now = await newRound(45)
    await expect(again(player.id, now)).rejects.toThrow('Insufficient balance')
    await expect(again(player.id, now, 5_999)).rejects.toThrow(/Bet limit/)
    expect(await stakes(now, player.id)).toEqual({})
    expect(await balance(player.id)).toBe(4_000)
    await sql`update race_players set balance = 12000 where id = ${player.id}`
    const results = await Promise.allSettled([again(player.id, now), again(player.id, now)])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(await stakes(now, player.id)).toEqual({ aurora: 4000, obsidian: 2000 })
    expect(await balance(player.id)).toBe(6_000)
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
      const { player } = await s.createGuest('Uma', 100_000)
      const round = (number: number) => s.createRound({
        room_id: room.id, number, seed: 1, course: room.course, result: ORDER, salt: 'x', result_hash: resultHash(ORDER, 'x'),
        rules: roundRules(DEFAULT_RULES, {}, room.track) as never, opens_at: new Date(), closes_at: new Date(Date.now() + 15_000),
      })
      const place = (roundId: number, ball: string) => s.placeBet({ playerId: player.id, roundId, roomId: room.id, ball, amount: 1000, maxPerRound: LIMIT })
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
        await run('placeBet', () => place(paid, 'sol'))
        await run('doubleBets', () => s.doubleBets({ playerId: player.id, roundId: paid, expected: 1000, maxPerRound: LIMIT }))
        await run('clearBets', () => s.clearBets(player.id, paid))
        await place(paid, 'ember').catch(() => {})
        await s.markPhase(paid, ['betting'], 'closed')
        await s.markPhase(paid, ['closed'], 'racing')
        await run('settleRound', () => s.settleRound({
          roundId: paid, order: ORDER, payoutsPct: [300, 150, 110], exactPayoutsPct: EXACT, jackpotPool: 0, jackpotWinner: null, staked: 1000, jackpotAdded: 40,
          room: { id: room.id, jackpot: 20_040, rounds_played: n, best_time_ms: 19_000, best_ball: 'ember', best_round_id: paid, ran: room },
        }))
        const voided = await round(2 * n)
        await run('repeatBets', () => s.repeatBets({ playerId: player.id, roundId: voided, roomId: room.id, maxPerRound: LIMIT }))
        await run('voidRound', () => s.voidRound(voided))
        return failed
      }
      expect(await everyOperation(1)).toEqual({})
      await own`alter table race_rooms add column extra_test int`
      await own`alter table race_bets add column extra_test int`
      expect(await everyOperation(2)).toEqual({})
      expect((await s.room(room.id))!).toMatchObject({ name: 'Room 2', rounds_played: 2, best_ball: 'ember' })
      expect((await s.player(player.id))!.balance).toBe(100_000 + 2 * (3000 - 1000))
    } finally {
      await own.end()
    }
  })
})
