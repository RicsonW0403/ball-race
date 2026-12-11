// The player API. A player is the one in the session: the x-session-token from POST /api/session (sessions.ts),
// otherwise 401 no_session. Money lives on the platform; this API holds no balance.
//
//   GET    /api/game/me                      { player, balance }   balance from the platform, null when it can't be reached
//   GET    /api/game/me/bets?before=         { rounds, more }  your bets by round, newest first, 20 rounds a page (before
//                                            a round id); order and places only for settled rounds
//   GET    /api/game/rooms                   { rooms, server_time }           enabled rooms, for the lobby
//   GET    /api/game/rooms/:id               { room, bets, last_bets, pending }  a room's state (+ your bets, and your
//                                            slips in the open round still waiting on the wallet: { id, total }[])
//   GET    /api/game/rooms/:id/events        server-sent events: the room on every phase change
//   GET    /api/game/rooms/:id/history       per-marble stats and recent rounds
//   GET    /api/game/rounds/:id/recording    the race recording (gzipped binary)
//   GET    /api/game/rounds/:id/mine         { player, balance, bets: { ball, picks, amount, status, payout, place }[] }; like /me it first
//                                            credits what the player is owed (wallet.sweep, at most 3 s)
//   POST   /api/game/rooms/:id/slips         { key, round_id, bets: { picks, amount (coins) }[] }  Confirm bet: one debit
//                                            for the slip's total (wallet.ts). 200 { slip, balance, bets } confirmed;
//                                            202 { slip } while the wallet is uncertain (poll GET /api/game/slips/:id);
//                                            400 insufficient_balance | betting_closed | over_limit | bad_slip.
//                                            A repeated key is the same slip. Confirmed bets are final.
//   GET    /api/game/slips/:id               { slip: { id, status, total }, balance, bets }   your slip only

import type { IncomingMessage, ServerResponse } from 'node:http'
import { picksOf, selectionKey } from './bets.ts'
import type { RoomEngine } from './engine.ts'
import { HttpError, match, readJson, send } from './http.ts'
import type { Platform } from './platform-client.ts'
import type { SessionPlayer, Sessions } from './sessions.ts'
import type { RoundRules } from './rules.ts'
import type { Slip, Store } from './store.ts'
import type { Wallet } from './wallet.ts'

const HISTORY_ROUNDS = 500
const RECORD_ROUNDS = 20
const SLIP_KEY = /^[A-Za-z0-9_-]{8,64}$/
const MAX_LINES = 64
/** How long GET /api/game/slips/:id waits on a retry of a slip's debit before answering with its status as it is. */
const SLIP_RETRY_WAIT_MS = 3_000

const SWEEP_WAIT_MS = 3000

export interface GameApiOptions {
  store: Store
  engine: () => RoomEngine | null
  platform: Platform
  sessions: Sessions
  wallet: Wallet
}

const publicBet = (b: { ball: string; amount: number }) => ({ ball: b.ball, picks: picksOf(b.ball), amount: b.amount })

const badSlip = (message: string) => new HttpError(400, message, 'bad_slip')
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * A slip's lines under the round's rules, merged by selection, in cents; 400 bad_slip with the reason. A line is
 * { picks, amount }: one marble a Single bet, 2 to 7 in finishing order a Correct result; the amount whole coins
 * from the smallest chip up.
 */
export function slipLines(bets: unknown, rules: Pick<RoundRules, 'field' | 'chips'>): { bets: { ball: string; amount: number }[]; total: number } {
  if (!Array.isArray(bets) || bets.length === 0) throw badSlip('The slip has no bets')
  if (bets.length > MAX_LINES) throw badSlip(`A slip holds at most ${MAX_LINES} bets`)
  const min = Math.min(...rules.chips)
  const merged = new Map<string, number>()
  for (const line of bets) {
    const ball = isObject(line) ? selectionKey(line.picks, rules.field) : null
    if (!ball) throw badSlip('Unknown marble')
    const coins = line.amount
    if (typeof coins !== 'number' || !Number.isInteger(coins) || coins < min || !Number.isSafeInteger(coins * 100)) {
      throw badSlip(`Each bet is a whole number of coins from ${min}`)
    }
    merged.set(ball, (merged.get(ball) ?? 0) + coins * 100)
  }
  const lines = [...merged].map(([ball, amount]) => ({ ball, amount }))
  const total = lines.reduce((a, b) => a + b.amount, 0)
  if (!Number.isSafeInteger(total)) throw badSlip('That is too much')
  return { bets: lines, total }
}

