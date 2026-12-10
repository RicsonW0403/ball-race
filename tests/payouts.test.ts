// Settlement and void leave race_payouts rows (in the settling transaction); the wallet worker credits each tx_id once.
// Store level against the fake platform, then one real server that is restarted with payouts owed.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { connect, migrate, type Sql } from '../server/db.ts'
import { resultHash } from '../server/engine.ts'
import { createPlatform } from '../server/platform-client.ts'
import { DEFAULT_RULES, roundRules } from '../server/rules.ts'
import { createStore, type Store } from '../server/store.ts'
import { createWallet, type Wallet } from '../server/wallet.ts'
import { startFakePlatform, type FakePlatform } from './fake-platform.ts'
import { confirm as confirmIn, freshDatabase, seedPlayer, session, startServer } from './helpers.ts'

const ORDER = ['ember', 'riptide', 'moss', 'sol', 'jam', 'obsidian', 'aurora']
const EXACT = [2000, 10100, 36300, 99900, 200000, 400000]
const LIMIT = 10_000_000

let fake: FakePlatform
let sql: Sql
let store: Store
let wallet: Wallet
let roomId: number
let logs: string[]
let number = 0

beforeAll(async () => {
  fake = await startFakePlatform()
  sql = connect(await freshDatabase())
  await migrate(sql)
  store = createStore(sql)
  ;[{ id: roomId }] = await store.addRooms(1, { jackpot: 20_000 })
  logs = []
  wallet = createWallet({ sql, store, platform: createPlatform({ url: fake.url, key: fake.key }), log: (...a) => void logs.push(a.join(' ')), sweepMs: 0 })
})
afterAll(async () => {
  wallet?.stop()
  await wallet?.idle()
  await sql?.end()
  await fake?.close()
})

const pendingPayouts = async (db: Sql | string) => {
  const own = typeof db === 'string' ? connect(db) : db
  try {
    return Number((await own`select count(*) as n from race_payouts where status = 'pending'`)[0].n)
  } finally {
    if (typeof db === 'string') await own.end()
  }
}
const player = async (name: string, balance = 0) => seedPlayer(sql, name, fake.addPlayer(name, balance))

async function newRound() {
  const now = Date.now()
  return store.createRound({
    room_id: roomId, number: ++number, seed: 1, course: ['spiral'], result: ORDER, salt: 'x', result_hash: resultHash(ORDER, 'x'),
    rules: roundRules(DEFAULT_RULES, {}, 'long') as never, opens_at: new Date(now), closes_at: new Date(now + 15_000),
  })
}
/** Play a round to the end with ORDER as the result. */
async function settle(round: number, extra: object = {}) {
  await store.markPhase(round, ['betting'], 'closed')
  await store.markPhase(round, ['closed'], 'racing')
  return store.settleRound({
    roundId: round, order: ORDER, payoutsPct: [300, 150, 110], exactPayoutsPct: EXACT, jackpotPool: 0, jackpotWinner: null, staked: 0, jackpotAdded: 0,
    room: { id: roomId, jackpot: 20_000, rounds_played: number, best_time_ms: null, best_ball: null, best_round_id: null, ran: (await store.room(roomId))! }, ...extra,
  })
}
let keys = 0
const slipOf = (playerId: string, roundId: number, bets: { ball: string; amount: number }[]) =>
  store.createSlip({ playerId, roomId, roundId, key: `k${++keys}`, bets, total: bets.reduce((s, b) => s + b.amount, 0), maxPerRound: LIMIT })
/** A slip as the wallet leaves it once the debit went through (store level: no debit is made). */
async function confirmedSlip(s: Store, playerId: string, roundId: number, bets: { ball: string; amount: number }[]) {
  const { id } = await slipOf(playerId, roundId, bets)
  expect(await s.finishSlip(id)).toBe('confirmed')
  return id
}

