// Starts a throwaway Postgres (embedded-postgres, no install needed) for the test run. Each
// test file creates its own database on it, so files can't see each other's data. Tests never
// read DATABASE_URL, so they can't touch a real database.

import EmbeddedPostgres from 'embedded-postgres'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  export interface ProvidedContext {
    pgUrl: string
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number }
      s.close(() => resolve(port))
    })
  })
}

export default async function setup(project: TestProject) {
  const dir = await mkdtemp(join(tmpdir(), 'ballrace-pg-'))
  const port = await freePort()
  const pg = new EmbeddedPostgres({ databaseDir: dir, port, user: 'test', password: 'test', persistent: false, onLog: () => {} })
  await pg.initialise()
  await pg.start()
  project.provide('pgUrl', `postgres://test:test@localhost:${port}`)
  return async () => {
    await pg.stop()
    await rm(dir, { recursive: true, force: true })
  }
}
