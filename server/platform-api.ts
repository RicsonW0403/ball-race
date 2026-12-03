// The platform API for games hosted as their own services (platform.ts). The player's browser
// launches a game; the game's server (with its key) redeems the launch and moves coins through the
// wallet. Every route answers 404 when no games are configured.
//
//   POST /api/platform/launch          { game }  the player's own request (guest token or bearer)
//                                      → { url }  the game's address with a one-time ?launch= token
//   POST /api/wallet/launch/redeem     { token }  game key → { player: { id, name }, balance }
//                                      404 bad_launch: unknown, used, expired, or another game's
//
// Game requests send x-game-id and x-game-key; a missing or wrong key is 401 bad_game_key.

import type { IncomingMessage, ServerResponse } from 'node:http'
import { HttpError, readJson, requireJson, send } from './http.ts'
import { callingGame, type PlatformGame } from './platform.ts'
import type { Player, Store } from './store.ts'

export interface PlatformApiOptions {
  store: Store
  games: PlatformGame[]
  currentPlayer: (req: IncomingMessage, required: true) => Promise<Player>
}

const publicPlayer = (p: Player) => ({ id: p.id, name: p.name })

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

    return send(res, 404, { error: 'Not found' }), true
  }

  return { handle }
}
