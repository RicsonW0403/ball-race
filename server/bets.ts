// What a bet is on, and what it pays. No imports: the server and the game client both use this file.
//
// A bet's selection is kept as one key (race_bets.ball): a marble id for a Single bet, or 2 to 7 ids joined
// by "-" in finishing order, from 1st place, for a Correct result bet. Marble ids never contain "-".

export interface Payouts {
  /** Single: stake multiplier for 1st, 2nd, 3rd ... place, in percent. */
  payouts_pct: number[]
  /** Correct result: stake multiplier for 2, 3 ... 7 marbles in exact order, in percent. */
  exact_payouts_pct: number[]
}

/** The key for marbles picked in order, or null unless they are distinct marbles of the field. */
export function selectionKey(picks: unknown, field: string[]): string | null {
  if (!Array.isArray(picks) || !picks.length || new Set(picks).size !== picks.length) return null
  return picks.every((p) => field.includes(p)) ? picks.join('-') : null
}

export const picksOf = (ball: string): string[] => ball.split('-')
export const isExact = (ball: string): boolean => picksOf(ball).length > 1

/** Where a Single bet's marble finished; null for a Correct result bet, which has no one place. */
export const placeOf = (ball: string, order: string[]): number | null => order.indexOf(ball) + 1 || null

/** The stake multiplier a bet pays for a finishing order, in percent (0 = lost). */
export function payoutPct(ball: string, order: string[], rules: Payouts): number {
  const picks = picksOf(ball)
  if (picks.length === 1) return rules.payouts_pct[order.indexOf(ball)] ?? 0
  return picks.every((p, i) => order[i] === p) ? (rules.exact_payouts_pct[picks.length - 2] ?? 0) : 0
}

/** A player's share of the Best Run jackpot: the pool × their stake on the winner ÷ everyone's, in whole cents rounded down. */
export function jackpotShare(pool: number, stake: number, total: number): number {
  if (![pool, stake, total].every((n) => Number.isSafeInteger(n) && n > 0)) return 0
  return Number((BigInt(pool) * BigInt(stake)) / BigInt(total)) // the product can pass 2^53
}

/** The jackpot split over a round's bets: only Single bets on the winner share it. What rounding leaves (pool − paid) is not shared. */
export function jackpotSplit(pool: number, bets: { player_id: string; ball: string; amount: number }[], winner: string | null) {
  const stakes = new Map<string, number>()
  for (const b of bets) if (b.ball === winner) stakes.set(b.player_id, (stakes.get(b.player_id) ?? 0) + b.amount)
  const sum = (amounts: Iterable<number>) => [...amounts].reduce((a, b) => a + b, 0)
  const total = sum(stakes.values())
  const shares = new Map([...stakes].map(([player, stake]) => [player, jackpotShare(pool, stake, total)]))
  return { total, shares, backers: stakes.size, paid: sum(shares.values()) }
}
