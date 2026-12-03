// The platform side of games that run as their own services (Sword Forging first): which games the
// platform knows (PLATFORM_GAMES), launching one with a one-time token, and the wallet API the
// games call with their key. Against a real Postgres.

import type { IncomingMessage } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { callingGame, parsePlatformGames, type PlatformGame } from '../server/platform.ts'
import { client, freshDatabase, startServer } from './helpers.ts'

const KEY = 'k'.repeat(40)
const GAME: PlatformGame = { id: 'sword-forging', url: 'http://localhost:5174', key: KEY }
const gameHeaders = { 'x-game-id': 'sword-forging', 'x-game-key': KEY }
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