describe('settlement and void write payouts', () => {
  it('settlement credits win:<bet ref> once per winning bet and jackpot shares by stake', async () => {
    const ann = await player('Ann'), bo = await player('Bo')
    const r = await newRound()
    await confirmedSlip(store, ann, r, [{ ball: 'ember', amount: 1000 }, { ball: 'aurora', amount: 500 }]) // 1st and last
    await confirmedSlip(store, bo, r, [{ ball: 'ember', amount: 3000 }])
    expect(await settle(r, { jackpotPool: 20_000, jackpotWinner: 'ember' })).toMatchObject({ returned: 12_000, jackpotPaid: 20_000 })
    await wallet.sweep(); await wallet.sweep() // a second sweep pays nothing new
    const credits = fake.moves.filter((m) => m.kind === 'credit' && [ann, bo].includes(m.player_id))
    expect(credits.filter((m) => m.tx_id.startsWith('win:'))).toEqual(expect.arrayContaining([
      expect.objectContaining({ player_id: ann, amount: 3000, tx_id: expect.stringMatching(/^win:[0-9a-f]{32}$/), ref: expect.stringMatching(/^win \d+$/) }),
      expect.objectContaining({ player_id: bo, amount: 9000 }),
    ]))
    expect(credits.filter((m) => m.tx_id.startsWith('jackpot:'))).toEqual(expect.arrayContaining([
      expect.objectContaining({ player_id: ann, amount: 5000, tx_id: expect.stringMatching(new RegExp(`^jackpot:[0-9a-f]{32}:${ann}$`)), ref: `jackpot round ${r}` }),
      expect.objectContaining({ player_id: bo, amount: 15_000 }),
    ]))
    expect(credits).toHaveLength(4) // no row for aurora's 0
    expect(await pendingPayouts(sql)).toBe(0)
    expect(fake.balance(ann)).toBe(3000 + 5000)
  })

  it('a settled round settles once: no second set of payout rows', async () => {
    const ann = await player('Cy')
    const r = await newRound()
    await confirmedSlip(store, ann, r, [{ ball: 'ember', amount: 1000 }])
    expect(await settle(r)).toMatchObject({ returned: 3000 })
    expect(await settle(r)).toBeNull()
    expect(await store.voidRound(r)).toBe(0)
    expect(Number((await sql`select count(*) as n from race_payouts where round_id = ${r}`)[0].n)).toBe(1)
  })

  it('a voided round credits void:<slip ref> per confirmed slip', async () => {
    const ann = await player('Di', 10_000)
    const r = await newRound()
    await confirmedSlip(store, ann, r, [{ ball: 'moss', amount: 1000 }])
    await confirmedSlip(store, ann, r, [{ ball: 'sol', amount: 500 }])
    await slipOf(ann, r, [{ ball: 'jam', amount: 700 }]) // still debiting
    expect(await store.voidRound(r)).toBe(2)
    await wallet.sweep(); await wallet.idle()
    const voids = fake.moves.filter((m) => m.tx_id.startsWith('void:') && m.player_id === ann)
    expect(voids.map((m) => m.amount).sort((a, b) => a - b)).toEqual([500, 1000])
    expect(voids.every((m) => /^void:[0-9a-f]{32}$/.test(m.tx_id) && m.ref === `void round ${r}`)).toBe(true)
    expect((await store.betsOf(r, ann)).map((b) => b.status)).toEqual(['refunded', 'refunded'])
    // the debiting slip's debit landed after the round was void: refunded, never bet
    expect(fake.moves.filter((m) => m.player_id === ann && m.tx_id.startsWith('refund:')).map((m) => m.amount)).toEqual([700])
    expect(await pendingPayouts(sql)).toBe(0)
  })

  it('a failed credit stays pending with attempts and last_error; a wrong id is logged LOUD; it is paid once it works', async () => {
    const ann = await player('Ed')
    const r = await newRound()
    await confirmedSlip(store, ann, r, [{ ball: 'ember', amount: 1000 }])
    await settle(r)
    fake.failNext(1, 'down')
    logs.length = 0
    await wallet.sweep()
    const [row] = await sql<{ status: string; attempts: number; last_error: string }[]>`select status, attempts, last_error from race_payouts where round_id = ${r}`
    expect(row.status).toBe('pending'); expect(row.attempts).toBe(1); expect(row.last_error).toBeTruthy()
    expect(logs.some((l) => l.includes('LOUD'))).toBe(false) // a 503 is not a wrong id
    // a player the platform doesn't know
    const ghost = await seedPlayer(sql, 'Ghost')
    await sql`insert into race_payouts (tx_id, player_id, round_id, kind, amount, ref) values ('win:ghost', ${ghost}, ${r}, 'win', 100, 'win 0')`
    await wallet.sweep()
    expect(logs.some((l) => l.includes('LOUD') && l.includes('no_player'))).toBe(true)
    expect((await sql`select status, attempts from race_payouts where tx_id = 'win:ghost'`)[0]).toMatchObject({ status: 'pending', attempts: 1 })
    expect((await sql`select status from race_payouts where round_id = ${r} and kind = 'win' and tx_id <> 'win:ghost'`)[0].status).toBe('paid')
    await sql`delete from race_payouts where tx_id = 'win:ghost'`
  })

  it('a debit refused with tx_conflict is logged LOUD and stays debiting', async () => {
    const ann = await player('Flo', 10_000)
    const r = await newRound()
    const { id } = await slipOf(ann, r, [{ ball: 'moss', amount: 500 }])
    const [{ ref }] = await sql<{ ref: string }[]>`select ref from race_stakes where id = ${id}`
    await createPlatform({ url: fake.url, key: fake.key }).credit({ playerId: ann, txId: `slip:${ref}`, amount: 1, ref: 'clash' }) // same tx id, other kind
    logs.length = 0
    expect(await wallet.confirm(id)).toBe('debiting')
    expect(logs.some((l) => l.includes('LOUD') && l.includes('tx_conflict'))).toBe(true)
    expect((await sql`select status, attempts, last_error from race_stakes where id = ${id}`)[0]).toMatchObject({ status: 'debiting', attempts: 1, last_error: expect.stringContaining('tx_conflict') })
    await store.voidRound(r)
  })

  it('kick coalesces: three kicks during a sweep make exactly one more sweep, and a kick after stop does nothing', async () => {
    // a payout the platform always refuses (unknown player): each sweep tries it once and counts an attempt
    const ghost = await seedPlayer(sql, 'Kay')
    await sql`insert into race_payouts (tx_id, player_id, kind, amount, ref) values ('win:kick-test', ${ghost}, 'win', 100, 'win 0')`
    const w = createWallet({ sql, store, platform: createPlatform({ url: fake.url, key: fake.key }), log: () => {}, sweepMs: 0 })
    const attempts = async () => Number((await sql`select attempts from race_payouts where tx_id = 'win:kick-test'`)[0].attempts)
    let release!: () => void
    fake.holdNext(new Promise<void>((res) => (release = res))) // the first sweep waits on the platform
    w.kick()
    await new Promise((res) => setTimeout(res, 300))
    w.kick(); w.kick(); w.kick()
    release()
    await w.idle()
    expect(await attempts()).toBe(2)
    w.stop()
    w.kick()
    await w.idle()
    await w.sweep()
    expect(await attempts()).toBe(2)
    await sql`delete from race_payouts where tx_id = 'win:kick-test'`
  })

  it('My bets shows the jackpot share from payouts', async () => {
    const ann = await player('Gus'), bo = await player('Hal')
    const r = await newRound()
    await confirmedSlip(store, ann, r, [{ ball: 'ember', amount: 1000 }, { ball: 'aurora', amount: 500 }])
    await confirmedSlip(store, bo, r, [{ ball: 'ember', amount: 3000 }])
    await settle(r, { jackpotPool: 20_000, jackpotWinner: 'ember' })
    // pending or paid, the share counts
    const { rounds } = await store.betRecord(ann, { limit: 20 })
    expect(rounds.find((x) => x.round_id === String(r))).toMatchObject({ jackpot: 5000, returned: 3000, staked: 1500, net: 6500 })
    await wallet.sweep()
    expect((await store.betRecord(ann, { limit: 20 })).rounds.find((x) => x.round_id === String(r))).toMatchObject({ jackpot: 5000, net: 6500 })
  })
})

