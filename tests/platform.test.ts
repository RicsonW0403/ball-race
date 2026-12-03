// The platform side of games that run as their own services (Sword Forging first): which games the
// platform knows (PLATFORM_GAMES), launching one with a one-time token, and the wallet API the
// games call with their key. Against a real Postgres.

import type { IncomingMessage } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { callingGame, parsePlatformGames, type PlatformGame } from '../server/platform.ts'
import { connect, type Sql } from '../server/db.ts'
import { createStore } from '../server/store.ts'
import { client, fakeAuth, freshDatabase, startServer } from './helpers.ts'

const KEY = 'k'.repeat(40)
const GAME: PlatformGame = { id: 'sword-forging', url: 'http://localhost:5174', key: KEY }
const gameHeaders = { 'x-game-id': 'sword-forging', 'x-game-key': KEY }
const OTHER: PlatformGame = { id: 'other-game', url: 'https://other.example', key: 'o'.repeat(40) }
const req = (headers: Record<string, string>) => ({ headers }) as unknown as IncomingMessage

describe('platform games', () => {
  it('accepts a valid list', () => {
    expect(parsePlatformGames(JSON.stringify([GAME]))).toEqual({ games: [GAME], warning: null })
  })

  it('is off, quietly, when unset', () => {
    expect(parsePlatformGames(undefined)).toEqual({ games: [], warning: null })
    expect(parsePlatformGames('  ')).toEqual({ games: [], warning: null })
  })

  it('is off, with a warning naming the problem, when anything is wrong', () => {
    const cases: [string, string][] = [
      ['nope', 'JSON'],
      ['{}', 'array'],
      [JSON.stringify([{ ...GAME, key: 'k'.repeat(31) }]), 'key'],
      [JSON.stringify([GAME, { ...GAME, url: 'http://localhost:5175' }]), 'duplicate'],
      [JSON.stringify([{ ...GAME, id: 'Sword Forging' }]), 'id'],
      [JSON.stringify([{ ...GAME, url: 'ftp://x' }]), 'url'],
      [JSON.stringify([GAME, { id: 'other' }]), 'url'],
    ]
    for (const [raw, word] of cases) {
      const r = parsePlatformGames(raw)
      expect(r.games, raw).toEqual([])
      expect(r.warning, raw).toContain(word)
    }
  })

  it('knows a calling game only by its id and key', () => {
    expect(callingGame(req(gameHeaders), [GAME])).toEqual(GAME)
    expect(callingGame(req({ ...gameHeaders, 'x-game-key': 'x'.repeat(40) }), [GAME])).toBeNull()
    expect(callingGame(req({ ...gameHeaders, 'x-game-id': 'other' }), [GAME])).toBeNull()
    expect(callingGame(req({}), [GAME])).toBeNull()
    expect(callingGame(req(gameHeaders), [])).toBeNull()
  })
})

describe('platform status and rate limit', () => {
  let on: Awaited<ReturnType<typeof startServer>>
  let off: Awaited<ReturnType<typeof startServer>>
  beforeAll(async () => {
    on = await startServer({ databaseUrl: await freshDatabase(), platformGames: [GAME], rateLimitPerMinute: 2 })
    off = await startServer({ databaseUrl: await freshDatabase() })
  })
  afterAll(async () => {
    await on.close()
    await off.close()
  })

  it('/api/status lists the games', async () => {
    // (with the game key, so this call doesn't use up the rate limit tested below)
    expect((await client(on.base).call('GET', '/api/status', undefined, gameHeaders)).json.games).toEqual(['sword-forging'])
    expect((await client(off.base).get('/api/status')).json.games).toEqual([])
  })

  it('a game server is not rate limited; anyone else is', async () => {
    const withKey = client(on.base)
    const statuses = []
    for (let i = 0; i < 3; i++) statuses.push((await withKey.call('GET', '/api/status', undefined, gameHeaders)).status)
    expect(statuses).toEqual([200, 200, 200])
    const plain = client(on.base)
    const plainStatuses = []
    for (let i = 0; i < 3; i++) plainStatuses.push((await plain.get('/api/status')).status)
    expect(plainStatuses).toEqual([200, 200, 429])
  })
})

