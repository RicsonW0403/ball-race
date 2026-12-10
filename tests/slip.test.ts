import { expect, it } from 'vitest'
// @ts-expect-error plain JS module
import { betSlip } from '../src/slip.js'

// Correct result keys are the picks joined with '-' (selectionKey in server/bets.ts)
it('adds chips per selection and lists merged lines', () => {
  betSlip.clear(); betSlip.add('moss', 10); betSlip.add('moss', 5); betSlip.add('sol-jam', 2)
  expect(betSlip.total()).toBe(17)
  expect(betSlip.lines()).toEqual([{ picks: ['moss'], amount: 15 }, { picks: ['sol', 'jam'], amount: 2 }])
})
it('×2 doubles the slip; fill replaces it; clear empties it', () => {
  betSlip.clear(); betSlip.add('moss', 10); betSlip.double()
  expect(betSlip.bets).toEqual({ moss: 20 })
  betSlip.fill({ sol: 5, jam: 1 }); expect(betSlip.bets).toEqual({ sol: 5, jam: 1 })
  betSlip.clear(); expect(betSlip.total()).toBe(0); expect(betSlip.lines()).toEqual([])
})
it('fill copies its input', () => {
  const last = { sol: 5 }; betSlip.fill(last); betSlip.add('sol', 5)
  expect(last).toEqual({ sol: 5 }); betSlip.clear()
})
