// The player API. A player is the one in the session: the x-session-token from POST /api/session (sessions.ts),
// otherwise 401 no_session. Money lives on the platform; this API holds no balance.
//
//   GET    /api/game/me                      { player, balance }   balance from the platform, null when it can't be reached
//   GET    /api/game/me/bets?before=         { rounds, more }  your bets by round, newest first, 20 rounds a page (before
//                                            a round id); order and places only for settled rounds
//   GET    /api/game/rooms                   { rooms, server_time }           enabled rooms, for the lobby
//   GET    /api/game/rooms/:id               { room, bets, last_bets }        a room's state (+ your bets)
//   GET    /api/game/rooms/:id/events        server-sent events: the room on every phase change
//   GET    /api/game/rooms/:id/history       per-marble stats and recent rounds
//   GET    /api/game/rounds/:id/recording    the race recording (gzipped binary)
//   GET    /api/game/rounds/:id/mine         your bets in a round
//   (Task 4 adds the bet slip routes.)

import type { IncomingMessage, ServerResponse } from 'node:http'
import { picksOf } from './bets.ts'
import type { RoomEngine } from './engine.ts'
import { HttpError, match, send } from './http.ts'
import type { Platform } from './platform-client.ts'
import type { SessionPlayer, Sessions } from './sessions.ts'
import type { Store } from './store.ts'

const HISTORY_ROUNDS = 500
const RECORD_ROUNDS = 20

export interface GameApiOptions {
  store: Store
  engine: () => RoomEngine | null
  platform: Platform
  sessions: Sessions
}

const publicBet = (b: { ball: string; amount: number }) => ({ ball: b.ball, picks: picksOf(b.ball), amount: b.amount })

/** Ids in URLs are numbers; anything else can't match a room or round. */
export function numId(raw: string | undefined): number {
  if (!raw || !/^\d{1,15}$/.test(raw)) throw new HttpError(404, 'Not found')
  return Number(raw)
}

