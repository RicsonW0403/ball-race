// An in-memory stand-in for the platform's wallet API (Contract 1 of the game-hub design) behind a
// real HTTP server, so the game server's platform client is exercised end to end.
//
//   addPlayer(name, balance) → player id        launch(playerId) → one-time launch token
//   balance(id)                                  moves: every applied debit/credit, in order
//   failNext(n, 'down' | 'lost-reply')          the next n wallet calls: 503 / applied, then the socket is destroyed
//   holdNextRead(until)                         the next balance read (GET player) waits for `until`
//   holdNext(until)                             the next debit or credit waits for `until` before it is applied
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FakeMove {
  kind: 'debit' | 'credit'
  tx_id: string
  amount: number
  player_id: string
  ref: string
}

export interface FakePlatform {
  url: string
  key: string
  addPlayer(name: string, balance: number): string
  launch(playerId: string): string
  balance(id: string): number
  moves: FakeMove[]
  failNext(n: number, how: 'down' | 'lost-reply'): void
  holdNext(until: Promise<unknown>): void
  holdNextRead(until: Promise<unknown>): void
  close(): Promise<void>
}

export async function startFakePlatform(): Promise<FakePlatform> {
  const key = 'k'.repeat(32)
  const players = new Map<string, { name: string; balance: number }>()
  const launches = new Map<string, string>()
  const stored = new Map<string, FakeMove & { balance_after: number }>()
  const moves: FakeMove[] = []
  let failures = 0
  let how: 'down' | 'lost-reply' = 'down'
  let hold: Promise<unknown> | null = null
  let holdRead: Promise<unknown> | null = null

  const reply = (res: ServerResponse, status: number, body: unknown) => {
    res.statusCode = status
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(body))
  }
  const err = (res: ServerResponse, status: number, code: string, error: string) => reply(res, status, { error, code })

  async function readJson(req: IncomingMessage): Promise<Record<string, unknown> | null> {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    try {
      const j = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      return j && typeof j === 'object' && !Array.isArray(j) ? j : null
    } catch {
      return null
    }
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    if (req.headers['x-game-id'] !== 'ball-race' || req.headers['x-game-key'] !== key) return err(res, 401, 'bad_game_key', 'Bad game key')
    const failing = failures > 0 && url.pathname.startsWith('/api/wallet/')
    if (failing) {
      failures--
      if (how === 'down') return reply(res, 503, { error: 'down' })
    }
    const lose = failing && how === 'lost-reply'
    const answer = (status: number, body: unknown) => (lose ? req.socket.destroy() : reply(res, status, body))

    if (req.method === 'POST' && url.pathname === '/api/wallet/launch/redeem') {
      const b = await readJson(req)
      const id = typeof b?.token === 'string' ? launches.get(b.token) : undefined
      if (!id) return answer(404, { error: 'Unknown launch', code: 'bad_launch' })
      launches.delete(b!.token as string)
      return answer(200, { player: { id, name: players.get(id)!.name }, balance: players.get(id)!.balance })
    }
    const m = /^\/api\/wallet\/players\/([^/]+)$/.exec(url.pathname)
    if (req.method === 'GET' && m) {
      if (holdRead) {
        const until = holdRead
        holdRead = null
        await until.catch(() => {})
      }
      const p = players.get(decodeURIComponent(m[1]))
      if (!p) return answer(404, { error: 'No such player', code: 'no_player' })
      return answer(200, { player: { id: decodeURIComponent(m[1]), name: p.name }, balance: p.balance })
    }
    if (req.method === 'POST' && (url.pathname === '/api/wallet/debit' || url.pathname === '/api/wallet/credit')) {
      const kind = url.pathname.endsWith('debit') ? 'debit' : 'credit'
      if (hold) {
        const until = hold
        hold = null
        await until.catch(() => {})
      }
      const b = await readJson(req)
      const ok =
        b && typeof b.player_id === 'string' && typeof b.tx_id === 'string' && /^[A-Za-z0-9:_-]{1,100}$/.test(b.tx_id) &&
        Number.isInteger(b.amount) && (b.amount as number) >= 1 && (b.amount as number) <= 1e12 && typeof b.ref === 'string' && b.ref.length <= 100
      if (!ok) return answer(400, { error: 'Bad request', code: 'bad_request' })
      const { player_id, tx_id, amount, ref } = b as { player_id: string; tx_id: string; amount: number; ref: string }
      const p = players.get(player_id)
      if (!p) return answer(404, { error: 'No such player', code: 'no_player' })
      const prior = stored.get(tx_id)
      if (prior) {
        if (prior.player_id !== player_id || prior.kind !== kind || prior.amount !== amount) return answer(409, { error: 'tx_id reused with different details', code: 'tx_conflict' })
        return answer(200, { balance_after: prior.balance_after, duplicate: true })
      }
      if (kind === 'debit' && p.balance < amount) return answer(400, { error: 'Not enough balance', code: 'insufficient_balance' })
      p.balance += kind === 'debit' ? -amount : amount
      const move = { kind, tx_id, amount, player_id, ref } as FakeMove
      stored.set(tx_id, { ...move, balance_after: p.balance })
      moves.push(move)
      return answer(200, { balance_after: p.balance, duplicate: false })
    }
    return answer(404, { error: 'Not found' })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    key,
    addPlayer(name, balance) {
      const id = randomUUID()
      players.set(id, { name, balance })
      return id
    },
    launch(playerId) {
      const token = randomUUID().replaceAll('-', '')
      launches.set(token, playerId)
      return token
    },
    balance: (id) => players.get(id)!.balance,
    moves,
    failNext(n, h) {
      failures = n
      how = h
    },
    holdNext(until) {
      hold = until
    },
    holdNextRead(until) {
      holdRead = until
    },
    async close() {
      server.closeAllConnections()
      await new Promise((r) => server.close(r))
    },
  }
}
