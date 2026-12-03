// The platform API for games hosted as their own services (platform.ts). The player's browser
// launches a game; the game's server (with its key) redeems the launch and moves coins through the
// wallet. Every route answers 404 when no games are configured.
//
//   POST /api/platform/launch          { game }  the player's own request (guest token or bearer)
//                                      → { url }  the game's address with a one-time ?launch= token
//   POST /api/wallet/launch/redeem     { token }  game key → { player: { id, name }, balance }
//                                      404 bad_launch: unknown, used, expired, or another game's
//   GET  /api/wallet/players/:id       game key → { player: { id, name }, balance }   404 no_player
//   POST /api/wallet/debit             { player_id, tx_id, amount, ref }  game key → { balance_after, duplicate }
//   POST /api/wallet/credit            the same, paying instead of taking
//
// Money is in cents. A debit or credit is idempotent on (game, tx_id): a repeat with the same
// details answers { duplicate: true } and moves nothing; different details under a used tx_id are
// 409 tx_conflict. Errors: 400 bad_request, 400 insufficient_balance (not stored: retry the same
// tx_id later), 404 no_player. Ledger rows: game_debit / game_credit, note "<game>: <ref>".
//
// Game requests send x-game-id and x-game-key; a missing or wrong key is 401 bad_game_key.

import type { IncomingMessage, ServerResponse } from 'node:http'
import { HttpError, match, readJson, requireJson, send } from './http.ts'
import { callingGame, type PlatformGame } from './platform.ts'
import type { Player, Store } from './store.ts'

export interface PlatformApiOptions {
  store: Store
  games: PlatformGame[]
  currentPlayer: (req: IncomingMessage, required: true) => Promise<Player>
}

const publicPlayer = (p: Player) => ({ id: p.id, name: p.name })

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TX_ID = /^[A-Za-z0-9:_-]{1,100}$/
const MAX_AMOUNT = 10 ** 12
const bad = (message: string) => new HttpError(400, message, 'bad_request')

export function createPlatformApi(opts: PlatformApiOptions) {
  const { store, games } = opts

  function gameOf(req: IncomingMessage): PlatformGame {
    const game = callingGame(req, games)
    if (!game) throw new HttpError(401, 'Unknown game or wrong key', 'bad_game_key')
    return game
  }

  async function handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    if (!path.startsWith('/api/platform/') && !path.startsWith('/api/wallet/')) return false
    if (!games.length) throw new HttpError(404, 'No games are hosted here')
    const method = req.method ?? 'GET'

    if (method === 'POST' && path === '/api/platform/launch') {
      requireJson(req)
      const body = await readJson(req, 1_000)
      const game = games.find((g) => g.id === body.game)
      if (!game) throw new HttpError(404, 'No such game', 'no_game')
      const player = await opts.currentPlayer(req, true)
      const url = new URL(game.url)
      url.searchParams.set('launch', await store.createLaunch(player.id, game.id))
      return send(res, 200, { url: url.toString() }), true
    }

    if (method === 'POST' && path === '/api/wallet/launch/redeem') {
      const game = gameOf(req)
      requireJson(req)
      const body = await readJson(req, 1_000)
      const player = await store.redeemLaunch(typeof body.token === 'string' ? body.token : '', game.id)
      if (!player) throw new HttpError(404, 'This launch link is not valid (used, expired or for another game)', 'bad_launch')
      return send(res, 200, { player: publicPlayer(player), balance: player.balance }), true
    }

    let p: Record<string, string> | null
    if (method === 'GET' && (p = match('/api/wallet/players/:id', path))) {
      gameOf(req)
      const player = UUID.test(p.id) ? await store.player(p.id.toLowerCase()) : null
      if (!player) throw new HttpError(404, 'No such player', 'no_player')
      return send(res, 200, { player: publicPlayer(player), balance: player.balance }), true
    }

    if (method === 'POST' && (path === '/api/wallet/debit' || path === '/api/wallet/credit')) {
      const game = gameOf(req)
      requireJson(req)
      const body = await readJson(req, 2_000)
      if (typeof body.player_id !== 'string' || !UUID.test(body.player_id)) throw bad('player_id must be a player id')
      if (typeof body.tx_id !== 'string' || !TX_ID.test(body.tx_id)) throw bad('tx_id must be 1-100 letters, digits, ":", "_" or "-"')
      if (typeof body.amount !== 'number' || !Number.isInteger(body.amount) || body.amount < 1 || body.amount > MAX_AMOUNT) {
        throw bad(`amount must be a whole number of cents from 1 to ${MAX_AMOUNT}`)
      }
      const ref = body.ref ?? ''
      if (typeof ref !== 'string' || ref.length > 100) throw bad('ref must be text of at most 100 characters')
      // Postgres keeps uuids in lowercase: compare retries in the same form, whatever case the game sent
      const r = await store.walletMove({
        game: game.id, txId: body.tx_id, playerId: body.player_id.toLowerCase(), kind: path.endsWith('debit') ? 'debit' : 'credit', amount: body.amount, ref,
      })
      return send(res, 200, r), true
    }

    return send(res, 404, { error: 'Not found' }), true
  }

  return { handle }
}
