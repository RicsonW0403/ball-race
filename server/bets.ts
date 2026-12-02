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
