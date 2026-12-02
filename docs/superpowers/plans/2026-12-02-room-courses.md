# Room Courses, Narrow Zones and Jackpot by Stake Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admins list the course pieces and set each room's course sequence, which the room then always runs; slow zones and boost pads cover a third of the track's width; the Best Run jackpot is shared by stake; and the race screen shows the player's Correct result picks.

**Architecture:** A pure module `server/courses.ts` (no imports; used by the server, the simulation and the admin API) owns the pieces, their dimensions, the tracks and the check that a course suits a track. Each room stores its course; the engine only redraws the *seed* until the race fits the track's time window. The Medusa admin forwards two new calls to the game, as it does today.

**Tech Stack:** Game `~/orca/projects/ballrace`: Node 24 TypeScript, postgres.js, vitest with embedded Postgres, three.js + cannon-es, plain-JS client (Vite). Admin `~/orca/projects/games-admin`: Medusa 2.23.1, Jest.

**Spec:** The user's request and tester screenshots of 2026-12-02, restated in full:
1. Admin: list all obstacle courses; edit the course sequence of each room. Rooms no longer draw a random sequence; they follow the one set in the admin.
2. Slow zones and boost pads are about 1/3 of the track's width, so every marble has a chance of crossing one, never certainty.
3. Race screen, right of the standings: a column with the order the player bet on in Correct result, with a red background, the colour of a Single bet's row.
4. A note on Correct result that it does not win the jackpot.
5. The jackpot is shared among Single bets on the winner in proportion to stake: share = stake ÷ total winning stake (10 and 90 → 10% and 90%).
6. The course rules give an estimated end time.
7. (Added during the work, 2026-12-02.) The race timer and the finish times in the standings rows show 2 decimal places.
8. (Added during the work, 2026-12-02.) "还有要bet record哦 买过的球第几名和输赢多少要有记录, user portal": players see a record of their bets: the marbles bought, where each finished, and how much each round won or lost.

User decision: admins **choose and reorder**. The track fixes how many pieces: Short 1 obstacle + 1 slow zone + 1 boost pad, Medium 2 + 1 + 2, Long 4 (one a Spiral Drop) + 1 + 2; two zones are never side by side; a course that can't finish in its track's time is refused.

Decisions made here:
- A room without a course takes a default, tested one for its track; changing a room's track resets its course to that track's default.
- Changing a course clears the room's Best Run record (the jackpot stays), as changing a track does today. On the first start after this deploys every room's record is cleared once: it was set on random courses.
- Each obstacle is used at most once per course.
- The estimated end time is when the **last** marble finishes, shown to admins as a range (`About 41 s (39–43 s)`). It is computed, not simulated, so it is instant; players don't see it.
- Each round places each zone's strip at its own random spot across the track (from the round's seed, so server and players agree).
- Red standings rows and stars mark Single bets only. Sequences show in the new columns, the three biggest stakes at most.

## Global Constraints

- New branch `room-courses` in each repo, from `neon-rooms-auth` (game) and `master` (admin). Commit locally. **Never push or merge: both base branches deploy to live services.**
- Money is integer cents; `pool × stake` can exceed 2^53, so compute shares with `BigInt`.
- Copy, verbatim: `Correct result bets don't win the Best Run jackpot`, `Each obstacle can be used once`, `Slow zones and boost pads can't be side by side`.
- The zone strip is `TRACK_W / 3` wide and stays fully inside the walls.
- Rollout order (README): game first, then the admin. A game older than this answers 404 to the admin's new calls.
- Game style: single quotes, no semicolons in `server/`; match surrounding style in `src/`. Admin style: double quotes, no semicolons, no emojis, no disabled lint rules.
- Never print or edit `.env`. Never stop the user's dev server on 5173. No database commands against a real database.

Measured for this plan with a random strip position, 8 seeds per sequence: Short all 16 sequences fit 9–10 of 10; Medium's bad ones (0–3 of 8) all have a course length of 71 or more; Long fits badly below 75. Marbles crossing a strip: Short 40%, Medium 31%, Long 34%. Hence the length limits in Task 2.

