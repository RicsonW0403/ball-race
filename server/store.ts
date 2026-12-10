// Game data (rules, rooms, rounds, bets and the players the hub sent). Money lives on the platform: this
// store keeps no balances.
//
// Every query inside a transaction runs on that transaction's handle (`tx`), never on `sql`.

import { HttpError } from './http.ts'
import type { Sql, Tx } from './db.ts'
import { jackpotSplit, payoutPct, picksOf, placeOf } from './bets.ts'
import { COURSE_VERSION, courseError, defaultCourse } from './courses.ts'
import { DEFAULT_RULES, isTrack, storedOverrides, storedRules, trackForPosition, type GameRules, type RoomOverrides, type Track } from './rules.ts'

export type Phase = 'betting' | 'closed' | 'racing' | 'settled' | 'void'

export interface Room {
  id: number
  name: string
  position: number
  enabled: boolean
  overrides: RoomOverrides
  track: Track
  /** The pieces every round runs, in order (courses.ts). */
  course: string[]
  /** The stored course when it can't be raced on the track (so `course` is the default instead), and why; else null. */
  saved_course: string[] | null
  saved_course_error: string | null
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

export type SlipStatus = 'debiting' | 'confirmed' | 'late' | 'rejected'

/** A bet slip (race_stakes): one Confirm bet, debited as `slip:<ref>`. */
export interface Slip {
  id: number
  round_id: number
  room_id: number
  player_id: string
  /** Cents. */
  total: number
  status: SlipStatus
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
  email: string
}

/** A list of piece ids, whether or not it makes a course. */
export const isPieceList = (v: unknown): v is string[] => Array.isArray(v) && v.every((id) => typeof id === 'string')
export const sameCourse = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i])

/** A stored course that can't be raced on the room's track (or a missing one) reads as the track's default. */
function roomOf(r: Record<string, unknown>): Room {
  const position = Number(r.position)
  const track = isTrack(r.track) ? r.track : trackForPosition(position)
  const stored = isPieceList(r.course) ? r.course : null
  const error = stored ? courseError(stored, track) : null
  const course = stored && error === null ? stored : defaultCourse(track, position)
  return { ...(r as unknown as Room), overrides: storedOverrides(r.overrides), track, course, saved_course: error === null ? null : stored, saved_course_error: error }
}

export type Store = ReturnType<typeof createStore>