describe('a restart with payouts owed', () => {
  let databaseUrl: string
  let s: Awaited<ReturnType<typeof startServer>> | undefined
  let s2: Awaited<ReturnType<typeof startServer>> | undefined
  afterAll(async () => {
    await s?.close().catch(() => {})
    await s2?.close()
  })

  it('payouts survive a restart', async () => {
    databaseUrl = await freshDatabase()
    const setup = connect(databaseUrl)
    await migrate(setup)
    await createStore(setup).saveRules({ ...DEFAULT_RULES, bet_seconds: 10, countdown_seconds: 1, result_seconds: 3, chips: [1, 5, 10, 50], max_bet_per_round: 3000 }, 0, 'payouts test', { email: 'test@example.com' })
    await setup.end()
    s = await startServer({ databaseUrl, platform: fake, engine: true, sweepMs: 0 })
    const base = s.base
    const room = await (async () => {
      for (const end = Date.now() + 60_000; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) {
        const r = await fetch(`${base}/api/game/rooms`)
        if (r.status === 200) { const { rooms } = await r.json(); if (rooms.length) return rooms[0].id as string }
      }
      throw new Error('no room')
    })()
    const ann = await session(base, fake, 'Ivy', 10_000)
    // wait for a betting window with time left, then back every marble: three of them win
    for (const end = Date.now() + 90_000; ; await new Promise((r) => setTimeout(r, 100))) {
      const { room: v } = await (await fetch(`${base}/api/game/rooms/${room}`)).json()
      if (v.round?.phase === 'betting' && v.round.closes_at - v.server_time > 3000) break
      if (Date.now() > end) throw new Error('no betting window')
    }
    const res = await confirmIn(base, ann, room, { key: 'restart-1', bets: ORDER.map((m) => ({ picks: [m], amount: 1 })) })
    expect(res.status).toBe(200)
    const { room: now } = await (await fetch(`${base}/api/game/rooms/${room}`)).json()
    const round = now.round.id as string
    fake.moves.length = 0
    fake.failNext(99, 'down') // the platform is down while the round settles
    await settleWait(base, room, round)
    expect(await pendingPayouts(databaseUrl)).toBeGreaterThan(0)
    await s.close() // deploy: the old server stops (its open rounds are voided too)
    fake.failNext(0, 'down')
    s2 = await startServer({ databaseUrl, platform: fake, engine: true })
    await s2.api.wallet!.sweep()
    await s2.api.wallet!.idle()
    const credits = fake.moves.filter((m) => m.kind === 'credit')
    expect(new Set(credits.map((m) => m.tx_id)).size).toBe(credits.length) // each tx id paid once
    expect(credits.filter((m) => m.tx_id.startsWith('win:')).map((m) => m.amount).sort((a, b) => b - a)).toEqual([300, 150, 110].map((p) => p))
    expect(await pendingPayouts(databaseUrl)).toBe(0)
  }, 240_000)
})

