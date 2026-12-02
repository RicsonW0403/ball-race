# Bet Methods (Single / Correct Result) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Correct result bet (2 to 7 marbles in exact finishing order) beside today's Single bet, add Cancel bet / Rebet / ×2 buttons, and keep slow zones and boost pads from sitting next to each other.

**Architecture:** A bet's `race_bets.ball` becomes a selection key: one marble id (Single) or 2–7 ids joined by `-` in finishing order (Correct result), so the existing unique index and `{ key: coins }` client maps keep working with no migration. One dependency-free module, `server/bets.ts`, owns keys and payouts and is used by the server and the client. Rebet and ×2 are single server transactions. The payout table is a new game rule, editable in the Medusa admin.

**Tech Stack:** Game `~/orca/projects/ballrace`: Node 24 TypeScript (type stripping), postgres.js, vitest with embedded Postgres, plain-JS client (Vite). Admin `~/orca/projects/games-admin`: Medusa 2.23.1, Jest.

**Spec:** The user's request and tester screenshots of 2026-12-02, restated here in full:
1. Bet methods **Single** and **Correct result**. Correct result: multi-select 2 to 7 marbles; the result must follow the exact sequence, starting from 1st place.
2. Correct result multipliers: 2 marbles ×20, 3 ×101, 4 ×363, 5 ×999, 6 ×2000, 7 ×4000.
3. Buttons: **Cancel bet**, **Rebet**, **×2** (usable only after a bet or rebet; doubles every stake).
4. Slow zones and boost pads must not appear consecutively.

User decisions: Cancel bet replaces Clear and takes back every bet in the open round. Only Single bets on the winner share the Best Run jackpot; every stake still feeds it.

Decisions made here: a multiplier is the total returned, stake included, like today's ×3. Rebet repeats the player's bets from their latest settled round **in that room**, and only while they have no bets in the open round. A player may hold several different sequences at once; the same sequence adds up.

## Global Constraints

- Work on a new branch `bet-methods` in each repo, from `neon-rooms-auth` (game) and `master` (admin). Commit locally. **Never push or merge: both base branches deploy to live services.**
- Money is integer cents. Payout = `Math.floor(amount * pct / 100)`.
- Rule `exact_payouts_pct`: exactly 6 integers, index 0 = 2 marbles; default `[2000, 10100, 36300, 99900, 200000, 400000]`; each 0 to 500,000 (keeps `max bet × pct` under 2^53).
- Keep `POST /api/game/rooms/:id/bets { ball, amount, round_id }` working: `tools/server-test.mjs`, `remote-test.mjs` and `account-e2e.mjs` use it.
- Labels, verbatim: `Single`, `Correct result`, `Cancel bet`, `Rebet`, `×2`.
- Game style: single quotes, no semicolons in `server/`; match surrounding style in `src/`. Admin style: double quotes, no semicolons, no emojis, no disabled lint rules.
- Never print or edit `.env`. Never stop the user's dev server on port 5173; use another port. No database commands against a real database.
- Rollout order (README, Task 7): deploy the game first, then the admin. The game accepts rule saves without the new field; an older game would refuse saves that contain it.

## Review Focus

1. ×2 tapped twice, or retried after a slow response: stakes double once, not four times. (Task 3: `expected` mismatch → 409.)
2. A bad sequence (a repeated marble, an unknown marble, 0 or 8 marbles): refused with nothing charged. (Tasks 2, 4)
3. Rebet or ×2 the player can't afford, or over the stake limit: nothing is placed, not part of it. (Task 3)
4. A voided round: sequence bets are refunded, and Rebet ignores that round. (Task 3)
5. Rule versions saved before this feature, or a save from the not-yet-updated admin: history still renders, and the current Correct result payouts are kept, not reset. (Task 2)

---

### Task 1: Keep speed zones apart

**Files:**
- Modify: `src/sim/core.js` (`trackCourse`, the comment above `drawCourse`)
- Test: `tests/tracks.test.ts`

**Interfaces:**
- Produces: `drawCourse(rand, { track })` with no two of `slow`/`boost` adjacent, on every track. `TRACKS` is unchanged.

Measured for this plan with forced layouts, at today's paces: Short `zone, obstacle, zone` fitted 40/40; Medium `zone, obstacle, zone, obstacle, zone` 30/32 (the engine redraws the rest). So a course may now start with a zone, and obstacle counts stay 1 / 2 / 4.

