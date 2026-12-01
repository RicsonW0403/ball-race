// Admin accounts: the team (race_admins) and its roles.
//
//  - Sign-in is not here: team members sign in at the Medusa admin, which calls /api/admin/* with the
//    service key (ADMIN_SERVICE_KEY) and names the acting member's email (see admin-api.ts).
//  - Roles: owner (everything, including admin accounts), admin (rules, rooms, player
//    balances), viewer (read-only). The role is read from the database on every request,
//    so a change or a disabled account takes effect at once.
//  - Adding someone: an owner adds their email and role; they sign in at the Medusa admin with a
//    Medusa account using that email.

import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Sql, Tx } from './db.ts'
import { HttpError } from './http.ts'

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
  /** Has acted through the Medusa admin at least once (a newly added admin hasn't). */
  active: boolean
  created_at: Date
  last_seen_at: Date | null
}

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

/** A warning for the startup log when ADMIN_SERVICE_KEY is set but short (null when fine or unset). */
export function serviceKeyWarning(key: string | undefined): string | null {
  if (!key || key.length >= 32) return null
  return `ADMIN_SERVICE_KEY is only ${key.length} characters; use at least 32 random ones (e.g. openssl rand -hex 32)`
}

const emailKey = (email: string) => email.trim().toLowerCase()

/** Columns of an Admin; the query must call race_admins `a`. */
const ADMIN_COLUMNS = (sql: Sql) =>
  sql`a.id, a.email, a.name, a.role, a.disabled, a.last_seen_at is not null as active, a.created_at, a.last_seen_at`

export type Admins = ReturnType<typeof createAdmins>

export function createAdmins(sql: Sql) {
  const touched = new Map<number, number>()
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

    /** First start: with no admin accounts yet, make ADMIN_EMAIL the owner (they sign in at the Medusa admin). */
    async bootstrap(email: string | undefined, log: (m: string) => void) {
      if (!email) return
      await sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext('race_admins'))`
        const [{ n }] = await tx<{ n: number }[]>`select count(*) as n from race_admins`
        if (n > 0) return
        const clean = checkEmail(email)
        await tx`insert into race_admins (email, email_key, name, role) values (${clean}, ${emailKey(clean)}, '', 'owner')`
        log(`made ${clean} the owner (from ADMIN_EMAIL): sign in at the Medusa admin with a Medusa account for this email`)
      })
    },

    // ---------- the team (owners only) ----------

    async list(): Promise<Admin[]> {
      return sql`select ${ADMIN_COLUMNS(sql)} from race_admins a order by id`
    },

    async get(id: number): Promise<Admin | null> {
      const [row] = await sql<Admin[]>`select ${ADMIN_COLUMNS(sql)} from race_admins a where id = ${id}`
      return row ?? null
    },

    /** Add an admin by email. They sign in at the Medusa admin with that email. */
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
      })
      return (await this.get(id))!
    },

    /** Mark an admin as seen, at most once a minute (in-memory throttle). */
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
