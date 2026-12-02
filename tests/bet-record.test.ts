// A player's record of their bets (GET /api/game/me/bets): what they staked, where the marbles finished and what
// came back. The finishing order is stored when a round opens, so nothing of it may show before the round is settled.

import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { connect, migrate, type Sql } from '../server/db.ts'
import { resultHash } from '../server/engine.ts'
import { DEFAULT_RULES, roundRules } from '../server/rules.ts'
import { createStore, type Store } from '../server/store.ts'
import { client, freshDatabase, startServer } from './helpers.ts'

const ORDER = ['ember', 'riptide', 'moss', 'sol', 'jam', 'obsidian', 'aurora']
const TIMES = [41_237, 42_348, 43_459, 44_561, 45_672, 46_783, 47_894]
const OPENS = new Date('2026-12-02T08:30:00Z')
let sql: Sql
let store: Store
let srv: Awaited<ReturnType<typeof startServer>>
let rooms: { id: number; name: string }[]
let headers: Record<string, string>
let playerId: string
let number = 0

const get = (query = '', h = headers) => client(srv.base).call('GET', `/api/game/me/bets${query}`, undefined, h)
/** The whole answer as it is sent. */
const raw = async () => (await fetch(`${srv.base}/api/game/me/bets`, { headers })).text()
const record = async (query = '', h = headers) => {
  const r = await get(query, h)
  expect(r.status).toBe(200)
  return r.json as { rounds: any[]; more: boolean }
}

async function newRound(room = rooms[0]) {
  return store.createRound({
    room_id: room.id, number: ++number, seed: 918_273, course: ['spiral'], result: ORDER, salt: 'the-salt', result_hash: resultHash(ORDER, 'the-salt'),
    rules: roundRules(DEFAULT_RULES, {}, 'long') as never, opens_at: OPENS, closes_at: new Date(OPENS.getTime() + 15_000),
  })
}
const bet = (round: number, ball: string, amount: number, player = playerId, room = rooms[0]) =>
  store.placeBet({ playerId: player, roundId: round, roomId: room.id, ball, amount, maxPerRound: 500_000 })
const race = async (round: number) => {
  await store.markPhase(round, ['betting'], 'closed')
  await store.markPhase(round, ['closed'], 'racing', { race_starts_at: OPENS, ends_at: new Date(OPENS.getTime() + 88_888), duration_ms: 73_737, times: TIMES })
}
/** Play a round to the end, with `pool` in the Best Run jackpot. */
async function settle(round: number, pool = 0) {
  await race(round)
  await store.settleRound({
    roundId: round, order: ORDER, payoutsPct: [300, 150, 110], exactPayoutsPct: [2000, 10100, 36300, 99900, 200000, 400000],
    jackpotPool: pool, jackpotWinner: pool ? ORDER[0] : null, staked: 0, jackpotAdded: 0,
    room: { id: rooms[0].id, jackpot: 0, rounds_played: number, best_time_ms: null, best_ball: null, best_round_id: null, ran: (await store.room(rooms[0].id))! },
  })
}
const jackpotRows = (round: number, player: string) => sql<{ amount: number }[]>`
  select amount from race_ledger where round_id = ${round} and player_id = ${player} and reason = 'jackpot'`

async function newPlayer() {
  const g = (await client(srv.base).post('/api/game/players', {})).json
  return { id: g.player.id as string, headers: { 'x-player-token': g.token as string } }
}

beforeAll(async () => {
  const url = await freshDatabase()
  sql = connect(url)
  await migrate(sql)
  store = createStore(sql)
  rooms = await store.addRooms(2, { jackpot: 20_000 })
  // the engine is off, so the rounds are only the ones made here, by the store functions it uses
  srv = await startServer({ databaseUrl: url })
})
beforeEach(async () => {
  ;({ id: playerId, headers } = await newPlayer())
})
afterAll(async () => {
  await srv.close()
  await sql.end()
})