- [ ] **Step 1: Change the test** `every course has its obstacles...`: rename to `every course has its obstacles, one slow zone and its boost pads, never two zones in a row`; delete the `zone(order[0])` assertion and the `if (T.obstacles > T.boosts)` condition so adjacency is checked for every track:

```ts
order.forEach((k, j) => { if (j) expect(zone(k) && zone(order[j - 1])).toBe(false) })
```

- [ ] **Step 2: Run** `npx vitest run tests/tracks.test.ts` → FAIL (adjacent zones on short and medium).
- [ ] **Step 3: Implement** in `trackCourse(T, rand)`: shuffle the zones as now, pick `zones.length` **distinct** gaps uniformly from the `T.obstacles + 1` gaps (before the first obstacle, between, after the last), and put one zone in each. Remove the fallback that allowed neighbours.
- [ ] **Step 4: Run** `npx vitest run tests/tracks.test.ts` → PASS.
- [ ] **Step 5: Measure** with a scratch script (not committed) importing `RaceSim, drawCourse, raceFits` from `src/sim/core.js`, 30 races per track with a `log` callback: at least 24/30 fit on each track, and zero `RESPAWN` or `SHORTCUT` events. If a track misses, adjust only that track's `pace` in steps of 0.1 and re-measure; record the numbers in the commit message.
- [ ] **Step 6: Look** at `?mode=local&track=short&bettime=8` in a browser at 420×800: the starting grid is clearly visible behind a zone-first course, and its sign does not cover the marbles.
- [ ] **Step 7: Commit** `Tracks: slow zones and boost pads are never side by side`

---

### Task 2: Selections, payouts and the new rule

**Files:**
- Create: `server/bets.ts`
- Modify: `server/rules.ts`, `server/store.ts` (`rulesHistory`), `server/admin-api.ts` (rules PUT)
- Test: create `tests/bets.test.ts`; modify `tests/admin.test.ts`

**Interfaces:**
- Produces (`server/bets.ts`, no imports, so the client can import it too):
  - `selectionKey(picks: unknown, field: string[]): string | null`: the key for 1 to `field.length` distinct ids from `field`, else null
  - `picksOf(ball: string): string[]`, `isExact(ball: string): boolean` (2+ picks)
  - `payoutPct(ball: string, order: string[], rules: { payouts_pct: number[]; exact_payouts_pct: number[] }): number`
  - `placeOf(ball: string, order: string[]): number | null` (null for a sequence)
- Produces (`server/rules.ts`): `GameRules.exact_payouts_pct: number[]`, label `Correct result payouts`; `parseRules(input: unknown, current: GameRules): GameRules`, where a missing `exact_payouts_pct` takes `current`'s value and any other missing field is still refused.

- [ ] **Step 1: Write the failing tests** (`tests/bets.test.ts`):

```ts
const F = ['ember', 'riptide', 'moss', 'sol', 'jam', 'obsidian', 'aurora']
const ORDER = ['moss', 'sol', 'ember', 'jam', 'aurora', 'riptide', 'obsidian']
const RULES = { payouts_pct: [300, 150, 110], exact_payouts_pct: [2000, 10100, 36300, 99900, 200000, 400000] }

it('keys a selection, and refuses a bad one', () => {
  expect(selectionKey(['moss'], F)).toBe('moss')
  expect(selectionKey(['moss', 'sol'], F)).toBe('moss-sol')
  expect(selectionKey(F, F)).toBe(F.join('-'))
  for (const bad of [[], ['moss', 'moss'], ['nope'], ['moss', 3], [...F, 'moss'], 'moss', null]) expect(selectionKey(bad, F)).toBeNull()
})
it('a single bet pays by place, as before', () => {
  expect(ORDER.map((b) => payoutPct(b, ORDER, RULES))).toEqual([300, 150, 110, 0, 0, 0, 0])
  expect(placeOf('ember', ORDER)).toBe(3)
})
it('a sequence pays only when it matches from 1st place, in order', () => {
  for (let n = 2; n <= 7; n++) expect(payoutPct(ORDER.slice(0, n).join('-'), ORDER, RULES)).toBe(RULES.exact_payouts_pct[n - 2])
  expect(payoutPct('sol-moss', ORDER, RULES)).toBe(0)        // right marbles, wrong order
  expect(payoutPct('sol-ember', ORDER, RULES)).toBe(0)       // in order, but not from 1st
  expect(payoutPct('moss-sol-jam', ORDER, RULES)).toBe(0)    // last pick wrong
  expect(placeOf('moss-sol', ORDER)).toBeNull()
})
```

  In `tests/admin.test.ts`, `describe('rules')`:
  - `a save without the correct result payouts keeps the current ones`: save with `exact_payouts_pct: [2000, 10100, 36300, 99900, 200000, 300000]`, then save again with that key deleted → 200 and the list still ends in `300000`.
  - `refuses bad correct result payouts`: 5 values, 7 values, `-1` and `500_001` → 400.
  - `history fills in rules that old versions lack`: insert a `race_config_revisions` row whose JSON lacks the key → that entry in `GET /rules/history` has the default list.

