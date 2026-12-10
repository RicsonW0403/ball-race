// The admin API over real HTTP: the hub's role headers are the only way in. Roles on every route,
// rules versions, and results kept secret while a round takes bets.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../server/app.ts'
import { createAdminApi } from '../server/admin-api.ts'
import { courseError, courseEstimate, DEFAULT_COURSES, defaultCourse, PIECES } from '../server/courses.ts'
import { connect, migrate, type Sql } from '../server/db.ts'
import { resultHash } from '../server/engine.ts'
import { DEFAULT_RULES, roundRules, type Track } from '../server/rules.ts'
import { createStore, type Store } from '../server/store.ts'
import { client, freshDatabase, startServer } from './helpers.ts'

const OWNER = { email: 'Owner@Example.com' }
const KEY = 'k'.repeat(40)
const RANK: Record<string, number> = { viewer: 0, admin: 1, owner: 2 }
let url: string
let srv: Awaited<ReturnType<typeof startServer>>
let sql: Sql
let store: Store
let owner: Svc

/** A client acting as a hub admin: the service key, the admin's email and role (what the hub sends). */
function svcAt(base: string, email: string, key = KEY, role = 'owner') {
  const c = client(base)
  const headers = { 'x-admin-key': key, 'x-admin-email': email, 'x-admin-role': role }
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
  srv = await startServer({ databaseUrl: url, adminServiceKey: KEY })
  sql = connect(url, { max: 2 })
  store = createStore(sql)
  owner = svcAt(srv.base, OWNER.email)
})
afterAll(async () => {
  await srv.close()
  await sql.end()
})

/** A client with the given role, acting under its email. */
async function addAdmin(email: string, role: string) {
  return { c: svcAt(srv.base, email, KEY, role) }
}

const H = (role: string, key = KEY) => ({ 'x-admin-key': key, 'x-admin-email': 'ops@example.com', 'x-admin-role': role })
const codeOf = async (p: Promise<{ status: number; json: { code?: string } }>) => {
  const r = await p
  return [r.status, r.json.code]
}

