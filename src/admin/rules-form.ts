// The game rules as admins type them: seconds, multipliers (3 = ×3), coins and percent,
// converted to and from what the server stores (percent payouts, cents, basis points).

import type { Rules } from './types'
import { coins } from './format'

export type RuleKey = keyof Rules

export const FIELDS: { key: RuleKey; label: string; hint: string; suffix?: string }[] = [
  { key: 'bet_seconds', label: 'Betting window', hint: 'How long players can bet before each race (5–120)', suffix: 's' },
  { key: 'countdown_seconds', label: 'Countdown', hint: 'The 3-2-1 before the gate opens (1–10)', suffix: 's' },
  { key: 'result_seconds', label: 'Results pause', hint: 'Results stay up this long before the next round (3–60)', suffix: 's' },
  { key: 'payouts_pct', label: 'Payouts by place', hint: 'Stake multipliers, e.g. 3, 1.5, 1.1 = 1st ×3, 2nd ×1.5, 3rd ×1.1. Places after the list lose.' },
  { key: 'chips', label: 'Chips', hint: 'Bet sizes players can tap, in coins, e.g. 10, 50, 100, 500' },
  { key: 'max_bet_per_round', label: 'Max stake per player per round', hint: 'In coins', suffix: 'coins' },
  { key: 'jackpot_base', label: 'Best Run jackpot start', hint: 'The jackpot resets to this after it pays out', suffix: 'coins' },
  { key: 'jackpot_rate_bp', label: 'Jackpot share of bets', hint: 'Added to the room’s jackpot from every bet (0–50)', suffix: '%' },
  { key: 'start_balance', label: 'New player coins', hint: 'Demo coins each new guest player starts with', suffix: 'coins' },
]

const list = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
    .map(Number)

/** Stored value → what the admin types. */
export function toText(key: RuleKey, v: number | number[]): string {
  switch (key) {
    case 'payouts_pct':
      return (v as number[]).map((p) => p / 100).join(', ')
    case 'chips':
      return (v as number[]).join(', ')
    case 'max_bet_per_round':
    case 'jackpot_base':
    case 'start_balance':
      return String((v as number) / 100)
    case 'jackpot_rate_bp':
      return String((v as number) / 100)
    default:
      return String(v)
  }
}

/** What the admin typed → stored value. Throws with a message for the field. */
export function fromText(key: RuleKey, text: string): number | number[] {
  const label = FIELDS.find((f) => f.key === key)!.label
  const num = (s: string) => {
    const n = Number(s)
    if (!s.trim() || !Number.isFinite(n)) throw new Error(`${label}: enter a number`)
    return n
  }
  switch (key) {
    case 'payouts_pct': {
      const xs = list(text)
      if (!xs.length || xs.some((x) => !Number.isFinite(x))) throw new Error(`${label}: enter multipliers separated by commas`)
      return xs.map((x) => Math.round(x * 100))
    }
    case 'chips': {
      const xs = list(text)
      if (!xs.length || xs.some((x) => !Number.isInteger(x))) throw new Error(`${label}: enter whole coin amounts separated by commas`)
      return xs
    }
    case 'max_bet_per_round':
    case 'jackpot_base':
    case 'start_balance':
      return Math.round(num(text) * 100)
    case 'jackpot_rate_bp':
      return Math.round(num(text) * 100)
    default:
      return num(text)
  }
}

/** A stored value for reading: "×3, ×1.5, ×1.1", "1,000 coins", "4%". */
export function show(key: RuleKey, v: number | number[]): string {
  switch (key) {
    case 'payouts_pct':
      return (v as number[]).map((p, i) => `${i + 1}${['st', 'nd', 'rd'][i] ?? 'th'} ×${p / 100}`).join(', ')
    case 'chips':
      return (v as number[]).join(', ')
    case 'max_bet_per_round':
    case 'jackpot_base':
    case 'start_balance':
      return `${coins(v as number)} coins`
    case 'jackpot_rate_bp':
      return `${(v as number) / 100}%`
    default:
      return `${v} s`
  }
}

/** Average share of a stake paid back with 7 equally likely marbles, before jackpots. */
export const expectedReturn = (payoutsPct: number[]) => payoutsPct.reduce((a, b) => a + b, 0) / 100 / 7
