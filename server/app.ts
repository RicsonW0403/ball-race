// The HTTP request handler: /api routes, then the built game pages from dist/.
// Kept apart from index.ts (which only listens) so tests can run it on a random port.
// Adapted from Draw Tycoon's server.

import type { IncomingMessage, ServerResponse, Server } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { hasServiceKey } from './admins.ts'
import { clientIp, send } from './http.ts'
import { createRateLimiter, type RateLimiter } from './ratelimit.ts'

/**
 * API requests per client address per minute. The lobby polls every 2 s (30 a minute) and a
 * round adds about 5, so this leaves room for a dozen or so players sharing one address.
 */
export const DEFAULT_RATE_LIMIT = 600

export interface AppOptions {
  /** 0 turns the limit off. */
  rateLimitPerMinute?: number
  /** Client address for rate limits (default: clientIp). */
  ipOf?: (req: IncomingMessage) => string
  /** Neon Auth's URL (NEON_AUTH_BASE_URL): the pages may call it to sign in. */
  authUrl?: string
  /** ADMIN_SERVICE_KEY: a request carrying it (the Medusa admin, one shared address) isn't rate limited. */
  adminServiceKey?: string
  /** ADMIN_PORTAL_URL: where /admin redirects to (the Medusa admin). Unset: a 404 saying it moved. */
  adminPortalUrl?: string
  /** Platform mode: the games site's origin, allowed to frame the pages (see hubOriginOf). */
  hubOrigin?: string
}

/** The origin allowed to frame the pages: PLATFORM_URL's, but only in platform mode (a database, the URL and the game key). */
export function hubOriginOf(databaseUrl?: string, platformUrl?: string, platformKey?: string): string | undefined {
  if (!databaseUrl || !platformUrl || !platformKey) return undefined
  try {
    return new URL(platformUrl).origin
  } catch {
    return undefined
  }
}

export type ApiHandler = (req: IncomingMessage, res: ServerResponse) => Promise<boolean>

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
}

/** Pages only run our own scripts and only talk to our own API (and Neon Auth, to sign in). */
const csp = (authOrigin?: string) =>
  [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    `connect-src 'self'${authOrigin ? ` ${authOrigin}` : ''}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; ')

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
}

/** Request path, or null when it can't be decoded (bad percent-encoding, null byte). */
export function safePath(rawUrl: string | undefined): string | null {
  try {
    const decoded = decodeURIComponent(new URL(rawUrl ?? '/', 'http://x').pathname)
    if (decoded.includes('\0')) return null
    // normalize() resolves ".." against the leading "/", so the result never climbs above it.
    return normalize(decoded).replaceAll('\\', '/')
  } catch {
    return null
  }
}

export function createApp(api: ApiHandler, dist: string, opts: AppOptions = {}) {
  const distRoot = dist.endsWith(sep) ? dist : dist + sep
  const limit = opts.rateLimitPerMinute ?? DEFAULT_RATE_LIMIT
  const limiter: RateLimiter = createRateLimiter({ limit: Number.isFinite(limit) ? limit : DEFAULT_RATE_LIMIT, windowMs: 60_000 })
  const ipOf = opts.ipOf ?? ((req: IncomingMessage) => clientIp(req))
  const CSP = `${csp(opts.authUrl ? new URL(opts.authUrl).origin : undefined)}; frame-ancestors 'self'${opts.hubOrigin ? ' ' + opts.hubOrigin : ''}`

  return async function app(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v)
      // Static files are cheap and cached by browsers; only the API is limited.
      if (req.url?.startsWith('/api/') && !hasServiceKey(req, opts.adminServiceKey)) {
        const rate = limiter.take(ipOf(req))
        if (!rate.ok) {
          send(res, 429, { error: 'Too many requests. Slow down and try again shortly.' }, { 'Retry-After': String(rate.retryAfterSec) })
          return
        }
      }
      if (await api(req, res)) return

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.statusCode = 405
        res.setHeader('Allow', 'GET, HEAD')
        res.end()
        return
      }
      const path = safePath(req.url)
      if (path === null) {
        res.statusCode = 400
        res.end('Bad request')
        return
      }
      // The admin portal moved to the Medusa admin.
      if (path === '/admin' || path.startsWith('/admin/')) {
        if (opts.adminPortalUrl) {
          res.statusCode = 302
          res.setHeader('Location', opts.adminPortalUrl)
          res.end()
        } else {
          res.statusCode = 404
          res.setHeader('Content-Type', 'text/plain; charset=utf-8')
          res.end('The admin portal has moved to the Medusa admin.')
        }
        return
      }
      // Pages: the marble race game at / and /ball-race; the old hub page answers everywhere else (until it is removed).
      const isGame = path === '/' || path === '/ball-race' || path.startsWith('/ball-race/')
      const page = isGame ? 'ball-race.html' : 'index.html'
      const file = join(dist, isGame ? page : path)
      let body: Buffer
      let type: string
      try {
        if (!file.startsWith(distRoot)) throw new Error('outside dist')
        body = await readFile(file)
        type = TYPES[extname(file)] ?? 'application/octet-stream'
      } catch {
        try {
          body = await readFile(join(dist, page))
          type = TYPES['.html']
        } catch {
          res.statusCode = 404
          res.setHeader('Content-Security-Policy', CSP)
          res.end('Not built yet: run npm run build')
          return
        }
      }
      if (type === TYPES['.html']) {
        res.setHeader('Content-Security-Policy', CSP)
        res.setHeader('Cache-Control', 'no-cache')
      } else if (path.startsWith('/assets/')) {
        // hashed build assets never change
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      }
      res.setHeader('Content-Type', type)
      res.end(req.method === 'HEAD' ? undefined : body)
    } catch (err) {
      // Never let one request take the process down. A client hanging up mid-request is normal.
      const code = (err as { code?: string }).code
      if (code !== 'ECONNRESET' && code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('[http]', err)
      if (!res.headersSent) res.statusCode = 500
      res.end()
    }
  }
}

/**
 * Timeouts so slow or idle clients can't hold connections open (slowloris). These cover
 * receiving a request, not sending a response, so the room event streams stay open.
 */
export function hardenServer(server: Server, timeouts = { headersMs: 15_000, requestMs: 30_000 }) {
  server.headersTimeout = timeouts.headersMs
  server.requestTimeout = timeouts.requestMs
  server.keepAliveTimeout = 5_000
  server.maxHeadersCount = 100
  // A client that sends garbage gets a 400 instead of an unhandled 'clientError'.
  server.on('clientError', (_err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    else socket.destroy()
  })
}