/** Ids in URLs are numbers; anything else can't match a room or round. */
export function numId(raw: string | undefined): number {
  if (!raw || !/^\d{1,15}$/.test(raw)) throw new HttpError(404, 'Not found')
  return Number(raw)
}

export function createGameApi(opts: GameApiOptions) {
  const { store, wallet } = opts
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

  /** The player's balance from the platform, or null when it can't be read. */
  const balanceOf = (playerId: string) => opts.platform.player(playerId).then((r) => r.balance, () => null)

  /** Credit what the player is owed (and finish their slips) before their balance is read, but wait at most 3 s. */
  const sweepFor = (playerId: string) =>
    Promise.race([opts.wallet.sweep(playerId).catch(() => {}), new Promise<void>((r) => setTimeout(r, SWEEP_WAIT_MS).unref?.())])

  /** A slip's reply by its status: 200 confirmed, 202 still debiting, else the 400 that says why. */
  async function slipReply(res: ServerResponse, slip: Slip, playerId: string) {
    if (slip.status === 'debiting') return send(res, 202, { slip: { id: slip.id, status: slip.status } })
    if (slip.status === 'rejected') throw new HttpError(400, "You don't have enough coins for this bet", 'insufficient_balance')
    if (slip.status === 'late') throw new HttpError(400, 'Betting closed before your bet was confirmed. It will be refunded.', 'betting_closed')
    const [balance, bets] = await Promise.all([balanceOf(playerId), store.betsOf(slip.round_id, playerId)])
    return send(res, 200, { slip: { id: slip.id, status: slip.status }, balance, bets: bets.map(publicBet) })
  }

  async function handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    const method = req.method ?? 'GET'
    let p: Record<string, string> | null

    if (method === 'GET' && path === '/api/game/me') {
      const player = await currentPlayer(req, true)
      // the sweep and the balance read share one 3 s budget: the first screen waits for this, so a hung platform gives null
      const deadline = Date.now() + SWEEP_WAIT_MS
      await sweepFor(player.id)
      const left = Math.max(0, deadline - Date.now())
      const balance = await Promise.race([balanceOf(player.id), new Promise<null>((r) => setTimeout(() => r(null), left).unref?.())])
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
      const pending = player && room.round?.phase === 'betting' ? await store.pendingSlips(player.id, room.round.id) : []
      return send(res, 200, { room: view, bets, last_bets: last.map(publicBet), pending }), true
    }
    if (method === 'POST' && (p = match('/api/game/rooms/:id/slips', path))) {
      const roomId = numId(p.id)
      const player = await currentPlayer(req, true)
      const body = await readJson(req, 16_000)
      const key = body.key
      if (typeof key !== 'string' || !SLIP_KEY.test(key)) throw badSlip('key must be 8 to 64 letters, digits, "_" or "-"')
      // A repeated key (a double tap, a retried request) is the slip it made, whatever the round's phase is now.
      let slip = await store.slipByKey(player.id, key)
      if (!slip) {
        const open = liveEngine().openRound(roomId)
        if (!open || String(open.round.id) !== String(body.round_id)) throw new HttpError(400, 'Betting is closed for this round', 'betting_closed')
        const { rules } = open.round
        const lines = slipLines(body.bets, rules)
        const made = await store.createSlip({
          playerId: player.id, roomId, roundId: open.round.id, key, bets: lines.bets, total: lines.total, maxPerRound: rules.max_bet_per_round,
        })
        slip = (await store.slip(made.id))!
      }
      const status = await wallet.confirm(slip.id)
      return await slipReply(res, { ...slip, status }, player.id), true
    }
    if (method === 'GET' && (p = match('/api/game/slips/:id', path))) {
      const player = await currentPlayer(req, true)
      let slip = await store.slip(numId(p.id))
      if (!slip || slip.player_id !== player.id) throw new HttpError(404, 'No such slip', 'no_slip')
      if (slip.status === 'debiting') {
        // retry its debit now (or join the retry in flight), but answer within a few seconds either way
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([wallet.confirm(slip.id), new Promise((r) => (timer = setTimeout(r, SLIP_RETRY_WAIT_MS)))])
        clearTimeout(timer)
        slip = (await store.slip(slip.id))!
      }
      const [balance, bets] = await Promise.all([balanceOf(player.id), store.betsOf(slip.round_id, player.id)])
      return send(res, 200, { slip: { id: slip.id, status: slip.status, total: slip.total }, balance, bets: bets.map(publicBet) }), true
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
      await sweepFor(player.id)
      const [balance, bets] = await Promise.all([balanceOf(player.id), store.betsOf(numId(p.id), player.id)])
      return send(res, 200, {
        player: { id: player.id, name: player.name },
        balance,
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
