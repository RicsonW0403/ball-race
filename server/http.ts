// Small HTTP helpers shared by every route (taken from Draw Tycoon's server).

import type { IncomingMessage, ServerResponse } from 'node:http'

export class HttpError extends Error {
  // Plain field, not a constructor parameter property: Node's type stripping can't run those.
  readonly status: number
  /** Optional machine-readable reason, sent as `code` next to `error` (e.g. 'verify_email'). */
  readonly code: string | undefined
  constructor(status: number, message: string, code?: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** Read a JSON object body of at most `limit` bytes. Every route expects an object, so anything else is a 400. */
export async function readJson(req: IncomingMessage, limit = 64_000): Promise<Record<string, unknown>> {
  const declared = Number(req.headers['content-length'])
  if (declared > limit) throw new HttpError(413, 'Request body too large')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw new HttpError(413, 'Request body too large')
    chunks.push(chunk as Buffer)
  }
  let value: unknown
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    throw new HttpError(400, 'Invalid JSON')
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new HttpError(400, 'Expected a JSON object')
  return value as Record<string, unknown>
}

export function send(res: ServerResponse, status: number, value: unknown, headers: Record<string, string | string[]> = {}) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v)
  res.end(JSON.stringify(value))
}

/**
 * Whether to believe the proxy headers that carry the client's address. Only safe
 * behind a proxy that sets them; without one, anyone can send any address. On by
 * default on Render (RENDER=true); set TRUST_PROXY=1 behind another proxy.
 */
export const TRUST_PROXY = Boolean(process.env.RENDER) || process.env.TRUST_PROXY === '1'

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name]
  return (Array.isArray(v) ? v[0] : v)?.trim() || undefined
}

/**
 * Client IP for rate limits. Behind a trusted proxy: Cloudflare's single-address
 * headers first (Render sits behind Cloudflare, which overwrites them), then the
 * first X-Forwarded-For entry. Otherwise the socket address; the headers are ignored.
 */
export function clientIp(req: IncomingMessage, trustProxy = TRUST_PROXY): string {
  if (trustProxy) {
    const direct = header(req, 'true-client-ip') ?? header(req, 'cf-connecting-ip')
    if (direct) return direct.slice(0, 64)
    const first = header(req, 'x-forwarded-for')?.split(',')[0]?.trim()
    if (first) return first.slice(0, 64)
  }
  return req.socket.remoteAddress || 'unknown'
}

export function isHttps(req: IncomingMessage): boolean {
  return req.headers['x-forwarded-proto'] === 'https' || Boolean((req.socket as { encrypted?: boolean }).encrypted)
}

export function cookieValue(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
  return undefined
}

/** Matches "/api/x/:id/y" style patterns; returns the params or null. */
export function match(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split('/')
  const s = path.split('/')
  if (p.length !== s.length) return null
  const out: Record<string, string> = {}
  for (let i = 0; i < p.length; i++) {
    if (p[i].startsWith(':')) {
      if (!s[i]) return null
      try {
        out[p[i].slice(1)] = decodeURIComponent(s[i])
      } catch {
        return null
      }
    } else if (p[i] !== s[i]) return null
  }
  return out
}

/** Writes are JSON only: a cross-site form can't send that without a CORS preflight. */
export function requireJson(req: IncomingMessage) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'DELETE') return
  if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) throw new HttpError(415, 'Expected application/json')
}