describe('hub role headers', () => {
  const anon = () => client(srv.base)
  const get = (path: string, h: Record<string, string> = {}) => anon().call('GET', path, undefined, h)
  const put = (path: string, body: unknown, h: Record<string, string> = {}) => anon().call('PUT', path, body, h)
  const call = (method: string, path: string, body: unknown, h: Record<string, string>) => anon().call(method, path, method === 'GET' ? undefined : body, h)

  it('me answers { email, role }', async () => expect((await get('/api/admin/me', H('viewer'))).json).toEqual({ email: 'ops@example.com', role: 'viewer' }))

  it('errors: bad_admin_key, bad_admin, forbidden', async () => {
    const body = { rules: DEFAULT_RULES, version: 0 }
    expect(await codeOf(get('/api/admin/me', H('viewer', 'wrong')))).toEqual([401, 'bad_admin_key'])
    expect(await codeOf(get('/api/admin/me'))).toEqual([401, 'bad_admin_key'])
    expect(await codeOf(get('/api/admin/me', { 'x-admin-key': KEY, 'x-admin-role': 'viewer' }))).toEqual([401, 'bad_admin'])
    expect(await codeOf(get('/api/admin/me', H('root')))).toEqual([401, 'bad_admin'])
    expect(await codeOf(put('/api/admin/rules', body, H('viewer')))).toEqual([403, 'forbidden'])
  })

  it('a cookie alone is 401, and there is no login, session or sign-out route', async () => {
    expect((await anon().call('GET', '/api/admin/overview', undefined, { cookie: 'br_admin=abc' })).status).toBe(401)
    for (const p of ['/api/admin/login', '/api/admin/session', '/api/admin/logout']) expect((await call('POST', p, {}, H('owner'))).status).toBe(404)
  })

  it('every route answers by its minimum role', async () => {
    const [room] = await store.addRooms(1, { jackpot: 20_000 })
    const rules = (await owner.get('/api/admin/rules')).json
    const ROUTE_CASES: { method: string; path: string; body?: unknown; min: string }[] = [
      { method: 'GET', path: '/api/admin/me', min: 'viewer' },
      { method: 'GET', path: '/api/admin/overview', min: 'viewer' },
      { method: 'GET', path: `/api/admin/rooms/${room.id}`, min: 'viewer' },
      { method: 'GET', path: `/api/admin/rooms/${room.id}/rounds`, min: 'viewer' },
      { method: 'POST', path: '/api/admin/rooms', body: { count: 1 }, min: 'admin' },
      { method: 'POST', path: `/api/admin/rooms/${room.id}`, body: { name: 'Same' }, min: 'admin' },
      { method: 'POST', path: `/api/admin/rooms/${room.id}/reset`, body: {}, min: 'admin' },
      { method: 'GET', path: '/api/admin/courses', min: 'viewer' },
      { method: 'GET', path: '/api/admin/courses/check?track=long&course=', min: 'viewer' },
      { method: 'GET', path: '/api/admin/rules', min: 'viewer' },
      { method: 'PUT', path: '/api/admin/rules', body: { rules: rules.rules, version: rules.version }, min: 'admin' },
      { method: 'GET', path: '/api/admin/rules/history', min: 'viewer' },
      { method: 'POST', path: '/api/admin/rules/history/1/restore', body: { version: 0 }, min: 'admin' },
      { method: 'GET', path: '/api/admin/activity', min: 'viewer' },
    ]
    // the table covers every route the API lists
    const listed = createAdminApi({ store, engine: () => null, engineEnabled: false, ipOf: () => '', serviceKey: KEY }).routes
    expect(listed.length).toBe(ROUTE_CASES.length)
    for (const r of listed) {
      const pattern = r.pattern.replace('/rooms/:id', `/rooms/${room.id}`).replace('/history/:id', '/history/1')
      expect(ROUTE_CASES.find((c) => c.method === r.method && c.path.split('?')[0] === pattern)?.min, `${r.method} ${r.pattern}`).toBe(r.role)
    }
    for (const { method, path, body, min } of ROUTE_CASES) for (const role of ['viewer', 'admin', 'owner']) {
      const allowed = RANK[role] >= RANK[min]
      const status = (await call(method, path, body, H(role))).status
      if (allowed) expect(status, `${role} ${method} ${path}`).not.toBe(403)
      else expect(status, `${role} ${method} ${path}`).toBe(403)
    }
  })

  it('unknown admin paths are 404 with or without a key; team and players routes are gone', async () => {
    expect((await get('/api/admin/nope')).status).toBe(404)
    expect((await get('/api/admin/nope', H('owner'))).status).toBe(404)
    for (const p of ['/api/admin/team', '/api/admin/players', '/api/admin/players/x/adjust']) {
      expect((await get(p, H('owner'))).status).toBe(404)
      expect((await get(p)).status).toBe(404)
    }
  })

  it('overview totals have no players or balances', async () => {
    const { totals } = (await get('/api/admin/overview', H('viewer'))).json
    expect(totals).not.toHaveProperty('players'); expect(totals).not.toHaveProperty('balances')
    expect(Object.keys(totals).sort()).toEqual(['enabled', 'house_net', 'jackpot_paid', 'jackpots_open', 'online', 'returned', 'rooms', 'rounds', 'staked'])
  })

  it('a rules save records the admin email in history and activity', async () => {
    const { rules, version } = (await get('/api/admin/rules', H('admin'))).json
    expect((await put('/api/admin/rules', { rules, version, note: 'same' }, H('admin'))).status).toBe(200)
    expect((await get('/api/admin/rules/history', H('viewer'))).json.history[0]).toMatchObject({ admin_email: 'ops@example.com', note: 'same' })
    expect((await get('/api/admin/activity', H('viewer'))).json.activity[0]).toMatchObject({ admin_email: 'ops@example.com', admin_id: null })
  })

  it('takes writes as JSON only', async () => {
    const r = await owner.call('POST', '/api/admin/rooms', undefined, { 'content-type': 'application/x-www-form-urlencoded' })
    expect(r.status).toBe(415)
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

describe('room courses', () => {
  /** A new room on a track, with a record and a jackpot. */
  async function recordRoom(track: Track) {
    const [added] = await store.addRooms(1, { jackpot: 20_000 })
    await store.updateRoom(added.id, { track })
    await sql`update race_rooms set best_time_ms = 21000, best_ball = 'moss', best_round_id = 7, jackpot = 55000 where id = ${added.id}`
    return (await store.room(added.id))!
  }
  /** The stored course (reading a room falls back to its default, so store.room can't show a missing one). */
  const stored = async (id: number) => (await sql<{ course: unknown }[]>`select course from race_rooms where id = ${id}`)[0].course
  const other = (track: Track, course: string[]) => DEFAULT_COURSES[track].find((c) => c.join() !== course.join())!
  const RECORD = { best_time_ms: 21000, best_ball: 'moss', best_round_id: 7, jackpot: 55000 }
  const NO_RECORD = { best_time_ms: null, best_ball: null, best_round_id: null, jackpot: 55000 }

  it('new rooms get a default course for their track', async () => {
    const rooms = await store.addRooms(6, { jackpot: 20_000 })
    for (const r of rooms) {
      expect(r.course).toEqual(defaultCourse(r.track, r.position))
      expect(await stored(r.id)).toEqual(r.course)
    }
    expect(rooms[0].course).not.toEqual(rooms[3].course) // the same track's next room runs another course
  })

  it('a Long room whose saved course starts with a zone runs its default course, and keeps the saved one', async () => {
    const room = await recordRoom('long')
    const zoneFirst = ['slow', 'snake', 'blocks', 'slalom', 'boost', 'pegs', 'boost']
    expect(courseError(zoneFirst, 'long')).toBe('A course starts with an obstacle')
    await sql`update race_rooms set course = ${sql.json(zoneFirst)} where id = ${room.id}`
    expect((await store.room(room.id))!.course).toEqual(defaultCourse('long', room.position))
    expect(await stored(room.id)).toEqual(zoneFirst)
    expect((await owner.post(`/api/admin/rooms/${room.id}`, { course: zoneFirst })).json.error).toBe('A course starts with an obstacle')
  })

  it('a Long room saved with an old default that has a Spiral Drop runs the new default, and keeps the saved one', async () => {
    const room = await recordRoom('long')
    const oldDefault = ['bridge', 'rods', 'boost', 'spiral', 'slow', 'blocks', 'boost']
    const reason = courseError(oldDefault, 'long')
    expect(reason).toMatch(/Spiral Drop/)
    await sql`update race_rooms set course = ${sql.json(oldDefault)} where id = ${room.id}`
    const read = (await store.room(room.id))!
    expect(read.course).toEqual(defaultCourse('long', room.position))
    expect(read.saved_course).toEqual(oldDefault)
    expect(read.saved_course_error).toBe(reason)
    expect(await stored(room.id)).toEqual(oldDefault)
  })

  it('the smoother-races update clears every record once, and moves Long rooms on an old default to the new one', async () => {
    // the three Long defaults before the update (written out here, not taken from the migration)
    const oldDefaults = [
      ['bridge', 'rods', 'boost', 'spiral', 'slow', 'blocks', 'boost'],
      ['pegs', 'boost', 'wedges', 'boost', 'slalom', 'spiral', 'slow'],
      ['rods', 'boost', 'jar', 'slow', 'snake', 'boost', 'spiral'],
    ]
    const custom = ['pegs', 'boost', 'spiral', 'slow', 'jar', 'boost', 'wedges']
    const short = await recordRoom('short')
    const medium = await recordRoom('medium')
    const onOld = [await recordRoom('long'), await recordRoom('long'), await recordRoom('long')]
    const mine = await recordRoom('long')
    for (const [i, room] of onOld.entries()) await sql`update race_rooms set course = ${sql.json(oldDefaults[i])} where id = ${room.id}`
    await sql`update race_rooms set course = ${sql.json(custom)} where id = ${mine.id}`
    const all = [short, medium, ...onOld, mine]
    // rooms from before the update
    await sql`update race_rooms set course_version = null where id in ${sql(all.map((r) => r.id))}`
    await migrate(sql)
    for (const room of all) expect(await store.room(room.id), room.name).toMatchObject(NO_RECORD)
    expect(await stored(short.id)).toEqual(short.course)
    expect(await stored(medium.id)).toEqual(medium.course)
    for (const room of onOld) {
      expect(await stored(room.id), room.name).toEqual(defaultCourse('long', room.position))
      expect(await store.room(room.id), room.name).toMatchObject({ course: defaultCourse('long', room.position), saved_course: null, saved_course_error: null })
    }
    // a course of the room's own keeps it: it runs the default and says why
    expect(await stored(mine.id)).toEqual(custom)
    expect(await store.room(mine.id)).toMatchObject({ course: defaultCourse('long', mine.position), saved_course: custom, saved_course_error: courseError(custom, 'long') })
    expect(courseError(custom, 'long')).toMatch(/Spiral Drop/)

    // the next start changes nothing: not the rooms, and not a record set since
    await sql`update race_rooms set best_time_ms = 20000, best_ball = 'sol', best_round_id = 9 where id = ${short.id}`
    const added = await recordRoom('medium') // a room added after the update is on it
    const rooms = () => sql`select * from race_rooms order by id`
    const before = await rooms()
    await migrate(sql)
    expect(await rooms()).toEqual(before)
    expect(await store.room(short.id)).toMatchObject({ best_time_ms: 20000, best_ball: 'sol', best_round_id: 9, jackpot: 55000 })
    expect(await store.room(added.id)).toMatchObject(RECORD)
  })

  it('the smoother-races update also moves a Long room on an older default (before Long courses started with an obstacle)', async () => {
    // one of the three Long defaults from 40c8d71 to 1aaabd7 (written out here, not taken from the migration)
    const older = ['slow', 'spiral', 'blocks', 'slalom', 'boost', 'pegs', 'boost']
    const room = await recordRoom('long')
    await sql`update race_rooms set course = ${sql.json(older)}, course_version = null where id = ${room.id}`
    await migrate(sql)
    expect(await stored(room.id)).toEqual(defaultCourse('long', room.position))
    expect(await store.room(room.id)).toMatchObject({ ...NO_RECORD, course: defaultCourse('long', room.position), saved_course: null, saved_course_error: null })
  })

  it('the admin rooms say when a saved course is refused, and show the default as the course', async () => {
    const room = await recordRoom('short')
    const view = async () => (await owner.get('/api/admin/overview')).json.rooms.find((x: { id: string }) => x.id === String(room.id))
    expect(await view()).toMatchObject({ saved_course: null, saved_course_error: null })
    const old = ['boost', 'pegs', 'slow']
    const reason = courseError(old, 'short')
    expect(reason).not.toBeNull()
    await sql`update race_rooms set course = ${sql.json(old)} where id = ${room.id}`
    expect(await view()).toMatchObject({ course: defaultCourse('short', room.position), saved_course: old, saved_course_error: reason })
    await sql`update race_rooms set course = ${sql.json(room.course)} where id = ${room.id}`
    expect(await view()).toMatchObject({ course: room.course, saved_course: null, saved_course_error: null })
  })

  it('an admin sets a course', async () => {
    const room = await recordRoom('short')
    const course = other('short', room.course)
    const path = `/api/admin/rooms/${room.id}`
    const viewer = (await addAdmin('course-viewer@example.com', 'viewer')).c
    expect((await viewer.post(path, { course })).status).toBe(403)
    for (const bad of [['slow', 'nope', 'boost'], ['slow', 'boost', 'pegs'], ['slow', 'pegs', 'boost'], [], 'slow,pegs,boost', null, { 0: 'slow' }, [1, 2, 3], [{ toString: 1 }], DEFAULT_COURSES.long[0]]) {
      const r = await owner.post(path, { course: bad, name: 'Refused' })
      expect(r.status, JSON.stringify(bad)).toBe(400)
      const listOfIds = Array.isArray(bad) && bad.every((id) => typeof id === 'string')
      expect(r.json.error).toBe(listOfIds ? courseError(bad, 'short') : 'A course is a list of pieces')
    }
    expect(await store.room(room.id)).toMatchObject({ course: room.course, name: room.name, ...RECORD })
    const r = await owner.post(path, { course })
    expect(r).toMatchObject({ status: 200, json: { room: { course } } })
    expect(await stored(room.id)).toEqual(course)
    const listed = { course, estimate: courseEstimate(course, 'short') }
    expect((await viewer.get(path)).json.room).toMatchObject(listed)
    expect((await viewer.get('/api/admin/overview')).json.rooms.find((x: { id: string }) => x.id === String(room.id))).toMatchObject(listed)
    // the activity log says what changed, as text
    const names = (c: string[]) => c.map((id) => PIECES.find((p) => p.id === id)!.name).join(', ')
    expect((await owner.get('/api/admin/activity')).json.activity[0]).toMatchObject({
      action: 'room.update', target: room.name, detail: { course: { from: names(room.course), to: names(course) } },
    })
  })

  it('a new course clears Best Run and keeps the jackpot, the same course keeps it', async () => {
    const room = await recordRoom('medium')
    const path = `/api/admin/rooms/${room.id}`
    expect((await owner.post(path, { course: room.course, track: 'medium', position: room.position + 3, name: 'Same course' })).status).toBe(200)
    expect(await store.room(room.id)).toMatchObject({ name: 'Same course', course: room.course, ...RECORD })
    const course = other('medium', room.course)
    expect((await owner.post(path, { course })).status).toBe(200)
    expect(await store.room(room.id)).toMatchObject({ course, ...NO_RECORD })
  })

  it('a track change resets the course', async () => {
    const room = await recordRoom('short')
    const course = other('short', room.course)
    await owner.post(`/api/admin/rooms/${room.id}`, { course })
    // the same track again keeps the course
    expect((await owner.post(`/api/admin/rooms/${room.id}`, { track: 'short' })).json.room.course).toEqual(course)
    await sql`update race_rooms set best_time_ms = 21000, best_ball = 'moss', best_round_id = 7 where id = ${room.id}`
    const long = defaultCourse('long', room.position)
    expect((await owner.post(`/api/admin/rooms/${room.id}`, { track: 'long' })).json.room).toMatchObject({ track: 'long', course: long })
    expect(await stored(room.id)).toEqual(long)
    expect(await store.room(room.id)).toMatchObject({ track: 'long', course: long, ...NO_RECORD })
    // the log shows the reset, though only the track was sent
    const { detail } = (await owner.get('/api/admin/activity')).json.activity[0]
    expect(detail.track).toEqual({ from: 'short', to: 'long' })
    expect(detail.course.from).toContain('Slow Zone')
    expect(detail.course.to).toBe(long.map((id) => PIECES.find((p) => p.id === id)!.name).join(', '))
  })

  it('a track and a course together are judged against the new track', async () => {
    const room = await recordRoom('short')
    const path = `/api/admin/rooms/${room.id}`
    const medium = other('medium', defaultCourse('medium', room.position))
    const long = DEFAULT_COURSES.long[1]
    // a course for another track: the room's own, or the one set with it
    expect(await owner.post(path, { course: medium })).toMatchObject({ status: 400, json: { error: courseError(medium, 'short') } })
    expect(await owner.post(path, { track: 'medium', course: room.course })).toMatchObject({ status: 400, json: { error: courseError(room.course, 'medium') } })
    expect(await store.room(room.id)).toMatchObject({ track: 'short', course: room.course, ...RECORD })
    expect((await owner.post(path, { track: 'medium', course: medium })).json.room).toMatchObject({ track: 'medium', course: medium })
    expect(await store.room(room.id)).toMatchObject({ track: 'medium', course: medium, ...NO_RECORD })
    // two admins at once: whichever saves first, the stored course fits the stored track
    await Promise.all([owner.post(path, { track: 'long' }), owner.post(path, { course: other('medium', medium) }), owner.post(path, { track: 'long', course: long })])
    const after = (await store.room(room.id))!
    expect(courseError(await stored(room.id), after.track)).toBeNull()
  })

  it('rooms from before courses get one on start, and lose their random-course record', async () => {
    const room = await recordRoom('long')
    const kept = await recordRoom('short') // has a course that isn't its default, and a record set on it
    const course = other('short', kept.course)
    await sql`update race_rooms set course = ${sql.json(course)} where id = ${kept.id}`
    await sql`update race_rooms set course = null where id = ${room.id}`
    await migrate(sql)
    expect(await stored(room.id)).toEqual(defaultCourse('long', room.position))
    expect(await store.room(room.id)).toMatchObject({ track: 'long', ...NO_RECORD })
    expect(await stored(kept.id)).toEqual(course)
    expect(await store.room(kept.id)).toMatchObject(RECORD)
    // the next start changes nothing
    await sql`update race_rooms set best_time_ms = 50000, best_ball = 'sol', best_round_id = 9 where id = ${room.id}`
    await migrate(sql)
    expect(await store.room(room.id)).toMatchObject({ best_time_ms: 50000, best_ball: 'sol', best_round_id: 9, jackpot: 55000 })
    // a track the game doesn't know, or a position below 1, can't stop the start
    await sql`update race_rooms set course = null, track = 'constructor', position = -4 where id = ${room.id}`
    await migrate(sql)
    const odd = (await store.room(room.id))!
    expect(await stored(room.id)).toEqual(defaultCourse(odd.track, -4))
  })

  it('a room saved with a pre-start-rule Short or Medium default runs the new default and loses its record once', async () => {
    for (const [track, old] of [['short', ['boost', 'pegs', 'slow']], ['medium', ['boost', 'wedges', 'slow', 'blocks', 'boost']]] as const) {
      const room = await recordRoom(track)
      expect(courseError(old, track)).not.toBeNull()
      const roundId = await store.createRound({
        room_id: room.id, number: 1, seed: 1, course: [...old], result: [], salt: 's', result_hash: 'h', rules: {}, opens_at: new Date(), closes_at: new Date(),
      })
      await sql`update race_rooms set course = ${sql.json([...old])}, best_round_id = ${roundId} where id = ${room.id}`
      expect((await store.room(room.id))!.course, track).toEqual(defaultCourse(track, room.position))
      expect((await store.clearOtherCourseRecords()).map((r) => r.id), track).toContain(room.id)
      expect(await store.room(room.id), track).toMatchObject(NO_RECORD)
      expect(await stored(room.id)).toEqual(old)
    }
  })

  it('a stored course that no longer fits reads as the default', async () => {
    const room = await recordRoom('short')
    const fallback = defaultCourse('short', room.position)
    for (const bad of [null, [], ['slow', 'gone', 'boost'], DEFAULT_COURSES.long[0], 'pegs', { a: 1 }, [{ toString: 1 }], [null]]) {
      await sql`update race_rooms set course = ${sql.json(bad as never)} where id = ${room.id}`
      expect((await store.room(room.id))!.course, JSON.stringify(bad)).toEqual(fallback)
      expect((await owner.get(`/api/admin/rooms/${room.id}`)).json.room, JSON.stringify(bad)).toMatchObject({ course: fallback, estimate: courseEstimate(fallback, 'short') })
    }
    // moving the room doesn't change the course it has been running
    const moved = (await store.updateRoom(room.id, { position: room.position + 3 }))!
    expect(moved).toMatchObject({ course: fallback, ...RECORD })
    expect(await stored(room.id)).toEqual(fallback)
  })

  it('clearing records set on another course waits for a save in progress, but not for long', async () => {
    const room = await recordRoom('short')
    const course = other('short', room.course)
    const id = await store.createRound({
      room_id: room.id, number: 1, seed: 1, course, result: [], salt: 's', result_hash: 'h', rules: {}, opens_at: new Date(), closes_at: new Date(),
    })
    await sql`update race_rooms set best_round_id = ${id} where id = ${room.id}`
    /** Clear while another connection has changed the room's course and not committed yet. */
    const clearDuring = async (ms: number, to: string[]) => {
      const admin = connect(url, { max: 1 })
      let clearing!: Promise<unknown>
      await admin.begin(async (tx) => {
        await tx`update race_rooms set course = ${tx.json(to)} where id = ${room.id}`
        clearing = store.clearOtherCourseRecords().then((rooms) => rooms.map((r) => r.id), (e: Error) => e.message)
        await Promise.race([clearing, new Promise((r) => setTimeout(r, ms))])
      })
      await admin.end()
      return clearing
    }
    // the save made the record's course the room's: it stays
    expect(await clearDuring(500, course)).not.toContain(room.id)
    expect(await store.room(room.id)).toMatchObject({ course, ...RECORD, best_round_id: id })
    // a lock that isn't let go can't hold up the engine's start
    expect(await clearDuring(8_000, room.course)).toMatch(/lock timeout/)
    expect(await store.room(room.id)).toMatchObject({ course: room.course, ...RECORD, best_round_id: id })
    // and nothing in the way: cleared, the jackpot stays
    expect((await store.clearOtherCourseRecords()).map((r) => r.id)).toContain(room.id)
    expect(await store.room(room.id)).toMatchObject({ course: room.course, ...NO_RECORD })
  })

  it('GET /api/admin/courses lists the pieces and tracks', async () => {
    const r = await owner.get('/api/admin/courses')
    expect(r.status).toBe(200)
    expect(r.json).toEqual({
      pieces: PIECES,
      tracks: [
        { id: 'short', name: 'Short', seconds: [15, 30], obstacles: 2, spirals: 0, boosts: 1 },
        { id: 'medium', name: 'Medium', seconds: [30, 45], obstacles: 3, spirals: 0, boosts: 2 },
        { id: 'long', name: 'Long', seconds: [45, 60], obstacles: 4, spirals: 0, boosts: 2 },
      ],
    })
  })

  it('the course check gives an estimate or the reason it is refused', async () => {
    const check = (q: string) => owner.get(`/api/admin/courses/check${q}`)
    const good = DEFAULT_COURSES.medium[0]
    expect(await check(`?track=medium&course=${good.join(',')}`)).toEqual({ status: 200, json: { error: null, estimate: courseEstimate(good, 'medium') } })
    expect(await check(`?track=short&course=${good.join(',')}`)).toEqual({ status: 200, json: { error: courseError(good, 'short'), estimate: null } })
    expect((await check('?track=short&course=slow,nope,boost')).json).toEqual({ error: 'Unknown course piece: nope', estimate: null })
    // an empty list is refused for its counts, not for an unknown piece
    for (const empty of ['&course=', '']) expect((await check(`?track=short${empty}`)).json).toEqual({ error: courseError([], 'short'), estimate: null })
    for (const track of ['?track=fast', '?track=constructor', '?track=__proto__', '?track=', '']) {
      expect((await check(`${track || '?'}&course=slow,pegs,boost`)).status, track).toBe(400)
    }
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
})

describe('pages', () => {
  it('/admin, /ball-race and any other page path serve the game page, like /', async () => {
    const dist = await mkdtemp(join(tmpdir(), 'ballrace-dist-'))
    await mkdir(dist, { recursive: true })
    await writeFile(join(dist, 'index.html'), '<title>GAME</title>')
    const server = createServer(createApp(async () => false, dist))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      for (const p of ['/', '/admin', '/admin/team', '/ball-race', '/ball-race?launch=x', '/anything']) {
        const r = await fetch(base + p)
        expect([r.status, await r.text()], p).toEqual([200, '<title>GAME</title>'])
      }
    } finally {
      server.close()
      await rm(dist, { recursive: true, force: true })
    }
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

describe('rate limit', () => {
  it('/api/status and /api/health are never rate limited', async () => {
    const limited = await startServer({ databaseUrl: url, rateLimitPerMinute: 1 })
    try {
      const c = client(limited.base)
      const codes: number[] = []
      for (let i = 0; i < 5; i++) codes.push((await c.get('/api/status')).status, (await c.get('/api/health')).status)
      expect(codes.filter((x) => x === 429)).toEqual([])
      expect([(await c.get('/api/admin/me')).status, (await c.get('/api/admin/me')).status]).toContain(429) // the limit is on
    } finally {
      await limited.close()
    }
  })

  it('a valid admin key is never rate limited', async () => {
    const limited = await startServer({ databaseUrl: url, adminServiceKey: KEY, rateLimitPerMinute: 2 })
    try {
      const get = (h: Record<string, string>) => client(limited.base).call('GET', '/api/admin/me', undefined, h)
      for (let i = 0; i < 5; i++) expect((await get(H('viewer'))).status).toBe(200)
      expect((await get(H('viewer', 'wrong'))).status).toBe(401) // a wrong key still counts as a normal caller
      expect([(await get(H('viewer', 'wrong'))).status, (await get(H('viewer', 'wrong'))).status]).toContain(429)
    } finally {
      await limited.close()
    }
  })
})
