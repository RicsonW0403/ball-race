// The unconfirmed bet slip, shared by both modes: chips tapped onto marbles or sequences, not yet confirmed.
// No DOM here, so it can be tested alone (app.js re-exports it). A key is a marble id or a sequence (server/bets.ts).
import { picksOf } from '../server/bets.ts';

export const betSlip = {
  bets: {},
  add(key, coins) { this.bets[key] = (this.bets[key] || 0) + coins; },
  double() { for (const key of Object.keys(this.bets)) this.bets[key] *= 2; },
  fill(bets) { this.bets = { ...bets }; },
  clear() { this.bets = {}; },
  total() { return Object.values(this.bets).reduce((a, b) => a + b, 0); },
  lines() { return Object.entries(this.bets).map(([key, amount]) => ({ picks: picksOf(key), amount })); },
};
