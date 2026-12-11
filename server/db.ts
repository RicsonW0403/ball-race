// Postgres connection and tables. Every table starts with race_, so the game can share a
// database with anything else. Tables are created on start (create ... if not exists).

import postgres from 'postgres'
import { COURSE_VERSION, defaultCourse } from './courses.ts'
import { isTrack, trackForPosition } from './rules.ts'

/** The Long defaults before the smoother races (course version 2): the last ones, and the older ones before Long
 *  courses started with an obstacle (from 40c8d71 to 1aaabd7). */
const OLD_LONG_DEFAULTS = [
  ['bridge', 'rods', 'boost', 'spiral', 'slow', 'blocks', 'boost'],
  ['pegs', 'boost', 'wedges', 'boost', 'slalom', 'spiral', 'slow'],
  ['rods', 'boost', 'jar', 'slow', 'snake', 'boost', 'spiral'],
  ['bridge', 'boost', 'slalom', 'wedges', 'slow', 'spiral', 'boost'],
  ['slow', 'spiral', 'blocks', 'slalom', 'boost', 'pegs', 'boost'],
  ['slow', 'blocks', 'boost', 'snake', 'spiral', 'boost', 'rods'],
]

export type Sql = postgres.Sql
/** A connection or the handle of the transaction a query must run in. */
export type Tx = postgres.Sql | postgres.TransactionSql

/**
 * The connection string to use: the direct one when both are set. `neon env pull` / `neon deploy`
 * write DATABASE_URL (pooled, "-pooler" host) and DATABASE_URL_UNPOOLED (direct). This is one
 * long-running server with a small pool, and the room engine holds a session-level lock and
 * creates tables on start, which a transaction pooler (PgBouncer) would break.
 */
export function databaseUrl(env: Record<string, string | undefined> = process.env): string | undefined {
  return env.DATABASE_URL_UNPOOLED || env.DATABASE_URL || undefined
}

/**
 * Use a direct connection string (Neon: the host without "-pooler"): the room engine holds a
 * session-level lock that a transaction pooler would break.
 */
export function connect(url: string, opts: { max?: number } = {}): Sql {
  const local = /@(localhost|127\.0\.0\.1|db|postgres)(:\d+)?\//.test(url)
  return postgres(url, {
    max: opts.max ?? 10,
    connect_timeout: 15,
    // TLS for hosted databases (Neon requires it): the URL's sslmode if it has one, else required; off locally.
    // The key must be left out to use the URL's sslmode: postgres.js takes any `ssl` key, even undefined,
    // over the URL (and undefined means no TLS, which Neon refuses).
    ...(/sslmode=/.test(url) && !local ? {} : { ssl: local || /sslmode=disable/.test(url) ? false : ('require' as const) }),
    onnotice: () => {},
    // bigint columns, counts and sums come back as numbers (all well below 2^53) instead of strings
    types: {
      bigint: { to: 20, from: [20], serialize: (x: number) => String(x), parse: (x: string) => Number(x) },
    },
  })
}