it('an open round shows the stake and nothing about the result', async () => {
  const round = await newRound()
  await bet(round, 'moss', 1000)
  await bet(round, 'moss-jam', 2500)
  const open = {
    round_id: String(round), number, room_id: String(rooms[0].id), room_name: rooms[0].name, at: OPENS.getTime(), status: 'open', order: null,
    bets: [
      { ball: 'moss', picks: ['moss'], amount: 1000, status: 'open', payout: 0, places: null },
      { ball: 'moss-jam', picks: ['moss', 'jam'], amount: 2500, status: 'open', payout: 0, places: null },
    ],
    staked: 3500, returned: 0, jackpot: 0, net: null,
  }
  const hidden = async () => {
    expect(await record()).toEqual({ rounds: [open], more: false })
    const text = await raw()
    expect(text).toContain('"amount":2500')
    for (const marble of ORDER.filter((id) => id !== 'moss' && id !== 'jam')) expect(text).not.toContain(marble)
    for (const value of [...TIMES, 73_737, OPENS.getTime() + 88_888, 918_273]) expect(text).not.toContain(String(value))
    expect(text).not.toMatch(/the-salt|"(order|places)":[^n]|time|duration|ends|result|hash|seed/)
    expect(text).not.toContain(resultHash(ORDER, 'the-salt'))
  }
  await hidden()
  expect(await store.markPhase(round, ['betting'], 'closed')).toBe(true)
  await hidden()
  expect(await store.markPhase(round, ['closed'], 'racing', { race_starts_at: OPENS, ends_at: new Date(OPENS.getTime() + 88_888), duration_ms: 73_737, times: TIMES })).toBe(true)
  await hidden()
})

it('a settled round shows places, winnings and the net', async () => {
  const round = await newRound()
  await bet(round, 'ember', 1000)
  await bet(round, 'sol', 2000)
  await bet(round, 'ember-riptide', 500)
  await bet(round, 'moss-ember-aurora', 700)
  await settle(round)
  expect(await record()).toEqual({
    rounds: [{
      round_id: String(round), number, room_id: String(rooms[0].id), room_name: rooms[0].name, at: OPENS.getTime(), status: 'settled', order: ORDER,
      bets: [
        { ball: 'ember', picks: ['ember'], amount: 1000, status: 'won', payout: 3000, places: [1] },
        { ball: 'sol', picks: ['sol'], amount: 2000, status: 'lost', payout: 0, places: [4] },
        { ball: 'ember-riptide', picks: ['ember', 'riptide'], amount: 500, status: 'won', payout: 10_000, places: [1, 2] },
        { ball: 'moss-ember-aurora', picks: ['moss', 'ember', 'aurora'], amount: 700, status: 'lost', payout: 0, places: [3, 1, 7] },
      ],
      staked: 4200, returned: 13_000, jackpot: 0, net: 8800,
    }],
    more: false,
  })
  // the net is what the round did to the balance
  expect((await store.player(playerId))!.balance).toBe(DEFAULT_RULES.start_balance + 8800)
})

it('the jackpot share is counted once', async () => {
  const round = await newRound()
  const other = await newPlayer()
  await bet(round, 'ember', 1000)
  await bet(round, 'moss', 1000)
  await bet(round, 'ember-riptide', 500)
  await bet(round, 'ember', 3000, other.id)
  await settle(round, 10_001)
  const mine = await jackpotRows(round, playerId)
  expect(mine.map((r) => r.amount)).toEqual([2500])
  const [r] = (await record()).rounds
  expect(r).toMatchObject({ staked: 2500, returned: 3000 + 1100 + 10_000, jackpot: 2500, net: 14_100 + 2500 - 2500 })
  expect((await store.player(playerId))!.balance).toBe(DEFAULT_RULES.start_balance + r.net)
  expect((await record('', other.headers)).rounds[0]).toMatchObject({ staked: 3000, returned: 9000, jackpot: 7500, net: 13_500 })
  // and only in its own round
  const next = await newRound()
  await bet(next, 'ember', 1000)
  await settle(next)
  expect((await record()).rounds.map((x) => [x.round_id, x.jackpot])).toEqual([[String(next), 0], [String(round), 2500]])
})

