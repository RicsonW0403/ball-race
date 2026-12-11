// The platform's wallet API, as a client (Contract 1 of the game-hub design;
// see game-hub/docs/game-integration.md). Server to server: every request carries
// x-game-id: ball-race and x-game-key: PLATFORM_GAME_KEY. Money in cents.
//
//   redeem(token)  POST /api/wallet/launch/redeem   → { player: { id, name }, balance }   404 bad_launch
//   player(id)     GET  /api/wallet/players/:id     → { player: { id, name }, balance }   404 no_player
//   debit(m)       POST /api/wallet/debit           → { balance_after, duplicate }
//   credit(m)      POST /api/wallet/credit          → { balance_after, duplicate }
//
// Debits and credits are idempotent on tx_id: a repeat answers duplicate: true and moves nothing.
// A failure is a PlatformError whose code is the platform's own (insufficient_balance, tx_conflict,
// no_player, bad_game_key, bad_launch, bad_request), or 'unreachable': no reply (network error,
// 10 s timeout), a 5xx, a reply that isn't JSON or isn't the contract's shape, or an error
// without a code (e.g. a platform hosting no games). Callers decide by code, never by status.

export class PlatformError extends Error {
  /** The platform's HTTP status, or 0 when there was no reply. */
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export interface PlatformPlayer {
  player: { id: string; name: string }
  balance: number
}

export interface WalletMove {
  playerId: string
  txId: string
  amount: number
  ref: string
}

export interface MoveResult {
  balance_after: number
  duplicate: boolean
}

export interface Platform {
  redeem(token: string): Promise<PlatformPlayer>
  player(id: string): Promise<PlatformPlayer>
  debit(m: WalletMove): Promise<MoveResult>
  credit(m: WalletMove): Promise<MoveResult>
}

const TIMEOUT_MS = 10_000

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isCents = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v)

export function createPlatform(opts: { url: string; key: string; gameId?: 'ball-race'; fetch?: typeof fetch }): Platform {
  const base = opts.url.replace(/\/+$/, '')
  const doFetch = opts.fetch ?? globalThis.fetch
  const unreachable = (status: number, why: string) => new PlatformError(status, 'unreachable', `The wallet is unreachable (${why})`)

  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Record<string, unknown>> {
    let res: Response
    let text: string
    try {
      res = await doFetch(base + path, {
        method,
        headers: {
          'x-game-id': opts.gameId ?? 'ball-race',
          'x-game-key': opts.key,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      text = await res.text()
    } catch (err) {
      throw unreachable(0, err instanceof Error ? err.message : String(err))
    }
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      throw unreachable(res.status, `HTTP ${res.status}, not JSON`)
    }
    if (res.status >= 500) throw unreachable(res.status, `HTTP ${res.status}`)
    if (!res.ok) {
      const code = isObject(json) && typeof json.code === 'string' && json.code ? json.code : null
      const message = isObject(json) && typeof json.error === 'string' ? json.error : `HTTP ${res.status}`
      if (!code) throw unreachable(res.status, `HTTP ${res.status}: ${message}`)
      throw new PlatformError(res.status, code, message)
    }
    if (!isObject(json)) throw unreachable(res.status, 'reply is not an object')
    return json
  }

  function asPlayer(j: Record<string, unknown>): PlatformPlayer {
    const p = j.player
    if (!isObject(p) || typeof p.id !== 'string' || typeof p.name !== 'string' || !isCents(j.balance)) throw unreachable(200, 'unexpected player reply')
    return { player: { id: p.id, name: p.name }, balance: j.balance }
  }

  function asMove(j: Record<string, unknown>): MoveResult {
    if (!isCents(j.balance_after) || typeof j.duplicate !== 'boolean') throw unreachable(200, 'unexpected move reply')
    return { balance_after: j.balance_after, duplicate: j.duplicate }
  }

  const move = (path: string, m: WalletMove) => call('POST', path, { player_id: m.playerId, tx_id: m.txId, amount: m.amount, ref: m.ref }).then(asMove)

  return {
    redeem: (token) => call('POST', '/api/wallet/launch/redeem', { token }).then(asPlayer),
    player: (id) => call('GET', `/api/wallet/players/${encodeURIComponent(id)}`).then(asPlayer),
    debit: (m) => move('/api/wallet/debit', m),
    credit: (m) => move('/api/wallet/credit', m),
  }
}
