import { afterAll, beforeAll, expect, it } from 'vitest'
import { connect, migrate } from '../server/db.ts'
import { startFakePlatform, type FakePlatform } from './fake-platform.ts'
import { freshDatabase, startServer } from './helpers.ts'

let fake: FakePlatform
let s: Awaited<ReturnType<typeof startServer>>
beforeAll(async () => {
  fake = await startFakePlatform()
  s = await startServer({ databaseUrl: await freshDatabase(), platform: fake })
})
afterAll(async () => {
  await s.close()
  await fake.close()
})

const post = (base: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
const get = (base: string, path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers })

it('launch token → session → me, with the platform balance', async () => {
  const id = fake.addPlayer('Ann', 2500)
  const r = await post(s.base, '/api/session', { launch: fake.launch(id) })
  expect(r.status).toBe(200)
  const { token, player, balance } = await r.json()
  expect(player).toEqual({ id, name: 'Ann' }); expect(balance).toBe(2500); expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(await (await get(s.base, '/api/game/me', { 'x-session-token': token })).json()).toEqual({ player: { id, name: 'Ann' }, balance: 2500 })
})
it('used, unknown or another game\'s launch token is 404 bad_launch', async () => {
  const t = fake.launch(fake.addPlayer('Bo', 0))
  await post(s.base, '/api/session', { launch: t })
  const again = await post(s.base, '/api/session', { launch: t })
  expect(again.status).toBe(404); expect((await again.json()).code).toBe('bad_launch')
})
it('older session is 401 no_session after a new launch', async () => {
  const id = fake.addPlayer('Cy', 0)
  const a = (await (await post(s.base, '/api/session', { launch: fake.launch(id) })).json()).token
  await post(s.base, '/api/session', { launch: fake.launch(id) })
  const r = await get(s.base, '/api/game/me', { 'x-session-token': a })
  expect(r.status).toBe(401); expect((await r.json()).code).toBe('no_session')
})
it('platform unreachable: session 502 unreachable; me answers balance null', async () => {
  const id = fake.addPlayer('Di', 700)
  const token = (await (await post(s.base, '/api/session', { launch: fake.launch(id) })).json()).token
  fake.failNext(1, 'down')
  const r = await post(s.base, '/api/session', { launch: fake.launch(id) })
  expect(r.status).toBe(502); expect((await r.json()).code).toBe('unreachable')
  fake.failNext(1, 'down')
  expect(await (await get(s.base, '/api/game/me', { 'x-session-token': token })).json()).toEqual({ player: { id, name: 'Di' }, balance: null })
})
it('refuses the old all-in-one database', async () => {
  const url = await freshDatabase(); const sql = connect(url)
  await sql`create table race_ledger (id int)`
  await expect(migrate(sql)).rejects.toThrow(/old all-in-one ballrace database.*drop every race_\* table/s)
  await sql.end()
})
it('/me answers within about 4 s with balance null when the platform hangs', async () => {
  const id = fake.addPlayer('Hang', 700)
  const { token } = await (await post(s.base, '/api/session', { launch: fake.launch(id) })).json()
  let release!: () => void
  fake.holdNextRead(new Promise<void>((r) => (release = r)))
  const t0 = Date.now()
  const r = await get(s.base, '/api/game/me', { 'x-session-token': token })
  const took = Date.now() - t0
  release()
  expect(await r.json()).toEqual({ player: { id, name: 'Hang' }, balance: null })
  expect(took).toBeLessThan(4000)
})
it('database without the platform: game false and player routes 503 no_platform', async () => {
  const d = await startServer({ databaseUrl: await freshDatabase() })
  expect(await (await fetch(d.base + '/api/status')).json()).toMatchObject({ platform: false, game: false })
  const r = await fetch(d.base + '/api/game/rooms')
  expect(r.status).toBe(503); expect((await r.json()).code).toBe('no_platform')
  const q = await post(d.base, '/api/session', { launch: 'x' })
  expect(q.status).toBe(503); expect((await q.json()).code).toBe('no_platform')
  await d.close()
})
it('there are no guest or account routes any more', async () => {
  for (const p of ['/api/game/players', '/api/game/account']) expect((await post(s.base, p, {})).status).toBe(404)
})
it('the schema has the stake and payout tables and no balances', async () => {
  const sql = connect(await freshDatabase())
  await migrate(sql); await migrate(sql)
  const cols = async (t: string) => (await sql`select column_name from information_schema.columns where table_name = ${t}`).map((r) => r.column_name as string)
  expect(await cols('race_players')).not.toContain('balance')
  expect(await cols('race_stakes')).toEqual(expect.arrayContaining(['ref', 'key', 'bets', 'total', 'status', 'confirmed_at']))
  expect(await cols('race_payouts')).toEqual(expect.arrayContaining(['tx_id', 'kind', 'amount', 'attempts', 'paid_at']))
  expect(await cols('race_rounds')).toContain('ref'); expect(await cols('race_bets')).toContain('ref')
  expect(await cols('race_ledger')).toEqual([]); expect(await cols('race_admins')).toEqual([])
  await sql.end()
})