export function createGameApi(opts: GameApiOptions) {
  const { store } = opts
  /** Open event streams, ended when the server closes so clients reconnect to the new one. */
  const streams = new Set<ServerResponse>()

  function liveEngine(): RoomEngine {
    const e = opts.engine()
    if (!e?.running) throw new HttpError(503, e?.state === 'waiting' || e?.state === 'starting' ? 'The rooms are starting. Try again in a moment.' : 'The game engine is not running')
    return e
  }

  /** The session's player (x-session-token), else 401 no_session; the last-seen time is kept up to date. */
  async function currentPlayer(req: IncomingMessage, required: true): Promise<SessionPlayer>
  async function currentPlayer(req: IncomingMessage, required: false): Promise<SessionPlayer | null>
  async function currentPlayer(req: IncomingMessage, required: boolean) {
    const raw = req.headers['x-session-token']
    const player = await opts.sessions.playerOf(Array.isArray(raw) ? raw[0] : raw)
    if (!player && required) throw new HttpError(401, 'Open Marble Derby from MINI GAMES', 'no_session')
    if (player) void store.touchPlayer(player.id).catch(() => {})
    return player
  }

  async function handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    const method = req.method ?? 'GET'
    let p: Record<string, string> | null

    if (method === 'GET' && path === '/api/game/me') {
      const player = await currentPlayer(req, true)
      const balance = await opts.platform.player(player.id).then((r) => r.balance, () => null)
      return send(res, 200, { player: { id: player.id, name: player.name }, balance }), true
    }
    if (method === 'GET' && path === '/api/game/me/bets') {
      const player = await currentPlayer(req, true)
      const before = new URLSearchParams(req.url?.split('?')[1]).get('before')
      if (before !== null && !/^\d{1,15}$/.test(before)) throw new HttpError(400, 'before is a round id')
      return send(res, 200, await store.betRecord(player.id, { before: before === null ? undefined : Number(before), limit: RECORD_ROUNDS })), true
    }
    if (method === 'GET' && path === '/api/game/rooms') {
      return send(res, 200, { rooms: liveEngine().list().filter((r) => r.enabled), server_time: Date.now() }), true
    }
    if (method === 'GET' && (p = match('/api/game/rooms/:id', path))) {
      const engine = liveEngine()
      const room = engine.rooms.get(numId(p.id))
      if (!room) throw new HttpError(404, 'No such room')
      const view = engine.view(room)
      const player = await currentPlayer(req, false)
      const bets = player && room.round
        ? (await store.betsOf(room.round.id, player.id)).map((b) => ({ ...publicBet(b), status: b.status, payout: b.payout }))
        : []
      const last = player && room.round ? await store.lastBets(player.id, room.id, room.round.id) : []
      return send(res, 200, { room: view, bets, last_bets: last.map(publicBet) }), true
    }
    if (method === 'GET' && (p = match('/api/game/rooms/:id/events', path))) {
      const engine = liveEngine()
      const room = engine.rooms.get(numId(p.id))
      if (!room) throw new HttpError(404, 'No such room')
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      const write = (v: unknown) => res.write(`event: room\ndata: ${JSON.stringify(v)}\n\n`)
      const onRoom = (v: unknown) => write(v)
      engine.bus.on(`room:${room.id}`, onRoom)
      engine.watch(room.id, +1)
      streams.add(res)
      write(engine.view(room))
      const beat = setInterval(() => res.write(`: ping ${Date.now()}\n\n`), 15_000)
      res.on('close', () => {
        clearInterval(beat)
        streams.delete(res)
        engine.bus.off(`room:${room.id}`, onRoom)
        engine.watch(room.id, -1)
      })
      return true
    }
    if (method === 'GET' && (p = match('/api/game/rooms/:id/history', path))) {
      const room = await store.room(numId(p.id))
      if (!room) throw new HttpError(404, 'No such room')
      const rounds = await store.rounds(room.id, { limit: HISTORY_ROUNDS, settledOnly: true })
      const places: Record<string, number[]> = {}
      for (const r of rounds) r.result.forEach((id, i) => ((places[id] ||= Array(r.result.length).fill(0))[i]++))
      const median = (h: number[]) => {
        const n = h.reduce((a, b) => a + b, 0)
        if (!n) return null
        // middle value(s) of the sorted places
        const at = (k: number) => {
          let seen = 0
          for (let i = 0; i < h.length; i++) {
            seen += h[i]
            if (seen > k) return i + 1
          }
          return h.length
        }
        return n % 2 ? at((n - 1) / 2) : (at(n / 2 - 1) + at(n / 2)) / 2
      }
      return send(res, 200, {
        rounds_counted: rounds.length,
        balls: Object.fromEntries(Object.entries(places).map(([id, h]) => [id, { firsts: h[0], races: h.reduce((a, b) => a + b, 0), median_place: median(h), places: h }])),
        best: { time_ms: room.best_time_ms, ball: room.best_ball, round_id: room.best_round_id === null ? null : String(room.best_round_id) },
        jackpot: room.jackpot,
        recent: rounds.slice(0, 10).map((r) => ({
          id: String(r.id), number: r.number, order: r.result, winner_time_ms: r.times?.[0] ?? null,
          jackpot_paid: r.jackpot_paid, result_hash: r.result_hash, salt: r.salt,
        })),
      }), true
    }
    if (method === 'GET' && (p = match('/api/game/rounds/:id/recording', path))) {
      // Anonymous bodies only, so it reveals nothing about the result and is served as soon as it's simulated.
      const gz = liveEngine().recording(numId(p.id))
      if (!gz) throw new HttpError(404, 'Recording not available')
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Encoding': 'gzip',
        'Content-Length': gz.length,
        'Cache-Control': 'public, max-age=600, immutable',
        'X-Content-Type-Options': 'nosniff',
      })
      res.end(gz)
      return true
    }
    if (method === 'GET' && (p = match('/api/game/rounds/:id/mine', path))) {
      const player = await currentPlayer(req, true)
      const bets = await store.betsOf(numId(p.id), player.id)
      return send(res, 200, {
        player: { id: player.id, name: player.name },
        bets: bets.map((b) => ({ ...publicBet(b), status: b.status, payout: b.payout, place: b.place })),
      }), true
    }
    return false
  }

  return {
    handle,
    close() {
      for (const s of streams) s.end()
      streams.clear()
    },
  }
}
