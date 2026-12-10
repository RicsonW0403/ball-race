// Confirm bet: one slip, one wallet debit (slip:<ref>), merged into the round's bets only while betting is open.
// A real room (engine on, one room) against the fake platform; the wallet sweep only runs when a test calls it.

import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { connect, migrate, type Sql } from '../server/db.ts'
import { DEFAULT_RULES } from '../server/rules.ts'
import { createStore, type Store } from '../server/store.ts'
import { startFakePlatform, type FakePlatform } from './fake-platform.ts'
import { confirm as confirmIn, freshDatabase, seedPlayer, session, startServer, waitForPhase as waitForPhaseIn } from './helpers.ts'

let fake: FakePlatform
let s: Awaited<ReturnType<typeof startServer>>
let base: string
let api: Awaited<ReturnType<typeof startServer>>['api']
let room: string
let ann: Awaited<ReturnType<typeof session>>
/** The server's database, read directly. */
let db: Sql
let dbStore: Store

const get = (b: string, path: string, headers: Record<string, string> = {}) => fetch(b + path, { headers })
const confirm = (player: typeof ann, slip: { key: string; bets: { picks: string[]; amount: number }[] }) => confirmIn(base, player, room, slip)
const waitForPhase = (roomId: string, phase: string, timeoutMs?: number) => waitForPhaseIn(base, roomId, phase, timeoutMs)

/** Waits until the room takes bets with `min` to `max` ms left, so a test's confirms land in one betting window. */
async function bettingWindow(min = 2500, max = Infinity) {
  const end = Date.now() + 90_000
  for (;;) {
    const { room: v } = await (await get(base, `/api/game/rooms/${room}`)).json()
    const left = v.round ? v.round.closes_at - v.server_time : 0
    if (v.round?.phase === 'betting' && left >= min && left <= max) return
    if (Date.now() > end) throw new Error('no betting window')
    await new Promise((r) => setTimeout(r, 100))
  }
}

beforeAll(async () => {
  fake = await startFakePlatform()
  const databaseUrl = await freshDatabase()
  const sql = connect(databaseUrl)
  await migrate(sql)
  // Short rounds, chips from 1 coin and a 30-coin limit per round. (bet_seconds can't go under the rules' minimum of 5:
  // stored rules out of range read back as the defaults.)
  await createStore(sql).saveRules(
    { ...DEFAULT_RULES, bet_seconds: 10, countdown_seconds: 1, result_seconds: 3, chips: [1, 5, 10, 50], max_bet_per_round: 3000 },
    0, 'slips test', { email: 'test@example.com' },
  )
  await sql.end()
  db = connect(databaseUrl)
  dbStore = createStore(db)
  s = await startServer({ databaseUrl, platform: fake, engine: true, sweepMs: 0 })
  base = s.base
  api = s.api
  const end = Date.now() + 60_000
  for (;;) {
    const r = await get(base, '/api/game/rooms')
    if (r.status === 200) {
      const { rooms } = await r.json()
      if (rooms.length) {
        room = rooms[0].id
        break
      }
    }
    if (Date.now() > end) throw new Error('no room')
    await new Promise((res) => setTimeout(res, 200))
  }
}, 90_000)
afterAll(async () => {
  await s?.close()
  await db?.end()
  await fake?.close()
})
beforeEach(async () => {
  fake.failNext(0, 'down')
  fake.moves.length = 0
  ann = await session(base, fake, 'Ann', 10_000)
})

