import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'
import postgres from 'postgres'
import { inject } from 'vitest'
import { createApi } from '../server/api.ts'
import type { Auth, AuthUser } from '../server/auth.ts'
import { createApp, hubOriginOf } from '../server/app.ts'
import { createPlatform } from '../server/platform-client.ts'
import type { FakePlatform } from './fake-platform.ts'

export const root = resolve(import.meta.dirname, '..')

/** A new, empty database on the test Postgres. */
export async function freshDatabase(): Promise<string> {
  const base = inject('pgUrl')
  const name = `t_${randomBytes(6).toString('hex')}`
  const admin = postgres(`${base}/postgres`, { onnotice: () => {} })
  await admin.unsafe(`create database ${name}`)
  await admin.end()
  return `${base}/${name}`
}

/**
 * A stand-in for Neon Auth (see server/auth.ts): users live in memory and a token is
 * "fake.<user id>". `expire` makes a user's tokens fail verification, like a JWT past its 15 minutes.
 */
export function fakeAuth() {
  const users = new Map<string, AuthUser & { expired?: boolean }>()
  const auth: Auth = {
    url: 'https://auth.test/neondb/auth',
    async verify(token) {
      const u = users.get(token.replace(/^fake\./, ''))
      return u && !u.expired && token.startsWith('fake.') ? { sub: u.id, email: u.email, name: u.name } : null
    },
    async user(id) {
      const u = users.get(id)
      return u ? { id: u.id, email: u.email, name: u.name, emailVerified: u.emailVerified } : null
    },
  }
  return {
    auth,
    /** A new Neon Auth user; returns its id and a bearer header for it. */
    signUp(email: string, { verified = true, name = email.split('@')[0] } = {}) {
      const id = crypto.randomUUID()
      users.set(id, { id, email, name, emailVerified: verified })
      return { id, headers: { authorization: `Bearer fake.${id}` } }
    },
    verify(id: string) {
      users.get(id)!.emailVerified = true
    },
    expire(id: string, expired = true) {
      users.get(id)!.expired = expired
    },
  }
}

/** The real app (API + static files) on a random local port, with the room engine off unless asked for. */
export async function startServer(opts: { databaseUrl?: string; engine?: boolean; adminEmail?: string; auth?: ReturnType<typeof fakeAuth>; adminServiceKey?: string; adminPortalUrl?: string; rateLimitPerMinute?: number; platform?: FakePlatform } = {}) {
  const api = createApi({
    databaseUrl: opts.databaseUrl,
    engine: opts.engine ?? false,
    simWorkers: 1,
    simDir: join(root, 'server', 'sim'),
    adminEmail: opts.adminEmail,
    adminServiceKey: opts.adminServiceKey,
    platformUrl: opts.platform?.url,
    platformKey: opts.platform?.key,
    platform: opts.platform && createPlatform({ url: opts.platform.url, key: opts.platform.key }),
    auth: opts.auth && (() => opts.auth!.auth),
    // Every test request comes from 127.0.0.1; a header stands in for other addresses.
    ipOf: (req) => String(req.headers['x-test-ip'] ?? '127.0.0.1'),
    log: () => {},
  })
  await api.ready
  const server: Server = createServer(createApp(api, join(root, 'dist'), { rateLimitPerMinute: opts.rateLimitPerMinute ?? 0, adminServiceKey: opts.adminServiceKey, adminPortalUrl: opts.adminPortalUrl, hubOrigin: hubOriginOf(opts.databaseUrl, opts.platform?.url, opts.platform?.key) }))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    base,
    async close() {
      server.closeAllConnections()
      await new Promise((r) => server.close(r))
      await api.close()
    },
  }
}

/** A tiny client that keeps its own session cookie, like one browser. */
export function client(base: string) {
  let cookie = ''
  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const set = res.headers.get('set-cookie')
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0]
    const json = (await res.json().catch(() => null)) as Record<string, any> | null
    return { status: res.status, json: json ?? {} }
  }
  return {
    get: (path: string) => call('GET', path),
    post: (path: string, body: unknown = {}) => call('POST', path, body),
    put: (path: string, body: unknown) => call('PUT', path, body),
    call,
    get cookie() {
      return cookie
    },
    set cookie(v: string) {
      cookie = v
    },
  }
}
