// The wallet worker: moves bet slips and payouts forward through the platform wallet (platform-client.ts).
//
// A slip (race_stakes, store.ts):
//   debiting   debit `slip:<ref>` for its total, ref `bet <slip id>`.
//                insufficient_balance → `rejected`.
//                anything else (no reply, a lost reply, a 5xx, any other refusal) → stays `debiting`, logged, retried
//                by the sweep on the same tx id: the platform is idempotent on tx_id, so a retry never charges twice.
//              after the debit: store.finishSlip → `confirmed` (still betting) or `late` (a `refund:<ref>` payout).
// A payout (race_payouts): `pending` → credit its tx_id, amount and ref → `paid`. Any failure leaves it `pending`, bumps
// `attempts` and sets `last_error`; a refusal that means a wrong id or key (tx_conflict, no_player, ...) is logged `[wallet] LOUD`.
//
// One wallet call is in flight per row in this process (the `inflight` maps), and every status change is conditional
// on the status it leaves, so two servers (a deploy overlap) can't move a row twice either.
//
// The sweep retries every `debiting` slip and `pending` payout: once at start and every `sweepMs` (default 10 s;
// 0 = never on its own, tests call sweep()).

import type { Sql } from './db.ts'
import { PlatformError, type Platform } from './platform-client.ts'
import type { SlipStatus, Store } from './store.ts'

export const SWEEP_MS = 10_000
/** Rows a full sweep moves at once. */
const BATCH = 10
/** Rows one full sweep looks at, per kind. */
const SWEEP_LIMIT = 1000
/** Refusals that point at a wrong id or key rather than a passing fault. */
const LOUD_CODES = new Set(['tx_conflict', 'no_player', 'bad_request', 'bad_game_key'])

export interface Wallet {
  /** Debit a slip (if it is still `debiting`) and finish it; resolves to its status afterwards. */
  confirm(slipId: number): Promise<SlipStatus>
  /** Credit a pending payout and mark it paid; on failure it stays pending. */
  pay(payoutId: number): Promise<void>
  /** Retry every `debiting` slip and `pending` payout: one player's, or everyone's. */
  sweep(playerId?: string): Promise<void>
  /** Sweep everything soon without waiting: coalesces with a sweep in progress; does nothing once stopped. */
  kick(): void
  /** Wait for the wallet calls and the sweep in progress (before closing the database). */
  idle(): Promise<void>
  /** Stop the timed sweep. */
  stop(): void
}

