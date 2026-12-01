// A local Postgres for development, nothing to install: `npm run db`, then in another terminal
// put the printed DATABASE_URL in .env and run `npm run dev`. Data is kept in .pg-data/.
// Stop it with Ctrl+C.

import EmbeddedPostgres from 'embedded-postgres'
import postgres from 'postgres'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const port = Number(process.env.PG_PORT ?? 54329)
const dir = join(root, '.pg-data')
const pg = new EmbeddedPostgres({ databaseDir: dir, port, user: 'race', password: 'race', persistent: true, onLog: () => {} })

if (!existsSync(join(dir, 'PG_VERSION'))) await pg.initialise()
await pg.start()
const admin = postgres(`postgres://race:race@localhost:${port}/postgres`, { onnotice: () => {} })
const [exists] = await admin`select 1 from pg_database where datname = 'race'`
if (!exists) await admin`create database race`
await admin.end()

console.log(`Postgres is running. Put this in .env:\n\nDATABASE_URL=postgres://race:race@localhost:${port}/race\n\nCtrl+C stops it.`)

const stop = async () => {
  await pg.stop()
  process.exit(0)
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
