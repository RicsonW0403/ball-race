// Game data (rules, rooms, rounds, bets, guest players, ledger) and the money operations on it.
//
// Balances are integer cents and only change through moveMoney(), which is one conditional
// UPDATE (it can't take a balance below zero, even with concurrent bets) plus a ledger row.
// Every query inside a transaction runs on that transaction's handle (`tx`), never on `sql`.

import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { HttpError } from './http.ts'
import type { Sql, Tx } from './db.ts'
import { jackpotSplit, payoutPct, picksOf, placeOf } from './bets.ts'
import { courseError, defaultCourse } from './courses.ts'
import { DEFAULT_RULES, isTrack, storedOverrides, storedRules, trackForPosition, type GameRules, type RoomOverrides, type Track } from './rules.ts'

/** game_debit / game_credit: coins moved by a game hosted as its own service (wallet API, platform-api.ts). */
export type LedgerReason = 'signup' | 'bet' | 'refund' | 'payout' | 'jackpot' | 'admin' | 'game_debit' | 'game_credit'
export type Phase = 'betting' | 'closed' | 'racing' | 'settled' | 'void'

export interface Player {
  id: string
  name: string
  balance: number
  created_at: Date
  last_seen_at: Date
}

export interface Room {
  id: number
  name: string
  position: number
  enabled: boolean
  overrides: RoomOverrides
  track: Track
  /** The pieces every round runs, in order (courses.ts). */
  course: string[]
  jackpot: number
  best_time_ms: number | null
  best_ball: string | null
  best_round_id: number | null
  rounds_played: number
}

export interface RoundRow {
  id: number
  room_id: number
  number: number
  phase: Phase
  seed: number
  course: string[]
  result: string[]
  salt: string
  result_hash: string
  rules: Record<string, unknown>
  opens_at: Date
  closes_at: Date
  race_starts_at: Date | null
  ends_at: Date | null
  duration_ms: number | null
  times: (number | null)[] | null
  total_staked: number
  total_returned: number
  jackpot_added: number
  jackpot_paid: number
  settled_at: Date | null
}

export interface Bet {
  id: number
  round_id: number
  room_id: number
  player_id: string
  ball: string
  amount: number
  payout: number
  place: number | null
  status: 'open' | 'won' | 'lost' | 'refunded'
}

/** A round in a player's bet record. Amounts in cents; `order` and the places only once the round is settled. */
export interface RecordRound {
  round_id: string
  number: number
  room_id: string
  room_name: string
  /** When the round opened (ms). */
  at: number
  status: 'open' | 'settled' | 'void'
  order: string[] | null
  bets: { ball: string; picks: string[]; amount: number; status: Bet['status']; payout: number; places: number[] | null }[]
  staked: number
  returned: number
  /** The player's share of the Best Run jackpot. */
  jackpot: number
  /** returned + jackpot - staked; null while the round is open. */
  net: number | null
}

export interface StoredRules {
  rules: GameRules
  /** Latest revision id; 0 while the defaults have never been saved. */
  version: number
  updatedAt: number | null
}

export interface Actor {
  id: number
  email: string
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

/** A list of piece ids, whether or not it makes a course. */
export const isPieceList = (v: unknown): v is string[] => Array.isArray(v) && v.every((id) => typeof id === 'string')
export const sameCourse = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i])

/** A stored course that can't be raced on the room's track (or a missing one) reads as the track's default. */
function roomOf(r: Record<string, unknown>): Room {
  const position = Number(r.position)
  const track = isTrack(r.track) ? r.track : trackForPosition(position)
  const course = isPieceList(r.course) && courseError(r.course, track) === null ? r.course : defaultCourse(track, position)
  return { ...(r as unknown as Room), overrides: storedOverrides(r.overrides), track, course }
}

export type Store = ReturnType<typeof createStore>

