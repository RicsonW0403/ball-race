// Admin accounts from the command line, for the first owner or when nobody can sign in.
// Uses DATABASE_URL_UNPOOLED or DATABASE_URL from .env (or the environment).
// Admins sign in with Neon Auth: adding an email here lets whoever verifies that email with
// Neon Auth sign in to /admin with the given role.
//
//   npm run admin -- list
//   npm run admin -- add you@example.com [owner|admin|viewer] [name]
//   npm run admin -- enable you@example.com                             turns a disabled account back on
//
// Set PUBLIC_URL (e.g. https://your-app.onrender.com) to print the full sign-in address.

import { join, resolve } from 'node:path'
import { createAdmins } from '../server/admins.ts'
import { connect, databaseUrl, migrate } from '../server/db.ts'
import { createStore } from '../server/store.ts'

const root = resolve(import.meta.dirname, '..')
try {
  process.loadEnvFile(join(root, '.env'))
} catch {
  // optional
}
const url = databaseUrl()
if (!url) {
  console.error('DATABASE_URL is not set (in .env or the environment).')
  process.exit(1)
}

const [cmd, email, ...rest] = process.argv.slice(2)
const base = (process.env.PUBLIC_URL ?? 'http://localhost:8787').replace(/\/$/, '')
const sql = connect(url, { max: 2 })
const cli = { id: 0, email: 'command line' }

try {
  await migrate(sql)
  const admins = createAdmins(sql)
  const store = createStore(sql)
  if (cmd === 'list') {
    for (const a of await admins.list()) {
      console.log(`${a.email.padEnd(32)} ${a.role.padEnd(7)} ${a.disabled ? 'disabled' : a.active ? 'active' : 'not signed in yet'}`)
    }
  } else if (cmd === 'add' && email) {
    const role = rest[0] ?? 'owner'
    const admin = await admins.invite(email, rest.slice(1).join(' '), role)
    await store.log(cli, 'team.add', admin.email, { role: admin.role })
    console.log(`Added ${admin.email} (${admin.role}). They sign in at ${base}/admin with a Neon Auth account for this email (create one there and verify the email).`)
  } else if (cmd === 'enable' && email) {
    const admin = await admins.byEmail(email)
    if (!admin) throw new Error(`No admin with email ${email}`)
    await admins.update(admin.id, { disabled: false })
    await store.log(cli, 'team.update', admin.email, { disabled: { from: admin.disabled, to: false } })
    console.log(`${admin.email} is enabled.`)
  } else {
    console.log('Usage: npm run admin -- list | add <email> [owner|admin|viewer] [name] | enable <email>')
    process.exitCode = 1
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await sql.end({ timeout: 5 })
}
