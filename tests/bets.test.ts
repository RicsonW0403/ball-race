// What a bet is on and what it pays: the rules shared by the server and the game client.

import { expect, it } from 'vitest'
import { isExact, jackpotShare, jackpotSplit, payoutPct, picksOf, placeOf, selectionKey } from '../server/bets.ts'

const F = ['ember', 'riptide', 'moss', 'sol', 'jam', 'obsidian', 'aurora']
const ORDER = ['moss', 'sol', 'ember', 'jam', 'aurora', 'riptide', 'obsidian']
const RULES = { payouts_pct: [300, 150, 110], exact_payouts_pct: [2000, 10100, 36300, 99900, 200000, 400000] }

it('keys a selection, and refuses a bad one', () => {
  expect(selectionKey(['moss'], F)).toBe('moss')
  expect(selectionKey(['moss', 'sol'], F)).toBe('moss-sol')
  expect(selectionKey(F, F)).toBe('ember-riptide-moss-sol-jam-obsidian-aurora')
  expect(picksOf('moss-sol')).toEqual(['moss', 'sol'])
  expect([isExact('moss'), isExact('moss-sol')]).toEqual([false, true])
  for (const bad of [[], ['moss', 'moss'], ['nope'], ['moss-sol'], ['moss', 3], [...F, 'moss'], 'moss', null, undefined]) expect(selectionKey(bad, F)).toBeNull()
})

it('a single bet pays by place, as before', () => {
  expect(ORDER.map((b) => payoutPct(b, ORDER, RULES))).toEqual([300, 150, 110, 0, 0, 0, 0])
  expect(placeOf('ember', ORDER)).toBe(3)
})

it('a sequence pays only when it matches from 1st place, in order', () => {
  const want: Record<string, number> = {
    'moss-sol': 2000, 'moss-sol-ember': 10100, 'moss-sol-ember-jam': 36300, 'moss-sol-ember-jam-aurora': 99900,
    'moss-sol-ember-jam-aurora-riptide': 200000, 'moss-sol-ember-jam-aurora-riptide-obsidian': 400000,
    'sol-moss': 0, // right marbles, wrong order
    'sol-ember': 0, // in order, but not from 1st
    'moss-sol-jam': 0, // last pick wrong
  }
  for (const [ball, pct] of Object.entries(want)) expect([ball, payoutPct(ball, ORDER, RULES)]).toEqual([ball, pct])
  expect(placeOf('moss-sol', ORDER)).toBeNull()
})

it('the jackpot is shared by stake, exactly, in whole cents', () => {
  expect([jackpotShare(1000, 10, 100), jackpotShare(1000, 90, 100)]).toEqual([100, 900])
  expect(jackpotShare(100, 1, 3)).toBe(33)
  // pool × stake is past 2^53 here: the second one is 9,999,999,999 in floating point
  expect(jackpotShare(10 ** 10, 9_999_999_999, 10 ** 10)).toBe(9_999_999_999)
  expect(jackpotShare(10 ** 10, 9_999_999_998, 9_999_999_999)).toBe(9_999_999_998)
  expect(jackpotShare(10 ** 10, 10 ** 10, 10 ** 10)).toBe(10 ** 10)
  // nothing to share, nothing staked, or a settlement from a server that doesn't send pool and total
  const none = [[0, 10, 100], [1000, 0, 100], [1000, 10, 0], [0, 0, 0], [undefined, 10, undefined], [1000, NaN, 100], [1000, 0.5, 100]]
  for (const [pool, stake, total] of none) expect(jackpotShare(pool as number, stake as number, total as number)).toBe(0)
})

it('the shares of any split add up to at most the pool, within a cent a player', () => {
  let seed = 7
  const upTo = (max: number) => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) % max) + 1
  for (let i = 0; i < 500; i++) {
    const pool = upTo([100, 100_000, 2 ** 31][i % 3]) * (i % 3 === 2 ? 4 : 1)
    const stakes = Array.from({ length: upTo(40) }, () => upTo(i % 2 ? 2 ** 31 : 500))
    const total = stakes.reduce((a, b) => a + b, 0)
    const paid = stakes.reduce((a, s) => a + jackpotShare(pool, s, total), 0)
    expect(paid).toBeLessThanOrEqual(pool)
    expect(paid).toBeGreaterThan(pool - stakes.length)
  }
})

it('only Single bets on the winner share the jackpot, each player by all they staked on it', () => {
  const bets = [
    { player_id: 'a', ball: 'ember', amount: 1000 }, { player_id: 'b', ball: 'ember', amount: 8000 }, { player_id: 'b', ball: 'ember', amount: 1000 },
    { player_id: 'a', ball: 'moss', amount: 7000 }, { player_id: 'c', ball: 'ember-moss', amount: 5000 },
  ]
  const split = jackpotSplit(1001, bets, 'ember')
  expect(split).toEqual({ total: 10_000, shares: new Map([['a', 100], ['b', 900]]), backers: 2, paid: 1000 })
  expect(jackpotSplit(1001, bets, 'sol')).toEqual({ total: 0, shares: new Map(), backers: 0, paid: 0 })
  expect(jackpotSplit(0, bets, 'ember')).toMatchObject({ backers: 2, paid: 0 })
})
