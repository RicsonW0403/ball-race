// What a bet is on and what it pays: the rules shared by the server and the game client.

import { expect, it } from 'vitest'
import { isExact, payoutPct, picksOf, placeOf, selectionKey } from '../server/bets.ts'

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
