// The games this platform hosts as their own services (Sword Forging first). Each one is named in
// PLATFORM_GAMES with its address (where the hub's PLAY sends the player) and the key its server
// sends as x-game-key, next to x-game-id, when it calls the wallet API (platform-api.ts).
//
//   PLATFORM_GAMES='[{ "id": "sword-forging", "url": "https://…", "key": "<at least 32 random characters>" }]'
//
// Anything wrong in it turns the whole list off (with one warning), rather than half-configuring games.

import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'

export interface PlatformGame {
  id: string
  url: string
  key: string
}

const ID = /^[a-z0-9-]{1,40}$/
const MIN_KEY = 32

const off = (warning: string) => ({ games: [] as PlatformGame[], warning: `PLATFORM_GAMES is off: ${warning}` })

/** The configured games, or none and a warning that names the problem. Never throws. */
export function parsePlatformGames(raw: string | undefined): { games: PlatformGame[]; warning: string | null } {
  if (!raw?.trim()) return { games: [], warning: null }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return off('it is not valid JSON')
  }
  if (!Array.isArray(value)) return off('it must be a JSON array of { id, url, key }')
  const games: PlatformGame[] = []
  for (const [i, entry] of value.entries()) {
    const e = (entry ?? {}) as Record<string, unknown>
    if (typeof e.id !== 'string' || !ID.test(e.id)) return off(`entry ${i}: the id must be lowercase letters, digits and hyphens`)
    if (games.some((g) => g.id === e.id)) return off(`entry ${i}: duplicate id ${e.id}`)
    let url: URL
    try {
      url = new URL(String(e.url))
    } catch {
      return off(`${e.id}: the url is not a valid http(s) address`)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return off(`${e.id}: the url is not a valid http(s) address`)
    if (typeof e.key !== 'string' || e.key.length < MIN_KEY) return off(`${e.id}: the key must be at least ${MIN_KEY} characters`)
    games.push({ id: e.id, url: url.toString().replace(/\/$/, ''), key: e.key })
  }
  return { games, warning: null }
}

const header = (req: IncomingMessage, name: string) => {
  const v = req.headers[name]
  return typeof v === 'string' ? v : undefined
}

/** The game whose server sent this request (x-game-id and a matching x-game-key), or null. */
export function callingGame(req: IncomingMessage, games: PlatformGame[]): PlatformGame | null {
  const id = header(req, 'x-game-id')
  const sent = header(req, 'x-game-key')
  const game = id ? games.find((g) => g.id === id) : undefined
  if (!game || sent === undefined) return null
  const a = Buffer.from(sent)
  const b = Buffer.from(game.key)
  // timingSafeEqual throws on different lengths; a wrong length is simply a wrong key.
  return a.length === b.length && timingSafeEqual(a, b) ? game : null
}
