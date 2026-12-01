// Neon Auth (managed Better Auth): who a request's bearer token belongs to.
//
// The browser signs in with Neon Auth directly (the @neon/auth client, against NEON_AUTH_BASE_URL),
// asks it for a JWT (EdDSA, valid 15 minutes) and sends it here as `Authorization: Bearer <jwt>`.
// The token is checked against Neon Auth's published keys (JWKS); its `sub` is the Neon Auth user id.
//
//  - Players: a signed-in player's wallet is the race_players row with that auth_user_id.
//    A token's claims can be up to 15 minutes old (an email verified a moment ago still says false), so
//    the user is read fresh from Neon Auth's own table, neon_auth."user", which lives in the same database.
//  - Admins don't use this: the Medusa admin calls the admin API with the service key.

import type { IncomingMessage } from 'node:http'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import type { Sql } from './db.ts'

export interface AuthClaims {
  /** Neon Auth user id */
  sub: string
  email: string
  name: string
}

export interface AuthUser {
  id: string
  email: string
  name: string
  emailVerified: boolean
}

export interface Auth {
  /** Neon Auth's base URL, for the browser clients (it's public). */
  url: string
  /** The token's claims if it is a valid, unexpired Neon Auth JWT; otherwise null. */
  verify(token: string): Promise<AuthClaims | null>
  /** The user as Neon Auth has them now (null if unknown or banned). */
  user(id: string): Promise<AuthUser | null>
}

/** The bearer token on a request, if any. */
export function bearer(req: IncomingMessage): string | null {
  const m = /^Bearer\s+([\w.-]{1,4096})$/i.exec(String(req.headers.authorization ?? ''))
  return m ? m[1] : null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function neonAuth(sql: Sql, opts: { baseUrl: string; jwksUrl?: string }): Auth {
  const base = opts.baseUrl.replace(/\/$/, '')
  // Neon Auth issues its tokens for its own origin (iss and aud), not the full base URL.
  const origin = new URL(base).origin
  const jwks = createRemoteJWKSet(new URL(opts.jwksUrl || `${base}/.well-known/jwks.json`))
  return {
    url: base,
    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, jwks, { issuer: origin, audience: origin, algorithms: ['EdDSA'] })
        if (typeof payload.sub !== 'string' || !UUID.test(payload.sub)) return null
        return { sub: payload.sub, email: String(payload.email ?? ''), name: String(payload.name ?? '') }
      } catch {
        return null
      }
    },
    async user(id) {
      if (!UUID.test(id)) return null
      const [u] = await sql<{ id: string; email: string; name: string; verified: boolean; banned: boolean | null }[]>`
        select id::text as id, email, name, "emailVerified" as verified, banned
        from neon_auth."user" where id = ${id}::uuid`
      if (!u || u.banned) return null
      return { id: u.id, email: u.email, name: u.name, emailVerified: Boolean(u.verified) }
    },
  }
}
