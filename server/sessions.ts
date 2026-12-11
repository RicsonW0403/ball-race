// Player sessions. The hub's PLAY opens the page with a one-time ?launch= token from the platform;
// the page sends it to POST /api/session, which redeems it with the platform (server to server) and
// answers with a game session token. The page keeps that token and sends it as x-session-token.
//
//  - The token is 32 random bytes (base64url); only its sha256 is stored (race_logins).
//  - A session lasts 24 hours. Each launch replaces the player's session: their older logins are
//    deleted, so a token from an earlier launch (another tab, another device) answers 401 no_session.

import { createHash, randomBytes } from 'node:crypto'
import type { Sql } from './db.ts'
import { HttpError } from './http.ts'
import { PlatformError, type Platform } from './platform-client.ts'

export const SESSION_MS = 24 * 3600_000
const TOKEN = /^[A-Za-z0-9_-]{43}$/

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

export interface SessionPlayer {
  id: string
  name: string
}

export type Sessions = ReturnType<typeof createSessions>

export function createSessions(sql: Sql, platform: Platform, log: (...a: unknown[]) => void = console.log) {
  return {
    async start(launch: unknown): Promise<{ token: string; player: SessionPlayer; balance: number }> {
      if (typeof launch !== 'string' || !launch || launch.length > 200) throw new HttpError(404, 'This launch link is not valid. Open Marble Derby from MINI GAMES.', 'bad_launch')
      let redeemed
      try {
        redeemed = await platform.redeem(launch)
      } catch (err) {
        if (err instanceof PlatformError && err.code === 'bad_launch') {
          throw new HttpError(404, 'This launch link is not valid (used or expired). Open Marble Derby from MINI GAMES.', 'bad_launch')
        }
        log('[session] redeem failed:', err instanceof PlatformError ? `${err.code} (${err.status}) ${err.message}` : err)
        throw new HttpError(502, "Can't reach the wallet right now. Try again shortly.", 'unreachable')
      }
      const { player, balance } = redeemed
      const id = player.id.toLowerCase()
      const token = randomBytes(32).toString('base64url')
      await sql.begin(async (tx) => {
        await tx`
          insert into race_players (id, name) values (${id}, ${player.name})
          on conflict (id) do update set name = excluded.name, last_seen_at = now()`
        await tx`delete from race_logins where player_id = ${id}`
        await tx`insert into race_logins (token_hash, player_id, expires_at) values (${hashToken(token)}, ${id}, ${new Date(Date.now() + SESSION_MS)})`
      })
      return { token, player: { id, name: player.name }, balance }
    },

    /** The session's player, or null when the token is missing, unknown, replaced or expired. */
    async playerOf(token: string | undefined): Promise<SessionPlayer | null> {
      if (!token || !TOKEN.test(token)) return null
      const [row] = await sql<SessionPlayer[]>`
        select p.id, p.name from race_logins l join race_players p on p.id = l.player_id
        where l.token_hash = ${hashToken(token)} and l.expires_at > now()`
      return row ?? null
    },
  }
}