Estimate, fitted on the allowed courses (16 Short, 119 Medium, 63 Long) and checked on courses left out of the fit: a course's average end is within 1.0 s (Short, Medium) or 1.6 s (Long) nine times in ten. A single race ends within 2.1 / 2.3 / 3.2 s of the estimate nine times in ten (worst 4.8 / 5.9 / 6.3), since rounds on one course vary. Hence ±2 / ±2 / ±3 s.

## Review Focus

0. A player opens the bet record while a round is betting or racing: it must not contain that round's finishing order, places or times (they are stored before the race). (Task 7)
1. A room's track or course changes while its next race is already prepared, or mid-round: the round being played is unaffected, the next one uses the new course, and an old-course finish can't set a Best Run record. (Task 3)
2. A stored course that is no longer valid (hand-edited database, a future rule change): the room runs its track's default instead of failing. (Task 3)
3. Jackpot shares never add up to more than the pool, whatever the stakes; the remainder stays in the room. (Task 4)
4. A player with Single bets and several sequences on a 390 px phone: the columns don't cover the standings or push the timer off screen. (Task 5)
5. An admin saves a track and a course together, or a course for a different track: judged against the new track. (Task 3)

---

### Task 1: Narrow zones

**Files:** Modify `src/track.js` (`zone`, `paceAt`, `zoneTex`, `zoneSign`); Test `tests/tracks.test.ts`

**Interfaces:** Produces `ZONE_W = TRACK_W / 3` (exported) and `paceZones` entries `{ seg, z0, z1, x, w, mult }`, `x` the strip's centre across the track.

- [ ] **Step 1: Failing tests** in `tests/tracks.test.ts`, building `new RaceSim({ seed, order: ['boost', 'pegs', 'slow'], track: 'short' }).course`:
  - `a zone is a third of the track wide, inside the walls`: for seeds 1 to 20, each zone's `w` is `TRACK_W / 3` and `Math.abs(x) + w / 2 <= TRACK_W / 2`
  - `it only acts on marbles over its strip`: `paceAt` at the strip centre (board height, middle of its length) equals its multiplier; at `x + w / 2 + 0.05` or `x - w / 2 - 0.05`, where that is inside the walls, it is 1
  - `the strip moves from round to round, and the same seed puts it in the same place`
- [ ] **Step 2: Run** `npx vitest run tests/tracks.test.ts` → FAIL.
- [ ] **Step 3: Implement.** `x = this.rnd(-1, 1) * (TRACK_W - ZONE_W) / 2`; the mesh and texture use `ZONE_W`; `paceAt` compares `local.x` with the strip. The sign board is `ZONE_W` wide above the strip; the two posts stay at the walls, joined by a thin beam.
- [ ] **Step 4: Measure** (scratch script, not committed; 30 drawn courses per track): 20% to 60% of marbles cross each strip on every track. If not, stop and report the numbers.
- [ ] **Step 5: Look** at a race in each zone at 420×800: the strip and sign are readable.
- [ ] **Step 6: Run** the suite → PASS. **Commit** `Zones are a third of the track wide`

---

### Task 2: Course pieces, tracks and the course check

**Files:** Create `server/courses.ts`, `tests/courses.test.ts`; Modify `src/track.js` (import `DIMS`, `layout`, `courseRun`, obstacle names), `src/sim/core.js` (re-export `TRACKS`), `tests/tracks.test.ts` (imports)

