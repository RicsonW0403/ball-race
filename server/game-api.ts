// The player API (public). A player is either a guest, identified by the token from
// POST /api/game/players sent back in the x-player-token header, or signed in with Neon Auth,
// identified by `Authorization: Bearer <Neon Auth JWT>` (see auth.ts). With a bearer token the
// guest header is ignored, except by POST /api/game/account, which links it to the account.
//
//   POST   /api/game/players                 { name? } → { token, player }   new guest with demo coins
//   POST   /api/game/account                 bearer (+ guest token) → { player, linked: existing|guest|new }
//                                            the account's wallet; on its first sign-in it takes over
//                                            this browser's guest wallet
//   GET    /api/game/me                      { player, account: boolean }
//   GET    /api/game/me/bets?before=         { rounds, more }  your bets by round, newest first, 20 rounds a page (before
//                                            a round id); order and places only for settled rounds
//   GET    /api/game/rooms                   { rooms, server_time }           enabled rooms, for the lobby
//   GET    /api/game/rooms/:id               { room, bets, last_bets }        a room's state (+ your bets)
//   GET    /api/game/rooms/:id/events        server-sent events: the room on every phase change
//   POST   /api/game/rooms/:id/bets          { picks, amount, round_id } → { balance, bets }; one pick is a
//                                            Single bet (or { ball }), 2-7 in finishing order Correct result
//   POST   /api/game/rooms/:id/bets/double   { round_id, staked (cents) }  double every open stake
//   POST   /api/game/rooms/:id/bets/repeat   { round_id }  the last settled round's bets in this room again
//   DELETE /api/game/rooms/:id/bets          take back your stakes in the open round
//   GET    /api/game/rooms/:id/history       per-marble stats and recent rounds
//   GET    /api/game/rounds/:id/recording    the race recording (gzipped binary)
//   GET    /api/game/rounds/:id/mine         your bets in a round and your balance

import type { IncomingMessage, ServerResponse } from 'node:http'
import { bearer, type Auth } from './auth.ts'
import { picksOf, selectionKey } from './bets.ts'
import type { RoomEngine } from './engine.ts'
import { HttpError, match, readJson, send } from './http.ts'
import type { Player, Store } from './store.ts'

const HISTORY_ROUNDS = 500
const RECORD_ROUNDS = 20
const SIGNUPS_PER_IP_PER_HOUR = 30
const SIGNUPS_PER_HOUR = 2000

export interface GameApiOptions {
  store: Store
  engine: () => RoomEngine | null
  startBalance: () => Promise<number>
  /** Neon Auth, or null when accounts aren't set up (guests only). */
  auth: Auth | null
  ipOf: (req: IncomingMessage) => string
}

const publicBet = (b: { ball: string; amount: number }) => ({ ball: b.ball, picks: picksOf(b.ball), amount: b.amount })
const publicPlayer = (p: Player) => ({ id: p.id, name: p.name, balance: p.balance })

/** Ids in URLs are numbers; anything else can't match a room or round. */
export function numId(raw: string | undefined): number {
  if (!raw || !/^\d{1,15}$/.test(raw)) throw new HttpError(404, 'Not found')
  return Number(raw)
}