/** Waits for the round (by id) to be settled. */
async function settleWait(base: string, room: string, round: string) {
  for (const end = Date.now() + 120_000; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    const { room: v } = await (await fetch(`${base}/api/game/rooms/${room}`)).json()
    if (v.round?.id === round && v.round.phase === 'settled') return
    if (v.round && v.round.id !== round) throw new Error('the round was replaced before it settled')
  }
  throw new Error('round never settled')
}

describe('rows that fail for good do not hide newer ones', () => {
  it('with more stuck payouts and slips than the sweep limit, a fresh one is still paid', async () => {
    const db = connect(await freshDatabase())
    await migrate(db)
    const st = createStore(db)
    const [{ id: room }] = await st.addRooms(1, { jackpot: 0 })
    const w = createWallet({ sql: db, store: st, platform: createPlatform({ url: fake.url, key: fake.key }), log: () => {}, sweepMs: 0, sweepLimit: 2 })
    try {
      const ghost = await seedPlayer(db, 'Ghost2') // unknown to the platform: every credit and debit is refused
      const now = Date.now()
      const round = await st.createRound({
        room_id: room, number: 1, seed: 1, course: ['spiral'], result: ORDER, salt: 'x', result_hash: resultHash(ORDER, 'x'),
        rules: roundRules(DEFAULT_RULES, {}, 'long') as never, opens_at: new Date(now), closes_at: new Date(now + 60_000),
      })
      for (let i = 0; i < 3; i++) {
        await db`insert into race_payouts (tx_id, player_id, round_id, kind, amount, ref, attempts) values (${'win:stuck' + i}, ${ghost}, ${round}, 'win', 100, 'win 0', 5)`
        const { id } = await st.createSlip({ playerId: ghost, roomId: room, roundId: round, key: `g${i}`, bets: [{ ball: 'ember', amount: 10 }], total: 10, maxPerRound: LIMIT })
        await db`update race_stakes set attempts = 5 where id = ${id}`
      }
      const good = await seedPlayer(db, 'Fresh', fake.addPlayer('Fresh', 1000))
      await db`insert into race_payouts (tx_id, player_id, round_id, kind, amount, ref) values ('win:fresh', ${good}, ${round}, 'win', 100, 'win 0')`
      const { id: slip } = await st.createSlip({ playerId: good, roomId: room, roundId: round, key: 'fresh', bets: [{ ball: 'ember', amount: 10 }], total: 10, maxPerRound: LIMIT })
      await w.sweep()
      expect((await db`select status from race_payouts where tx_id = 'win:fresh'`)[0].status).toBe('paid')
      expect((await db`select status from race_stakes where id = ${slip}`)[0].status).toBe('confirmed')
    } finally {
      w.stop(); await w.idle(); await db.end()
    }
  })
})