export async function migrate(sql: Sql) {
  // Two server instances starting together must not create the same table at the same time.
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('race_schema'))`
    // The old all-in-one database (guests, balances, a ledger) is not migrated: this game runs on a fresh one.
    const [old] = await tx`select to_regclass('race_ledger') as t`
    if (old.t) throw new Error('This is the old all-in-one ballrace database (race_ledger exists); plan 3 runs on a fresh database. If the old code ever started on this database, drop every race_* table (or recreate the database) before deploying')
    // Players come from the hub (the platform): their id and name, never a balance.
    await tx`
      create table if not exists race_players (
        id uuid primary key,
        name text not null,
        created_at timestamptz not null default now(),
        last_seen_at timestamptz not null default now()
      )`
    await tx`
      create table if not exists race_logins (
        token_hash text primary key,
        player_id uuid not null references race_players(id) on delete cascade,
        created_at timestamptz not null default now(),
        expires_at timestamptz not null
      )`
    await tx`create index if not exists race_logins_player on race_logins (player_id)`
    await tx`
      create table if not exists race_rooms (
        id serial primary key,
        name text not null,
        position integer not null default 0,
        enabled boolean not null default true,
        overrides jsonb not null default '{}',
        jackpot bigint not null default 0,
        best_time_ms integer,
        best_ball text,
        best_round_id bigint,
        rounds_played integer not null default 0,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      )`
    // The track the room runs (rules.ts TRACKS). Rooms from before tracks take turns by position, and their
    // Best Run record is cleared: it was set on the old course, so it doesn't compare (the jackpot stays).
    await tx`alter table race_rooms add column if not exists track text`
    await tx`
      update race_rooms set track = (array['short', 'medium', 'long'])[(((position - 1) % 3) + 3) % 3 + 1],
        best_time_ms = null, best_ball = null, best_round_id = null
      where track is null`
    // The course the room runs (courses.ts). Rooms from before courses get their track's default, and their
    // Best Run record is cleared: it was set on random courses (the jackpot stays). An older server may still be
    // playing and save such a record after this: the engine clears those when it starts.
    await tx`alter table race_rooms add column if not exists course jsonb`
    const without = await tx<{ id: number; position: number; track: string }[]>`select id, position, track from race_rooms where course is null`
    for (const r of without) {
      await tx`
        update race_rooms set course = ${tx.json(defaultCourse(isTrack(r.track) ? r.track : trackForPosition(r.position), r.position))},
          best_time_ms = null, best_ball = null, best_round_id = null
        where id = ${r.id} and course is null`
    }
    await tx`
      create table if not exists race_rounds (
        id bigserial primary key,
        room_id integer not null references race_rooms(id) on delete cascade,
        number integer not null,
        phase text not null default 'betting',
        seed bigint not null,
        course jsonb not null,
        result jsonb not null,
        salt text not null,
        result_hash text not null,
        rules jsonb not null,
        opens_at timestamptz not null,
        closes_at timestamptz not null,
        race_starts_at timestamptz,
        ends_at timestamptz,
        duration_ms integer,
        times jsonb,
        total_staked bigint not null default 0,
        total_returned bigint not null default 0,
        jackpot_added bigint not null default 0,
        jackpot_paid bigint not null default 0,
        settled_at timestamptz,
        ref text unique not null default replace(gen_random_uuid()::text, '-', '')
      )`
    await tx`create index if not exists race_rounds_room on race_rounds (room_id, number desc)`
    await tx`create index if not exists race_rounds_open on race_rounds (phase) where phase in ('betting', 'closed', 'racing')`
    // The version of the courses' geometry (courses.ts COURSE_VERSION) a room's record was kept for, and a round ran
    // on. A round from an older server has none: race_rounds.course_version has no default, only createRound sets it.
    await tx`alter table race_rooms add column if not exists course_version integer`
    await tx`alter table race_rounds add column if not exists course_version integer`
    // Long rooms still on a default from before the smoother races (each had a Spiral Drop, which Long no longer
    // takes) get the default the room would start with now, which is what they already run (roomOf). A course of
    // the room's own stays, and still reads as the default with its reason. Once moved, a room no longer matches.
    for (const old of OLD_LONG_DEFAULTS) {
      const rooms = await tx<{ id: number; position: number; track: string }[]>`
        select id, position, track from race_rooms where course = ${tx.json(old)}`
      for (const r of rooms) {
        if ((isTrack(r.track) ? r.track : trackForPosition(r.position)) !== 'long') continue
        await tx`update race_rooms set course = ${tx.json(defaultCourse('long', r.position))} where id = ${r.id} and course = ${tx.json(old)}`
      }
    }
    // Rooms whose record was kept before the courses' current version lose it, once: it was set on the old geometry,
    // so it doesn't compare (the jackpot stays). Then they are on this version, and so is every room added from
    // now on. An older server may still be playing and save such a record after this: the engine clears those
    // when it starts, by the version of the record's round (clearOtherCourseRecords).
    await tx`
      update race_rooms set best_time_ms = null, best_ball = null, best_round_id = null, course_version = ${COURSE_VERSION}
      where course_version is null or course_version < ${COURSE_VERSION}`
    await tx.unsafe(`alter table race_rooms alter column course_version set default ${Number(COURSE_VERSION)}`)
    await tx`
      create table if not exists race_bets (
        id bigserial primary key,
        round_id bigint not null references race_rounds(id) on delete cascade,
        room_id integer not null,
        player_id uuid not null references race_players(id) on delete cascade,
        ball text not null,
        amount bigint not null,
        payout bigint not null default 0,
        place integer,
        status text not null default 'open',
        created_at timestamptz not null default now(),
        ref text unique not null default replace(gen_random_uuid()::text, '-', ''),
        unique (round_id, player_id, ball)
      )`
    await tx`create index if not exists race_bets_player on race_bets (player_id, id desc)`
    // A confirmed bet slip: the debit is `slip:<ref>` on the platform. A player's retried Confirm carries the same key.
    await tx`
      create table if not exists race_stakes (
        id bigserial primary key,
        ref text unique not null default replace(gen_random_uuid()::text, '-', ''),
        key text not null,
        round_id bigint not null references race_rounds(id) on delete cascade,
        room_id integer not null,
        player_id uuid not null references race_players(id) on delete cascade,
        bets jsonb not null,
        total bigint not null check (total > 0),
        status text not null default 'debiting',
        created_at timestamptz not null default now(),
        confirmed_at timestamptz,
        unique (player_id, key)
      )`
    await tx`alter table race_stakes add column if not exists attempts integer not null default 0`
    await tx`alter table race_stakes add column if not exists last_error text`
    await tx`create index if not exists race_stakes_round on race_stakes (round_id)`
    // Money owed to a player (win, jackpot, refund, void), paid to the platform by a sweep under `tx_id`.
    await tx`
      create table if not exists race_payouts (
        id bigserial primary key,
        tx_id text unique not null,
        player_id uuid,
        round_id bigint,
        kind text not null,
        amount bigint not null check (amount > 0),
        ref text not null,
        status text not null default 'pending',
        attempts integer not null default 0,
        last_error text,
        created_at timestamptz not null default now(),
        paid_at timestamptz
      )`
    await tx`create index if not exists race_payouts_pending on race_payouts (id) where status = 'pending'`
    await tx`
      create table if not exists race_config_revisions (
        id bigserial primary key,
        rules jsonb not null,
        note text not null default '',
        admin_id integer,
        admin_email text,
        created_at timestamptz not null default now()
      )`
    await tx`
      create table if not exists race_admin_log (
        id bigserial primary key,
        admin_id integer,
        admin_email text,
        action text not null,
        target text,
        detail jsonb,
        created_at timestamptz not null default now()
      )`
  })
}