- [ ] **Step 2: Run** `npx vitest run tests/bets.test.ts tests/admin.test.ts` → FAIL.
- [ ] **Step 3: Implement** `server/bets.ts`; add the rule (`intList(0, 500_000, 6, 6)`); give `parseRules` its second argument and pass the stored rules in the PUT route; map `rulesHistory` rows through `storedRules`.
- [ ] **Step 4: Run** the two files, then `npx tsc --noEmit` → all pass.
- [ ] **Step 5: Commit** `Bets: selection keys, correct result payouts and their rule`

---

### Task 3: Settlement, Rebet and ×2 in the store

**Files:**
- Modify: `server/store.ts` (`settleRound`; new `lastBets`, `repeatBets`, `doubleBets`), `server/engine.ts` (`settle`, `view`)
- Test: `tests/money.test.ts`

**Interfaces:**
- Consumes: Task 2's `payoutPct`, `placeOf`.
- Produces:
  - `settleRound` input gains `exactPayoutsPct: number[]`; `place` is null for sequences
  - `lastBets(playerId: string, roomId: number, beforeRoundId: number): Promise<{ ball: string; amount: number }[]>`: the bets of the player's latest round in that room, before that round, having bets with status `won` or `lost`
  - `repeatBets(input: { playerId: string; roundId: number; roomId: number; maxPerRound: number }): Promise<{ balance: number; bets: Bet[] }>`
  - `doubleBets(input: { playerId: string; roundId: number; expected: number; maxPerRound: number }): Promise<{ balance: number; bets: Bet[] }>` (`expected` = the cents the player believes are staked)
  - `engine.view().round.rules.exact_payouts_pct`
- Errors: repeat with open bets → 400 `You already have bets in this round`; nothing to repeat → 400 `No earlier bets in this room`; double with none → 400 `No bets to double`; staked ≠ `expected` → 409 `Your bets changed. Try again.`; over the limit → the existing `Bet limit is …` 400; balance → the existing `Insufficient balance` 400.

- [ ] **Step 1: Write the failing tests** in `tests/money.test.ts`:
  - `pays sequences exactly, and only single bets share the jackpot`: player A bets 1000 each on `ember`, `ember-riptide`, `riptide-ember` and `ORDER.join('-')`; player B bets 1000 on `ember-riptide` only. Settle with `ORDER`, the default lists, `jackpotShare: 500`, `jackpotWinner: 'ember'` → `returned` is `3000 + 20_000 + 0 + 4_000_000 + 20_000`, `jackpotPaid` is `500`, B's balance gains 20_000 and no jackpot, the sequence rows have `place` null, and `riptide-ember` is `lost`.
  - `the same sequence adds up, a different order is a different bet`
  - `Cancel bet and a voided round refund sequences`
  - `doubles every stake at once`: 1000 on `moss` + 2000 on `sol-jam`, `expected: 3000` → 2000 + 4000, balance −3000 more. The same call again with `expected: 3000` → status 409, nothing changed.
  - `two doubles at the same moment apply once`: `Promise.allSettled` of two calls with the same `expected` → one fulfilled, one 409.
  - `a double beyond the balance or the limit changes nothing` (stakes, balance and ledger row count unchanged in both cases)
  - `repeats the last settled round's bets in that room`: including a sequence; refused with open bets; two at the same moment place once; a later **voided** round and another room's round are ignored; unaffordable or over the limit places nothing.
- [ ] **Step 2: Run** `npx vitest run tests/money.test.ts` → FAIL.
- [ ] **Step 3: Implement.** `repeatBets` and `doubleBets` run in one transaction that first locks the player (`select … from race_players where id = … for update`), then reads the bets, checks, moves the money with a single `moveMoney(..., 'bet', { roundId })`, and writes the bets. `engine.settle` passes `rules.exact_payouts_pct`; its backer count already matches single bets only, leave it.
- [ ] **Step 4: Run** `npx vitest run` → all pass.
- [ ] **Step 5: Commit** `Store: correct result settlement, rebet and double`

---

### Task 4: Game and admin API

