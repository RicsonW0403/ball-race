// Balances, bets and settlement against a real Postgres: the cases where a mistake would
// create or lose coins.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { connect, migrate, type Sql } from '../server/db.ts'
import { createStore, type Store } from '../server/store.ts'
import { roundRules, DEFAULT_RULES } from '../server/rules.ts'
import { resultHash } from '../server/engine.ts'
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

async function newRound(number: number) {
  const now = Date.now()
  return store.createRound({
    room_id: roomId, number, seed: 1, course: ['spiral'], result: ORDER, salt: 'x', result_hash: resultHash(ORDER, 'x'),
    rules: roundRules(DEFAULT_RULES, {}, 'long') as never, opens_at: new Date(now), closes_at: new Date(now + 15_000),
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
      roundId: round, order: ORDER, payoutsPct: [300, 150, 110], jackpotShare: 500, jackpotWinner: 'ember', staked: 9000, jackpotAdded: 360,
      room: { id: roomId, jackpot: 20_000, rounds_played: 6, best_time_ms: 40_000, best_ball: 'ember', best_round_id: round },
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
