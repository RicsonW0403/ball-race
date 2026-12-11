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
export async function startServer(opts: { databaseUrl?: string; engine?: boolean; adminServiceKey?: string; rateLimitPerMinute?: number; platform?: FakePlatform; sweepMs?: number; initialRooms?: number } = {}) {
  const api = createApi({
    databaseUrl: opts.databaseUrl,
    engine: opts.engine ?? false,
    // one room, unless the database has some already: 40 rooms on one simulation worker would be slow
    initialRooms: opts.initialRooms ?? 1,
    sweepMs: opts.sweepMs,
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
    api,
    async close() {
      server.closeAllConnections()
      await new Promise((r) => server.close(r))
      await api.close()
    },
  }
}

/** A player added to the fake platform with `balance` cents, and their game session from a launch. */
export async function session(base: string, fake: FakePlatform, name: string, balance: number) {
  const id = fake.addPlayer(name, balance)
  const r = await fetch(`${base}/api/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ launch: fake.launch(id) }) })
  if (r.status !== 200) throw new Error(`session for ${name}: HTTP ${r.status}`)
  const { token } = (await r.json()) as { token: string }
  return { id, headers: { 'x-session-token': token } }
}

/** POST a slip to the room's open round (its id read from GET /api/game/rooms/:id). */
export async function confirm(base: string, player: { headers: Record<string, string> }, roomId: string, slip: { key: string; bets: { picks: string[]; amount: number }[] }) {
  const { room } = (await (await fetch(`${base}/api/game/rooms/${roomId}`, { headers: player.headers })).json()) as { room: { round: { id: string } | null } }
  return fetch(`${base}/api/game/rooms/${roomId}/slips`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...player.headers },
    body: JSON.stringify({ ...slip, round_id: room.round?.id }),
  })
}

/** Polls the room every 100 ms until its round is in `phase`; returns that round. */
export async function waitForPhase(base: string, roomId: string, phase: string, timeoutMs = 20_000): Promise<{ id: string } & Record<string, any>> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const r = await fetch(`${base}/api/game/rooms/${roomId}`)
    if (r.status === 200) {
      const { room } = (await r.json()) as { room: { round: ({ id: string; phase: string } & Record<string, any>) | null } }
      if (room.round?.phase === phase) return room.round
    }
    if (Date.now() > end) throw new Error(`room ${roomId}: timed out waiting for ${phase}`)
    await new Promise((res) => setTimeout(res, 100))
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
