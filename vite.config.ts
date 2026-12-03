import { defineConfig, loadEnv, type Plugin } from 'vite'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { serviceKeyWarning } from './server/admins.ts'
import { createApi } from './server/api.ts'
import { databaseUrl } from './server/db.ts'
import { parsePlatformGames } from './server/platform.ts'

const root = fileURLToPath(new URL('.', import.meta.url))

/** Serves /api (and runs the rooms) from the dev server, so `npm run dev` is all you need. */
function gameApi(env: Record<string, string>): Plugin {
  return {
    name: 'game-api',
    configureServer(server) {
      const keyWarning = serviceKeyWarning(env.ADMIN_SERVICE_KEY)
      if (keyWarning) console.warn(`[admin] ${keyWarning}`)
      const platform = parsePlatformGames(env.PLATFORM_GAMES)
      if (platform.warning) console.warn(`[platform] ${platform.warning}`)
      const api = createApi({
        databaseUrl: databaseUrl(env),
        engine: env.GAME_ENGINE !== 'off',
        simDir: resolve(root, 'server/sim'),
        adminEmail: env.ADMIN_EMAIL || undefined,
        adminServiceKey: env.ADMIN_SERVICE_KEY || undefined,
        platformGames: platform.games,
        neonAuth: env.NEON_AUTH_BASE_URL ? { baseUrl: env.NEON_AUTH_BASE_URL, jwksUrl: env.NEON_AUTH_JWKS_URL } : undefined,
      })
      // A dev-server restart creates a new API; stop this one's rooms and database first.
      server.httpServer?.once('close', () => void api.close())
      server.middlewares.use((req, res, next) => {
        // /admin and /admin/... moved to the Medusa admin, like the production server.
        if (req.url && /^\/admin(\/|\?|#|$)/.test(req.url)) {
          if (env.ADMIN_PORTAL_URL) {
            res.statusCode = 302
            res.setHeader('Location', env.ADMIN_PORTAL_URL)
            res.end()
          } else {
            res.statusCode = 404
            res.setHeader('Content-Type', 'text/plain; charset=utf-8')
            res.end('The admin portal has moved to the Medusa admin.')
          }
          return
        }
        // /ball-race (and /ball-race/...) is the marble race game; the query (e.g. ?mode=local) is kept.
        if (req.url && /^\/ball-race(\/[^?]*)?(\?|$)/.test(req.url)) req.url = '/ball-race.html' + (req.url.match(/\?.*/)?.[0] ?? '')
        api(req, res).then((handled) => handled || next(), next)
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  // Loaded without a prefix filter so secrets reach the server only;
  // Vite exposes nothing but VITE_* variables to the browser bundle.
  const env = loadEnv(mode, root, '')
  return {
    plugins: [...(process.env.VITEST ? [] : [gameApi(env)])],
    test: {
      environment: 'node',
      globalSetup: ['tests/global-setup.ts'],
      testTimeout: 30_000,
      hookTimeout: 60_000,
    },
    build: {
      // three.js alone is ~550 kB minified and is needed on the first frame,
      // so splitting it out wouldn't shrink initial load. Raise the limit to
      // stop the warning while still catching real bloat.
      chunkSizeWarningLimit: 800,
      rolldownOptions: {
        input: { hub: resolve(root, 'index.html'), game: resolve(root, 'ball-race.html') },
      },
    },
  }
})
