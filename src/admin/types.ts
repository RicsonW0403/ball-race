// Shapes of the admin API's answers (see server/admin-api.ts).

export interface Rules {
  bet_seconds: number
  countdown_seconds: number
  result_seconds: number
  payouts_pct: number[]
  chips: number[]
  max_bet_per_round: number
  jackpot_base: number
  jackpot_rate_bp: number
  start_balance: number
}
export type Overrides = Partial<Omit<Rules, 'start_balance'>>

export interface RulesResponse {
  rules: Rules
  defaults: Rules
  version: number
  updatedAt: number | null
  expected_return: number
}

export interface AdminRoom {
  id: string
  name: string
  position: number
  enabled: boolean
  overrides: Overrides
  /** short | medium | long */
  track: string
  jackpot: number
  best_time_ms: number | null
  best_ball: string | null
  rounds_played: number
  phase: string | null
  round: number | null
  online: number
  closes_at: number | null
  ends_at: number | null
  rounds: number
  staked: number
  returned: number
  jackpot_paid: number
  jackpot_added: number
  house_net: number
}

export interface Overview {
  engine: { running: boolean; state: 'off' | 'starting' | 'waiting' | 'running' | 'stopped' | 'failed'; error: string | null; enabled: boolean; started_at: number | null }
  totals: {
    rooms: number
    enabled: number
    online: number
    rounds: number
    staked: number
    returned: number
    jackpot_paid: number
    house_net: number
    jackpots_open: number
    players: number
    balances: number
  }
  rules: Rules
  rooms: AdminRoom[]
  server_time: number
}

export interface AdminRound {
  id: string
  number: number
  phase: string
  opens_at: number
  settled_at: number | null
  course: string[]
  result: string[] | null
  winner_time_ms: number | null
  staked: number
  returned: number
  jackpot_added: number
  jackpot_paid: number
  house_net: number
  result_hash: string
}

export interface TeamMember {
  id: number
  email: string
  name: string
  role: 'owner' | 'admin' | 'viewer'
  disabled: boolean
  active: boolean
  created_at: number
  last_seen_at: number | null
  sessions: number
}

