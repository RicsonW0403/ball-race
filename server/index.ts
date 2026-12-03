// Production server: serves the built game from dist/, and the /api routes.
// Run `npm run build` first, then `npm start`.

import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { createApi } from './api.ts'
import { createApp, hardenServer } from './app.ts'
import { serviceKeyWarning } from './admins.ts'
import { databaseUrl } from './db.ts'
import { parsePlatformGames } from './platform.ts'

const root = resolve(import.meta.dirname, '..')
const port = Number(process.env.PORT ?? 8787)

try {
  process.loadEnvFile(join(root, '.env'))
} catch {
  // .env is optional when the variables come from the environment
}

const keyWarning = serviceKeyWarning(process.env.ADMIN_SERVICE_KEY)
if (keyWarning) console.warn(`[admin] ${keyWarning}`)
const platform = parsePlatformGames(process.env.PLATFORM_GAMES)
if (platform.warning) console.warn(`[platform] ${platform.warning}`)

const api = createApi({
  databaseUrl: databaseUrl(),
  engine: process.env.GAME_ENGINE !== 'off',
  simDir: join(root, 'server', 'sim'),
  adminEmail: process.env.ADMIN_EMAIL || undefined,
  adminServiceKey: process.env.ADMIN_SERVICE_KEY || undefined,
  platformGames: platform.games,
  // race simulation worker threads (default: CPU cores - 1, at most 4); 1 on small instances
  simWorkers: process.env.SIM_WORKERS ? Math.max(1, Number(process.env.SIM_WORKERS) || 1) : undefined,
  neonAuth: process.env.NEON_AUTH_BASE_URL ? { baseUrl: process.env.NEON_AUTH_BASE_URL, jwksUrl: process.env.NEON_AUTH_JWKS_URL } : undefined,
})

// Log instead of crashing if something slips past the request handlers.
process.on('unhandledRejection', (err) => console.error('[unhandled]', err))

const rateLimit = process.env.RATE_LIMIT_PER_MIN ? Number(process.env.RATE_LIMIT_PER_MIN) : undefined
// Check request timeouts every second (Node's default is every 30 s).
const server = createServer({ connectionsCheckingInterval: 1000 }, createApp(api, join(root, 'dist'), { rateLimitPerMinute: rateLimit, authUrl: process.env.NEON_AUTH_BASE_URL || undefined, adminServiceKey: process.env.ADMIN_SERVICE_KEY || undefined, platformGames: platform.games, adminPortalUrl: process.env.ADMIN_PORTAL_URL || undefined }))
hardenServer(server)
server.listen(port, () => console.log(`Marble Derby on http://localhost:${port}`))

// Deploys stop the old instance with SIGTERM: stop the rooms (which voids and refunds the
// rounds they had open and lets the new server's engine take over), then close the database.
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sig, () => {
    console.log(`[server] ${sig}: stopping`)
    server.close()
    server.closeAllConnections()
    api.close().finally(() => process.exit(0))
    setTimeout(() => process.exit(0), 10_000).unref()
  })
}