**Files:**
- Modify: `server/game-api.ts` (routes, header comment), `server/admin-api.ts` (player bets), `tests/helpers.ts` (`startServer` option `engine?: boolean`, default false)
- Test: create `tests/bets-api.test.ts`

**Interfaces:**
- Consumes: Tasks 2 and 3.
- Produces:
  - `POST /api/game/rooms/:id/bets { picks: string[], amount, round_id }`, or the old `{ ball, … }` → `{ balance, bets: [{ ball, picks, amount }] }`
  - `POST /api/game/rooms/:id/bets/double { round_id, staked }` (cents) and `POST /api/game/rooms/:id/bets/repeat { round_id }` → the same response
  - `GET /api/game/rooms/:id` also returns `last_bets: [{ ball, picks, amount }]` (empty without a player); its `bets`, and `/rounds/:id/mine`'s, gain `picks`
  - `GET /api/admin/players/:id` bets gain `picks: string[]`
- A bad selection → 400 `Unknown marble`. A wrong or closed round → the existing `Betting is closed for this round`.

- [ ] **Step 1: Write the failing tests** (`tests/bets-api.test.ts`): `store.addRooms(1, …)` on a fresh database, `startServer({ databaseUrl, engine: true })`, wait for the room's `betting` phase, then as a guest:
  - `{ ball: 'moss' }` and `{ picks: ['moss'] }` add to the same bet; `{ picks: ['moss', 'sol'] }` is a second one with `picks: ['moss', 'sol']`
  - each of `[]`, `['moss', 'moss']`, `['nope']` and eight marbles → 400, balance unchanged
  - an amount that isn't a chip → 400; another `round_id` → 400 on all three POST routes
  - `double` with the right `staked` doubles; repeated with the same `staked` → 409
  - `repeat` with open bets → 400; `DELETE` then `repeat` with no earlier round → 400 `No earlier bets in this room`
  - no token → 401 on `double` and `repeat`
  - `GET /rooms/:id` shows `rules.exact_payouts_pct` and `last_bets: []`
- [ ] **Step 2: Run** `npx vitest run tests/bets-api.test.ts` → FAIL.
- [ ] **Step 3: Implement** the routes; match the two new paths before the generic `/bets` route's method check.
- [ ] **Step 4: Run** `npx vitest run` and `npx tsc --noEmit` → pass.
- [ ] **Step 5: Commit** `API: correct result bets, rebet and double`

---

### Task 5: Betting panel and results, online and local

**Files:**
- Modify: `ball-race.html`, `src/app.js`, `src/style.css`, `src/remote.js`, `src/local.js`, `src/save.js`
- Test: `tools/bet-test.mjs` (local mode), `tools/remote-test.mjs`

**Interfaces:**
- Consumes: Task 4's routes; `server/bets.ts` imported by the client as `../server/bets.ts`.
- Produces (`src/app.js`): `slip = { method: 'single' | 'exact', picks: string[], toggle(id), reset() }` (module state, so a re-render keeps it; `reset` empties `picks` and keeps `method`), and `marblesOf(bets): string[]` (marbles in any bet: singles by stake first, then sequence picks, no repeats), used for `race.play`'s `picks`.
- `renderBetPanel(v)` gains `exactPayouts: number[]` (multipliers), `lastBets: { key: coins }`, `maxBet` (coins), `busy: boolean`, `onExact()`, `onDouble()`, `onRebet()`; `onClear` becomes `onCancel`. `renderResults(v)` gains `exactPayouts`.
- `window.__game` (both modes) gains `slip`, `placeExact()`, `doubleBets()`, `rebet()`; `placeBet(id, amount)` and `clearBets()` keep working.

Behaviour:
- Two tabs under the title: `Single`, `Correct result`. Single works as today.
- Correct result: tapping a marble appends it and shows its position (1st, 2nd …) on the card; tapping a picked one removes it and later picks move up. A line above the chips: no picks `Tap 2 to 7 marbles in finishing order`; one pick `Pick at least one more`; more, the sequence by number and its multiplier, e.g. `3 - 5 - 2 · ×101`. A `Bet <chip>` button is enabled from 2 picks; after betting, the picks stay so another tap adds a chip. Placed sequences are listed with their stakes. The payout line lists all six multipliers, the current length in bold.
- Buttons: `Cancel bet` (enabled with bets; also empties the picks), `Rebet` (enabled with no open bets, `lastBets` not empty and affordable), `×2` (enabled with bets, affordable, and within `maxBet`). All three and `Bet` are disabled while a request runs (`busy`).
- New round: `slip.reset()`.
- Results: single bets on the marble rows as today; below them one row per sequence, with its numbers, its multiplier if it won, and `+` or `−` coins. Totals include both.
- Local mode: the same rules, with `EXACT_PAYOUT = [20, 101, 363, 999, 2000, 4000]` and `save.lastBets` (added to `fresh()`, written when a round with bets settles).

