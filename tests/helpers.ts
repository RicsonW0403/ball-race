import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'
import postgres from 'postgres'
import { inject } from 'vitest'
import { createApi } from '../server/api.ts'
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

/** A player as the hub would have sent them (no balance: money lives on the platform). */
export async function seedPlayer(sql: postgres.Sql, name: string, id: string = randomUUID()) {
  await sql`insert into race_players (id, name) values (${id}, ${name})`
  return id
}

/** An open bet row, as a confirmed slip will leave it (Task 4 builds these through slips). */
export async function seedBet(sql: postgres.Sql, b: { roundId: number; roomId: number; playerId: string; ball: string; amount: number }) {
  await sql`
    insert into race_bets (round_id, room_id, player_id, ball, amount) values (${b.roundId}, ${b.roomId}, ${b.playerId}, ${b.ball}, ${b.amount})
    on conflict (round_id, player_id, ball) do update set amount = race_bets.amount + excluded.amount`
}

/** The real app (API + static files) on a random local port, with the room engine off unless asked for. */
export async function startServer(opts: { databaseUrl?: string; engine?: boolean; adminServiceKey?: string; rateLimitPerMinute?: number; platform?: FakePlatform } = {}) {
  const api = createApi({
    databaseUrl: opts.databaseUrl,
    engine: opts.engine ?? false,
    simWorkers: 1,
    simDir: join(root, 'server', 'sim'),
    adminServiceKey: opts.adminServiceKey,
    platformUrl: opts.platform?.url,
    platformKey: opts.platform?.key,
    platform: opts.platform && createPlatform({ url: opts.platform.url, key: opts.platform.key }),
    // Every test request comes from 127.0.0.1; a header stands in for other addresses.
    ipOf: (req) => String(req.headers['x-test-ip'] ?? '127.0.0.1'),
    log: () => {},
  })
  await api.ready
  const server: Server = createServer(createApp(api, join(root, 'dist'), { rateLimitPerMinute: opts.rateLimitPerMinute ?? 0, adminServiceKey: opts.adminServiceKey, hubOrigin: hubOriginOf(opts.databaseUrl, opts.platform?.url, opts.platform?.key) }))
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
