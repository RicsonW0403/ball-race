// Display helpers. Money is stored in cents: 100 cents = 1 coin.

export const coins = (cents: number | null | undefined) =>
  cents == null ? '–' : (cents / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })

/** Signed coins for ledger rows: +12.5 / −3 */
export const signedCoins = (cents: number) => `${cents > 0 ? '+' : cents < 0 ? '−' : ''}${coins(Math.abs(cents))}`

export const secs = (ms: number | null | undefined) => (ms == null ? '–' : `${(ms / 1000).toFixed(2)}s`)

export const int = (n: number) => n.toLocaleString()

export const pct = (x: number, digits = 1) => `${(x * 100).toFixed(digits)}%`

export function relative(ms: number | null | undefined): string {
  if (ms == null) return 'never'
  const s = Math.round((Date.now() - ms) / 1000)
  if (s < 45) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  return d < 30 ? `${d} d ago` : new Date(ms).toLocaleDateString()
}

export const dateTime = (ms: number | null | undefined) =>
  ms == null ? '–' : new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** The 7 marbles, numbered as players see them. */
export const MARBLES: Record<string, { n: number; name: string }> = {
  ember: { n: 1, name: 'Ember' },
  riptide: { n: 2, name: 'Riptide' },
  moss: { n: 3, name: 'Moss' },
  sol: { n: 4, name: 'Sol' },
  jam: { n: 5, name: 'Jam' },
  obsidian: { n: 6, name: 'Obsidian' },
  aurora: { n: 7, name: 'Aurora' },
}
export const marbleName = (id: string | null | undefined) => (id ? (MARBLES[id] ? `${MARBLES[id].n} ${MARBLES[id].name}` : id) : '–')

export const PHASES: Record<string, { label: string; color: string }> = {
  betting: { label: 'Betting', color: 'green' },
  closed: { label: 'Starting', color: 'orange' },
  racing: { label: 'Racing', color: 'red' },
  settled: { label: 'Results', color: 'blue' },
  void: { label: 'Void', color: '' },
}

/** The tracks a room can run (TRACKS in src/sim/core.js): name and how long its races take. */
export const TRACK_INFO: Record<string, { label: string; seconds: string; detail: string }> = {
  short: { label: 'Short', seconds: '15–30 s', detail: '1 obstacle, a slow zone and a boost pad' },
  medium: { label: 'Medium', seconds: '30–45 s', detail: '2 obstacles over 3 levels, a slow zone and 2 boost pads' },
  long: { label: 'Long', seconds: '45–60 s', detail: '4 obstacles over 3 levels with a spiral bowl, a slow zone and 2 boost pads' },
}

export const ROLE_LABEL: Record<string, string> = { owner: 'Owner', admin: 'Admin', viewer: 'Viewer' }
export const ROLE_HINT: Record<string, string> = {
  owner: 'Everything, including admin accounts',
  admin: 'Rules, rooms and player balances',
  viewer: 'Can look, can’t change anything',
}