export function createGameApi(opts: GameApiOptions) {
  const { store } = opts
  const signups = new Map<string, { count: number; since: number }>()
  let allSignups = { count: 0, since: Date.now() }
  /** Open event streams, ended when the server closes so clients reconnect to the new one. */
  const streams = new Set<ServerResponse>()

  function liveEngine(): RoomEngine {
    const e = opts.engine()
    if (!e?.running) throw new HttpError(503, e?.state === 'waiting' || e?.state === 'starting' ? 'The rooms are starting. Try again in a moment.' : 'The game engine is not running')
    return e
  }

  async function currentPlayer(req: IncomingMessage, required: true): Promise<Player>
  async function currentPlayer(req: IncomingMessage, required: false): Promise<Player | null>
  async function currentPlayer(req: IncomingMessage, required: boolean) {
    const jwt = bearer(req)
    if (jwt) {
      // Signed in: an expired or bad token is a 401 the client answers by refreshing it, never by
      // falling back to a guest wallet.
      const claims = await accountClaims(jwt)
      const player = await store.playerByAccount(claims.sub)
      if (!player && !required) return null
      if (!player) throw new HttpError(401, 'Set up your account first (POST /api/game/account)', 'no_account_player')
      void store.touchPlayer(player.id).catch(() => {})
      return player
    }
    const raw = req.headers['x-player-token']
    const player = await store.playerByToken(Array.isArray(raw) ? raw[0] : raw)
    if (!player && required) throw new HttpError(401, 'Unknown player')
    if (player) void store.touchPlayer(player.id).catch(() => {})
    return player
  }

  async function accountClaims(jwt: string) {
    if (!opts.auth) throw new HttpError(400, 'Accounts are not set up on this server')
    const claims = await opts.auth.verify(jwt)
    if (!claims) throw new HttpError(401, 'Your sign-in has expired', 'auth_expired')
    return claims
  }

  function allowSignup(ip: string) {
    const now = Date.now()
    if (now - allSignups.since > 3_600_000) allSignups = { count: 0, since: now }
    let e = signups.get(ip)
    if (!e || now - e.since > 3_600_000) {
      if (signups.size > 10_000) signups.clear()
      e = { count: 0, since: now }
      signups.set(ip, e)
    }
    if (e.count >= SIGNUPS_PER_IP_PER_HOUR || allSignups.count >= SIGNUPS_PER_HOUR) {
      throw new HttpError(429, 'Too many new players from this address. Try again later.')
    }
    e.count++
    allSignups.count++
  }

  /** The round taking bets in a room, if it's the one the player means. */
  function openRound(roomId: number, roundId: unknown) {
    const open = liveEngine().openRound(roomId)
    if (!open || String(open.round.id) !== String(roundId)) throw new HttpError(400, 'Betting is closed for this round')
    return open.round
  }

  async function handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    const method = req.method ?? 'GET'
    let p: Record<string, string> | null

    if (method === 'POST' && path === '/api/game/players') {
      allowSignup(opts.ipOf(req))
      const body = await readJson(req, 2_000)
      const name = typeof body.name === 'string' ? body.name : undefined
      const { token, player } = await store.createGuest(name, await opts.startBalance())
      return send(res, 200, { token, player: publicPlayer(player) }), true
    }
    if (method === 'POST' && path === '/api/game/account') {
      const jwt = bearer(req)
      if (!jwt) throw new HttpError(401, 'Sign in first', 'auth_expired')
      const claims = await accountClaims(jwt)
      const raw = req.headers['x-player-token']
      const { player, linked } = await store.accountPlayer({
        authUserId: claims.sub, name: claims.name, guestToken: Array.isArray(raw) ? raw[0] : raw,
        startBalance: await opts.startBalance(), allowNew: () => allowSignup(opts.ipOf(req)),
      })
      return send(res, 200, { player: publicPlayer(player), linked }), true
    }
    if (method === 'GET' && path === '/api/game/me') {
      return send(res, 200, { player: publicPlayer(await currentPlayer(req, true)), account: Boolean(bearer(req)) }), true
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
    if (method === 'POST' && (p = match('/api/game/rooms/:id/bets/:action', path)) && (p.action === 'double' || p.action === 'repeat')) {
      const roomId = numId(p.id)
      const player = await currentPlayer(req, true)
      const body = await readJson(req, 2_000)
      const round = openRound(roomId, body.round_id)
      const bet = { playerId: player.id, roundId: round.id, maxPerRound: round.rules.max_bet_per_round }
      const r = p.action === 'double'
        ? await store.doubleBets({ ...bet, expected: Number(body.staked ?? -1) })
        : await store.repeatBets({ ...bet, roomId })
      return send(res, 200, { balance: r.balance, bets: r.bets.map(publicBet) }), true
    }
    if ((p = match('/api/game/rooms/:id/bets', path)) && (method === 'POST' || method === 'DELETE')) {
      const roomId = numId(p.id)
      const player = await currentPlayer(req, true)
      if (method === 'DELETE') {
        const open = liveEngine().openRound(roomId)
        if (!open) throw new HttpError(400, 'Betting is closed for this round')
        const r = await store.clearBets(player.id, open.round.id)
        return send(res, 200, { balance: r.balance, bets: [] }), true
      }
      const body = await readJson(req, 2_000)
      const round = openRound(roomId, body.round_id)
      const { rules } = round
      const ball = selectionKey(body.picks ?? [body.ball], rules.field)
      if (!ball) throw new HttpError(400, 'Unknown marble')
      if (typeof body.amount !== 'number' || !rules.chips.includes(body.amount)) {
        throw new HttpError(400, `Bets are made with chips of ${rules.chips.join(', ')}`)
      }
      const r = await store.placeBet({
        playerId: player.id, roundId: round.id, roomId, ball, amount: Math.round(body.amount * 100), maxPerRound: rules.max_bet_per_round,
      })
      return send(res, 200, { balance: r.balance, bets: r.bets.map(publicBet) }), true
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
        player: publicPlayer(player),
        bets: bets.map((b) => ({ ...publicBet(b), status: b.status, payout: b.payout, place: b.place })),
      }), true
    }
    return false
  }

  return {
    handle,
    /** The player making a request (guest token or Neon Auth bearer), for the platform's launch route. */
    currentPlayer,
    close() {
      for (const s of streams) s.end()
      streams.clear()
    },
  }
}