describe('launch', () => {
  const neon = fakeAuth()
  let srv: Awaited<ReturnType<typeof startServer>>
  let bare: Awaited<ReturnType<typeof startServer>>
  let sql: Sql
  beforeAll(async () => {
    const url = await freshDatabase()
    srv = await startServer({ databaseUrl: url, platformGames: [GAME, OTHER], auth: neon })
    bare = await startServer({ databaseUrl: await freshDatabase() })
    sql = connect(url, { max: 2 })
  })
  afterAll(async () => {
    await srv.close()
    await bare.close()
    await sql.end()
  })

  async function guest() {
    const r = await client(srv.base).post('/api/game/players', {})
    return { headers: { 'x-player-token': r.json.token as string }, id: r.json.player.id as string }
  }
  const launch = (headers: Record<string, string>, game = 'sword-forging', base = srv.base) =>
    client(base).call('POST', '/api/platform/launch', { game }, headers)
  const redeem = (token: string, headers: Record<string, string> = gameHeaders, base = srv.base) =>
    client(base).call('POST', '/api/wallet/launch/redeem', { token }, headers)
  const tokenOf = (url: string) => new URL(url).searchParams.get('launch')!

  it('gives the player a one-time link the game redeems for that player', async () => {
    const g = await guest()
    const r = await launch(g.headers)
    expect(r.status).toBe(200)
    expect(r.json.url).toMatch(/^http:\/\/localhost:5174\/\?launch=[\w-]{20,}$/)
    const first = await redeem(tokenOf(r.json.url))
    expect(first.status).toBe(200)
    expect(first.json).toMatchObject({ player: { id: g.id }, balance: 100_000 })
    expect(typeof first.json.player.name).toBe('string')
    const again = await redeem(tokenOf(r.json.url))
    expect([again.status, again.json.code]).toEqual([404, 'bad_launch'])
  })

  it('a token works only for its own game, only before it expires, and only with the key', async () => {
    const g = await guest()
    const url = (await launch(g.headers)).json.url as string
    const other = await redeem(tokenOf(url), { 'x-game-id': OTHER.id, 'x-game-key': OTHER.key })
    expect([other.status, other.json.code]).toEqual([404, 'bad_launch'])
    const noKey = await redeem(tokenOf(url), {})
    expect([noKey.status, noKey.json.code]).toEqual([401, 'bad_game_key'])
    const wrongKey = await redeem(tokenOf(url), { ...gameHeaders, 'x-game-key': 'x'.repeat(40) })
    expect([wrongKey.status, wrongKey.json.code]).toEqual([401, 'bad_game_key'])
    const expired = await createStore(sql).createLaunch(g.id, 'sword-forging', -1)
    const late = await redeem(expired)
    expect([late.status, late.json.code]).toEqual([404, 'bad_launch'])
    // still unused by all that: the right game can redeem it
    expect((await redeem(tokenOf(url))).status).toBe(200)
  })

  it('refuses an unknown game and a request with no player', async () => {
    const g = await guest()
    const unknown = await launch(g.headers, 'nope')
    expect([unknown.status, unknown.json.code]).toEqual([404, 'no_game'])
    expect((await launch({})).status).toBe(401)
  })

  it('a signed-in player launches with the account wallet', async () => {
    const user = neon.signUp('lee@example.com')
    expect((await client(srv.base).call('POST', '/api/game/account', {}, user.headers)).status).toBe(200)
    const me = await client(srv.base).call('GET', '/api/game/me', undefined, user.headers)
    const r = await launch(user.headers)
    expect((await redeem(tokenOf(r.json.url))).json.player.id).toBe(me.json.player.id)
  })

  it('is off when no games are configured', async () => {
    const r = await client(bare.base).post('/api/game/players', {})
    expect((await launch({ 'x-player-token': r.json.token }, 'sword-forging', bare.base)).status).toBe(404)
    expect((await redeem('x', gameHeaders, bare.base)).status).toBe(404)
  })
})
