// How loudly a round's result is shown (src/celebrate.js): by what the whole round returned for its stake.
import { expect, it } from 'vitest'
// @ts-expect-error plain JS module
import { winTier } from '../src/celebrate.js'

const tier = (staked: number, returned: number) => winTier({ staked, returned })

it('a Single bet by its place: 1st is a big win, 2nd a win, 3rd is only returned, the rest lost', () => {
  expect([1500, 750, 550, 0].map((r) => tier(500, r))).toEqual(['big', 'win', 'returned', 'lost'])
})

it('goes by the whole round, not its best bet: a winner among losing bets is no big win', () => {
  expect(tier(700, 560)).toBe('returned')    // every marble backed at 100: less came back than was staked
  expect(tier(300, 300)).toBe('returned')    // 1st with two losers: even
  expect(tier(200, 300)).toBe('win')
})

it('the jackpot share counts, and no bets is no result', () => {
  expect(tier(100, 110 + 244)).toBe('big')
  expect(tier(0, 0)).toBe('none')
})