it('a void round shows its stakes back and net 0', async () => {
  const round = await newRound()
  await bet(round, 'ember', 1000)
  await bet(round, 'sol-jam', 2500)
  await race(round)
  expect(await store.voidRound(round)).toBe(2)
  const { rounds } = await record()
  expect(rounds).toHaveLength(1)
  expect(rounds[0]).toMatchObject({
    status: 'void', order: null, staked: 3500, returned: 3500, jackpot: 0, net: 0,
    bets: [{ ball: 'ember', amount: 1000, status: 'refunded', places: null }, { ball: 'sol-jam', amount: 2500, status: 'refunded', places: null }],
  })
  expect(await raw()).not.toContain('riptide')
  expect((await store.player(playerId))!.balance).toBe(DEFAULT_RULES.start_balance)
})

it('cancelled bets are not in the record', async () => {
  expect(await record()).toEqual({ rounds: [], more: false })
  const round = await newRound()
  await bet(round, 'ember', 1000)
  await bet(round, 'sol-jam', 1000)
  expect((await record()).rounds).toHaveLength(1)
  await store.clearBets(playerId, round)
  expect(await record()).toEqual({ rounds: [], more: false })
  await bet(round, 'moss', 2000)
  expect((await record()).rounds[0]).toMatchObject({ staked: 2000, bets: [{ ball: 'moss', amount: 2000 }] })
})

it('pages are whole rounds, newest first', async () => {
  const ids: number[] = []
  const roomOf = (i: number) => rooms[i % 2] // in two rooms: the rooms' rounds take turns
  for (let i = 0; i < 25; i++) ids.push(await newRound(roomOf(i)))
  // a round's two bets are far apart, with other rounds' bets between them
  for (const [i, id] of ids.entries()) await bet(id, 'ember', 100, playerId, roomOf(i))
  for (const [i, id] of [...ids.entries()].reverse()) await bet(id, 'sol-jam', 200, playerId, roomOf(i))
  const newest = [...ids].reverse().map(String)
  const one = await record()
  expect(one.rounds.map((r) => r.round_id)).toEqual(newest.slice(0, 20))
  expect(one.more).toBe(true)
  const two = await record(`?before=${one.rounds.at(-1).round_id}`)
  expect(two.rounds.map((r) => r.round_id)).toEqual(newest.slice(20))
  expect(two.more).toBe(false)
  for (const r of [...one.rounds, ...two.rounds]) expect(r).toMatchObject({ staked: 300, bets: [{ ball: 'ember', amount: 100 }, { ball: 'sol-jam', amount: 200 }] })
  expect(one.rounds.slice(0, 2).map((r) => r.room_name)).toEqual([rooms[0].name, rooms[1].name])
  // exactly a page left: nothing more after it
  expect((await record(`?before=${ids[20]}`)).more).toBe(false)
  expect(await record(`?before=${ids[0]}`)).toEqual({ rounds: [], more: false })
  for (const before of ['', 'x', '1e3', '-5', '5.5', '5;', '99999999999999999999', '%00', '%zz']) expect((await get(`?before=${before}`)).status).toBe(400)
})

it('a player sees only their own bets', async () => {
  const round = await newRound()
  const other = await newPlayer()
  await bet(round, 'ember', 1000)
  await bet(round, 'sol', 2000, other.id)
  // a page's worth of newer rounds without a bet of this player's
  const newer: number[] = []
  for (let i = 0; i < 21; i++) newer.push(await newRound())
  for (const id of newer) await bet(id, 'jam', 3000, other.id)
  expect((await record()).rounds.map((r) => [r.round_id, r.staked, r.bets.map((b: any) => b.ball)])).toEqual([[String(round), 1000, ['ember']]])
  expect((await record('', other.headers)).rounds.every((r) => r.staked === 3000)).toBe(true)
  expect((await record(`?before=${newer[0]}`, other.headers)).rounds.map((r) => [r.round_id, r.staked, r.bets.map((b: any) => b.ball)]))
    .toEqual([[String(round), 2000, ['sol']]])
  // asking for someone else's in the query changes nothing
  expect((await record(`?player_id=${other.id}`)).rounds.map((r) => r.staked)).toEqual([1000])
  for (const h of [{}, { 'x-player-token': 'nope' }] as Record<string, string>[]) expect((await get('', h)).status).toBe(401)
})