export function createStore(sql: Sql) {
  // The columns of a Room and of a Bet. Statements inside a transaction name their columns: postgres.js prepares
  // statements, and once a later deploy adds a column, a prepared `select *` fails, which inside a transaction can't
  // be retried.
  const roomCols = sql`id, name, position, enabled, overrides, track, course, jackpot, best_time_ms, best_ball, best_round_id, rounds_played`
  const betCols = sql`id, round_id, room_id, player_id, ball, amount, payout, place, status`

  // ---------- money ----------

  /** Change a balance by `delta` cents and record it. Must run inside a transaction (`tx`). */
  async function moveMoney(tx: Tx, playerId: string, delta: number, reason: LedgerReason, refs: { roundId?: number; note?: string; adminId?: number } = {}): Promise<number> {
    return (await moveMoneyRow(tx, playerId, delta, reason, refs)).balance
  }

  /** moveMoney that also returns the ledger row's id. */
  async function moveMoneyRow(tx: Tx, playerId: string, delta: number, reason: LedgerReason, refs: { roundId?: number; note?: string; adminId?: number } = {}): Promise<{ balance: number; ledgerId: number }> {
    if (!Number.isInteger(delta)) throw new HttpError(400, 'Amounts are whole cents')
    const [row] = await tx<{ balance: number }[]>`
      update race_players set balance = balance + ${delta}
      where id = ${playerId} and balance + ${delta} >= 0
      returning balance`
    if (!row) {
      const [exists] = await tx`select 1 from race_players where id = ${playerId}`
      throw exists ? new HttpError(400, 'Insufficient balance') : new HttpError(404, 'No such player')
    }
    const [entry] = await tx<{ id: number }[]>`
      insert into race_ledger (player_id, amount, balance_after, reason, round_id, admin_id, note)
      values (${playerId}, ${delta}, ${row.balance}, ${reason}, ${refs.roundId ?? null}, ${refs.adminId ?? null}, ${refs.note ?? null})
      returning id`
    return { balance: row.balance, ledgerId: entry.id }
  }

  const checkLimit = (staked: number, max: number) => {
    if (staked > max) throw new HttpError(400, `Bet limit is ${(max / 100).toLocaleString('en')} coins per round`)
  }
  /** Make a player's other money operations wait until this transaction ends. */
  const lockPlayer = (tx: Tx, playerId: string) => tx`select 1 from race_players where id = ${playerId} for update`
  /** The same for everyone with an open bet in a round. */
  const lockBettors = (tx: Tx, roundId: number) => tx`
    select 1 from race_players where id in (select player_id from race_bets where round_id = ${roundId} and status = 'open') order by id for update`
  const openBetsOf = (tx: Tx, roundId: number, playerId: string) =>
    tx<Bet[]>`select ${betCols} from race_bets where round_id = ${roundId} and player_id = ${playerId} and status = 'open' order by id`
  const lastBetsOf = (tx: Tx, playerId: string, roomId: number, beforeRoundId: number) =>
    tx<{ ball: string; amount: number }[]>`
      select ball, amount from race_bets
      where player_id = ${playerId} and status in ('won', 'lost') and round_id = (
        select max(round_id) from race_bets
        where player_id = ${playerId} and room_id = ${roomId} and round_id < ${beforeRoundId} and status in ('won', 'lost'))
      order by id`

  return {
    sql,
    moveMoney,

    // ---------- players ----------

    /** A new guest with the starting demo balance. The token is returned once; only its hash is kept. */
    async createGuest(name: string | undefined, startBalance: number) {
      const token = randomBytes(24).toString('base64url')
      const id = randomUUID()
      const clean = name?.trim().slice(0, 24) || `Guest ${randomInt(1000, 9999)}`
      await sql.begin(async (tx) => {
        await tx`insert into race_players (id, token_hash, name) values (${id}, ${hashToken(token)}, ${clean})`
        if (startBalance > 0) await moveMoney(tx, id, startBalance, 'signup')
      })
      const [player] = await sql<Player[]>`select id, name, balance, created_at, last_seen_at from race_players where id = ${id}`
      return { token, player }
    },

    async playerByToken(token: string | undefined): Promise<Player | null> {
      if (!token || token.length > 100) return null
      const [p] = await sql<Player[]>`select id, name, balance, created_at, last_seen_at from race_players where token_hash = ${hashToken(token)}`
      return p ?? null
    },

    async playerByAccount(authUserId: string): Promise<Player | null> {
      const [p] = await sql<Player[]>`select id, name, balance, created_at, last_seen_at from race_players where auth_user_id = ${authUserId}`
      return p ?? null
    },

    /**
     * The wallet of a Neon Auth account. On the account's first sign-in it takes over the guest wallet the
     * browser was using (`guestToken`), coins and history, and that guest token stops working; without a
     * usable guest it starts a new wallet with the sign-up coins. Balances are never merged.
     * `allowNew` runs before a new wallet is made (the sign-up rate limit).
     */
    async accountPlayer(a: { authUserId: string; name: string; guestToken?: string; startBalance: number; allowNew: () => void }) {
      const cols = sql`id, name, balance, created_at, last_seen_at`
      const name = a.name.trim().slice(0, 24)
      return sql.begin(async (tx) => {
        // one account, one wallet, even when two tabs sign in at once
        await tx`select pg_advisory_xact_lock(hashtext(${'race_account:' + a.authUserId}))`
        const [have] = await tx<Player[]>`select ${cols} from race_players where auth_user_id = ${a.authUserId}`
        if (have) return { player: have, linked: 'existing' as const }
        if (a.guestToken && a.guestToken.length <= 100) {
          // the guest token is replaced by an unusable one: the wallet is reached through the account now
          const [guest] = await tx<Player[]>`
            update race_players set auth_user_id = ${a.authUserId}, token_hash = ${hashToken(randomBytes(24).toString('base64url'))},
              name = coalesce(nullif(${name}, ''), name), last_seen_at = now()
            where token_hash = ${hashToken(a.guestToken)} and auth_user_id is null
            returning ${cols}`
          if (guest) return { player: guest, linked: 'guest' as const }
        }
        a.allowNew()
        const id = randomUUID()
        await tx`
          insert into race_players (id, token_hash, name, auth_user_id)
          values (${id}, ${hashToken(randomBytes(24).toString('base64url'))}, ${name || `Player ${randomInt(1000, 9999)}`}, ${a.authUserId})`
        if (a.startBalance > 0) await moveMoney(tx, id, a.startBalance, 'signup')
        const [player] = await tx<Player[]>`select ${cols} from race_players where id = ${id}`
        return { player, linked: 'new' as const }
      })
    },

    // ---------- games hosted as their own services (platform-api.ts) ----------

    /** A one-time launch token for `game`, bound to the player; only its hash is kept. */
    async createLaunch(playerId: string, game: string, ttlMs = 120_000): Promise<string> {
      const token = randomBytes(24).toString('base64url')
      await sql`delete from race_launch_tokens where expires_at < now() - interval '1 day'`
      await sql`
        insert into race_launch_tokens (token_hash, player_id, game, expires_at)
        values (${hashToken(token)}, ${playerId}, ${game}, ${new Date(Date.now() + ttlMs)})`
      return token
    },

    /**
     * Coins moved by a hosted game: a debit takes `amount` cents, a credit pays them. Idempotent on
     * (game, txId): a repeat with the same player, kind and amount answers as the first did and moves
     * nothing; anything else under that id is a 409. A refused debit isn't stored, so it can be retried.
     */
    async walletMove(m: { game: string; txId: string; playerId: string; kind: 'debit' | 'credit'; amount: number; ref: string }) {
      return sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext(${`wallet:${m.game}:${m.txId}`}))`
        const [seen] = await tx<{ kind: string; player_id: string; amount: number; balance_after: number }[]>`
          select kind, player_id, amount, balance_after from race_wallet_tx where game = ${m.game} and tx_id = ${m.txId}`
        if (seen) {
          if (seen.kind !== m.kind || seen.player_id !== m.playerId || seen.amount !== m.amount) {
            throw new HttpError(409, `Transaction ${m.txId} was already made with different details`, 'tx_conflict')
          }
          return { balance_after: seen.balance_after, duplicate: true }
        }
        let moved: { balance: number; ledgerId: number }
        try {
          moved = await moveMoneyRow(tx, m.playerId, m.kind === 'debit' ? -m.amount : m.amount, m.kind === 'debit' ? 'game_debit' : 'game_credit', { note: `${m.game}: ${m.ref}` })
        } catch (e) {
          if (e instanceof HttpError && e.status === 400) throw new HttpError(400, 'Insufficient balance', 'insufficient_balance')
          if (e instanceof HttpError && e.status === 404) throw new HttpError(404, 'No such player', 'no_player')
          throw e
        }
        await tx`
          insert into race_wallet_tx (game, tx_id, kind, player_id, amount, ref, ledger_id, balance_after)
          values (${m.game}, ${m.txId}, ${m.kind}, ${m.playerId}, ${m.amount}, ${m.ref}, ${moved.ledgerId}, ${moved.balance})`
        return { balance_after: moved.balance, duplicate: false }
      })
    },

    /** The player a launch token was made for, once: only by its own game, before it expires. */
    async redeemLaunch(token: string, game: string): Promise<Player | null> {
      if (!token || token.length > 100) return null
      const [row] = await sql<{ player_id: string }[]>`
        update race_launch_tokens set used_at = now()
        where token_hash = ${hashToken(token)} and game = ${game} and used_at is null and expires_at > now()
        returning player_id`
      if (!row) return null
      const [p] = await sql<Player[]>`select id, name, balance, created_at, last_seen_at from race_players where id = ${row.player_id}`
      return p ?? null
    },

    async touchPlayer(id: string) {
      await sql`update race_players set last_seen_at = now() where id = ${id} and last_seen_at < now() - interval '1 minute'`
    },

    async player(id: string): Promise<Player | null> {
      const [p] = await sql<Player[]>`select id, name, balance, created_at, last_seen_at from race_players where id = ${id}`
      return p ?? null
    },

    /** Credit (positive) or debit (negative) a player's coins as an admin; recorded in the ledger. */
    async adjust(playerId: string, delta: number, note: string | undefined, adminId: number) {
      return sql.begin((tx) => moveMoney(tx, playerId, delta, 'admin', { note, adminId }))
    },

    async listPlayers(q: string | undefined, limit: number, offset: number) {
      const like = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null
      const isId = q && /^[0-9a-f-]{36}$/i.test(q)
      const where = like ? sql`where name ilike ${like} ${isId ? sql`or id = ${q}` : sql``}` : sql``
      const players = await sql<(Player & { account: boolean })[]>`
        select id, name, balance, created_at, last_seen_at, auth_user_id is not null as account from race_players ${where}
        order by created_at desc limit ${limit} offset ${offset}`
      const [{ count }] = await sql<{ count: number }[]>`select count(*) as count from race_players ${where}`
      return { players, count }
    },

    async ledger(playerId: string, limit: number) {
      return sql<{ id: number; amount: number; balance_after: number; reason: LedgerReason; round_id: number | null; admin_id: number | null; admin_email: string | null; note: string | null; created_at: Date }[]>`
        select l.id, l.amount, l.balance_after, l.reason, l.round_id, l.admin_id, a.email as admin_email, l.note, l.created_at
        from race_ledger l left join race_admins a on a.id = l.admin_id
        where l.player_id = ${playerId} order by l.id desc limit ${limit}`
    },

    async playerBets(playerId: string, limit: number) {
      return sql<(Bet & { room_name: string; round_number: number; created_at: Date })[]>`
        select b.*, r.name as room_name, rd.number as round_number
        from race_bets b join race_rooms r on r.id = b.room_id join race_rounds rd on rd.id = b.round_id
        where b.player_id = ${playerId} order by b.id desc limit ${limit}`
    },

    async playerTotals() {
      const [r] = await sql<{ players: number; balances: number }[]>`
        select count(*) as players, coalesce(sum(balance), 0)::bigint as balances from race_players`
      return r
    },

    // ---------- bets ----------

    /**
     * Stake `amount` cents on `ball` in an open round. The debit locks the player's row first,
     * so one player's bets are serialized; the per-round limit is checked after it, and a refused
     * bet rolls the whole transaction back.
     */
    async placeBet(input: { playerId: string; roundId: number; roomId: number; ball: string; amount: number; maxPerRound: number }) {
      return sql.begin(async (tx) => {
        const balance = await moveMoney(tx, input.playerId, -input.amount, 'bet', { roundId: input.roundId })
        const [{ staked }] = await tx<{ staked: number }[]>`
          select coalesce(sum(amount), 0)::bigint as staked from race_bets
          where round_id = ${input.roundId} and player_id = ${input.playerId} and status = 'open'`
        checkLimit(staked + input.amount, input.maxPerRound)
        await tx`
          insert into race_bets (round_id, room_id, player_id, ball, amount)
          values (${input.roundId}, ${input.roomId}, ${input.playerId}, ${input.ball}, ${input.amount})
          on conflict (round_id, player_id, ball) do update set amount = race_bets.amount + excluded.amount`
        return { balance, bets: await openBetsOf(tx, input.roundId, input.playerId) }
      })
    },

    /**
     * Double every open stake in a round (the ×2 button), all or nothing. `expected` is the total the player
     * saw, so a second press or a retry that arrives after the first one is refused instead of doubling again.
     */
    async doubleBets(input: { playerId: string; roundId: number; expected: number; maxPerRound: number }) {
      return sql.begin(async (tx) => {
        await lockPlayer(tx, input.playerId)
        const open = await openBetsOf(tx, input.roundId, input.playerId)
        const staked = open.reduce((s, b) => s + b.amount, 0)
        if (staked !== input.expected) throw new HttpError(409, 'Your bets changed. Try again.')
        if (!staked) throw new HttpError(400, 'No bets to double')
        checkLimit(staked * 2, input.maxPerRound)
        const balance = await moveMoney(tx, input.playerId, -staked, 'bet', { roundId: input.roundId })
        await tx`update race_bets set amount = amount * 2 where round_id = ${input.roundId} and player_id = ${input.playerId} and status = 'open'`
        return { balance, bets: await openBetsOf(tx, input.roundId, input.playerId) }
      })
    },

    /** Place the bets of the player's last settled round in the room again (the Rebet button), all or nothing. */
    async repeatBets(input: { playerId: string; roundId: number; roomId: number; maxPerRound: number }) {
      return sql.begin(async (tx) => {
        await lockPlayer(tx, input.playerId)
        if ((await openBetsOf(tx, input.roundId, input.playerId)).length) throw new HttpError(400, 'You already have bets in this round')
        const last = await lastBetsOf(tx, input.playerId, input.roomId, input.roundId)
        if (!last.length) throw new HttpError(400, 'No earlier bets in this room')
        const staked = last.reduce((s, b) => s + b.amount, 0)
        checkLimit(staked, input.maxPerRound)
        const balance = await moveMoney(tx, input.playerId, -staked, 'bet', { roundId: input.roundId })
        await tx`insert into race_bets ${tx(last.map((b) => ({ round_id: input.roundId, room_id: input.roomId, player_id: input.playerId, ball: b.ball, amount: b.amount })))}`
        return { balance, bets: await openBetsOf(tx, input.roundId, input.playerId) }
      })
    },

    /** What Rebet would place: the player's bets in their last settled round of the room, before this one. */
    lastBets: (playerId: string, roomId: number, beforeRoundId: number) => lastBetsOf(sql, playerId, roomId, beforeRoundId),

    /** Return a player's open stakes in a round (the Cancel bet button). The ledger keeps the refund. */
    async clearBets(playerId: string, roundId: number) {
      return sql.begin(async (tx) => {
        await lockPlayer(tx, playerId) // players before bets, here and everywhere else, so two operations can't deadlock
        const bets = await tx<Bet[]>`
          delete from race_bets where round_id = ${roundId} and player_id = ${playerId} and status = 'open' returning ${betCols}`
        let balance: number | null = null
        for (const b of bets) balance = await moveMoney(tx, playerId, b.amount, 'refund', { roundId })
        if (balance === null) [{ balance }] = await tx<{ balance: number }[]>`select balance from race_players where id = ${playerId}`
        return { balance }
      })
    },

    async betsOf(roundId: number, playerId: string) {
      return sql<Bet[]>`select * from race_bets where round_id = ${roundId} and player_id = ${playerId} order by id`
    },

    /**
     * A player's bets by round, newest first: `limit` whole rounds, before round `before` if given. A round's finishing
     * order is stored when it opens, so the query only reads it for settled rounds. One statement, so a round that
     * settles meanwhile is either all before or all after. (`mine` is materialized so that it's read by the player's
     * index: with the limit in the same step, Postgres may go back through everyone's bets instead.)
     */
    async betRecord(playerId: string, opts: { before?: number; limit: number }): Promise<{ rounds: RecordRound[]; more: boolean }> {
      const rows = await sql<(Pick<Bet, 'round_id' | 'ball' | 'amount' | 'status' | 'payout'> & { number: number; room_id: number; room_name: string; opens_at: Date; round_status: RecordRound['status']; result: string[] | null; jackpot: number })[]>`
        with mine as materialized (
          select distinct round_id from race_bets
          where player_id = ${playerId} ${opts.before === undefined ? sql`` : sql`and round_id < ${opts.before}`}
        ), page as (
          select round_id from mine order by round_id desc limit ${opts.limit + 1}
        ), share as (
          select round_id, sum(amount)::bigint as amount from race_ledger
          where player_id = ${playerId} and reason = 'jackpot' and round_id in (select round_id from page) group by round_id
        )
        select rd.id as round_id, rd.number, rd.room_id, r.name as room_name, rd.opens_at,
          case when rd.phase in ('settled', 'void') then rd.phase else 'open' end as round_status,
          case when rd.phase = 'settled' then rd.result end as result,
          coalesce(s.amount, 0)::bigint as jackpot, b.ball, b.amount, b.status, b.payout
        from page p join race_rounds rd on rd.id = p.round_id join race_rooms r on r.id = rd.room_id
          join race_bets b on b.round_id = p.round_id and b.player_id = ${playerId}
          left join share s on s.round_id = p.round_id
        order by rd.id desc, b.id`
      const rounds = new Map<number, RecordRound>()
      for (const row of rows) {
        let r = rounds.get(row.round_id)
        if (!r) {
          if (rounds.size === opts.limit) return { rounds: [...rounds.values()], more: true } // the first row of the round after the page
          r = {
            round_id: String(row.round_id), number: row.number, room_id: String(row.room_id), room_name: row.room_name, at: row.opens_at.getTime(),
            status: row.round_status, order: row.result, bets: [], staked: 0, returned: 0, jackpot: row.jackpot, net: null,
          }
          rounds.set(row.round_id, r)
        }
        const { ball, amount, status, payout } = row, picks = picksOf(ball), order = r.order
        r.bets.push({ ball, picks, amount, status, payout, places: order && picks.map((id) => order.indexOf(id) + 1) })
        r.staked += amount
        r.returned += status === 'refunded' ? amount : payout
        if (r.status !== 'open') r.net = r.returned + r.jackpot - r.staked
      }
      return { rounds: [...rounds.values()], more: false }
    },

    async openBets(roundId: number) {
      return sql<Bet[]>`select * from race_bets where round_id = ${roundId} and status = 'open'`
    },

    // ---------- rounds ----------

    async createRound(r: Omit<RoundRow, 'id' | 'phase' | 'race_starts_at' | 'ends_at' | 'duration_ms' | 'times' | 'total_staked' | 'total_returned' | 'jackpot_added' | 'jackpot_paid' | 'settled_at'>) {
      const [row] = await sql<{ id: number }[]>`
        insert into race_rounds (room_id, number, seed, course, result, salt, result_hash, rules, opens_at, closes_at)
        values (${r.room_id}, ${r.number}, ${r.seed}, ${sql.json(r.course)}, ${sql.json(r.result)}, ${r.salt}, ${r.result_hash},
                ${sql.json(r.rules as never)}, ${r.opens_at}, ${r.closes_at})
        returning id`
      return row.id
    },

    /** Move a round to phase `to` only if it is still in one of `from`, so each change happens once. */
    async markPhase(roundId: number, from: Phase[], to: Phase, extra: { race_starts_at?: Date; ends_at?: Date; duration_ms?: number; times?: (number | null)[] } = {}) {
      const rows = await sql`
        update race_rounds set phase = ${to},
          race_starts_at = coalesce(${extra.race_starts_at ?? null}, race_starts_at),
          ends_at = coalesce(${extra.ends_at ?? null}, ends_at),
          duration_ms = coalesce(${extra.duration_ms ?? null}, duration_ms),
          times = coalesce(${extra.times ? sql.json(extra.times) : null}, times)
        where id = ${roundId} and phase in ${sql(from)}
        returning id`
      return rows.length > 0
    },

    /**
     * Settle a round exactly once, in one transaction: pay every open bet (a Single bet by its marble's place, a
     * Correct result bet if its sequence came in), share the jackpot pool (0 = none) by stake among the players
     * with a Single bet on the winner, and update the room's jackpot and Best Run record. Returns null when it
     * was already settled or voided, else the totals and the record as saved: `ran` is what the round ran, and if
     * an admin has changed the room's track or course since the caller read it, the record they cleared stays cleared.
     */
    async settleRound(input: {
      roundId: number
      order: string[]
      payoutsPct: number[]
      exactPayoutsPct: number[]
      jackpotPool: number
      jackpotWinner: string | null
      staked: number
      jackpotAdded: number
      room: { id: number; jackpot: number; rounds_played: number; best_time_ms: number | null; best_ball: string | null; best_round_id: number | null; ran: Pick<Room, 'track' | 'course'> }
    }) {
      return sql.begin(async (tx) => {
        const claimed = await tx`
          update race_rounds set phase = 'settled', settled_at = now()
          where id = ${input.roundId} and phase = 'racing' returning id`
        if (!claimed.length) return null
        await lockBettors(tx, input.roundId)
        const payouts = { payouts_pct: input.payoutsPct, exact_payouts_pct: input.exactPayoutsPct }
        const bets = await tx<Bet[]>`select ${betCols} from race_bets where round_id = ${input.roundId} and status = 'open' order by id for update`
        let returned = 0
        const { shares, paid: jackpotPaid } = jackpotSplit(input.jackpotPool, bets, input.jackpotWinner)
        for (const [player, share] of shares) if (share) await moveMoney(tx, player, share, 'jackpot', { roundId: input.roundId })
        for (const b of bets) {
          const payout = Math.floor((b.amount * payoutPct(b.ball, input.order, payouts)) / 100)
          await tx`update race_bets set place = ${placeOf(b.ball, input.order)}, payout = ${payout}, status = ${payout > 0 ? 'won' : 'lost'} where id = ${b.id}`
          if (payout > 0) await moveMoney(tx, b.player_id, payout, 'payout', { roundId: input.roundId })
          returned += payout
        }
        await tx`
          update race_rounds set total_returned = ${returned}, jackpot_paid = ${jackpotPaid},
            total_staked = ${input.staked}, jackpot_added = ${input.jackpotAdded}
          where id = ${input.roundId}`
        const r = input.room
        const [row] = await tx`select ${roomCols} from race_rooms where id = ${r.id} for update`
        const now = row && roomOf(row)
        const best = !now || (now.track === r.ran.track && sameCourse(now.course, r.ran.course)) ? r : now
        await tx`
          update race_rooms set jackpot = ${r.jackpot}, rounds_played = ${r.rounds_played}, best_time_ms = ${best.best_time_ms},
            best_ball = ${best.best_ball}, best_round_id = ${best.best_round_id}, updated_at = now()
          where id = ${r.id}`
        return { returned, jackpotPaid, bets: bets.length, best_time_ms: best.best_time_ms, best_ball: best.best_ball }
      })
    },

    /** Void a round that can't finish (the server restarted mid-round, or it failed): refund every open bet. */
    async voidRound(roundId: number) {
      return sql.begin(async (tx) => {
        const claimed = await tx`
          update race_rounds set phase = 'void' where id = ${roundId} and phase in ('betting', 'closed', 'racing') returning id`
        if (!claimed.length) return 0
        await lockBettors(tx, roundId)
        const bets = await tx<Bet[]>`
          update race_bets set status = 'refunded' where round_id = ${roundId} and status = 'open' returning ${betCols}`
        for (const b of bets) await moveMoney(tx, b.player_id, b.amount, 'refund', { roundId, note: 'round voided' })
        return bets.length
      })
    },

    async unfinishedRounds() {
      return sql<{ id: number; room_id: number }[]>`select id, room_id from race_rounds where phase in ('betting', 'closed', 'racing')`
    },

    async rounds(roomId: number, opts: { limit: number; settledOnly?: boolean }) {
      return sql<RoundRow[]>`
        select * from race_rounds where room_id = ${roomId} ${opts.settledOnly ? sql`and phase = 'settled'` : sql``}
        order by number desc limit ${opts.limit}`
    },

    async round(id: number): Promise<RoundRow | null> {
      const [r] = await sql<RoundRow[]>`select * from race_rounds where id = ${id}`
      return r ?? null
    },

    /** Money totals per room over all settled rounds. */
    async roomTotals() {
      const rows = await sql<{ room_id: number; rounds: number; staked: number; returned: number; jackpot_paid: number; jackpot_added: number }[]>`
        select room_id, count(*) as rounds, coalesce(sum(total_staked), 0)::bigint as staked,
               coalesce(sum(total_returned), 0)::bigint as returned, coalesce(sum(jackpot_paid), 0)::bigint as jackpot_paid,
               coalesce(sum(jackpot_added), 0)::bigint as jackpot_added
        from race_rounds where phase = 'settled' group by room_id`
      return new Map(rows.map((r) => [r.room_id, r]))
    },

    // ---------- rooms ----------

    async rooms(): Promise<Room[]> {
      return (await sql`select ${roomCols} from race_rooms order by position, id`).map(roomOf)
    },

    async room(id: number): Promise<Room | null> {
      const [r] = await sql`select ${roomCols} from race_rooms where id = ${id}`
      return r ? roomOf(r) : null
    },

    /** Add rooms; "Room N" names continue the numbering unless a name is given for a single room. */
    async addRooms(count: number, opts: { name?: string; enabled?: boolean; jackpot: number }) {
      return sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext('race_rooms'))`
        const [{ last }] = await tx<{ last: number }[]>`select coalesce(max(position), 0) as last from race_rooms`
        const rows = Array.from({ length: count }, (_, i) => ({
          name: count === 1 && opts.name ? opts.name : `Room ${last + i + 1}`,
          position: last + i + 1,
          track: trackForPosition(last + i + 1),
          course: tx.json(defaultCourse(trackForPosition(last + i + 1), last + i + 1)),
          enabled: opts.enabled ?? true,
          jackpot: opts.jackpot,
        }))
        return (await tx`insert into race_rooms ${tx(rows)} returning ${roomCols}`).map(roomOf)
      })
    },

    /**
     * A new track without a course resets the course to that track's default. A new track or course also clears
     * the Best Run record (times on another course don't compare); the jackpot stays. A course that can't be
     * raced on the room's (new) track is refused, with nothing saved.
     */
    async updateRoom(id: number, patch: { name?: string; enabled?: boolean; position?: number; overrides?: RoomOverrides; track?: Track; course?: string[] }) {
      return sql.begin(async (tx) => {
        const [row] = await tx`select ${roomCols} from race_rooms where id = ${id} for update`
        if (!row) return null
        const room = roomOf(row)
        const track = patch.track ?? room.track
        const course = patch.course ?? (track === room.track ? room.course : defaultCourse(track, patch.position ?? room.position))
        const refused = courseError(course, track)
        if (refused) throw new HttpError(400, refused)
        const keep = track === room.track && sameCourse(course, room.course)
        const [r] = await tx`
          update race_rooms set
            best_time_ms = ${keep ? room.best_time_ms : null},
            best_ball = ${keep ? room.best_ball : null},
            best_round_id = ${keep ? room.best_round_id : null},
            track = ${track},
            course = ${tx.json(course)},
            name = coalesce(${patch.name ?? null}, name),
            enabled = coalesce(${patch.enabled ?? null}, enabled),
            position = coalesce(${patch.position ?? null}, position),
            overrides = coalesce(${patch.overrides ? tx.json(patch.overrides as never) : null}, overrides),
            updated_at = now()
          where id = ${id} returning ${roomCols}`
        return roomOf(r)
      })
    },

    /**
     * Clear every Best Run record set by a round that ran another course than its room runs now; the jackpots stay.
     * A record whose round isn't known is left alone. Returns the rooms cleared.
     */
    async clearOtherCourseRecords(): Promise<Room[]> {
      return sql.begin(async (tx) => {
        await tx`set local lock_timeout = '5s'` // fails rather than wait on a save that never ends
        const rooms = (await tx`select ${roomCols} from race_rooms order by id for update`).map(roomOf)
        // read after the locks, so it's the round of the record as it is now
        const rounds = await tx<{ id: number; course: unknown }[]>`
          select id, course from race_rounds where id in (select best_round_id from race_rooms)`
        const ran = new Map(rounds.map((r) => [r.id, r.course]))
        const cleared = rooms.filter((r) => {
          if (r.best_round_id === null || !ran.has(r.best_round_id)) return false
          const course = ran.get(r.best_round_id)
          return !isPieceList(course) || !sameCourse(course, r.course)
        })
        if (cleared.length) {
          await tx`
            update race_rooms set best_time_ms = null, best_ball = null, best_round_id = null, updated_at = now()
            where id in ${tx(cleared.map((r) => r.id))}`
        }
        return cleared
      })
    },

    async resetBestRun(id: number, jackpot: number) {
      const [r] = await sql`
        update race_rooms set jackpot = ${jackpot}, best_time_ms = null, best_ball = null, best_round_id = null, updated_at = now()
        where id = ${id} returning ${roomCols}`
      return r ? roomOf(r) : null
    },

    // ---------- rules (numbered revisions) ----------

    async rules(): Promise<StoredRules> {
      const [r] = await sql<{ id: number; rules: unknown; created_at: Date }[]>`
        select id, rules, created_at from race_config_revisions order by id desc limit 1`
      return r ? { rules: storedRules(r.rules), version: r.id, updatedAt: r.created_at.getTime() } : { rules: { ...DEFAULT_RULES }, version: 0, updatedAt: null }
    },

    /** Save new rules; `baseVersion` must be the latest, so two admins can't overwrite each other. */
    async saveRules(rules: GameRules, baseVersion: number, note: string, by: Actor): Promise<StoredRules> {
      return sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext('race_config'))`
        const [latest] = await tx<{ id: number }[]>`select id from race_config_revisions order by id desc limit 1`
        if ((latest?.id ?? 0) !== baseVersion) throw new HttpError(409, 'The rules were changed by someone else. Reload and try again.')
        const [row] = await tx<{ id: number; created_at: Date }[]>`
          insert into race_config_revisions (rules, note, admin_id, admin_email)
          values (${tx.json(rules as never)}, ${note.slice(0, 200)}, ${by.id}, ${by.email}) returning id, created_at`
        return { rules, version: row.id, updatedAt: row.created_at.getTime() }
      })
    },

    async rulesHistory(limit: number) {
      const rows = await sql<{ id: number; note: string; admin_email: string | null; created_at: Date; rules: unknown }[]>`
        select id, note, admin_email, created_at, rules from race_config_revisions order by id desc limit ${limit}`
      return rows.map((r) => ({ ...r, rules: storedRules(r.rules) })) // a version from before a rule shows that rule's default
    },

    /** A saved version; a rule it's from before keeps `current`'s value. */
    async revision(id: number, current: GameRules) {
      const [r] = await sql<{ id: number; rules: unknown }[]>`select id, rules from race_config_revisions where id = ${id}`
      return r ? { id: r.id, rules: storedRules(r.rules, current) } : null
    },

    // ---------- admin activity ----------

    async log(by: Actor | null, action: string, target: string | null, detail: unknown = null) {
      await sql`
        insert into race_admin_log (admin_id, admin_email, action, target, detail)
        values (${by?.id ?? null}, ${by?.email ?? null}, ${action}, ${target}, ${detail === null ? null : sql.json(detail as never)})`
    },

    async activity(before: number | null, limit: number) {
      return sql<{ id: number; admin_id: number | null; admin_email: string | null; action: string; target: string | null; detail: unknown; created_at: Date }[]>`
        select * from race_admin_log ${before ? sql`where id < ${before}` : sql``} order by id desc limit ${limit}`
    },
  }
}
