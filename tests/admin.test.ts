// The admin API over real HTTP: the service key is the only way in. Roles on every route, the last
// owner, rules versions, and results kept secret while a round takes bets.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAdminApi } from '../server/admin-api.ts'
import { createAdmins, serviceKeyWarning } from '../server/admins.ts'
import { connect, migrate, type Sql } from '../server/db.ts'
import { resultHash } from '../server/engine.ts'
import { DEFAULT_RULES, roundRules } from '../server/rules.ts'
import { createStore, type Store } from '../server/store.ts'
import { client, freshDatabase, startServer } from './helpers.ts'

const OWNER = { email: 'Owner@Example.com' }
const KEY = 'k'.repeat(40)
let url: string
let srv: Awaited<ReturnType<typeof startServer>>
let sql: Sql
let store: Store
let owner: Svc

/** A client acting as a team member through the service key (what the Medusa admin does). */
function svcAt(base: string, email: string, key = KEY) {
  const c = client(base)
  const headers = { 'x-admin-key': key, 'x-admin-email': email }
  return {
    get: (path: string) => c.call('GET', path, undefined, headers),
    post: (path: string, body: unknown = {}) => c.call('POST', path, body, headers),
    put: (path: string, body: unknown) => c.call('PUT', path, body, headers),
    call: (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => c.call(method, path, body, { ...headers, ...extra }),
  }
}
type Svc = ReturnType<typeof svcAt>

beforeAll(async () => {
  url = await freshDatabase()
  srv = await startServer({ databaseUrl: url, adminEmail: OWNER.email, adminServiceKey: KEY, adminPortalUrl: 'https://medusa.example.com/admin' })
  sql = connect(url, { max: 2 })
  store = createStore(sql)
  owner = svcAt(srv.base, OWNER.email)
})
afterAll(async () => {
  await srv.close()
  await sql.end()
})

/** Add a team member through the API; they act through the service key under their email. */
async function addAdmin(email: string, role: string) {
  const r = await owner.post('/api/admin/team', { email, name: email.split('@')[0], role })
  expect(r.status).toBe(200)
  expect(r.json.admin).toMatchObject({ email, role, active: false })
  return { c: svcAt(srv.base, email), id: r.json.admin.id as number }
}

describe('the old portal and sign-in are gone', () => {
  it('/admin redirects to ADMIN_PORTAL_URL, or says the portal moved', async () => {
    const r = await fetch(srv.base + '/admin', { redirect: 'manual' })
    expect(r.status).toBe(302)
    expect(r.headers.get('location')).toBe('https://medusa.example.com/admin')
    expect((await fetch(srv.base + '/admin/team', { redirect: 'manual' })).status).toBe(302)
    const bare = await startServer({})
    const moved = await fetch(bare.base + '/admin')
    expect(moved.status).toBe(404)
    expect(await moved.text()).toContain('moved to the Medusa admin')
    await bare.close()
  })

  it('there is no login, session or sign-out route, and a cookie alone is 401', async () => {
    expect((await owner.post('/api/admin/login')).status).toBe(404)
    expect((await owner.get('/api/admin/session')).status).toBe(404)
    expect((await owner.post('/api/admin/logout')).status).toBe(404)
    expect((await owner.post('/api/admin/team/1/sign-out')).status).toBe(404)
    const r = await client(srv.base).call('GET', '/api/admin/overview', undefined, { cookie: 'br_admin=abc' })
    expect(r.status).toBe(401)
  })

  it('without a key every admin route is 401 or 404 for unknown paths', async () => {
    const anon = client(srv.base)
    expect((await anon.get('/api/admin/overview')).status).toBe(401)
    expect((await anon.get('/api/admin/nope')).status).toBe(404)
    expect((await owner.get('/api/admin/nope')).status).toBe(404)
  })

  it('the first owner comes from ADMIN_EMAIL and is active once seen', async () => {
    await owner.get('/api/admin/me') // the first request marks them seen
    expect((await owner.get('/api/admin/me')).json.admin).toMatchObject({ email: OWNER.email, role: 'owner' })
    expect((await owner.get('/api/admin/team')).json.admins[0]).toMatchObject({ email: OWNER.email, active: true })
  })

  it('matches the email without regard to case', async () => {
    await owner.post('/api/admin/team', { email: 'Mixed.Case@Example.com', role: 'viewer' })
    expect((await svcAt(srv.base, 'mixed.case@example.com').get('/api/admin/me')).status).toBe(200)
  })

  it('a newly added admin shows as not seen yet, and a duplicate email is 409', async () => {
    await owner.post('/api/admin/team', { email: 'later@example.com', role: 'viewer' })
    const team = (await owner.get('/api/admin/team')).json.admins as { email: string; active: boolean }[]
    expect(team.find((a) => a.email === 'later@example.com')?.active).toBe(false)
    expect((await owner.post('/api/admin/team', { email: 'LATER@example.com', role: 'viewer' })).status).toBe(409)
  })

  it('takes writes as JSON only', async () => {
    const r = await owner.call('POST', '/api/admin/rooms', undefined, { 'content-type': 'application/x-www-form-urlencoded' })
    expect(r.status).toBe(415)
  })
})

describe('roles', () => {
  const sample = (pattern: string, roomId: string, playerId: string, adminId: number) =>
    pattern.replace('/rooms/:id', `/rooms/${roomId}`).replace('/players/:id', `/players/${playerId}`).replace('/team/:id', `/team/${adminId}`).replace('/history/:id', '/history/1')

  it('a viewer can read but every write is 403; admins can write but not manage the team', async () => {
    const viewer = (await addAdmin('viewer@example.com', 'viewer')).c
    const admin = (await addAdmin('admin@example.com', 'admin')).c
    const [room] = await store.addRooms(1, { jackpot: 20_000 })
    const { player } = await store.createGuest('Pat', 100_000)
    const target = (await addAdmin('target@example.com', 'viewer')).id
    // the full route list, straight from the admin API
    const routes = createAdminApi({ store, admins: createAdmins(sql), engine: () => null, engineEnabled: false, ipOf: () => '' }).routes
    expect(routes.length).toBeGreaterThan(15)
    for (const r of routes) {
      const path = sample(r.pattern, String(room.id), player.id, target)
      const asViewer = await viewer.call(r.method, path, r.method === 'GET' ? undefined : {})
      if (r.role === 'viewer') expect(asViewer.status, `${r.method} ${r.pattern}`).not.toBe(403)
      else expect(asViewer.status, `${r.method} ${r.pattern}`).toBe(403)
      const asAdmin = await admin.call(r.method, path, r.method === 'GET' ? undefined : {})
      if (r.role === 'owner') expect(asAdmin.status, `${r.method} ${r.pattern}`).toBe(403)
      else expect(asAdmin.status, `${r.method} ${r.pattern}`).not.toBe(403)
    }
  })

  it('a role change applies to the next request', async () => {
    const { c, id } = await addAdmin('promoted@example.com', 'viewer')
    expect((await c.post('/api/admin/rooms', { count: 1 })).status).toBe(403)
    await owner.post(`/api/admin/team/${id}`, { role: 'admin' })
    expect((await c.post('/api/admin/rooms', { count: 1 })).status).toBe(200)
  })

  it('disabling an admin stops them at once', async () => {
    const { c, id } = await addAdmin('gone@example.com', 'admin')
    expect((await c.get('/api/admin/overview')).status).toBe(200)
    await owner.post(`/api/admin/team/${id}`, { disabled: true })
    expect(await c.get('/api/admin/overview')).toMatchObject({ status: 403, json: { code: 'disabled' } })
  })

  it('the last owner can neither be demoted nor disabled, even by themselves', async () => {
    const me = (await owner.get('/api/admin/me')).json.admin.id
    expect((await owner.post(`/api/admin/team/${me}`, { role: 'admin' })).status).toBe(400)
    expect((await owner.post(`/api/admin/team/${me}`, { disabled: true })).status).toBe(400)
    // with a second owner it's allowed
    const { c: second, id: secondId } = await addAdmin('second-owner@example.com', 'owner')
    expect((await second.post(`/api/admin/team/${me}`, { role: 'admin' })).status).toBe(200)
    expect((await second.post(`/api/admin/team/${secondId}`, { role: 'admin' })).status).toBe(400)
    expect((await second.post(`/api/admin/team/${me}`, { role: 'owner' })).status).toBe(200)
  })
})

describe('rules', () => {
  it('saves with the version it was based on; a stale save is 409; any version can be restored', async () => {
    const r0 = await owner.get('/api/admin/rules')
    expect(r0.json.rules).toEqual(DEFAULT_RULES)
    const changed = { ...r0.json.rules, bet_seconds: 20, payouts_pct: [400, 150] }
    const r1 = await owner.put('/api/admin/rules', { rules: changed, version: r0.json.version })
    expect(r1.status).toBe(200)
    expect((await owner.put('/api/admin/rules', { rules: changed, version: r0.json.version })).status).toBe(409)
    const history = (await owner.get('/api/admin/rules/history')).json.history
    expect(history[0]).toMatchObject({ id: r1.json.version, admin_email: OWNER.email })
    const r2 = await owner.put('/api/admin/rules', { rules: { ...changed, bet_seconds: 30 }, version: r1.json.version })
    const restored = await owner.post(`/api/admin/rules/history/${r1.json.version}/restore`, { version: r2.json.version })
    expect(restored.json.rules.bet_seconds).toBe(20)
  })

  it('refuses rules out of range, missing or unknown', async () => {
    const { json } = await owner.get('/api/admin/rules')
    for (const bad of [{ bet_seconds: 2 }, { payouts_pct: [] }, { chips: [0] }, { jackpot_rate_bp: 9000 }, { extra: 1 }]) {
      expect((await owner.put('/api/admin/rules', { rules: { ...json.rules, ...bad }, version: json.version })).status).toBe(400)
    }
    const { bet_seconds: _b, ...missing } = json.rules
    expect((await owner.put('/api/admin/rules', { rules: missing, version: json.version })).status).toBe(400)
  })

  it('a save without the correct result payouts (an older admin) keeps the current ones', async () => {
    const r0 = (await owner.get('/api/admin/rules')).json
    const r1 = await owner.put('/api/admin/rules', { rules: { ...r0.rules, exact_payouts_pct: [2000, 10100, 36300, 99900, 200000, 300000] }, version: r0.version })
    expect(r1.status).toBe(200)
    const { exact_payouts_pct: _x, ...older } = r1.json.rules
    const r2 = await owner.put('/api/admin/rules', { rules: older, version: r1.json.version })
    expect(r2.status).toBe(200)
    expect(r2.json.rules.exact_payouts_pct).toEqual([2000, 10100, 36300, 99900, 200000, 300000])
  })

  it('restoring a version from before the correct result payouts keeps the current ones', async () => {
    const mine = [1500, 10100, 36300, 99900, 200000, 300000]
    const { exact_payouts_pct: _x, ...older } = { ...DEFAULT_RULES, bet_seconds: 33 }
    const [{ id }] = await sql`insert into race_config_revisions (rules, note) values (${sql.json(older as never)}, 'old') returning id`
    const saved = await owner.put('/api/admin/rules', { rules: { ...DEFAULT_RULES, exact_payouts_pct: mine }, version: id })
    expect(saved.status).toBe(200)
    const r = await owner.post(`/api/admin/rules/history/${id}/restore`, { version: saved.json.version })
    expect(r.json.rules).toMatchObject({ bet_seconds: 33, exact_payouts_pct: mine })
  })

  it('refuses bad correct result payouts', async () => {
    const { json } = await owner.get('/api/admin/rules')
    for (const bad of [[1, 2, 3, 4, 5], [1, 2, 3, 4, 5, 6, 7], [-1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 500_001]]) {
      expect((await owner.put('/api/admin/rules', { rules: { ...json.rules, exact_payouts_pct: bad }, version: json.version })).status).toBe(400)
    }
  })

  it('history fills in rules that versions saved before them lack', async () => {
    const { exact_payouts_pct: _x, ...older } = DEFAULT_RULES
    const [{ id }] = await sql`insert into race_config_revisions (rules, note) values (${sql.json(older as never)}, 'old') returning id`
    const entry = (await owner.get('/api/admin/rules/history')).json.history.find((h: { id: number }) => h.id === id)
    expect(entry.rules.exact_payouts_pct).toEqual([2000, 10100, 36300, 99900, 200000, 400000])
  })

  it('room overrides are checked the same way and can be cleared', async () => {
    const [room] = await store.addRooms(1, { jackpot: 20_000 })
    expect((await owner.post(`/api/admin/rooms/${room.id}`, { overrides: { bet_seconds: 500 } })).status).toBe(400)
    expect((await owner.post(`/api/admin/rooms/${room.id}`, { overrides: { start_balance: 5 } })).status).toBe(400)
    expect((await owner.post(`/api/admin/rooms/${room.id}`, { overrides: { bet_seconds: 25 } })).json.room.overrides).toEqual({ bet_seconds: 25 })
    expect((await owner.post(`/api/admin/rooms/${room.id}`, { overrides: null })).json.room.overrides).toEqual({})
  })

  it('new rooms take turns on the three tracks; a new track clears Best Run but keeps the jackpot', async () => {
    const rooms = await store.addRooms(4, { jackpot: 20_000 })
    const tracks = rooms.map((r) => r.track)
    expect(new Set(tracks.slice(0, 3))).toEqual(new Set(['short', 'medium', 'long']))
    expect(tracks[3]).toBe(tracks[0])
    const room = rooms[0]
    await sql`update race_rooms set best_time_ms = 21000, best_ball = 'moss', jackpot = 55000 where id = ${room.id}`
    expect((await owner.post(`/api/admin/rooms/${room.id}`, { track: 'fast' })).status).toBe(400)
    // the same track again keeps the record
    expect((await owner.post(`/api/admin/rooms/${room.id}`, { track: room.track })).json.room.track).toBe(room.track)
    expect((await store.room(room.id))!.best_time_ms).toBe(21000)
    const other = room.track === 'long' ? 'short' : 'long'
    expect((await owner.post(`/api/admin/rooms/${room.id}`, { track: other })).json.room.track).toBe(other)
    expect(await store.room(room.id)).toMatchObject({ track: other, best_time_ms: null, best_ball: null, jackpot: 55000 })
    expect((await owner.get(`/api/admin/rooms/${room.id}`)).json.room.track).toBe(other)
  })

  it('rooms from before tracks get one on start, and lose their old-course record', async () => {
    const [room] = await store.addRooms(1, { jackpot: 20_000 })
    await sql`update race_rooms set track = null, best_time_ms = 43000, best_ball = 'sol', jackpot = 31000 where id = ${room.id}`
    await migrate(sql)
    expect(await store.room(room.id)).toMatchObject({ track: room.track, best_time_ms: null, best_ball: null, jackpot: 31000 })
    // a room that already has a track keeps its record
    await sql`update race_rooms set best_time_ms = 20000 where id = ${room.id}`
    await migrate(sql)
    expect((await store.room(room.id))!.best_time_ms).toBe(20000)
  })
})

describe('rounds and players', () => {
  it('a round taking bets never shows its result, to any role', async () => {
    const [room] = await store.addRooms(1, { jackpot: 20_000 })
    const order = ['sol', 'moss', 'jam', 'ember', 'riptide', 'obsidian', 'aurora']
    const id = await store.createRound({
      room_id: room.id, number: 1, seed: 1, course: ['spiral'], result: order, salt: 's', result_hash: resultHash(order, 's'),
      rules: roundRules(DEFAULT_RULES, {}, 'long') as never, opens_at: new Date(), closes_at: new Date(Date.now() + 15_000),
    })
    const betting = await owner.get(`/api/admin/rooms/${room.id}/rounds`)
    expect(betting.json.rounds[0]).toMatchObject({ id: String(id), phase: 'betting', result: null })
    expect(JSON.stringify(betting.json)).not.toContain('"s"')
    await store.markPhase(id, ['betting'], 'closed')
    expect((await owner.get(`/api/admin/rooms/${room.id}/rounds`)).json.rounds[0].result).toEqual(order)
  })

  it('credits and debits are recorded with the admin, and can not go below zero', async () => {
    const { player } = await store.createGuest('Quinn', 100_000)
    const credit = await owner.post(`/api/admin/players/${player.id}/adjust`, { amount: 250, note: 'support' })
    expect(credit.json.balance).toBe(125_000)
    expect((await owner.post(`/api/admin/players/${player.id}/adjust`, { amount: -5000 })).status).toBe(400)
    const detail = await owner.get(`/api/admin/players/${player.id}`)
    expect(detail.json.ledger[0]).toMatchObject({ amount: 25_000, reason: 'admin', admin_email: OWNER.email, note: 'support' })
    const activity = (await owner.get('/api/admin/activity')).json.activity
    expect(activity.find((a: { action: string }) => a.action === 'player.credit')).toMatchObject({ admin_email: OWNER.email, target: 'Quinn' })
  })
})

describe('without a database', () => {
  it('the API says the game is off and admin routes are 503', async () => {
    const s = await startServer({})
    const c = client(s.base)
    expect((await c.get('/api/status')).json).toMatchObject({ ok: false, game: false })
    expect((await c.get('/api/admin/me')).status).toBe(503)
    expect((await c.get('/api/game/rooms')).status).toBe(503)
    await s.close()
  })
})

describe('service key', () => {
  const OWNER_EMAIL = OWNER.email
  let dbUrl: string
  let keyed: Awaited<ReturnType<typeof startServer>>
  let plain: Awaited<ReturnType<typeof startServer>>
  let limited: Awaited<ReturnType<typeof startServer>>

  const svcX = (s: { base: string }, email: string, key = KEY) => svcAt(s.base, email, key)
  const svc = (email: string, key = KEY) => svcX(keyed, email, key)

  beforeAll(async () => {
    dbUrl = await freshDatabase()
    keyed = await startServer({ databaseUrl: dbUrl, adminEmail: OWNER_EMAIL, adminServiceKey: KEY })
    plain = await startServer({ databaseUrl: dbUrl })
    limited = await startServer({ databaseUrl: dbUrl, adminServiceKey: KEY, rateLimitPerMinute: 5 })
  })
  afterAll(async () => {
    await Promise.all([keyed.close(), plain.close(), limited.close()])
  })

  it('acts as the team member named by the email, with their role', async () => {
    expect((await svc(OWNER_EMAIL).get('/api/admin/me')).json.admin).toMatchObject({ email: OWNER_EMAIL, role: 'owner' })
    expect((await svc(OWNER_EMAIL).post('/api/admin/team', { email: 'v@example.com', role: 'viewer' })).status).toBe(200)
    expect((await svc('V@Example.com').get('/api/admin/overview')).status).toBe(200)
    expect((await svc('v@example.com').post('/api/admin/rooms', { count: 1 })).status).toBe(403)
  })

  it('refuses a wrong key, a missing email, an email not on the team and a disabled admin', async () => {
    expect(await svc(OWNER_EMAIL, 'x'.repeat(40)).get('/api/admin/me')).toMatchObject({ status: 401, json: { code: 'bad_key' } })
    expect(await svc(OWNER_EMAIL, 'short').get('/api/admin/me')).toMatchObject({ status: 401, json: { code: 'bad_key' } })
    expect((await svc('', KEY).get('/api/admin/me')).status).toBe(400)
    expect(await svc('stranger@example.com').get('/api/admin/me')).toMatchObject({ status: 403, json: { code: 'not_admin' } })
    const team = (await svc(OWNER_EMAIL).get('/api/admin/team')).json
    const v = (team.admins as { id: number; email: string }[]).find((a) => a.email === 'v@example.com')!
    expect((await svc(OWNER_EMAIL).post(`/api/admin/team/${v.id}`, { disabled: true })).status).toBe(200)
    expect(await svc('v@example.com').get('/api/admin/me')).toMatchObject({ status: 403, json: { code: 'disabled' } })
  })

  it('an email without the key is 401 and never acts as that email', async () => {
    const r = await client(keyed.base).call('GET', '/api/admin/me', undefined, { 'x-admin-email': OWNER_EMAIL })
    expect(r.status).toBe(401)
    expect(r.json.admin).toBeUndefined()
  })

  it('an absent x-admin-email with the right key is 400', async () => {
    const r = await client(keyed.base).call('GET', '/api/admin/me', undefined, { 'x-admin-key': KEY })
    expect(r.status).toBe(400)
  })

  it('a wrong key is still rate limited', async () => {
    const c = client(limited.base)
    const codes = []
    for (let i = 0; i < 9; i++) codes.push((await c.call('GET', '/api/admin/me', undefined, { 'x-admin-key': 'x'.repeat(40), 'x-admin-email': OWNER_EMAIL })).status)
    expect(codes).toContain(429)
  })

  it('a server without ADMIN_SERVICE_KEY refuses every key', async () => {
    expect(await svcX(plain, OWNER_EMAIL).get('/api/admin/me')).toMatchObject({ status: 401, json: { code: 'bad_key' } })
  })

  it('records changes in the activity log under the email', async () => {
    await svc(OWNER_EMAIL).post('/api/admin/rooms', { count: 1 })
    expect((await svc(OWNER_EMAIL).get('/api/admin/activity')).json.activity[0]).toMatchObject({ admin_email: OWNER_EMAIL, action: 'room.add' })
  })

  it('is not rate limited per IP', async () => {
    for (let i = 0; i < 12; i++) expect((await svcX(limited, OWNER_EMAIL).get('/api/admin/me')).status).toBe(200)
    // without the key the same server does limit
    const anon = client(limited.base)
    const codes = []
    for (let i = 0; i < 8; i++) codes.push((await anon.get('/api/admin/overview')).status)
    expect(codes).toContain(429)
  })
})

describe('serviceKeyWarning', () => {
  it('warns about a short key and stays quiet for a long or missing one', () => {
    expect(serviceKeyWarning('short-key')).toMatch(/only 9 characters; use at least 32/)
    expect(serviceKeyWarning('x'.repeat(31))).not.toBeNull()
    expect(serviceKeyWarning('x'.repeat(32))).toBeNull()
    expect(serviceKeyWarning(undefined)).toBeNull()
    expect(serviceKeyWarning('')).toBeNull()
  })
})
