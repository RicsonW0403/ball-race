// Player accounts (Neon Auth, a stand-in here): a guest wallet moves to the account on its first
// sign-in, every device signed in to the account shares it, and a stale sign-in never falls back
// to a guest wallet.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { connect, type Sql } from '../server/db.ts'
import { client, fakeAuth, freshDatabase, startServer } from './helpers.ts'

const neon = fakeAuth()
let srv: Awaited<ReturnType<typeof startServer>>
let sql: Sql

beforeAll(async () => {
  const url = await freshDatabase()
  srv = await startServer({ databaseUrl: url, auth: neon })
  sql = connect(url, { max: 2 })
})
afterAll(async () => {
  await srv.close()
  await sql.end()
})

/** A new guest: its token header and its player. */
async function guest() {
  const r = await client(srv.base).post('/api/game/players', {})
  expect(r.status).toBe(200)
  return { headers: { 'x-player-token': r.json.token as string }, player: r.json.player as { id: string; balance: number } }
}

const call = (method: string, path: string, headers: Record<string, string>) => client(srv.base).call(method, path, method === 'GET' ? undefined : {}, headers)

describe('player accounts', () => {
  it('the status check says where to sign in', async () => {
    expect((await call('GET', '/api/status', {})).json.auth).toBe(neon.auth.url)
  })

  it('the first sign-in takes over the guest wallet; the guest token stops working', async () => {
    const g = await guest()
    await sql`update race_players set balance = 12345 where id = ${g.player.id}`
    const user = neon.signUp('pat@example.com', { name: 'Pat' })
    const r = await call('POST', '/api/game/account', { ...user.headers, ...g.headers })
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ linked: 'guest', player: { id: g.player.id, balance: 12345, name: 'Pat' } })
    expect((await call('GET', '/api/game/me', g.headers)).status).toBe(401)
    expect((await call('GET', '/api/game/me', user.headers)).json).toMatchObject({ account: true, player: { id: g.player.id, balance: 12345 } })
  })

  it('another device signed in to the account gets the same wallet, and its own guest is left alone', async () => {
    const user = neon.signUp('sam@example.com')
    const first = await guest()
    const mine = (await call('POST', '/api/game/account', { ...user.headers, ...first.headers })).json.player
    const second = await guest()
    const r = await call('POST', '/api/game/account', { ...user.headers, ...second.headers })
    expect(r.json).toMatchObject({ linked: 'existing', player: { id: mine.id } })
    // the second device's guest was not merged or taken
    expect((await call('GET', '/api/game/me', second.headers)).json.player).toMatchObject({ id: second.player.id, balance: second.player.balance })
  })

  it('an account with no guest to take over starts a new wallet with the sign-up coins', async () => {
    const user = neon.signUp('new@example.com')
    const r = await call('POST', '/api/game/account', user.headers)
    expect(r.json.linked).toBe('new')
    const [{ start }] = await sql<{ start: number }[]>`select amount as start from race_ledger where player_id = ${r.json.player.id} and reason = 'signup'`
    expect(r.json.player.balance).toBe(start)
    expect(start).toBeGreaterThan(0)
  })

  it('two sign-ins at once make one wallet', async () => {
    const user = neon.signUp('twice@example.com')
    const [a, b] = await Promise.all([call('POST', '/api/game/account', user.headers), call('POST', '/api/game/account', user.headers)])
    expect(a.json.player.id).toBe(b.json.player.id)
    const [{ n }] = await sql<{ n: number }[]>`select count(*) as n from race_players p where p.id = ${a.json.player.id}`
    expect(n).toBe(1)
  })

  it('a guest already linked to one account cannot be taken by another', async () => {
    const g = await guest()
    const a = neon.signUp('a@example.com')
    const b = neon.signUp('b@example.com')
    expect((await call('POST', '/api/game/account', { ...a.headers, ...g.headers })).json.linked).toBe('guest')
    const r = await call('POST', '/api/game/account', { ...b.headers, ...g.headers })
    expect(r.json.linked).toBe('new')
    expect(r.json.player.id).not.toBe(g.player.id)
  })

  it('an expired sign-in is a 401 to refresh, never a guest wallet, even with a guest token', async () => {
    const g = await guest()
    const user = neon.signUp('stale@example.com')
    await call('POST', '/api/game/account', user.headers)
    neon.expire(user.id)
    const r = await call('GET', '/api/game/me', { ...user.headers, ...g.headers })
    expect(r.status).toBe(401)
    expect(r.json.code).toBe('auth_expired')
    expect((await call('POST', '/api/game/account', { ...user.headers, ...g.headers })).status).toBe(401)
    // the guest is untouched
    expect((await call('GET', '/api/game/me', g.headers)).json.player.id).toBe(g.player.id)
    neon.expire(user.id, false)
  })

  it('a signed-in player without a wallet yet is told to set it up', async () => {
    const user = neon.signUp('fresh@example.com')
    const r = await call('GET', '/api/game/me', user.headers)
    expect(r.status).toBe(401)
    expect(r.json.code).toBe('no_account_player')
  })
})
