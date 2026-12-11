import { afterAll, beforeAll, expect, it } from 'vitest'
import { hubOriginOf } from '../server/app.ts'
import { createPlatform } from '../server/platform-client.ts'
import { startFakePlatform, type FakePlatform } from './fake-platform.ts'
import { freshDatabase, startServer } from './helpers.ts'

let fake: FakePlatform
beforeAll(async () => {
  fake = await startFakePlatform()
})
afterAll(() => fake.close())

it('frames for the hub only in platform mode', async () => {
  expect(hubOriginOf('postgres://x', 'https://hub.example.com/', 'k'.repeat(32))).toBe('https://hub.example.com')
  expect(hubOriginOf(undefined, 'https://hub.example.com', 'k'.repeat(32))).toBeUndefined()
  const s = await startServer({ databaseUrl: await freshDatabase(), platform: fake }) // platform mode
  const page = await fetch(s.base + '/')
  expect(page.headers.get('content-security-policy')).toContain(`frame-ancestors 'self' ${new URL(fake.url).origin}`)
  expect(page.headers.get('x-frame-options')).toBeNull()
  expect(await (await fetch(s.base + '/api/status')).json()).toMatchObject({ platform: true, hub: fake.url })
  await s.close()
})

it('without the platform: status says so, no hub framing, health follows the database', async () => {
  const s = await startServer({ databaseUrl: await freshDatabase() }) // no platform
  expect(await (await fetch(s.base + '/api/status')).json()).toMatchObject({ platform: false, hub: null })
  expect((await fetch(s.base + '/')).headers.get('content-security-policy')).toMatch(/frame-ancestors 'self'$/)
  expect((await fetch(s.base + '/api/health')).status).toBe(200)
  const none = await startServer({}) // no database
  expect((await fetch(none.base + '/api/health')).status).toBe(503)
  expect((await fetch(none.base + '/api/status')).status).toBe(200)
  await s.close()
  await none.close()
})

it('platform client: idempotent moves, codes, lost replies are unreachable', async () => {
  const p = createPlatform({ url: fake.url, key: fake.key })
  const id = fake.addPlayer('Ann', 1000)
  expect(await p.debit({ playerId: id, txId: 'slip:a', amount: 300, ref: 'bet 1' })).toEqual({ balance_after: 700, duplicate: false })
  expect((await p.debit({ playerId: id, txId: 'slip:a', amount: 300, ref: 'bet 1' })).duplicate).toBe(true)
  await expect(p.debit({ playerId: id, txId: 'slip:a', amount: 301, ref: 'bet 1' })).rejects.toMatchObject({ code: 'tx_conflict' })
  await expect(p.debit({ playerId: id, txId: 'slip:b', amount: 5000, ref: 'bet 2' })).rejects.toMatchObject({ code: 'insufficient_balance' })
  fake.failNext(1, 'lost-reply')
  await expect(p.credit({ playerId: id, txId: 'win:c', amount: 100, ref: 'win 1' })).rejects.toMatchObject({ code: 'unreachable' })
  expect(fake.balance(id)).toBe(800) // the credit happened; only the reply was lost
  expect((await p.credit({ playerId: id, txId: 'win:c', amount: 100, ref: 'win 1' })).duplicate).toBe(true)
  expect(await p.redeem(fake.launch(id))).toMatchObject({ player: { id, name: 'Ann' }, balance: 800 })
  await expect(p.redeem('nope')).rejects.toMatchObject({ code: 'bad_launch' })
  await expect(createPlatform({ url: fake.url, key: 'x'.repeat(32) }).player(id)).rejects.toMatchObject({ code: 'bad_game_key' })
})