export function createWallet(o: { sql: Sql; store: Store; platform: Platform; log: (...a: unknown[]) => void; sweepMs?: number; sweepLimit?: number }): Wallet {
  const { sql, store, platform, log } = o
  const limit = o.sweepLimit ?? SWEEP_LIMIT
  const slipsInflight = new Map<number, Promise<SlipStatus>>()
  const payInflight = new Map<number, Promise<void>>()
  let stopped = false
  let sweeping: Promise<void> | null = null
  let timer: ReturnType<typeof setInterval> | undefined

  const why = (err: unknown) => (err instanceof PlatformError ? `${err.code} (HTTP ${err.status || 'none'}): ${err.message}` : err)

  /** One slip as far as the wallet lets it: its status afterwards. */
  async function stepSlip(id: number): Promise<SlipStatus> {
    const [s] = await sql<{ player_id: string; ref: string; total: number; status: SlipStatus }[]>`
      select player_id, ref, total, status from race_stakes where id = ${id}`
    if (!s) throw new Error(`no slip ${id}`)
    if (s.status !== 'debiting') return s.status
    const ref = s.ref
    try {
      await platform.debit({ playerId: s.player_id, txId: `slip:${ref}`, amount: s.total, ref: `bet ${id}` })
    } catch (err) {
      if (err instanceof PlatformError && err.code === 'insufficient_balance') {
        if (await store.rejectSlip(id)) return 'rejected'
        return (await store.slip(id))!.status // another server moved it meanwhile
      }
      // a refusal that retrying can't fix needs a person to look: say so loudly (it is still retried, in case it was a fault on the platform's side)
      const loud = err instanceof PlatformError && LOUD_CODES.has(err.code)
      log(`[wallet]${loud ? ' LOUD' : ''} debit for slip ${id} (player ${s.player_id}) failed, will retry:`, why(err))
      await sql`update race_stakes set attempts = attempts + 1, last_error = ${String(why(err)).slice(0, 500)} where id = ${id} and status = 'debiting'`
      return 'debiting'
    }
    const status = await store.finishSlip(id)
    if (status === 'late') {
      log(`[wallet] slip ${id} was debited after betting closed: refunding it`)
      // pay the refund now rather than at the next sweep (not awaited: the player's reply doesn't wait on it)
      const [p] = await sql<{ id: number }[]>`select id from race_payouts where tx_id = ${`refund:${ref}`}`
      if (p) void pay(p.id)
    }
    return status
  }

  function confirm(id: number): Promise<SlipStatus> {
    const running = slipsInflight.get(id)
    if (running) return running
    const p = stepSlip(id)
      .catch(async (err) => {
        log(`[wallet] slip ${id}: unexpected error, will retry:`, err)
        return (await store.slip(id).catch(() => null))?.status ?? 'debiting'
      })
      .finally(() => slipsInflight.delete(id))
    slipsInflight.set(id, p)
    return p
  }

  async function stepPay(id: number): Promise<void> {
    const [p] = await sql<{ id: number; tx_id: string; player_id: string | null; amount: number; ref: string; status: string }[]>`
      select id, tx_id, player_id, amount, ref, status from race_payouts where id = ${id}`
    if (!p || p.status !== 'pending') return
    const failed = async (error: string, loud: boolean, msg: string) => {
      await sql`update race_payouts set attempts = attempts + 1, last_error = ${error.slice(0, 500)} where id = ${id} and status = 'pending'`
      log(`[wallet]${loud ? ' LOUD' : ''} ${msg}`)
    }
    if (!p.player_id) return failed('no player', true, `payout ${id} (${p.tx_id}) has no player; left pending`)
    try {
      await platform.credit({ playerId: p.player_id, txId: p.tx_id, amount: p.amount, ref: p.ref })
    } catch (err) {
      const loud = err instanceof PlatformError && LOUD_CODES.has(err.code)
      return failed(String(why(err)), loud, `credit ${p.tx_id} (payout ${id}, player ${p.player_id}) failed, will retry: ${why(err)}`)
    }
    await sql`update race_payouts set status = 'paid', paid_at = now() where id = ${id} and status = 'pending'`
  }

  function pay(id: number): Promise<void> {
    const running = payInflight.get(id)
    if (running) return running
    const p = stepPay(id)
      .catch((err) => log(`[wallet] payout ${id}: unexpected error, will retry:`, err))
      .finally(() => payInflight.delete(id))
    payInflight.set(id, p)
    return p
  }

  async function inBatches(ids: number[], each: (id: number) => Promise<unknown>, batch: number) {
    for (let i = 0; i < ids.length && !stopped; i += batch) await Promise.all(ids.slice(i, i + batch).map(each))
  }

  async function sweep(playerId?: string): Promise<void> {
    if (stopped) return
    const mine = playerId ? sql`and player_id = ${playerId}` : sql``
    const slips = await sql<{ id: number }[]>`select id from race_stakes where status = 'debiting' ${mine} order by attempts, id limit ${limit}`
    // fewest attempts first: rows that keep failing never hide fresh ones
    // one player's rows all at once; everyone's BATCH at a time
    await inBatches(slips.map((r) => r.id), confirm, playerId ? slips.length || 1 : BATCH)
    const payouts = await sql<{ id: number }[]>`select id from race_payouts where status = 'pending' ${mine} order by attempts, id limit ${limit}`
    await inBatches(payouts.map((r) => r.id), pay, playerId ? payouts.length || 1 : BATCH)
  }

  let again = false
  /** Full sweeps, one at a time; `again` (set by kick) runs one more when the current one ends. */
  function startSweeps() {
    sweeping = (async () => {
      do {
        again = false
        await sweep().catch((err) => log('[wallet] sweep failed:', err))
      } while (again && !stopped)
    })().finally(() => (sweeping = null))
  }

  /** The timed sweep: never two at once. */
  function tick() {
    if (stopped || sweeping) return
    startSweeps()
  }

  /** Something new is owed (a round settled or voided): sweep soon. Kicks during a sweep share one more sweep; never throws. */
  function kick() {
    if (stopped) return
    if (sweeping) again = true
    else startSweeps()
  }

  const sweepMs = o.sweepMs ?? SWEEP_MS
  if (sweepMs > 0) {
    tick()
    timer = setInterval(tick, sweepMs)
    timer.unref?.()
  }

  return {
    confirm,
    pay,
    sweep,
    kick,
    async idle() {
      // a slip's step can start its refund's payment: wait until nothing is left
      for (;;) {
        const running = [...(sweeping ? [sweeping] : []), ...slipsInflight.values(), ...payInflight.values()]
        if (!running.length) return
        await Promise.allSettled(running)
      }
    },
    stop() {
      stopped = true
      clearInterval(timer)
    },
  }
}
