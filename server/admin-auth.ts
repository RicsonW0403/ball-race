// Who is calling the admin API. Only the Medusa admin (server to server) can: it sends the service
// key plus the team member it acts for and that member's role. The platform trusts the role that
// comes with a valid key and checks it against each route's minimum.

import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { HttpError } from './http.ts'

export type Role = 'viewer' | 'admin' | 'owner'
export interface Admin {
  email: string
  role: Role
}

const RANK: Record<Role, number> = { viewer: 0, admin: 1, owner: 2 }
const isRole = (v: unknown): v is Role => typeof v === 'string' && Object.hasOwn(RANK, v)

const header = (req: IncomingMessage, name: string) => {
  const v = req.headers[name]
  return typeof v === 'string' ? v : undefined
}

/** Whether the request carries the admin service key (constant time). */
export function hasServiceKey(req: IncomingMessage, key?: string): boolean {
  const sent = header(req, 'x-admin-key')
  if (!key || sent === undefined) return false
  const a = Buffer.from(sent)
  const b = Buffer.from(key)
  // timingSafeEqual throws on different lengths; a wrong length is simply a wrong key.
  return a.length === b.length && timingSafeEqual(a, b)
}

export function requireAdmin(req: IncomingMessage, key: string | undefined, min: Role): Admin {
  if (!hasServiceKey(req, key)) throw new HttpError(401, 'Missing or wrong admin key', 'bad_admin_key')
  const email = header(req, 'x-admin-email')?.trim() ?? ''
  const role = header(req, 'x-admin-role')
  if (!email || email.length > 200 || !isRole(role)) throw new HttpError(401, 'x-admin-email and a valid x-admin-role are required', 'bad_admin')
  if (RANK[role] < RANK[min]) throw new HttpError(403, `This needs the ${min} role`, 'forbidden')
  return { email, role }
}
