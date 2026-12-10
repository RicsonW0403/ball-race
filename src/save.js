// Local room state: demo-coin balance, Best Run jackpot and record, per-marble history, recent rounds.
// Bets are taken from the balance as they are placed; bets still open when the page closes are refunded.
const KEY = 'marble-derby-room-v1';
try { for (const k of ['marble-gacha-save-v1', 'marble-derby-save-v2']) localStorage.removeItem(k); } catch { /* obsolete saves */ }

export const START_BALANCE = 1000;
export const JACKPOT_BASE = 200;

function fresh() {
  return {
    balance: START_BALANCE,
    jackpot: JACKPOT_BASE,
    best: null,        // { time, id, round }: fastest winning time on record
    round: 0,          // rounds played
    stats: {},         // id -> { places: [count of 1st, 2nd, ... 7th] }
    rounds: [],        // most recent first: { n, order, time, net, jackpot }
    lastBets: {},      // key -> coins: the last settled round's bets (Rebet)
    pending: null,     // { bets } placed in a round that hasn't been settled yet
  };
}

export const save = load();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const s = { ...fresh(), ...JSON.parse(raw) };
      // a round interrupted before it settled: give the stakes back
      if (s.pending) { s.balance += Object.values(s.pending.bets || {}).reduce((a, b) => a + b, 0); s.pending = null; }
      return s;
    }
  } catch { /* corrupt save -> start fresh */ }
  return fresh();
}

// (storage may be blocked: then the demo coins last as long as the page)
export function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(save)); } catch { /* storage blocked */ }
}

export function resetSave() {
  try { localStorage.removeItem(KEY); } catch { /* storage blocked */ }
  Object.assign(save, fresh());
  persist();
}

// Median finishing place from a histogram of places (index 0 = 1st).
export function medianPlace(places = []) {
  const n = places.reduce((a, b) => a + b, 0);
  if (!n) return null;
  let seen = 0;
  for (let i = 0; i < places.length; i++) {
    seen += places[i];
    if (seen >= n / 2) {
      // even count straddling two places: average them
      if (n % 2 === 0 && seen === n / 2) { let j = i + 1; while (!places[j]) j++; return (i + 1 + j + 1) / 2; }
      return i + 1;
    }
  }
  return null;
}