**Interfaces — produces (`server/courses.ts`, no imports):**
- `PIECES: { id: string; name: string; kind: 'obstacle' | 'zone'; detail: string }[]` (the 9 obstacles, then `slow`, `boost`; names match `MODULE_INFO`)
- `OBSTACLES`, `DIMS`, `layout(order, nLevels)`, `courseRun(order, nLevels)`, `TRACKS` (moved unchanged except: Medium gains `run: [0, 70]`, Long's `run` becomes `[75, 86]`). `src/track.js` and `src/sim/core.js` re-export what they export today.
- `courseError(course: unknown, track: string): string | null`
- `DEFAULT_COURSES: Record<string, string[][]>` and `defaultCourse(track: string, position: number): string[]` (`DEFAULT_COURSES[track][Math.floor((position - 1) / 3) % 3]`, safe for any integer position)

- `courseEstimate(course: string[], track: string): { end: number; from: number; to: number }` (whole seconds; for a valid course): `end = base + perLength × courseRun + Σ piece seconds`, `from`/`to` = `end ∓ range`, kept inside the track's window. Weights, refitted in Step 6:

| Track | base | perLength | range | wedges | pegs | slalom | blocks | bridge | snake | jar | rods |
|---|---|---|---|---|---|---|---|---|---|---|---|
| short | 0.19 | 0.6581 | 2 | -0.70 | 2.07 | 2.12 | -0.09 | -1.06 | -0.21 | -0.10 | -1.84 |
| medium | 10.18 | 0.3785 | 2 | 2.02 | 3.96 | 4.67 | 2.05 | 2.00 | 2.05 | 1.90 | 1.71 |
| long | 11.38 | 0.3889 | 3 | 4.15 | 5.49 | 6.31 | 3.80 | 3.97 | 3.99 | 3.33 | 3.11 |

(`spiral` is in every Long course, so it is part of the base.)

`DEFAULT_COURSES`:
- short: `boost,pegs,slow` · `slow,jar,boost` · `slow,wedges,boost`
- medium: `boost,wedges,slow,blocks,boost` · `boost,pegs,boost,bridge,slow` · `slow,bridge,boost,jar,boost`
- long: `bridge,boost,slalom,wedges,slow,spiral,boost` · `slow,spiral,blocks,slalom,boost,pegs,boost` · `slow,blocks,boost,snake,spiral,boost,rods`

`courseError` messages, checked in this order: `A course is a list of pieces`; `Unknown course piece: <id>`; `Slow zones and boost pads can't be side by side`; `Each obstacle can be used once`; `<Track> takes <n> obstacle(s)<, one of them a Spiral Drop | , none of them a Spiral Drop>, 1 slow zone and <n> boost pad(s)`; `Too long for <Track>: its races would run past <max> s. Use shorter obstacles or another order`; `Too short for <Track>: its races would finish before <min> s. Use longer obstacles or another order`.

- [ ] **Step 1: Failing tests** (`tests/courses.test.ts`):

```ts
it('accepts every default course for its own track only', () => {
  for (const [track, list] of Object.entries(DEFAULT_COURSES)) for (const c of list) {
    expect(courseError(c, track)).toBeNull()
    for (const other of Object.keys(DEFAULT_COURSES)) if (other !== track) expect(courseError(c, other)).not.toBeNull()
  }
})
it('says what is wrong with a course', () => {
  const e = (c: unknown, t = 'short') => courseError(c, t)
  expect(e('pegs')).toBe('A course is a list of pieces')
  expect(e(['slow', 'nope', 'boost'])).toBe('Unknown course piece: nope')
  expect(e(['slow', 'boost', 'pegs'])).toBe("Slow zones and boost pads can't be side by side")
  expect(e(['slow', 'pegs', 'boost', 'pegs', 'boost'], 'medium')).toBe('Each obstacle can be used once')
  expect(e(['slow', 'pegs', 'jar', 'boost'])).toBe('Short takes 1 obstacle, none of them a Spiral Drop, 1 slow zone and 1 boost pad')
  expect(e(['slow', 'spiral', 'boost'])).toBe('Short takes 1 obstacle, none of them a Spiral Drop, 1 slow zone and 1 boost pad')
  expect(e(['bridge', 'boost', 'slalom', 'wedges', 'slow', 'jar', 'boost'], 'long')).toBe('Long takes 4 obstacles, one of them a Spiral Drop, 1 slow zone and 2 boost pads')
  expect(e(['boost', 'slalom', 'slow', 'rods', 'boost'], 'medium')).toBe('Too long for Medium: its races would run past 45 s. Use shorter obstacles or another order')
  expect(e(['boost', 'spiral', 'boost', 'pegs', 'slow', 'wedges', 'bridge'], 'long')).toBe('Too short for Long: its races would finish before 45 s. Use longer obstacles or another order')
})
it('rotates defaults by position, for any position', () => {
  expect([1, 4, 7, 10].map((p) => defaultCourse('short', p))).toEqual([...DEFAULT_COURSES.short, DEFAULT_COURSES.short[0]])
  expect(defaultCourse('long', -2)).toEqual(expect.any(Array))
})
it('estimates the end inside the track window', () => {
  for (const [track, list] of Object.entries(DEFAULT_COURSES)) for (const c of list) {
    const { end, from, to } = courseEstimate(c, track), [lo, hi] = TRACKS[track].seconds
    expect(from <= end && end <= to && from >= lo && to <= hi).toBe(true)
    expect([end, from, to].every(Number.isInteger)).toBe(true)
  }
})
it('a slower obstacle gives a later end', () => {
  expect(courseEstimate(['slow', 'slalom', 'boost'], 'short').end).toBeGreaterThan(courseEstimate(['slow', 'bridge', 'boost'], 'short').end)
})
it('piece names match the race commentary', () => { for (const p of PIECES) expect(MODULE_INFO[p.id].name).toBe(p.name) })
```

- [ ] **Step 2: Run** `npx vitest run tests/courses.test.ts` → FAIL. **Step 3: Implement.** `detail` is the piece's one-sentence description from the README's module table, shortened. **Step 4: Run** the suite, `npx tsc --noEmit` and `npm run build` → PASS.
- [ ] **Step 5: Measure** each default course with 24 seeds through the real simulation: at least 16 of 24 fit each. If one misses, replace it with another that passes and report it.
- [ ] **Step 6: Estimate tool.** Commit `tools/course-estimate.mjs [--fit]` (Node only, no browser): 20 random allowed courses per track, 8 seeds each, prints the estimate's average and worst error; `--fit` prints a fresh weight table (least squares on base, length and pieces; 100 courses per track or every allowed one). Run `--fit` on the real narrow zones and put its weights in. Then run it without `--fit`: the average error is at most 1.5 s on every track. If not, stop and report the numbers.
- [ ] **Step 7: Commit** `Course pieces, tracks, the course check and the estimated end`

---

### Task 3: Rooms keep and run their course

**Files:** Modify `server/db.ts`, `server/store.ts`, `server/engine.ts`, `server/admin-api.ts`; Test `tests/admin.test.ts`, `tests/engine.test.ts`

**Interfaces:**
- Consumes Task 2. Produces `Room.course: string[]` (an invalid or missing stored value reads as `defaultCourse(track, position)`); `updateRoom` patch gains `course?: string[]`; a changed track without a course sets that track's default; a changed track or course clears Best Run, the jackpot stays.
- Admin API: `GET /api/admin/courses` (viewer) → `{ pieces: PIECES, tracks: [{ id, name, seconds, obstacles, spirals, boosts }] }`; rooms gain `course`; `GET /api/admin/courses/check?track=<id>&course=<id,id,…>` (viewer) → `{ error: string | null, estimate: { end, from, to } | null }` (estimate only without an error; an unknown track is 400); rooms gain `estimate`; `POST /api/admin/rooms/:id` accepts `course` (with or without `track`), refused with `courseError`'s message (400).
- `race_rooms.course jsonb`; on start, rooms without one get their default and lose their old record.
- Engine: `prepareRace(rules, course)` redraws only the seed; a prepared race is used only if its course and track match the room's; `drawCourse` is no longer called by the engine.

- [ ] **Step 1: Failing tests.**
  - admin: `new rooms get a default course for their track`; `an admin sets a course` (viewer 403; wrong pieces 400 with the message; stored and returned by GET and listed); `a new course clears Best Run and keeps the jackpot, the same course keeps it`; `a track change resets the course` and `a track and a course together are judged against the new track`; `rooms from before courses get one on start, and lose their random-course record` (set `course = null`, `migrate`); `a stored course that no longer fits reads as the default`; `GET /api/admin/courses lists the pieces and tracks`; `the course check gives an estimate or the reason it is refused` (a default course, a refused one, an unknown track, an empty list).
  - engine: the round's `order` equals the room's course; after `store.updateRoom(id, { course })` + `refresh()` the next round's order is the new course (force a short betting window through the rules); a round that finishes on the old course leaves `best_time_ms` null.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** In `refresh()`, a room whose course or track changed has its next race prepared again. The Best Run check also requires `round.order` to equal the room's course.
- [ ] **Step 4: Run** the suite and `npx tsc --noEmit` → PASS. **Step 5: Commit** `Rooms run the course set for them`

---

### Task 4: Jackpot shared by stake

**Files:** Modify `server/bets.ts`, `server/store.ts` (`settleRound`), `server/engine.ts` (`settle`), `src/remote.js`, `src/app.js` (wording), `tools/server-test.mjs`; Test `tests/bets.test.ts`, `tests/money.test.ts`

**Interfaces:** Produces `jackpotShare(pool: number, stake: number, total: number): number` (floor, via `BigInt`); `settleRound` takes `jackpotPool: number` (0 = none) instead of `jackpotShare`; the settlement's jackpot is `{ paid, pool, total, backers, time_ms, prev_ms }` (`total` = cents staked on the winner). The client's share is `jackpotShare(pool, its stake on the winner, total)`.

- [ ] **Step 1: Failing tests.**
  - bets: `jackpotShare(1000, 10, 100)` is 100 and `(1000, 90, 100)` is 900; `(100, 1, 3)` is 33; `(10 ** 10, 9_999_999_999, 10 ** 10)` is exact and integral; shares of any split sum to at most the pool.
  - money: players staking 1000 and 9000 on `ember` (plus one on a sequence starting with `ember`) with `jackpotPool: 1000` receive 100 and 900, the sequence player nothing, `jackpotPaid` 1000; with stakes 1000/1000/1000 and a pool of 100, 33 each and 99 paid.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** The engine computes `paid` from the same shares and keeps `jackpot = rules.jackpot_base + (pool − paid)`. Results wording: `shared by stake among <n> backer(s) of <name>`. `tools/server-test.mjs` computes its own share from `pool` and `total`.
- [ ] **Step 4: Run** the suite → PASS. **Step 5: Commit** `Jackpot is shared by stake`

---

### Task 5: Race screen columns and the Correct result note

**Files:** Modify `src/app.js`, `src/scenes/race.js`, `src/style.css`, `src/remote.js`, `src/local.js`; Test `tools/bet-test.mjs`

**Interfaces:** `race.play({ picks, follow, sequences, onDone, goAt })`: `picks` = marbles with Single bets (red rows, stars, tags), `follow` = the marble the camera button jumps to, `sequences: string[][]` = sequences by stake, at most 3. `src/app.js` gains `singlesOf(bets)` and `sequencesOf(bets)`; `marblesOf` keeps its meaning and gives `follow`.

- [ ] **Step 1: Failing test** in `tools/bet-test.mjs`: with bets `sol-moss-jam` 20, `moss-sol` 10 and Single `moss` 10, the race screen shows two `.seq-col` columns, biggest stake first, headed `B1` and `B2`, numbers `4 3 5` and `3 4`, each cell's computed background equal to a `.st.me` row's; only `moss`'s row is `.me`; at 390×800 `.seq-col` overlaps no `.standings` row and stays left of `.race-timer`; with no sequences there is no column. The timer reads `0.00s` before the start and matches `/^\d+\.\d\ds$/` while racing; a finished row's `.t` matches the same. In the Correct result tab the panel shows `Correct result bets don't win the Best Run jackpot`; in Single it does not.
- [ ] **Step 2: Run** against `npm run dev -- --port 5199` (with `DATABASE_URL= DATABASE_URL_UNPOOLED=`) → FAIL.
- [ ] **Step 3: Implement.** Standings and columns sit in one flex row; a cell is as tall as a row, so position *n* lines up with rank *n*. Each column has a small header (`B1`, `B2`, `B3`, biggest stake first; title `Correct result bet 1`...) above rank 1's level, without shifting the cells from the rows (user decision of 2026-12-02: keep up to 3 columns, labelled). Timer and standings finish times use `toFixed(2)`.
- [ ] **Step 4: Run** it, `tools/remote-test.mjs` against a throwaway database (Long room, 60 s betting), and `npm run build` → PASS. Look at 390×844 and 1280×800. **Step 5: Commit** `Race screen shows Correct result picks`

---

### Task 6: Medusa admin (repo `games-admin`, `apps/backend`)

**Files:** Create `src/api/admin/game/courses/route.ts`, `src/api/admin/game/courses/check/route.ts`, `src/admin/routes/game/courses/page.tsx`, `src/admin/components/course-editor.tsx`, `src/admin/lib/courses.ts` (+ unit spec); Modify `src/admin/lib/game-types.ts`, `src/admin/lib/format.ts` (`TRACK_INFO` details), `src/admin/routes/game/rooms/[id]/page.tsx`

**Interfaces:** Consumes `GET /admin/game/courses`, `GET /admin/game/courses/check`, room `course` and `estimate`, `POST /admin/game/rooms/:id { course }`. Produces `moveItem(list, from, to)`, `setItem(list, i, value)` and `courseText(course, pieces)` (`Slow Zone → Wedge Gauntlet → Boost Pad`, the id when a piece is unknown) and `estimateText(e)` (`About 41 s (39–43 s)`, `-` without one).

- **Courses page** (sidebar `Courses`): every piece with its name, kind and detail; each track with its time, piece counts and the rules above.
- **Room page:** the course and its estimated end in the stats panel; **Edit course** (admins) opens a drawer with one row per position: a `Select` of all pieces, move up and move down (disabled at the ends). While editing, the drawer checks the list (300 ms after the last change) and shows `Estimated end: About 41 s (39–43 s)` or the reason it would be refused; a late answer for an older list is ignored. Save is disabled while the check reports an error, and posts the course; the server's message shows inline and as a toast. While the list differs from the saved one and the room has a record, it shows `Changing the course clears this room's Best Run record (<time>). The jackpot stays.` Success toast: `Course saved. It starts with the room's next round.` Re-seed on every open.
- **Edit room drawer:** when the track changes, also say `The room's course is reset to this track's default.`

- [ ] **Step 1: Failing unit tests** for the four helpers (first/last item can't move past the ends; the original list is not changed). **Step 2: Run** `npm run test:unit` → FAIL. **Step 3: Implement.** **Step 4: Run** unit tests, `npm run build`, `npm run lint`, `npx tsc --noEmit -p src/admin/tsconfig.json` → PASS.
- [ ] **Step 5: See it work** with a throwaway embedded Postgres for both apps (game with `ADMIN_SERVICE_KEY` on a spare port, both database variables overridden and the target checked before any write): as owner, list the courses, reorder a room's course, see the estimate change and a refused course's message, change its track; as viewer no Edit course. Assert no page errors; screenshot the Courses page and the drawer.
- [ ] **Step 6: Commit** `Admin: courses and each room's sequence`

---

### Task 7: Bet record for players

**Files:** Modify `server/store.ts`, `server/game-api.ts` (and its route header), `src/app.js`, `src/remote.js`, `ball-race.html`, `src/style.css`; Create `tests/bet-record.test.ts`

**Interfaces:**
- Consumes `race_ledger` rows with reason `jackpot` (one per player per round, Task 4), `race_rounds.result` (stored when the round opens), `race_bets`.
- Produces `store.betRecord(playerId, { before?: number, limit })` and `GET /api/game/me/bets?before=<round id>` (the player from the token or bearer only, as `/api/game/rounds/:id/mine`; 20 rounds a page, newest first) → `{ rounds, more: boolean }`, amounts in cents, times in ms:
  `{ round_id: string, number, room_id: string, room_name, at, status: 'open' | 'settled' | 'void', order: string[] | null, bets: { ball, picks: string[], amount, status, payout, places: number[] | null }[], staked, returned, jackpot, net: number | null }`
  - `order`, `places` and any time only when the round's phase is `settled`, decided in the query, not in the client. `places` has one place per pick (a Correct result bet gets each marble's place).
  - `net` = `returned + jackpot − staked` when settled; 0 when void (stakes were refunded: `returned` = the refund); null while open.
  - Pages are whole rounds: a round's bets are never split over two pages.

**Placement:** the History dialog (📊) gets tabs `My bets` (first, opened by default) and `Room stats` (what it shows today). The button is also shown in the lobby, with `My bets` only. Guests and signed-in players both have it (`#acct-btn` is hidden without Neon Auth, so it can't be the way in). Single-player mode keeps today's dialog without tabs.

- [ ] **Step 1: Failing tests** (`tests/bet-record.test.ts`, as `tests/bets-api.test.ts` sets up its server): `an open round shows the stake and nothing about the result` (assert on the raw JSON text: no `order` or `places` values; also with the phase `closed` and `racing`); `a settled round shows places, winnings and the net` (a Single on 1st, a Single that lost, a sequence right and a sequence wrong: places per pick, payout per bet, net); `the jackpot share is counted once` (two Single bets plus a sequence in a round that paid a share: `jackpot` equals the ledger row, net includes it once); `a void round shows its stakes back and net 0`; `cancelled bets are not in the record`; `pages are whole rounds, newest first` (25 rounds of 2 bets: 20 then 5, `more` true then false, no round twice; `before` that isn't a number is 400); `a player sees only their own bets` (two players in the same round; no token is 401).
- [ ] **Step 2: Run** `npx vitest run tests/bet-record.test.ts` → FAIL. **Step 3: Implement** the store query and route, then the dialog. Each round: `<room name> · #<number> · <date and time>` with the net at the right (`+35`, `−10`, `Pending`, `Refunded`; `.up`/`.down` colours) and `💰 +<jackpot>` when there is a share; under it one line per bet: the marble or marbles with their place (`1st`, or `Pending`), `Single` or `Correct result`, stake, and what it returned. Amounts in coins. `Show more` loads the next page; empty: `No bets yet`.
- [ ] **Step 4: Run** the suite, `npx tsc --noEmit`, `npm run build` → PASS. See it in server mode against a throwaway database: the lobby and a room, 390×844 and 1280×800, with a pending, a won, a lost, a refunded and a jackpot round, a 7-marble sequence, and `Show more`.
- [ ] **Step 5: Commit** `Players see a record of their bets`

---

### Task 8: Docs

**Files:** Modify game `README.md` (tracks, courses, zones, jackpot, race screen (★ marks a Single bet), API, rollout), `games-admin/README.md` (Courses)

- [ ] **Step 1:** Update the text: courses are per room and fixed; the rules and messages; the estimated end and how to refit it (`tools/course-estimate.mjs --fit`) after physics changes; zone width; jackpot by stake; first start clears every Best Run record once (jackpots stay); players with the game open should reload after the deploy, because the course layout changes; players' bet record (`My bets` in the 📊 dialog, `GET /api/game/me/bets`). **Step 2:** `npm test`, `npm run build` → PASS. **Step 3: Commit** `Docs: room courses`
