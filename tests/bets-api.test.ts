// The betting routes on a running room: both bet methods, ×2 and Rebet, and what they refuse.

import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { connect, migrate, type Sql } from '../server/db.ts'
import { createStore, type Store } from '../server/store.ts'
import { client, freshDatabase, startServer } from './helpers.ts'

const KEY = 'k'.repeat(40)
let sql: Sql
let store: Store
let srv: Awaited<ReturnType<typeof startServer>>
let room: string
let round: string
let headers: Record<string, string>
let playerId: string

const call = (method: string, path: string, body?: unknown, h = headers) => client(srv.base).call(method, `/api/game/rooms/${room}${path}`, body, h)
const bet = (body: object) => call('POST', '/bets', { amount: 10, round_id: round, ...body })
const me = async () => (await client(srv.base).call('GET', '/api/game/me', undefined, headers)).json.player.balance as number

beforeAll(async () => {
  const url = await freshDatabase()
  sql = connect(url)
  await migrate(sql)
  store = createStore(sql)
  room = String((await store.addRooms(1, { jackpot: 20_000 }))[0].id)
  // one long betting window, so every test runs in the same open round
  const { rules, version } = await store.rules()
  await store.saveRules({ ...rules, bet_seconds: 120 }, version, 'test', { id: 0, email: 'test' } as never)
  srv = await startServer({ databaseUrl: url, engine: true, adminEmail: 'owner@example.com', adminServiceKey: KEY })
  for (let i = 0; ; i++) {
    const r = (await client(srv.base).get(`/api/game/rooms/${room}`)).json.room?.round
    if (r?.phase === 'betting') { round = r.id; break }
    if (i > 100) throw new Error('no betting round')
    await new Promise((x) => setTimeout(x, 100))
  }
})
beforeEach(async () => {
  const g = (await client(srv.base).post('/api/game/players', {})).json
  headers = { 'x-player-token': g.token }
  playerId = g.player.id
})
afterAll(async () => {
  await srv.close()
  await sql.end()
})

it('takes single bets the old and the new way, and sequences', async () => {
  expect((await bet({ ball: 'moss' })).status).toBe(200)
  expect((await bet({ picks: ['moss'] })).status).toBe(200)
  const r = await bet({ picks: ['moss', 'sol'] })
  expect(r.json.balance).toBe(97_000)
  expect(r.json.bets).toEqual([{ ball: 'moss', picks: ['moss'], amount: 2000 }, { ball: 'moss-sol', picks: ['moss', 'sol'], amount: 1000 }])
  const view = (await call('GET', '')).json
  expect(view.bets.map((b: { picks: string[] }) => b.picks)).toEqual([['moss'], ['moss', 'sol']])
  expect(view.last_bets).toEqual([])
  expect(view.room.round.rules.exact_payouts_pct).toEqual([2000, 10100, 36300, 99900, 200000, 400000])
  const mine = (await client(srv.base).call('GET', `/api/game/rounds/${round}/mine`, undefined, headers)).json
  expect(mine.bets[1]).toMatchObject({ ball: 'moss-sol', picks: ['moss', 'sol'], status: 'open' })
})

it('refuses a bad selection, chip or round without charging', async () => {
  const F = ['ember', 'riptide', 'moss', 'sol', 'jam', 'obsidian', 'aurora']
  for (const picks of [[], ['moss', 'moss'], ['nope'], [...F, 'moss'], 'moss', [['moss']]]) expect((await bet({ picks })).status).toBe(400)
  for (const ball of ['nope', 'moss-sol', 5]) expect((await bet({ ball })).status).toBe(400) // a sequence is sent as picks
  expect((await bet({ picks: ['moss', 'sol'], amount: 15 })).status).toBe(400)
  for (const path of ['/bets', '/bets/double', '/bets/repeat']) {
    expect((await call('POST', path, { picks: ['moss'], amount: 10, staked: 0, round_id: '999999' })).json.error).toBe('Betting is closed for this round')
  }
  expect(await me()).toBe(100_000)
})

it('doubles every bet once', async () => {
  await bet({ picks: ['moss'] })
  await bet({ picks: ['moss', 'sol'] })
  const r = await call('POST', '/bets/double', { round_id: round, staked: 2000 })
  expect(r.json).toEqual({ balance: 96_000, bets: [{ ball: 'moss', picks: ['moss'], amount: 2000 }, { ball: 'moss-sol', picks: ['moss', 'sol'], amount: 2000 }] })
  expect((await call('POST', '/bets/double', { round_id: round, staked: 2000 })).status).toBe(409)
  expect((await call('POST', '/bets/double', { round_id: round })).status).toBe(409)
  expect(await me()).toBe(96_000)
})

it('repeats the last settled bets, only while there are none', async () => {
  expect((await call('POST', '/bets/repeat', { round_id: round })).json.error).toBe('No earlier bets in this room')
  // an earlier settled round of this room
  const [old] = await sql`
    insert into race_rounds (room_id, number, phase, seed, course, result, salt, result_hash, rules, opens_at, closes_at)
    select room_id, -1, 'settled', seed, course, result, salt, result_hash, rules, opens_at, closes_at from race_rounds where id = ${round} returning id`
  const oldId = -old.id // before the open round
  await sql`update race_rounds set id = ${oldId} where id = ${old.id}`
  await sql`insert into race_bets (round_id, room_id, player_id, ball, amount, status) values (${oldId}, ${room}, ${playerId}, 'sol-jam', 5000, 'lost')`
  expect((await call('GET', '')).json.last_bets).toEqual([{ ball: 'sol-jam', picks: ['sol', 'jam'], amount: 5000 }])
  const r = await call('POST', '/bets/repeat', { round_id: round })
  expect(r.json).toEqual({ balance: 95_000, bets: [{ ball: 'sol-jam', picks: ['sol', 'jam'], amount: 5000 }] })
  expect((await call('POST', '/bets/repeat', { round_id: round })).json.error).toBe('You already have bets in this round')
  expect((await call('DELETE', '/bets')).json).toEqual({ balance: 100_000, bets: [] })
})

it('needs a player', async () => {
  for (const path of ['/bets', '/bets/double', '/bets/repeat']) expect((await call('POST', path, { round_id: round }, {})).status).toBe(401)
})

it("the admin's player page gets the picks", async () => {
  await bet({ picks: ['moss', 'sol'] })
  const r = await client(srv.base).call('GET', `/api/admin/players/${playerId}`, undefined, { 'x-admin-key': KEY, 'x-admin-email': 'owner@example.com' })
  expect(r.json.bets[0]).toMatchObject({ ball: 'moss-sol', picks: ['moss', 'sol'] })
})
