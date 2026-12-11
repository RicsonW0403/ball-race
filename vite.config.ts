import { defineConfig, loadEnv, type Plugin } from 'vite'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { createApi } from './server/api.ts'
import { databaseUrl } from './server/db.ts'
import { hubOriginOf } from './server/app.ts'

const root = fileURLToPath(new URL('.', import.meta.url))

/** Serves /api (and runs the rooms) from the dev server, so `npm run dev` is all you need. */
function gameApi(env: Record<string, string>): Plugin {
  return {
    name: 'game-api',
    configureServer(server) {
      const adminKey = env.ADMIN_SERVICE_KEY
      if (adminKey && adminKey.length < 32) console.warn(`[admin] ADMIN_SERVICE_KEY is only ${adminKey.length} characters; use at least 32 random ones (e.g. openssl rand -hex 32)`)
      const api = createApi({
        databaseUrl: databaseUrl(env),
        engine: env.GAME_ENGINE !== 'off',
        simDir: resolve(root, 'server/sim'),
        adminServiceKey: env.ADMIN_SERVICE_KEY || undefined,
        platformUrl: env.PLATFORM_URL || undefined,
        platformKey: env.PLATFORM_GAME_KEY || undefined,
      })
      // A dev-server restart creates a new API; stop this one's rooms and database first.
      server.httpServer?.once('close', () => void api.close())
      // Platform mode: the games site may frame the page (only its origin; see server/app.ts). Every other path is the
      // one page, the game (Vite's SPA fallback serves index.html).
      const hubOrigin = hubOriginOf(databaseUrl(env), env.PLATFORM_URL, env.PLATFORM_GAME_KEY)
      server.middlewares.use((req, res, next) => {
        res.setHeader('Content-Security-Policy', `frame-ancestors 'self'${hubOrigin ? ' ' + hubOrigin : ''}`)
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
    server: { port: 5177, strictPort: true },
    build: {
      // three.js alone is ~550 kB minified and is needed on the first frame,
      // so splitting it out wouldn't shrink initial load. Raise the limit to
      // stop the warning while still catching real bloat.
      chunkSizeWarningLimit: 800,
      rolldownOptions: {
        input: { game: resolve(root, 'index.html') },
      },
    },
  }
})