- [ ] **Step 1: Extend `tools/bet-test.mjs`** with a fixed `?result=` round: pick the first three in order via `slip`, change the chip (a re-render) and check the picks survive; bet 10 → balance −10; also a wrong-order pair for 10; `doubleBets()` → stakes 20 and 20; play → returned is `20 × 101`, the pair pays 0, and the jackpot is not shared on the sequence alone. Next round: `rebet()` restores both stakes at 20; `rebet()` again does nothing; `clearBets()` refunds all; ×2 and Rebet buttons have the expected `disabled` state before and after each step.
- [ ] **Step 2: Run** it against `npm run dev -- --port 5199` (with `DATABASE_URL= DATABASE_URL_UNPOOLED=` so no real database or room engine is used) → FAIL.
- [ ] **Step 3: Implement** the panel, both modes and the results.
- [ ] **Step 4: Run** `tools/bet-test.mjs` → all PASS; `npm run build` → exit 0.
- [ ] **Step 5: Online check.** Extend `tools/remote-test.mjs`: place a two-marble sequence through the UI, reload, the bet is still shown; `×2` doubles it; `Cancel bet` refunds it. Run it against a dev server whose `DATABASE_URL` **and** `DATABASE_URL_UNPOOLED` point at a throwaway embedded Postgres with one room → PASS. Confirm the server is on the throwaway database (its room count is 1) before any write.
- [ ] **Step 6: Look** at 390×844 and 1280×800 in both tabs with 7 picks and two placed sequences: no horizontal overflow, every button reachable, marble list scrolls.
- [ ] **Step 7: Commit** `Betting panel: Single and Correct result, Cancel bet, Rebet and ×2`

---

### Task 6: Medusa admin (repo `games-admin`, in `apps/backend`)

**Files:**
- Modify: `src/admin/lib/rules-form.ts`, `src/admin/lib/game-types.ts`, `src/admin/routes/game/players/[id]/page.tsx`
- Test: `src/admin/lib/__tests__/rules-form.unit.spec.ts`

**Interfaces:**
- Consumes: `exact_payouts_pct` in rules and overrides; `picks` on player bets.
- Produces: `FIELDS` entry after `payouts_pct`: key `exact_payouts_pct`, label `Correct result payouts`, hint `Multipliers for 2, 3, 4, 5, 6 and 7 marbles in exact order, e.g. 20, 101, 363, 999, 2000, 4000`. The Rules page and room overrides render it from `FIELDS`.

- [ ] **Step 1: Write the failing tests:** `fromText("exact_payouts_pct", "20, 101, 363, 999, 2000, 4000")` equals `[2000, 10100, 36300, 99900, 200000, 400000]`; `toText` of that list gives the text back; five values throws `Correct result payouts: enter 6 multipliers`; `show` gives `2 ×20, 3 ×101, 4 ×363, 5 ×999, 6 ×2000, 7 ×4000`, and `-` when the value is `undefined` (a game not yet updated).
- [ ] **Step 2: Run** `npm run test:unit -- src/admin/lib/__tests__/rules-form.unit.spec.ts` → FAIL.
- [ ] **Step 3: Implement.** `toText` of `undefined` is `""`. The player page shows a sequence bet as `Correct result: 3 Moss, 4 Sol` from `picks`, falling back to `ball` when `picks` is missing.
- [ ] **Step 4: Run** the test, `npm run build`, `npm run lint` and `npx tsc --noEmit -p src/admin/tsconfig.json` → all pass.
- [ ] **Step 5: Commit** `Admin: correct result payouts and sequence bets`

---

### Task 7: Docs and final checks

**Files:**
- Modify: game `README.md` (bets, buttons, rules row, tracks row, API, rollout order), `tools/server-test.mjs` (one sequence bet, a double and a repeat)

- [ ] **Step 1: Update the README.** State that a course may start with a zone and zones are never adjacent; the payout table; that only Single bets share the Best Run jackpot; deploy the game before the admin.
- [ ] **Step 2: Run** `npm test`, `npm run build`, and `tools/server-test.mjs` against the throwaway-database server from Task 5 → all pass.
- [ ] **Step 3: Commit** `Docs: bet methods`
