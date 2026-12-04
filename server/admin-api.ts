// The admin API. Every route is listed in ROUTES with the least role it needs; anything not
// listed is a 404. The only way in is the service key: the Medusa admin (server to server) sends
//
//   x-admin-key:   ADMIN_SERVICE_KEY
//   x-admin-email: the team member it acts for (role and disabled state are read from the
//                  database on every request)
//
// Errors: 401 bad_key (missing or wrong key, or no key configured), 400 (missing x-admin-email),
// 403 not_admin (email not on the team), 403 disabled, 403 (the route needs a higher role).
// A request without x-admin-key is 401 whatever else it carries (cookies are not accepted).
//
//   GET  /api/admin/me                      the acting team member                         viewer
//   GET  /api/admin/overview                engine, money totals, every room live          viewer
//   GET  /api/admin/rooms/:id               one room                                       viewer
//   GET  /api/admin/rooms/:id/rounds        recent rounds (results hidden while betting)   viewer
//   POST /api/admin/rooms                   { count?, name?, enabled? }                    admin
//   POST /api/admin/rooms/:id               { name?, enabled?, position?, overrides?, track?, course? }  admin
//                                           (a new track or course clears Best Run; a new track without a course
//                                           resets the course to that track's default)
//   POST /api/admin/rooms/:id/reset         reset Best Run and the jackpot                 admin
//   GET  /api/admin/courses                 course pieces, and what each track takes       viewer
//   GET  /api/admin/courses/check?track&course=id,id  { error, estimate } of a course      viewer
//   GET  /api/admin/rules                   { rules, defaults, version, updatedAt }         viewer
//   PUT  /api/admin/rules                   { rules, version, note? }                       admin
//   GET  /api/admin/rules/history           saved versions                                 viewer
//   POST /api/admin/rules/history/:id/restore  { version }                                 admin
//   GET  /api/admin/players?q&limit&offset  players (guests and accounts)                 viewer
//   GET  /api/admin/players/:id             one player, ledger and bets                    viewer
//   POST /api/admin/players/:id/adjust      { amount (coins, +/-), note? }                 admin
//   GET  /api/admin/activity?before&limit   what admins changed                            viewer
//   GET  /api/admin/team                    admin accounts                                 owner
//   POST /api/admin/team                    { email, name?, role } → { admin }              owner
//   POST /api/admin/team/:id                { name?, role?, disabled? }                     owner

import type { IncomingMessage, ServerResponse } from 'node:http'
import { atLeast, hasServiceKey, type Admin, type Admins, type Role } from './admins.ts'
import { picksOf } from './bets.ts'
import { courseError, courseEstimate, PIECES, TRACKS as COURSE_TRACKS } from './courses.ts'
import type { RoomEngine } from './engine.ts'
import { numId } from './game-api.ts'
import { HttpError, match, readJson, requireJson, send } from './http.ts'
import { DEFAULT_RULES, expectedReturn, isTrack, parseOverrides, parseRules, TRACKS } from './rules.ts'
import { isPieceList, sameCourse, type RoundRow, type Store } from './store.ts'

export interface AdminApiOptions {
  store: Store
  admins: Admins
  engine: () => RoomEngine | null
  engineEnabled: boolean
  ipOf: (req: IncomingMessage) => string
  /** Shared secret for server-to-server callers (ADMIN_SERVICE_KEY); they name the acting team member in x-admin-email. */
  serviceKey?: string
}

type Ctx = { req: IncomingMessage; res: ServerResponse; params: Record<string, string>; url: URL; admin: Admin }
type Route = { method: string; pattern: string; role: Role; run: (c: Ctx) => Promise<unknown> }

const PLAYER_ID = /^[0-9a-f-]{36}$/i
const time = (d: Date | null) => (d ? d.getTime() : null)
const clampInt = (v: string | null, min: number, max: number, dflt: number) => {
  const n = Number(v)
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : dflt
}
const needTrack = (v: unknown) => {
  if (!isTrack(v)) throw new HttpError(400, `track must be one of ${TRACKS.join(', ')}`)
  return v
}
/** A course as text, for the activity log. */
const courseText = (course: string[]) => course.map((id) => PIECES.find((p) => p.id === id)?.name ?? id).join(', ')

