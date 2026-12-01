// Admin accounts: Neon Auth sign-in, sessions and roles.
//
//  - Sign-in: the admin signs in with Neon Auth in the browser (email + password, see auth.ts) and
//    hands its token to POST /api/admin/login. The email must be verified with Neon Auth and be on
//    the team (race_admins); then this app starts its own session. Passwords, password resets and
//    email verification are Neon Auth's.
//  - Roles: owner (everything, including admin accounts), admin (rules, rooms, player
//    balances), viewer (read-only). The role is read from the database on every request,
//    so a change or a disabled account takes effect at once.
//  - Sessions: a random 256-bit token in an HttpOnly, SameSite=Strict cookie (Secure over
//    HTTPS), valid 12 hours; the database keeps only its SHA-256.
//  - Adding someone: an owner adds their email and role; they create a Neon Auth account with that
//    email (or sign in with the one they have), verify it, and they're in.

import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { AuthUser } from './auth.ts'
import type { Sql, Tx } from './db.ts'
import { HttpError, cookieValue, isHttps } from './http.ts'
import { hashToken } from './store.ts'

export type Role = 'owner' | 'admin' | 'viewer'
export const ROLES: Role[] = ['owner', 'admin', 'viewer']
const RANK: Record<Role, number> = { viewer: 1, admin: 2, owner: 3 }
export const atLeast = (role: Role, needed: Role) => RANK[role] >= RANK[needed]

export interface Admin {
  id: number
  email: string
  name: string
  role: Role
  disabled: boolean
  /** Has signed in with Neon Auth at least once (a newly added admin hasn't). */
  active: boolean
  created_at: Date
  last_seen_at: Date | null
}

export const COOKIE = 'br_admin'
export const SESSION_MS = 12 * 60 * 60 * 1000
const TOUCH_MS = 60_000
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/

export function checkEmail(email: unknown): string {
  if (typeof email !== 'string' || email.length > 254 || !EMAIL.test(email.trim())) throw new HttpError(400, 'Enter a valid email address.')
  return email.trim()
}

export function checkRole(role: unknown): Role {
  if (typeof role !== 'string' || !ROLES.includes(role as Role)) throw new HttpError(400, 'Role must be owner, admin or viewer.')
  return role as Role
}

/** Does the request carry the server's service key (x-admin-key)? False when no key is configured. */
export function hasServiceKey(req: IncomingMessage, key: string | undefined): boolean {
  const sent = req.headers['x-admin-key']
  if (!key || typeof sent !== 'string') return false
  const a = Buffer.from(sent)
  const b = Buffer.from(key)
  // timingSafeEqual throws on different lengths; a wrong length is simply a wrong key.
  return a.length === b.length && timingSafeEqual(a, b)
}

const emailKey = (email: string) => email.trim().toLowerCase()

/** Columns of an Admin; the query must call race_admins `a`. */
const ADMIN_COLUMNS = (sql: Sql) =>
  sql`a.id, a.email, a.name, a.role, a.disabled, a.auth_user_id is not null as active, a.created_at, a.last_seen_at`

export type Admins = ReturnType<typeof createAdmins>