export function createStore(sql: Sql) {
  // The columns of a Room and of a Bet. Statements inside a transaction name their columns: postgres.js prepares
  // statements, and once a later deploy adds a column, a prepared `select *` fails, which inside a transaction can't
  // be retried.
  const roomCols = sql`id, name, position, enabled, overrides, track, course, jackpot, best_time_ms, best_ball, best_round_id, rounds_played`
  const betCols = sql`id, round_id, room_id, player_id, ball, amount, payout, place, status`
  const slipCols = sql`id, round_id, room_id, player_id, total, status`

  const lastBetsOf = (tx: Tx, playerId: string, roomId: number, beforeRoundId: number) =>
    tx<{ ball: string; amount: number }[]>`
      select ball, amount from race_bets
      where player_id = ${playerId} and status in ('won', 'lost') and round_id = (
        select max(round_id) from race_bets
        where player_id = ${playerId} and room_id = ${roomId} and round_id < ${beforeRoundId} and status in ('won', 'lost'))
      order by id`

  return {
    sql,

    async touchPlayer(id: string) {
      await sql`update race_players set last_seen_at = now() where id = ${id} and last_seen_at < now() - interval '1 minute'`
    },

    // ---------- bets ----------

    /** What Rebet would place: the player's bets in their last settled round of the room, before this one. */
    lastBets: (playerId: string, roomId: number, beforeRoundId: number) => lastBetsOf(sql, playerId, roomId, beforeRoundId),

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
          select round_id, sum(amount)::bigint as amount from race_payouts
          where player_id = ${playerId} and kind = 'jackpot' and round_id in (select round_id from page) group by round_id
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

    // ---------- bet slips (race_stakes) ----------
    //
    // A slip is one Confirm bet: `debiting` until the wallet debit `slip:<ref>` is known to have happened (wallet.ts),
    // then `confirmed` (its lines are in race_bets) or `late` (betting closed first: refunded as `refund:<ref>`), or
    // `rejected` (not enough coins). Every status change is conditional on the status it leaves.

    async slip(id: number): Promise<Slip | null> {
      const [s] = await sql<Slip[]>`select ${slipCols} from race_stakes where id = ${id}`
      return s ?? null
    },

    async slipByKey(playerId: string, key: string): Promise<Slip | null> {
      const [s] = await sql<Slip[]>`select ${slipCols} from race_stakes where player_id = ${playerId} and key = ${key}`
      return s ?? null
    },

    /** The player's slips in a round still waiting on the wallet. */
    async pendingSlips(playerId: string, roundId: number) {
      return sql<{ id: number; total: number }[]>`
        select id, total from race_stakes where player_id = ${playerId} and round_id = ${roundId} and status = 'debiting' order by id`
    },

    /**
     * A new `debiting` slip, under the player's row lock so one player's slips are made one at a time. A repeat `key`
     * returns the player's existing slip. 400 over_limit when the round's `debiting` and `confirmed` slips plus this
     * one would pass `maxPerRound` (cents). `bets` are the lines already merged by selection, in cents.
     */
    async createSlip(s: { playerId: string; roomId: number; roundId: number; key: string; bets: { ball: string; amount: number }[]; total: number; maxPerRound: number }): Promise<{ id: number; existing: boolean }> {
      return sql.begin(async (tx) => {
        // `no key update`, not `update`: finishSlip's race_bets insert takes a key-share lock on this row (its foreign
        // key) while it holds the round's row, and this transaction's stake insert takes a key-share lock on the round.
        // With `for update` here the two could wait on each other.
        const [player] = await tx`select id from race_players where id = ${s.playerId} for no key update`
        if (!player) throw new HttpError(404, 'No such player')
        const [seen] = await tx<{ id: number }[]>`select id from race_stakes where player_id = ${s.playerId} and key = ${s.key}`
        if (seen) return { id: seen.id, existing: true }
        const [{ staked }] = await tx<{ staked: number }[]>`
          select coalesce(sum(total), 0)::bigint as staked from race_stakes
          where player_id = ${s.playerId} and round_id = ${s.roundId} and status in ('debiting', 'confirmed')`
        if (staked + s.total > s.maxPerRound) {
          const left = Math.max(0, s.maxPerRound - staked)
          throw new HttpError(400, `The most you can stake in one round is ${s.maxPerRound / 100} coins (${left / 100} left)`, 'over_limit')
        }
        const [row] = await tx<{ id: number }[]>`
          insert into race_stakes (key, round_id, room_id, player_id, bets, total)
          values (${s.key}, ${s.roundId}, ${s.roomId}, ${s.playerId}, ${tx.json(s.bets)}, ${s.total})
          returning id`
        return { id: row.id, existing: false }
      })
    },

    /**
     * After a successful debit, in one transaction with the round's row locked: while the round is still `betting`,
     * the slip's lines join the player's bets and it is `confirmed`; otherwise it is `late`, and its total is owed
     * back as a `refund:<slip ref>` payout. The engine closes betting with an update of the same row (markPhase), so a
     * slip is either in race_bets before betting closes or never. A slip already finished keeps its status (no second
     * merge). A `rejected` slip whose debit went through after all (two servers during a deploy) is refunded.
     */
    async finishSlip(id: number): Promise<'confirmed' | 'late'> {
      return sql.begin(async (tx) => {
        const [ofSlip] = await tx<{ round_id: number }[]>`select round_id from race_stakes where id = ${id}`
        if (!ofSlip) throw new Error(`no slip ${id}`)
        // round first, then the slip: the order the engine's close (round) and this function always take them in
        const [round] = await tx<{ phase: Phase }[]>`select phase from race_rounds where id = ${ofSlip.round_id} for update`
        const [s] = await tx<(Slip & { ref: string; bets: { ball: string; amount: number }[] })[]>`
          select ${slipCols}, ref, bets from race_stakes where id = ${id} for update`
        if (s.status === 'confirmed' || s.status === 'late') return s.status
        if (s.status === 'debiting' && round?.phase === 'betting') {
          await tx`
            insert into race_bets ${tx(s.bets.map((b) => ({ round_id: s.round_id, room_id: s.room_id, player_id: s.player_id, ball: b.ball, amount: b.amount })))}
            on conflict (round_id, player_id, ball) do update set amount = race_bets.amount + excluded.amount`
          await tx`update race_stakes set status = 'confirmed', confirmed_at = now() where id = ${id} and status = 'debiting'`
          return 'confirmed'
        }
        await tx`update race_stakes set status = 'late' where id = ${id} and status in ('debiting', 'rejected')`
        await tx`
          insert into race_payouts (tx_id, player_id, round_id, kind, amount, ref)
          values (${`refund:${s.ref}`}, ${s.player_id}, ${s.round_id}, 'refund', ${s.total}, ${`refund ${id}`})
          on conflict (tx_id) do nothing`
        return 'late'
      })
    },

    /** A slip the debit was refused for (insufficient_balance); false when it had already left `debiting`. */
    async rejectSlip(id: number): Promise<boolean> {
      return (await sql`update race_stakes set status = 'rejected' where id = ${id} and status = 'debiting' returning id`).length > 0
    },

    async openBets(roundId: number) {
      return sql<Bet[]>`select * from race_bets where round_id = ${roundId} and status = 'open'`
    },

    // ---------- rounds ----------

    async createRound(r: Omit<RoundRow, 'id' | 'phase' | 'race_starts_at' | 'ends_at' | 'duration_ms' | 'times' | 'total_staked' | 'total_returned' | 'jackpot_added' | 'jackpot_paid' | 'settled_at'>) {
      const [row] = await sql<{ id: number }[]>`
        insert into race_rounds (room_id, number, seed, course, result, salt, result_hash, rules, opens_at, closes_at, course_version)
        values (${r.room_id}, ${r.number}, ${r.seed}, ${sql.json(r.course)}, ${sql.json(r.result)}, ${r.salt}, ${r.result_hash},
                ${sql.json(r.rules as never)}, ${r.opens_at}, ${r.closes_at}, ${COURSE_VERSION})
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
        const payouts = { payouts_pct: input.payoutsPct, exact_payouts_pct: input.exactPayoutsPct }
        const bets = await tx<(Bet & { ref: string })[]>`select ${betCols}, ref from race_bets where round_id = ${input.roundId} and status = 'open' order by id for update`
        let returned = 0
        const { paid: jackpotPaid, shares } = jackpotSplit(input.jackpotPool, bets, input.jackpotWinner)
        // Owed money is rows here, in this transaction; the wallet worker credits them afterwards, each tx_id once.
        const [{ ref: roundRef }] = await tx<{ ref: string }[]>`select ref from race_rounds where id = ${input.roundId}`
        for (const [player, amount] of shares) {
          if (amount > 0) {
            await tx`
              insert into race_payouts (tx_id, player_id, round_id, kind, amount, ref)
              values (${`jackpot:${roundRef}:${player}`}, ${player}, ${input.roundId}, 'jackpot', ${amount}, ${`jackpot round ${input.roundId}`})`
          }
        }
        for (const b of bets) {
          const payout = Math.floor((b.amount * payoutPct(b.ball, input.order, payouts)) / 100)
          await tx`update race_bets set place = ${placeOf(b.ball, input.order)}, payout = ${payout}, status = ${payout > 0 ? 'won' : 'lost'} where id = ${b.id}`
          if (payout > 0) {
            await tx`
              insert into race_payouts (tx_id, player_id, round_id, kind, amount, ref)
              values (${`win:${b.ref}`}, ${b.player_id}, ${input.roundId}, 'win', ${payout}, ${`win ${b.id}`})`
          }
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
        const bets = await tx<Bet[]>`
          update race_bets set status = 'refunded' where round_id = ${roundId} and status = 'open' returning ${betCols}`
        // Each confirmed slip is owed its total back. A `debiting` slip is left alone: finishSlip makes it `late` (a
        // refund) when its debit lands, because the round is no longer betting.
        await tx`
          insert into race_payouts (tx_id, player_id, round_id, kind, amount, ref)
          select 'void:' || ref, player_id, round_id, 'void', total, ${`void round ${roundId}`}
          from race_stakes where round_id = ${roundId} and status = 'confirmed' order by id
          on conflict (tx_id) do nothing`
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
     * Clear every Best Run record set by a round that ran another course than its room runs now, or ran it on an
     * older version of the courses' geometry (COURSE_VERSION: a round from an older server has none); the jackpots
     * stay. A record whose round isn't known is left alone. Returns the rooms cleared.
     */
    async clearOtherCourseRecords(): Promise<Room[]> {
      return sql.begin(async (tx) => {
        await tx`set local lock_timeout = '5s'` // fails rather than wait on a save that never ends
        const rooms = (await tx`select ${roomCols} from race_rooms order by id for update`).map(roomOf)
        // read after the locks, so it's the round of the record as it is now
        const rounds = await tx<{ id: number; course: unknown; course_version: number | null }[]>`
          select id, course, course_version from race_rounds where id in (select best_round_id from race_rooms)`
        const ran = new Map(rounds.map((r) => [r.id, r]))
        const cleared = rooms.filter((r) => {
          const round = r.best_round_id === null ? undefined : ran.get(r.best_round_id)
          if (!round) return false
          return round.course_version !== COURSE_VERSION || !isPieceList(round.course) || !sameCourse(round.course, r.course)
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
          values (${tx.json(rules as never)}, ${note.slice(0, 200)}, null, ${by.email}) returning id, created_at`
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
        values (null, ${by?.email ?? null}, ${action}, ${target}, ${detail === null ? null : sql.json(detail as never)})`
    },

    async activity(before: number | null, limit: number) {
      return sql<{ id: number; admin_id: number | null; admin_email: string | null; action: string; target: string | null; detail: unknown; created_at: Date }[]>`
        select * from race_admin_log ${before ? sql`where id < ${before}` : sql``} order by id desc limit ${limit}`
    },
  }
}