it('confirm makes one debit slip:<ref> and merges into confirmed bets', async () => {
  await bettingWindow()
  const r = await confirm(ann, { key: 'slip-key-k1', bets: [{ picks: ['moss'], amount: 10 }, { picks: ['moss'], amount: 5 }, { picks: ['sol', 'jam'], amount: 2 }] })
  expect(r.status).toBe(200)
  const body = await r.json()
  expect(body.slip.status).toBe('confirmed'); expect(body.balance).toBe(10_000 - 1_700)
  expect(body.bets).toEqual(expect.arrayContaining([{ ball: 'moss', picks: ['moss'], amount: 1500 }]))
  expect(fake.moves.filter((m) => m.player_id === ann.id)).toEqual([expect.objectContaining({ kind: 'debit', amount: 1700, tx_id: expect.stringMatching(/^slip:[0-9a-f]{32}$/), ref: `bet ${body.slip.id}` })])
}, 120_000)
it('same key confirms once', async () => {
  await bettingWindow()
  const slip = { key: 'slip-key-k2', bets: [{ picks: ['moss'], amount: 10 }] }
  const [a, b] = await Promise.all([confirm(ann, slip), confirm(ann, slip)])
  expect((await a.json()).slip.id).toBe((await b.json()).slip.id)
  expect(fake.moves.filter((m) => m.kind === 'debit')).toHaveLength(1)
}, 120_000)
it('several confirms per round within the limit; over it is 400 over_limit with no debit', async () => {
  await bettingWindow()
  // rules saved with max_bet_per_round: 3000 (cents)
  expect((await confirm(ann, { key: 'slip-key-a1', bets: [{ picks: ['moss'], amount: 10 }] })).status).toBe(200)
  expect((await confirm(ann, { key: 'slip-key-a2', bets: [{ picks: ['sol'], amount: 20 }] })).status).toBe(200)
  const over = await confirm(ann, { key: 'slip-key-a3', bets: [{ picks: ['jam'], amount: 1 }] })
  expect(over.status).toBe(400); expect((await over.json()).code).toBe('over_limit')
  expect(fake.moves.filter((m) => m.kind === 'debit')).toHaveLength(2)
}, 120_000)
it('insufficient balance: 400 insufficient_balance, slip rejected, no bets', async () => {
  await bettingWindow()
  const poor = await session(base, fake, 'Dee', 500)
  const r = await confirm(poor, { key: 'slip-key-p1', bets: [{ picks: ['moss'], amount: 10 }] })
  expect(r.status).toBe(400); expect((await r.json()).code).toBe('insufficient_balance')
  expect((await (await get(base, `/api/game/rooms/${room}`, poor.headers)).json()).bets).toEqual([])
}, 120_000)
it('a bad slip is 400 bad_slip with no debit', async () => {
  await bettingWindow()
  const bad: [unknown[], string][] = [
    [[], 'The slip has no bets'],
    [Array.from({ length: 65 }, () => ({ picks: ['moss'], amount: 1 })), 'A slip holds at most 64 bets'],
    [[{ picks: ['nobody'], amount: 1 }], 'Unknown marble'],
    [[{ picks: ['moss', 'moss'], amount: 1 }], 'Unknown marble'],
    [[{ picks: ['moss'], amount: 1.5 }], 'Each bet is a whole number of coins from 1'],
    [[{ picks: ['moss'], amount: 0 }], 'Each bet is a whole number of coins from 1'],
  ]
  for (const [i, [bets, error]] of bad.entries()) {
    const r = await confirm(ann, { key: `bad-key-${i}`, bets: bets as { picks: string[]; amount: number }[] })
    expect(r.status).toBe(400); expect(await r.json()).toEqual({ code: 'bad_slip', error })
  }
  // a short key is refused before the lines are read
  const short = await confirm(ann, { key: 'short', bets: [{ picks: ['moss'], amount: 1 }] })
  expect(await short.json()).toEqual({ code: 'bad_slip', error: 'key must be 8 to 64 letters, digits, "_" or "-"' })
  expect(fake.moves.filter((m) => m.player_id === ann.id)).toEqual([])
}, 120_000)
it('lost debit reply is retried once', async () => {
  await bettingWindow()
  fake.failNext(1, 'lost-reply')
  const r = await confirm(ann, { key: 'slip-key-k3', bets: [{ picks: ['ember'], amount: 10 }] })
  expect(r.status).toBe(202)
  const id = (await r.json()).slip.id
  expect((await (await get(base, `/api/game/rooms/${room}`, ann.headers)).json()).pending).toEqual([{ id, total: 1000 }])
  await api.wallet!.sweep()
  const slip = await (await get(base, `/api/game/slips/${id}`, ann.headers)).json()
  expect(slip.slip.status).toBe('confirmed')
  expect(fake.moves.filter((m) => m.kind === 'debit' && m.amount === 1000)).toHaveLength(1)
  // another player's slip is not found
  const bo = await session(base, fake, 'Bo', 0)
  expect((await get(base, `/api/game/slips/${id}`, bo.headers)).status).toBe(404)
}, 120_000)
it('late debit is refunded, never raced', async () => {
  await bettingWindow()
  fake.failNext(1, 'down')                       // the debit fails; the slip stays debiting
  const r = await confirm(ann, { key: 'slip-key-k4', bets: [{ picks: ['aurora'], amount: 10 }] })
  expect(r.status).toBe(202)
  const id = (await r.json()).slip.id
  const [{ round_id: roundId }] = await db`select round_id from race_stakes where id = ${id}`
  await waitForPhase(room, 'racing')             // betting closes meanwhile
  await api.wallet!.sweep()                      // the debit now succeeds after close → late + refund
  await api.wallet!.sweep()                      // the refund credit is paid
  const credits = fake.moves.filter((m) => m.kind === 'credit' && m.player_id === ann.id)
  expect(credits).toEqual([expect.objectContaining({ tx_id: expect.stringMatching(/^refund:/), amount: 1000, ref: `refund ${id}` })])
  expect((await (await get(base, `/api/game/slips/${id}`, ann.headers)).json()).slip).toEqual({ id, status: 'late', total: 1000 })
  expect(await dbStore.betsOf(roundId, ann.id)).toEqual([]) // nothing raced for ann in the slip's round
  expect(fake.balance(ann.id)).toBe(10_000)
}, 120_000)
it("a Confirm whose own debit lands after betting closed answers 400 betting_closed and is refunded", async () => {
  await bettingWindow(800, 3000)                 // close enough to the close that the held debit stays inside the 10 s timeout
  fake.holdNext(waitForPhase(room, 'racing'))    // the debit is applied only once the close is in the database
  const r = await confirm(ann, { key: 'slip-key-k5', bets: [{ picks: ['jam'], amount: 10 }] })
  expect(r.status).toBe(400)
  expect(await r.json()).toEqual({ code: 'betting_closed', error: 'Betting closed before your bet was confirmed. It will be refunded.' })
  const [slip] = await db`select id, round_id, status from race_stakes where player_id = ${ann.id} and key = 'slip-key-k5'`
  expect(slip.status).toBe('late')
  expect(await dbStore.betsOf(slip.round_id, ann.id)).toEqual([])
  await api.wallet!.idle()                       // the refund is paid straight away
  expect(fake.moves.filter((m) => m.player_id === ann.id)).toEqual([
    expect.objectContaining({ kind: 'debit', amount: 1000, ref: `bet ${slip.id}` }),
    expect.objectContaining({ kind: 'credit', amount: 1000, tx_id: expect.stringMatching(/^refund:[0-9a-f]{32}$/), ref: `refund ${slip.id}` }),
  ])
  expect(fake.balance(ann.id)).toBe(10_000)
}, 120_000)
it('no cancel, double, repeat or bets routes any more', async () => {
  for (const [method, p] of [['DELETE', '/bets'], ['POST', '/bets'], ['POST', '/bets/double'], ['POST', '/bets/repeat']]) {
    expect((await fetch(`${base}/api/game/rooms/${room}${p}`, { method, headers: ann.headers })).status).toBe(404)
  }
})
it('finishSlip merges a slip once, and after close makes it late with one refund row and no bets', async () => {
  const sql = connect(await freshDatabase())
  await migrate(sql)
  const store = createStore(sql)
  const [r] = await store.addRooms(1, { jackpot: 0 })
  const player = await seedPlayer(sql, 'Eve')
  const round = (number: number) => store.createRound({
    room_id: r.id, number, seed: 1, course: [], result: [], salt: 's', result_hash: 'h', rules: {}, opens_at: new Date(), closes_at: new Date(),
  })
  const open = await round(1)
  const a = await store.createSlip({ playerId: player, roomId: r.id, roundId: open, key: 'store-a1', bets: [{ ball: 'moss', amount: 500 }], total: 500, maxPerRound: 3000 })
  expect(a.existing).toBe(false)
  expect(await store.createSlip({ playerId: player, roomId: r.id, roundId: open, key: 'store-a1', bets: [{ ball: 'moss', amount: 500 }], total: 500, maxPerRound: 3000 })).toEqual({ id: a.id, existing: true })
  expect(await store.finishSlip(a.id)).toBe('confirmed')
  expect(await store.finishSlip(a.id)).toBe('confirmed')
  expect((await store.betsOf(open, player)).map((b) => [b.ball, b.amount])).toEqual([['moss', 500]])

  const closed = await round(2)
  const b = await store.createSlip({ playerId: player, roomId: r.id, roundId: closed, key: 'store-b1', bets: [{ ball: 'sol', amount: 700 }], total: 700, maxPerRound: 3000 })
  await store.markPhase(closed, ['betting'], 'closed')
  expect(await store.finishSlip(b.id)).toBe('late')
  expect(await store.finishSlip(b.id)).toBe('late')
  expect(await store.betsOf(closed, player)).toEqual([])
  const [stake] = await sql`select ref, status from race_stakes where id = ${b.id}`
  expect(stake.status).toBe('late')
  expect(await sql`select tx_id, player_id, round_id, kind, amount, ref, status from race_payouts`).toEqual([
    { tx_id: `refund:${stake.ref}`, player_id: player, round_id: closed, kind: 'refund', amount: 700, ref: `refund ${b.id}`, status: 'pending' },
  ])
  await sql.end()
})
it('finishSlip racing the close and new slips: no deadlock, and each slip is all in race_bets or refunded', async () => {
  const sql = connect(await freshDatabase(), { max: 20 })
  await migrate(sql)
  const store = createStore(sql)
  const [room] = await store.addRooms(1, { jackpot: 0 })
  const p = await seedPlayer(sql, 'P')
  // the player's own lock is `for no key update`: `for update` deadlocks against finishSlip here
  let lates = 0, confirms = 0
  for (let n = 1; n <= 20; n++) {
    const round = await store.createRound({ room_id: room.id, number: n, seed: 1, course: [], result: [], salt: 's', result_hash: 'h', rules: {}, opens_at: new Date(), closes_at: new Date() })
    const ids: number[] = []
    for (let i = 0; i < 6; i++) ids.push((await store.createSlip({ playerId: p, roomId: room.id, roundId: round, key: `r${n}-s${i}-xxxx`, bets: [{ ball: ['moss', 'sol'][i % 2], amount: 100 }], total: 100, maxPerRound: 1e9 })).id)
    const work: Promise<unknown>[] = ids.map((id) => store.finishSlip(id))
    work.push(new Promise((r) => setTimeout(r, Math.random() * 15)).then(() => store.markPhase(round, ['betting'], 'closed')))
    for (let i = 6; i < 10; i++) work.push(store.createSlip({ playerId: p, roomId: room.id, roundId: round, key: `r${n}-s${i}-xxxx`, bets: [{ ball: 'jam', amount: 100 }], total: 100, maxPerRound: 1e9 }))
    await Promise.all(work)
    const [{ bets }] = await sql`select coalesce(sum(amount),0)::bigint as bets from race_bets where round_id = ${round}`
    const [{ conf }] = await sql`select coalesce(sum(total),0)::bigint as conf from race_stakes where round_id = ${round} and status = 'confirmed'`
    const late = await sql`select s.id, p.amount from race_stakes s left join race_payouts p on p.tx_id = 'refund:' || s.ref where s.round_id = ${round} and s.status = 'late'`
    expect(bets).toBe(conf)
    expect(late.every((r) => r.amount === 100)).toBe(true)
    lates += late.length; confirms += conf / 100
  }
  expect(lates + confirms).toBe(20 * 6) // every finished slip is one or the other (both happen: the close lands at random)
  await sql.end()
}, 120_000)
