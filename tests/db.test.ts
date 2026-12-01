// Connection settings: which URL is used, and TLS (Neon refuses connections without it).

import { describe, expect, it } from 'vitest'
import { connect, databaseUrl } from '../server/db.ts'

describe('connection', () => {
  it('prefers the direct URL that neon env pull writes next to the pooled one', () => {
    expect(databaseUrl({ DATABASE_URL: 'pooled', DATABASE_URL_UNPOOLED: 'direct' })).toBe('direct')
    expect(databaseUrl({ DATABASE_URL: 'pooled' })).toBe('pooled')
    expect(databaseUrl({})).toBeUndefined()
  })

  it("keeps TLS on for a hosted URL with sslmode (postgres.js takes any ssl key over the URL's)", async () => {
    const ssl = (url: string) => {
      const sql = connect(url)
      const v = sql.options.ssl
      void sql.end()
      return v
    }
    expect(ssl('postgresql://u:p@ep-x.aws.neon.tech/db?sslmode=require&channel_binding=require')).toBe('require')
    expect(ssl('postgresql://u:p@ep-x.aws.neon.tech/db?sslmode=verify-full')).toBe('verify-full')
    expect(ssl('postgresql://u:p@ep-x.aws.neon.tech/db')).toBe('require')
    expect(ssl('postgresql://u:p@localhost:5432/db')).toBe(false)
    expect(ssl('postgresql://u:p@db.example.com/db?sslmode=disable')).toBe(false)
  })
})
