// The /api handler: player API (game-api.ts), admin API (admin-api.ts) and the status check.
// Opens the database, creates the tables, makes the first owner account and starts the room
// engine. Without DATABASE_URL the game runs in the browser only and /api answers 503.
//
//   GET /api/status   { ok, database, engine, game, auth, games }   engine = off | starting | waiting | running | stopped | failed;
//                                                    game = rooms are (about to be) available;
//                                                    auth = Neon Auth's URL for sign-in, or null

import type { IncomingMessage, ServerResponse } from 'node:http'
import { createAdminApi } from './admin-api.ts'
import { createAdmins } from './admins.ts'
import { neonAuth, type Auth } from './auth.ts'
import { connect, migrate, type Sql } from './db.ts'
import { startEngine, type RoomEngine } from './engine.ts'
import { createGameApi } from './game-api.ts'
import { createPlatformApi } from './platform-api.ts'
import { HttpError, clientIp, send } from './http.ts'
import { createStore } from './store.ts'
import type { PlatformGame } from './platform.ts'

export interface ApiOptions {
  databaseUrl: string | undefined
  /** Run the room loops in this process (exactly one server instance should). */
  engine: boolean
  /** Folder holding the simulation worker and its bundle (server/sim). */
  simDir: string
  /** First start only: the owner account created when there are no admins yet. */
  adminEmail?: string
  /** ADMIN_SERVICE_KEY: lets a server (the Medusa admin) call /api/admin/* as a team member. */
  adminServiceKey?: string
  /** Neon Auth (NEON_AUTH_BASE_URL, NEON_AUTH_JWKS_URL): player accounts. */
  neonAuth?: { baseUrl: string; jwksUrl?: string }
  /** The games hosted as their own services (PLATFORM_GAMES, platform.ts). */
  platformGames?: PlatformGame[]
  /** Tests: a stand-in for Neon Auth. */
  auth?: (sql: Sql) => Auth
  initialRooms?: number
  simWorkers?: number
  ipOf?: (req: IncomingMessage) => string
  log?: (msg: string) => void
}

export type Api = ((req: IncomingMessage, res: ServerResponse) => Promise<boolean>) & { ready: Promise<void>; close: () => Promise<void> }

export function createApi(opts: ApiOptions): Api {
  const log = opts.log ?? ((m: string) => console.log(m))
  const ipOf = opts.ipOf ?? ((req: IncomingMessage) => clientIp(req))
  let sql: Sql | null = null
  let engine: RoomEngine | null = null
  let auth: Auth | null = null
  let error: string | null = opts.databaseUrl ? null : 'DATABASE_URL is not set'
  let closed = false

  const store = () => {
    if (!sql) throw new HttpError(503, error ?? 'Starting up')
    return createStoreCached()
  }
  let cachedStore: ReturnType<typeof createStore> | null = null
  const createStoreCached = () => (cachedStore ??= createStore(sql!))

  let gameApi: ReturnType<typeof createGameApi> | null = null
  let adminApi: ReturnType<typeof createAdminApi> | null = null
  let platformApi: ReturnType<typeof createPlatformApi> | null = null

  const ready = (async () => {
    if (!opts.databaseUrl) {
      log('[api] DATABASE_URL is not set: the game runs in the browser only, and the admin API is off')
      return
    }
    try {
      sql = connect(opts.databaseUrl)
      await migrate(sql)
      const s = createStoreCached()
      const admins = createAdmins(sql)
      auth = opts.auth ? opts.auth(sql) : opts.neonAuth?.baseUrl ? neonAuth(sql, opts.neonAuth) : null
      if (!auth) log('[auth] NEON_AUTH_BASE_URL is not set: players stay guests')
      try {
        await admins.bootstrap(opts.adminEmail, (m) => log(`[admin] ${m}`))
      } catch (err) {
        log(`[admin] could not create the owner account from ADMIN_EMAIL: ${err instanceof Error ? err.message : err}`)
      }
      gameApi = createGameApi({ store: s, engine: () => engine, ipOf, auth, startBalance: async () => (await s.rules()).rules.start_balance })
      platformApi = createPlatformApi({ store: s, games: opts.platformGames ?? [], currentPlayer: (req) => gameApi!.currentPlayer(req, true) })
      adminApi = createAdminApi({ store: s, admins, engine: () => engine, engineEnabled: opts.engine, ipOf, serviceKey: opts.adminServiceKey })
      if (opts.engine && !closed) {
        engine = await startEngine({ store: s, simDir: opts.simDir, initialRooms: opts.initialRooms, workers: opts.simWorkers, log: (m) => log(`[engine] ${m}`) })
        if (closed) await engine.stop()
      } else if (!opts.engine) log('[engine] off (GAME_ENGINE=off): rooms are not running in this process')
    } catch (err) {
      error = String(err instanceof Error ? err.message : err).replaceAll(opts.databaseUrl, '<DATABASE_URL>')
      log(`[api] could not start: ${error}`)
    }
  })()

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://localhost')
    } catch {
      return false // the static handler answers 400
    }
    if (!url.pathname.startsWith('/api/')) return false
    try {
      await ready
      if (req.method === 'GET' && url.pathname === '/api/status') {
        const state = engine?.state ?? 'off'
        // Rooms are (or are about to be) available: the client opens the lobby instead of the local room.
        const game = !error && Boolean(sql) && (state === 'starting' || state === 'waiting' || state === 'running')
        // games = the hosted games a player can launch (they need the database: launches and wallets live there)
        const games = sql && !error ? (opts.platformGames ?? []).map((g) => g.id) : []
        return send(res, 200, { ok: !error, database: Boolean(sql) && !error, engine: state, game, auth: auth?.url ?? null, games }), true
      }
      store() // 503 until the database is up
      if (adminApi && (await adminApi.handle(req, res, url))) return true
      if (platformApi && (await platformApi.handle(req, res, url.pathname))) return true
      if (gameApi && (await gameApi.handle(req, res, url.pathname))) return true
      return send(res, 404, { error: 'Not found' }), true
    } catch (err) {
      if (err instanceof HttpError) return send(res, err.status, { error: err.message, ...(err.code && { code: err.code }) }), true
      console.error('[api]', err)
      if (!res.headersSent) send(res, 500, { error: 'Server error' })
      else res.end()
      return true
    }
  }

  return Object.assign(handle, {
    ready,
    async close() {
      closed = true
      await ready.catch(() => {})
      gameApi?.close()
      await engine?.stop()
      engine = null
      await sql?.end({ timeout: 5 })
    },
  })
}