export function createAdminApi(opts: AdminApiOptions) {
  const { store, admins } = opts
  const actor = (a: Admin) => ({ id: a.id, email: a.email })
  const refresh = () => opts.engine()?.refresh().catch((e) => console.error('[engine] refresh failed:', e))

  /** Rooms as admins see them: settings, live status from the engine, and money totals. */
  async function adminRooms() {
    const [rooms, totals] = await Promise.all([store.rooms(), store.roomTotals()])
    const engine = opts.engine()
    return rooms.map((r) => {
      const t = totals.get(r.id) ?? { rounds: 0, staked: 0, returned: 0, jackpot_paid: 0, jackpot_added: 0 }
      const live = engine?.rooms.get(r.id)
      return {
        id: String(r.id), name: r.name, position: r.position, enabled: r.enabled, overrides: r.overrides, track: r.track,
        course: r.course, saved_course: r.saved_course, saved_course_error: r.saved_course_error, estimate: courseEstimate(r.course, r.track),
        jackpot: r.jackpot, best_time_ms: r.best_time_ms, best_ball: r.best_ball, rounds_played: r.rounds_played,
        phase: live?.round?.phase ?? null, round: live?.round?.number ?? null, online: live?.online ?? 0,
        closes_at: live?.round?.closesAt ?? null, ends_at: live?.round?.endsAt ?? null,
        rounds: t.rounds, staked: t.staked, returned: t.returned, jackpot_paid: t.jackpot_paid, jackpot_added: t.jackpot_added,
        // what the house kept: stakes minus everything paid back (payouts and jackpots)
        house_net: t.staked - t.returned - t.jackpot_paid,
      }
    })
  }

  /** A round for admins. The result is never shown while the round is still taking bets. */
  const roundView = (r: RoundRow) => {
    const hidden = r.phase === 'betting'
    return {
      id: String(r.id), number: r.number, phase: r.phase, opens_at: time(r.opens_at), settled_at: time(r.settled_at),
      course: r.course, result: hidden ? null : r.result, winner_time_ms: r.times?.[0] ?? null,
      staked: r.total_staked, returned: r.total_returned, jackpot_added: r.jackpot_added, jackpot_paid: r.jackpot_paid,
      house_net: r.total_staked - r.total_returned - r.jackpot_paid, result_hash: r.result_hash,
    }
  }

  const adminView = (a: Admin) => ({
    id: a.id, email: a.email, name: a.name, role: a.role, disabled: a.disabled, active: a.active,
    created_at: time(a.created_at), last_seen_at: time(a.last_seen_at),
  })

  async function roomOr404(raw: string) {
    const room = await store.room(numId(raw))
    if (!room) throw new HttpError(404, 'No such room')
    return room
  }

  const ROUTES: Route[] = [
    {
      method: 'GET', pattern: '/api/admin/me', role: 'viewer',
      run: async ({ admin }) => ({
        admin: { id: admin.id, email: admin.email, name: admin.name, role: admin.role, disabled: admin.disabled, last_seen_at: time(admin.last_seen_at) },
      }),
    },
    {
      method: 'GET', pattern: '/api/admin/overview', role: 'viewer',
      run: async () => {
        const [rooms, players, stored] = await Promise.all([adminRooms(), store.playerTotals(), store.rules()])
        const sum = (k: 'staked' | 'returned' | 'jackpot_paid' | 'house_net' | 'rounds') => rooms.reduce((s, r) => s + r[k], 0)
        const engine = opts.engine()
        return {
          engine: { running: Boolean(engine?.running), state: engine?.state ?? 'off', error: engine?.error ?? null, enabled: opts.engineEnabled, started_at: engine?.startedAt ?? null },
          totals: {
            rooms: rooms.length, enabled: rooms.filter((r) => r.enabled).length, online: rooms.reduce((s, r) => s + r.online, 0),
            rounds: sum('rounds'), staked: sum('staked'), returned: sum('returned'), jackpot_paid: sum('jackpot_paid'), house_net: sum('house_net'),
            jackpots_open: rooms.reduce((s, r) => s + r.jackpot, 0), players: players.players, balances: players.balances,
          },
          rules: stored.rules,
          rooms,
          server_time: Date.now(),
        }
      },
    },
    {
      method: 'GET', pattern: '/api/admin/rooms/:id', role: 'viewer',
      run: async ({ params }) => {
        const id = numId(params.id)
        const room = (await adminRooms()).find((r) => r.id === String(id))
        if (!room) throw new HttpError(404, 'No such room')
        return { room, server_time: Date.now() }
      },
    },
    {
      method: 'GET', pattern: '/api/admin/rooms/:id/rounds', role: 'viewer',
      run: async ({ params, url }) => {
        const room = await roomOr404(params.id)
        const rounds = await store.rounds(room.id, { limit: clampInt(url.searchParams.get('limit'), 1, 200, 30) })
        return { rounds: rounds.map(roundView) }
      },
    },
    {
      method: 'POST', pattern: '/api/admin/rooms', role: 'admin',
      run: async ({ req, admin }) => {
        const b = await readJson(req, 2_000)
        const count = b.count === undefined ? 1 : b.count
        if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 100) throw new HttpError(400, 'count must be 1 to 100')
        if (b.name !== undefined && (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 40)) throw new HttpError(400, 'Room names are 1 to 40 characters')
        if (b.enabled !== undefined && typeof b.enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false')
        const { rules } = await store.rules()
        const rooms = await store.addRooms(count, { name: (b.name as string | undefined)?.trim(), enabled: b.enabled as boolean | undefined, jackpot: rules.jackpot_base })
        await store.log(actor(admin), 'room.add', rooms.map((r) => r.name).join(', '), { count })
        refresh()
        return { rooms: rooms.map((r) => ({ id: String(r.id), name: r.name })) }
      },
    },
    {
      method: 'POST', pattern: '/api/admin/rooms/:id', role: 'admin',
      run: async ({ req, params, admin }) => {
        const room = await roomOr404(params.id)
        const b = await readJson(req, 8_000)
        const patch: Parameters<Store['updateRoom']>[1] = {}
        if (b.name !== undefined) {
          if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 40) throw new HttpError(400, 'Room names are 1 to 40 characters')
          patch.name = b.name.trim()
        }
        if (b.enabled !== undefined) {
          if (typeof b.enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false')
          patch.enabled = b.enabled
        }
        if (b.position !== undefined) {
          if (typeof b.position !== 'number' || !Number.isInteger(b.position) || Math.abs(b.position) > 1_000_000) throw new HttpError(400, 'position must be a whole number')
          patch.position = b.position
        }
        if (b.overrides !== undefined) patch.overrides = parseOverrides(b.overrides)
        if (b.track !== undefined) patch.track = needTrack(b.track)
        if (b.course !== undefined) {
          if (!isPieceList(b.course)) throw new HttpError(400, 'A course is a list of pieces')
          patch.course = b.course // updateRoom refuses one that doesn't suit the room's (new) track
        }
        const updated = await store.updateRoom(room.id, patch)
        const changes: Record<string, unknown> = {}
        for (const k of Object.keys(patch) as (keyof typeof patch)[]) changes[k] = { from: room[k], to: patch[k] }
        // as text, and also when a new track reset it
        if (patch.course || !sameCourse(room.course, updated!.course)) changes.course = { from: courseText(room.course), to: courseText(updated!.course) }
        await store.log(actor(admin), 'room.update', room.name, changes)
        refresh()
        return { room: { id: String(updated!.id), name: updated!.name, enabled: updated!.enabled, overrides: updated!.overrides, track: updated!.track, course: updated!.course } }
      },
    },
    {
      method: 'POST', pattern: '/api/admin/rooms/:id/reset', role: 'admin',
      run: async ({ params, admin }) => {
        const room = await roomOr404(params.id)
        const { rules } = await store.rules()
        await store.resetBestRun(room.id, rules.jackpot_base)
        await store.log(actor(admin), 'room.reset', room.name, { jackpot: { from: room.jackpot, to: rules.jackpot_base }, best_time_ms: room.best_time_ms })
        refresh()
        return { ok: true }
      },
    },
    {
      method: 'GET', pattern: '/api/admin/courses', role: 'viewer',
      run: async () => ({
        pieces: PIECES,
        tracks: TRACKS.map((id) => {
          const { name, seconds, obstacles, spirals, boosts } = COURSE_TRACKS[id]
          return { id, name, seconds, obstacles, spirals, boosts }
        }),
      }),
    },
    {
      method: 'GET', pattern: '/api/admin/courses/check', role: 'viewer',
      run: async ({ url }) => {
        const track = needTrack(url.searchParams.get('track'))
        const list = url.searchParams.get('course')
        const course = list ? list.split(',') : []
        const error = courseError(course, track)
        return { error, estimate: error === null ? courseEstimate(course, track) : null }
      },
    },
    {
      method: 'GET', pattern: '/api/admin/rules', role: 'viewer',
      run: async () => {
        const s = await store.rules()
        return { ...s, defaults: DEFAULT_RULES, expected_return: expectedReturn(s.rules.payouts_pct) }
      },
    },
    {
      method: 'PUT', pattern: '/api/admin/rules', role: 'admin',
      run: async ({ req, admin }) => {
        const b = await readJson(req, 8_000)
        if (typeof b.version !== 'number') throw new HttpError(400, 'version is required')
        const before = (await store.rules()).rules
        const rules = parseRules(b.rules, before)
        const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim() : 'Changed the game rules'
        const saved = await store.saveRules(rules, b.version, note, actor(admin))
        await store.log(actor(admin), 'rules.save', `version ${saved.version}`, diff(before, rules))
        refresh()
        return { ...saved, defaults: DEFAULT_RULES, expected_return: expectedReturn(saved.rules.payouts_pct) }
      },
    },
    {
      method: 'GET', pattern: '/api/admin/rules/history', role: 'viewer',
      run: async () => ({
        history: (await store.rulesHistory(100)).map((r) => ({ id: r.id, note: r.note, admin_email: r.admin_email, created_at: time(r.created_at), rules: r.rules })),
      }),
    },
    {
      method: 'POST', pattern: '/api/admin/rules/history/:id/restore', role: 'admin',
      run: async ({ req, params, admin }) => {
        const b = await readJson(req, 2_000)
        if (typeof b.version !== 'number') throw new HttpError(400, 'version is required')
        const before = (await store.rules()).rules
        const rev = await store.revision(numId(params.id), before)
        if (!rev) throw new HttpError(404, 'No such version')
        const saved = await store.saveRules(rev.rules, b.version, `Restored version ${rev.id}`, actor(admin))
        await store.log(actor(admin), 'rules.restore', `version ${rev.id}`, diff(before, rev.rules))
        refresh()
        return { ...saved, defaults: DEFAULT_RULES, expected_return: expectedReturn(saved.rules.payouts_pct) }
      },
    },
    {
      method: 'GET', pattern: '/api/admin/players', role: 'viewer',
      run: async ({ url }) => {
        const q = url.searchParams.get('q')?.trim().slice(0, 60) || undefined
        const limit = clampInt(url.searchParams.get('limit'), 1, 200, 25)
        const offset = clampInt(url.searchParams.get('offset'), 0, 10_000_000, 0)
        const { players, count } = await store.listPlayers(q, limit, offset)
        return {
          players: players.map((p) => ({ id: p.id, name: p.name, balance: p.balance, account: p.account, created_at: time(p.created_at), last_seen_at: time(p.last_seen_at) })),
          count, limit, offset,
        }
      },
    },
    {
      method: 'GET', pattern: '/api/admin/players/:id', role: 'viewer',
      run: async ({ params }) => {
        if (!PLAYER_ID.test(params.id)) throw new HttpError(404, 'No such player')
        const p = await store.player(params.id)
        if (!p) throw new HttpError(404, 'No such player')
        const [ledger, bets] = await Promise.all([store.ledger(p.id, 50), store.playerBets(p.id, 50)])
        return {
          player: { id: p.id, name: p.name, balance: p.balance, created_at: time(p.created_at), last_seen_at: time(p.last_seen_at) },
          ledger: ledger.map((l) => ({ ...l, round_id: l.round_id === null ? null : String(l.round_id), created_at: time(l.created_at) })),
          bets: bets.map((b) => ({
            id: String(b.id), room_id: String(b.room_id), room_name: b.room_name, round_id: String(b.round_id), round_number: b.round_number,
            ball: b.ball, picks: picksOf(b.ball), amount: b.amount, payout: b.payout, place: b.place, status: b.status, created_at: time(b.created_at),
          })),
        }
      },
    },
    {
      method: 'POST', pattern: '/api/admin/players/:id/adjust', role: 'admin',
      run: async ({ req, params, admin }) => {
        if (!PLAYER_ID.test(params.id)) throw new HttpError(404, 'No such player')
        const b = await readJson(req, 2_000)
        if (typeof b.amount !== 'number' || !Number.isFinite(b.amount) || b.amount === 0 || Math.abs(b.amount) > 100_000_000) {
          throw new HttpError(400, 'Amount must be a non-zero number of coins, up to 100,000,000')
        }
        const note = typeof b.note === 'string' ? b.note.trim().slice(0, 200) || undefined : undefined
        const cents = Math.round(b.amount * 100)
        const balance = await store.adjust(params.id, cents, note, admin.id)
        const p = await store.player(params.id)
        await store.log(actor(admin), cents > 0 ? 'player.credit' : 'player.debit', p?.name ?? params.id, { player_id: params.id, amount: cents, balance, note: note ?? null })
        return { balance }
      },
    },
    {
      method: 'GET', pattern: '/api/admin/activity', role: 'viewer',
      run: async ({ url }) => {
        const before = url.searchParams.get('before')
        const rows = await store.activity(before && /^\d{1,15}$/.test(before) ? Number(before) : null, clampInt(url.searchParams.get('limit'), 1, 200, 50))
        return { activity: rows.map((r) => ({ ...r, created_at: time(r.created_at) })) }
      },
    },
    {
      method: 'GET', pattern: '/api/admin/team', role: 'owner',
      run: async () => ({
        admins: (await admins.list()).map((a) => ({ ...adminView(a) })),
      }),
    },
    {
      method: 'POST', pattern: '/api/admin/team', role: 'owner',
      run: async ({ req, admin }) => {
        const b = await readJson(req, 2_000)
        const added = await admins.invite(b.email, b.name, b.role)
        await store.log(actor(admin), 'team.add', added.email, { role: added.role })
        return { admin: adminView(added) }
      },
    },
    {
      method: 'POST', pattern: '/api/admin/team/:id', role: 'owner',
      run: async ({ req, params, admin }) => {
        const id = numId(params.id)
        const before = await admins.get(id)
        if (!before) throw new HttpError(404, 'No such admin')
        const b = await readJson(req, 2_000)
        const after = await admins.update(id, { name: b.name, role: b.role, disabled: b.disabled })
        const changes: Record<string, unknown> = {}
        for (const k of ['name', 'role', 'disabled'] as const) if (before[k] !== after[k]) changes[k] = { from: before[k], to: after[k] }
        if (Object.keys(changes).length) await store.log(actor(admin), 'team.update', after.email, changes)
        return { admin: adminView(after) }
      },
    },
  ]

  /** The team member a service-key request acts as. Same role and disabled checks as a signed-in admin. */
  async function serviceAdmin(req: IncomingMessage): Promise<Admin> {
    if (!hasServiceKey(req, opts.serviceKey)) throw new HttpError(401, 'Invalid service key', 'bad_key')
    const raw = req.headers['x-admin-email']
    const email = typeof raw === 'string' ? raw.trim() : ''
    if (!email) throw new HttpError(400, 'x-admin-email is required')
    const admin = await admins.byEmail(email)
    if (!admin) throw new HttpError(403, `${email} is not on the admin team`, 'not_admin')
    if (admin.disabled) throw new HttpError(403, 'This account is disabled', 'disabled')
    await admins.touch(admin.id)
    return admin
  }

  /** Returns true when the request was handled. */
  async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const path = url.pathname
    if (!path.startsWith('/api/admin/')) return false
    const method = req.method ?? 'GET'
    requireJson(req)

    for (const route of ROUTES) {
      if (route.method !== method) continue
      const params = match(route.pattern, path)
      if (!params) continue
      const admin = await serviceAdmin(req)
      if (!atLeast(admin.role, route.role)) throw new HttpError(403, `This needs the ${route.role} role`)
      return send(res, 200, await route.run({ req, res, params, url, admin })), true
    }
    // Default deny: an unknown admin path is a 404 whether or not you're signed in.
    throw new HttpError(404, 'Not found')
  }

  return { handle, routes: ROUTES.map(({ method, pattern, role }) => ({ method, pattern, role })) }
}

/** Fields that changed between two rule sets, for the activity log. */
function diff(before: object, after: object) {
  const out: Record<string, { from: unknown; to: unknown }> = {}
  const a = before as Record<string, unknown>
  const b = after as Record<string, unknown>
  for (const k of Object.keys(b)) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out[k] = { from: a[k], to: b[k] }
  return out
}