export function createAdmins(sql: Sql) {
  const touched = new Map<number, number>()
  function newToken() {
    const token = randomBytes(32).toString('base64url')
    return { token, hash: hashToken(token) }
  }

  async function startSession(req: IncomingMessage, adminId: number, ip: string) {
    const { token, hash } = newToken()
    await sql`
      insert into race_admin_sessions (token_hash, admin_id, expires_at, ip, user_agent)
      values (${hash}, ${adminId}, ${new Date(Date.now() + SESSION_MS)}, ${ip}, ${String(req.headers['user-agent'] ?? '').slice(0, 300) || null})`
    // Drop this admin's expired sessions while we're here.
    await sql`delete from race_admin_sessions where admin_id = ${adminId} and expires_at < now()`
    return sessionCookie(req, token, SESSION_MS / 1000)
  }

  function sessionCookie(req: IncomingMessage, value: string, maxAgeSec: number) {
    return [`${COOKIE}=${value}`, 'Path=/api', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSec}`, ...(isHttps(req) ? ['Secure'] : [])].join('; ')
  }

  async function activeOwners(tx: Tx, excludeId?: number) {
    const [{ n }] = await tx<{ n: number }[]>`
      select count(*) as n from race_admins
      where role = 'owner' and not disabled ${excludeId ? tx`and id <> ${excludeId}` : tx``}`
    return n
  }

  return {
    async count() {
      const [{ n }] = await sql<{ n: number }[]>`select count(*) as n from race_admins`
      return n
    },

    /** First start: with no admin accounts yet, make ADMIN_EMAIL the owner (they sign in with Neon Auth). */
    async bootstrap(email: string | undefined, log: (m: string) => void) {
      if (!email) return
      await sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext('race_admins'))`
        const [{ n }] = await tx<{ n: number }[]>`select count(*) as n from race_admins`
        if (n > 0) return
        const clean = checkEmail(email)
        await tx`insert into race_admins (email, email_key, name, role) values (${clean}, ${emailKey(clean)}, '', 'owner')`
        log(`made ${clean} the owner (from ADMIN_EMAIL): sign in at /admin with a Neon Auth account for this email`)
      })
    },

    /** The signed-in admin, or null. Reads the account on every request, so role and disabled changes apply at once. */
    async current(req: IncomingMessage): Promise<(Admin & { sessionHash: string }) | null> {
      const token = cookieValue(req, COOKIE)
      if (!token || token.length > 100) return null
      const hash = hashToken(token)
      const [row] = await sql<(Admin & { session_seen: Date })[]>`
        select ${ADMIN_COLUMNS(sql)}, s.last_seen_at as session_seen
        from race_admin_sessions s join race_admins a on a.id = s.admin_id
        where s.token_hash = ${hash} and s.expires_at > now() and not a.disabled`
      if (!row) return null
      if (Date.now() - row.session_seen.getTime() > TOUCH_MS) {
        await sql`update race_admin_sessions set last_seen_at = now() where token_hash = ${hash}`
        await sql`update race_admins set last_seen_at = now() where id = ${row.id}`
      }
      const { session_seen: _s, ...admin } = row
      return { ...admin, sessionHash: hash }
    },

    /**
     * Start a session for a Neon Auth user (already checked by the caller: a valid token, the user read
     * fresh from Neon Auth). Needs a verified email that is on the team and not disabled.
     */
    async signIn(req: IncomingMessage, ip: string, user: AuthUser) {
      if (!user.emailVerified) throw new HttpError(403, 'Verify your email address first.', 'verify_email')
      const [row] = await sql<{ id: number; disabled: boolean }[]>`
        select id, disabled from race_admins where email_key = ${emailKey(user.email)}`
      if (!row) throw new HttpError(403, `${user.email} is not on the admin team. Ask an owner to add this email.`, 'not_admin')
      if (row.disabled) throw new HttpError(403, 'This account is disabled', 'disabled')
      // The email is verified with Neon Auth, so whoever holds it now is this admin.
      await sql`update race_admins set auth_user_id = ${user.id}, last_seen_at = now() where id = ${row.id}`
      return startSession(req, row.id, ip)
    },

    async logout(req: IncomingMessage) {
      const token = cookieValue(req, COOKIE)
      if (token) await sql`delete from race_admin_sessions where token_hash = ${hashToken(token)}`
      return sessionCookie(req, '', 0)
    },

    // ---------- the team (owners only) ----------

    async list(): Promise<(Admin & { sessions: number })[]> {
      return sql`
        select ${ADMIN_COLUMNS(sql)},
          (select count(*) from race_admin_sessions s where s.admin_id = a.id and s.expires_at > now()) as sessions
        from race_admins a order by id`
    },

    async get(id: number): Promise<Admin | null> {
      const [row] = await sql<Admin[]>`select ${ADMIN_COLUMNS(sql)} from race_admins a where id = ${id}`
      return row ?? null
    },

    /** Add an admin by email. They sign in with a Neon Auth account for that email. */
    async invite(emailIn: unknown, nameIn: unknown, roleIn: unknown) {
      const email = checkEmail(emailIn)
      const role = checkRole(roleIn)
      const name = typeof nameIn === 'string' ? nameIn.trim().slice(0, 60) : ''
      const [row] = await sql<{ id: number }[]>`
        insert into race_admins (email, email_key, name, role) values (${email}, ${emailKey(email)}, ${name}, ${role})
        on conflict (email_key) do nothing returning id`
      if (!row) throw new HttpError(409, 'There is already an admin with this email')
      return (await this.get(row.id))!
    },

    /** Change name, role or disabled. The last active owner can't lose the owner role or be disabled. */
    async update(id: number, patch: { name?: unknown; role?: unknown; disabled?: unknown }) {
      const target = await this.get(id)
      if (!target) throw new HttpError(404, 'No such admin')
      const role = patch.role === undefined ? undefined : checkRole(patch.role)
      if (patch.disabled !== undefined && typeof patch.disabled !== 'boolean') throw new HttpError(400, 'disabled must be true or false')
      const disabled = patch.disabled as boolean | undefined
      const name = patch.name === undefined ? undefined : typeof patch.name === 'string' ? patch.name.trim().slice(0, 60) : ''
      const losesOwner = target.role === 'owner' && !target.disabled && ((role && role !== 'owner') || disabled === true)
      await sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext('race_admins'))`
        if (losesOwner && (await activeOwners(tx, id)) === 0) {
          throw new HttpError(400, 'Every team needs at least one active owner. Make someone else an owner first.')
        }
        await tx`
          update race_admins set
            name = coalesce(${name ?? null}, name),
            role = coalesce(${role ?? null}, role),
            disabled = coalesce(${disabled ?? null}, disabled)
          where id = ${id}`
        // A disabled account is signed out everywhere at once.
        if (disabled) await tx`delete from race_admin_sessions where admin_id = ${id}`
      })
      return (await this.get(id))!
    },

    async signOutEverywhere(id: number) {
      const rows = await sql`delete from race_admin_sessions where admin_id = ${id} returning token_hash`
      return rows.length
    },

    /** Mark an admin as seen, at most once a minute (in-memory throttle: service-key requests have no session to hold it). */
    async touch(id: number) {
      const now = Date.now()
      if (now - (touched.get(id) ?? 0) < TOUCH_MS) return
      touched.set(id, now)
      await sql`update race_admins set last_seen_at = now() where id = ${id}`
    },

    /** An admin by email (any disabled state), for the command-line tool and service-key requests. */
    async byEmail(email: string) {
      const [row] = await sql<Admin[]>`select ${ADMIN_COLUMNS(sql)} from race_admins a where email_key = ${emailKey(email)}`
      return row ?? null
    },
  }
}
