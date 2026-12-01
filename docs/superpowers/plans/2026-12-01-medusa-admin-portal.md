# Medusa Admin Portal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the marble race admin portal from the game server's Vue app (`/admin`) into the Medusa admin dashboard of `ballrace-medusa-server`, signed in with Medusa admin accounts, then remove the Vue portal.

**Architecture:** The game server (`ballrace`) keeps every rule, room and money operation behind its existing `/api/admin/*` routes. It gains a second way to authenticate them: a shared service key plus the acting admin's email, checked against the game's team list (`race_admins`), so roles (owner/admin/viewer) and the activity log keep working. Medusa (`ballrace-medusa-server/apps/backend`) adds thin `/admin/game/*` API routes that resolve the signed-in Medusa user's email and forward the request with the key, and React admin pages (`@medusajs/ui`) for Rooms, Room, Rules, Players, Player, Activity and Team.

**Tech Stack:** Game server: Node 24 TypeScript (type stripping), postgres.js, vitest with embedded Postgres. Medusa 2.23.1 (`@medusajs/framework`, `@medusajs/admin-sdk`, `@medusajs/ui` 4.3.0, `@tanstack/react-query` 5), Jest via `@medusajs/test-utils`, npm.

**Spec:** No separate document. This plan argues from the user's decisions on 2026-12-01:
1. Medusa calls the game server's admin API; the game logic stays in the game server.
2. Admins sign in with Medusa admin accounts (email + password, invites, reset: Medusa built-ins). The game keeps owner/admin/viewer roles by email: a Medusa user must also be on the game's team list.
3. Reuse `~/orca/projects/ballrace-medusa-server`; remove its outdated Nov 30 copy of the game (module, engine, public game API, old admin pages). Put it under git first.
4. Remove the Vue portal from the game server once the Medusa admin covers every page; `/admin` on the game site points admins to the Medusa admin.

## Global Constraints

- **Precondition:** the `ballrace` working tree has uncommitted work (tracks, games hub, follow camera). Ask the user to commit it before Task 2; never build on top of uncommitted changes. Work on a new branch `medusa-admin` from that commit. Commit locally per task; never push unless the user asks (pushing `main` deploys to Render).
- Game server env: `ADMIN_SERVICE_KEY` (random, at least 32 characters; unset = service-key requests refused), `ADMIN_PORTAL_URL` (where `/admin` redirects, e.g. `http://localhost:9000/app`).
- Medusa env: `GAME_API_URL` (e.g. `http://localhost:5173`), `GAME_ADMIN_KEY` (same value as the game's `ADMIN_SERVICE_KEY`). Document both in `apps/backend/.env.template`; never edit or print `.env`.
- Headers between Medusa and the game server: `x-admin-key: <key>`, `x-admin-email: <Medusa user email>`.
- Medusa code style (`ballrace-medusa-server/AGENTS.md`): no semicolons, double quotes, 2-space indent, kebab-case file names, **no emojis in code or UI strings**, imports from `@medusajs/framework/*` subpaths only, file-based routes only, `@medusajs/eslint-plugin` must pass without disabling rules, install deps inside `apps/backend` with npm, never hand-edit `package-lock.json`.
- Game server style: the existing one (no framework, `HttpError(status, message, code?)`, single quotes, no semicolons in TS).
- No destructive database commands. The old Medusa game tables (from `Migration20261130101006`) stay in the Medusa database untouched; `race_admin_sessions` stays in the game database unused.
- Money is integer cents; chips and the adjust form are in coins (`amount` coins, as today).

## Review Focus

1. **A Medusa user who isn't on the game team** opens Marble Race: they should see "You're not on the marble race team. Ask an owner to add <email>.", not a blank page or a 500. (Task 2 test `not_admin`; Task 5 `GameGate`.)
2. **The game server is down or `GAME_API_URL` is wrong:** pages should say "Can't reach the game server" and keep the Medusa dashboard usable; the route answers 502/503 with that message. (Task 4 tests.)
3. **All admin traffic comes from Medusa's one IP:** the per-IP rate limit (600/min) must not throttle it, or several admins polling the rooms every 3 s would see 429s. (Task 2 test.)
4. **A viewer** must see no write buttons, and a write that slips through must show the game's 403 message as a toast. (Task 2 test; Task 5 `useGameMe().can`.)
5. **The service key is the only credential:** an `x-admin-email` without the right key, or with a key while the game has none configured, must be refused; the key must never reach the browser (only Medusa server code reads `GAME_ADMIN_KEY`). (Task 2 tests; Task 4 test asserting the browser-facing response never contains the key.)

---

### Task 1: Put ballrace-medusa-server under git

**Files:**
- Modify: none (repository setup)

- [ ] **Step 1: Confirm `.env` files are ignored**

Run: `cd ~/orca/projects/ballrace-medusa-server && git init -q && git check-ignore -v apps/backend/.env`
Expected: a line naming `.gitignore` (the root `**/.env` rule). If nothing prints, stop and ask the user.

- [ ] **Step 2: Snapshot the project as it is**

```bash
git add -A && git status --short | grep -E "\.env$" && echo "STOP: .env staged" || git commit -qm "Snapshot: Medusa starter with the Nov 30 marble race port"
```
Expected: a commit, and no `.env` in it (`git show --stat HEAD | grep -c "\.env$"` prints 0).

---

### Task 2: Game server: service-key admin authentication

**Files:**
- Modify: `server/admins.ts` (add `byEmail`, `touch`)
- Modify: `server/admin-api.ts` (key check in `handle`, `GET /api/admin/me`, options `serviceKey`)
- Modify: `server/api.ts`, `server/index.ts`, `vite.config.ts` (pass `ADMIN_SERVICE_KEY` through as `adminServiceKey`)
- Modify: `server/app.ts` (skip the rate limiter for requests carrying the valid key)
- Modify: `.env.example`, `render.yaml` (document `ADMIN_SERVICE_KEY`, `sync: false`)
- Test: `tests/admin.test.ts`

**Interfaces:**
- Consumes: `Admins.list/invite/update`, `atLeast(role, needed)`, `HttpError(status, message, code)`.
- Produces:
  - `admins.byEmail(email: string): Promise<Admin | null>` (matches `email_key`, any disabled state).
  - `admins.touch(id: number): Promise<void>` (sets `last_seen_at = now()` at most once a minute per admin, in memory throttle).
  - `AdminApiOptions.serviceKey?: string`; `AppOptions.adminServiceKey?: string`; `createApi({ adminServiceKey })`.
  - Request contract: `x-admin-key` + `x-admin-email` → acts as that team member. Errors: 401 `bad_key` (key wrong, or server has no key), 400 (email header missing), 403 `not_admin` (email not on team), 403 `disabled`.
  - `GET /api/admin/me` (viewer) → `{ admin: { id, email, name, role, disabled, last_seen_at } }`.

- [ ] **Step 1: Write the failing tests** in a new `describe('service key', ...)` in `tests/admin.test.ts`; start the API with `adminServiceKey: 'k'.repeat(40)` and a client helper `svc(email, key = KEY)` that sends both headers.

```ts
it('acts as the team member named by the email, with their role', async () => {
  expect((await svc(OWNER_EMAIL).get('/api/admin/me')).json.admin).toMatchObject({ email: OWNER_EMAIL, role: 'owner' })
  await svc(OWNER_EMAIL).post('/api/admin/team', { email: 'v@example.com', role: 'viewer' })
  expect((await svc('V@Example.com').get('/api/admin/overview')).status).toBe(200)
  expect((await svc('v@example.com').post('/api/admin/rooms', { count: 1 })).status).toBe(403)
})
it('refuses a wrong key, a missing email, an email not on the team and a disabled admin', async () => {
  expect((await svc(OWNER_EMAIL, 'x'.repeat(40)).get('/api/admin/me'))).toMatchObject({ status: 401, json: { code: 'bad_key' } })
  expect((await svc('', KEY).get('/api/admin/me')).status).toBe(400)
  expect((await svc('stranger@example.com').get('/api/admin/me'))).toMatchObject({ status: 403, json: { code: 'not_admin' } })
  // disable v@example.com via the owner, then:
  expect((await svc('v@example.com').get('/api/admin/me'))).toMatchObject({ status: 403, json: { code: 'disabled' } })
})
it('a server without ADMIN_SERVICE_KEY refuses every key', async () => { /* second server without the option */
  expect((await svcAt(plainServer, OWNER_EMAIL).get('/api/admin/me'))).toMatchObject({ status: 401, json: { code: 'bad_key' } })
})
it('records changes in the activity log under the email', async () => {
  await svc(OWNER_EMAIL).post('/api/admin/rooms', { count: 1 })
  expect((await svc(OWNER_EMAIL).get('/api/admin/activity')).json.activity[0]).toMatchObject({ admin_email: OWNER_EMAIL, action: 'room.add' })
})
it('is not rate limited per IP', async () => { /* server with rateLimitPerMinute: 5 */
  for (let i = 0; i < 12; i++) expect((await svcAt(limited, OWNER_EMAIL).get('/api/admin/me')).status).toBe(200)
})
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run tests/admin.test.ts -t "service key"`
Expected: FAIL (404 on `/api/admin/me`, 401 "Sign in required").

- [ ] **Step 3: Implement.** In `handle()`, before the route loop: if `x-admin-key` is present, compare with `crypto.timingSafeEqual` on equal-length buffers (unequal length or no configured key → 401 `bad_key`), read `x-admin-email` (missing → 400 "x-admin-email is required"), `byEmail` → 403 `not_admin` / 403 `disabled`, `touch(id)`, then use that admin for the role check and `route.run`. Without the header, the cookie path is unchanged (removed in Task 10). In `app.ts`, compute the same key validity before `limiter.take` and skip the limiter only when valid.

- [ ] **Step 4: Run the whole suite**

Run: `npx vitest run`
Expected: all tests pass (44 existing + 5 new).

- [ ] **Step 5: Commit**

```bash
git add server tests .env.example render.yaml vite.config.ts
git commit -m "Admin API: service key + team email authentication for the Medusa admin"
```

---

### Task 3: Medusa: remove the old game copy

**Files (all under `ballrace-medusa-server/apps/backend`):**
- Delete: `src/modules/game/`, `src/api/game/`, `src/api/admin/game/`, `src/admin/routes/game/`, `src/admin/widgets/open-marble-race.tsx`, `src/admin/lib/`, `src/scripts/check-bet-rollback.ts`, `game-sim/`
- Modify: `medusa-config.ts` (drop the `modules` entry), `src/api/middlewares.ts` (drop `gameCors`; `defineMiddlewares({ routes: [] })`), `package.json` (`build` back to `medusa build`; drop `build:sim`), `.env.template` (drop `GAME_ENGINE`, `GAME_CORS`; add `GAME_API_URL=http://localhost:5173` and `GAME_ADMIN_KEY=` with a one-line comment each)

**Interfaces:**
- Produces: a Medusa backend with no game code, building and linting clean.

- [ ] **Step 1: Delete and edit as listed.**
- [ ] **Step 2: Verify**

Run: `cd apps/backend && npm run build && npm run lint`
Expected: both exit 0; `grep -rn "modules/game\|game-sim" src medusa-config.ts package.json` prints nothing.

- [ ] **Step 3: Commit:** `git commit -am "Remove the old marble race copy; the game server owns the game"` (plus `git add -A` for deletions).

---

### Task 4: Medusa: `/admin/game/*` routes that forward to the game server

**Files (under `apps/backend`):**
- Create: `src/lib/game-client.ts`
- Create route files (each exports only the listed methods, each body is one `forward(...)` call):
  - `src/api/admin/game/me/route.ts` GET → `/me`
  - `src/api/admin/game/overview/route.ts` GET → `/overview`
  - `src/api/admin/game/rooms/route.ts` POST → `/rooms`
  - `src/api/admin/game/rooms/[id]/route.ts` GET, POST → `/rooms/:id`
  - `src/api/admin/game/rooms/[id]/rounds/route.ts` GET → `/rooms/:id/rounds`
  - `src/api/admin/game/rooms/[id]/reset/route.ts` POST → `/rooms/:id/reset`
  - `src/api/admin/game/rules/route.ts` GET, PUT → `/rules`
  - `src/api/admin/game/rules/history/route.ts` GET → `/rules/history`
  - `src/api/admin/game/rules/history/[id]/restore/route.ts` POST → `/rules/history/:id/restore`
  - `src/api/admin/game/players/route.ts` GET → `/players`
  - `src/api/admin/game/players/[id]/route.ts` GET → `/players/:id`
  - `src/api/admin/game/players/[id]/adjust/route.ts` POST → `/players/:id/adjust`
  - `src/api/admin/game/activity/route.ts` GET → `/activity`
  - `src/api/admin/game/team/route.ts` GET, POST → `/team`
  - `src/api/admin/game/team/[id]/route.ts` POST → `/team/:id`
- Test: `src/lib/__tests__/game-client.unit.spec.ts`

**Interfaces:**
- Consumes: Task 2's header contract and error codes.
- Produces:
  - `callGame(opts: { email: string; method: string; path: string; search?: string; body?: unknown; env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch }): Promise<{ status: number; body: unknown }>`
  - `forward(req: AuthenticatedMedusaRequest, res: MedusaResponse, path: string): Promise<void>`: resolves the email with `req.scope.resolve(ContainerRegistrationKeys.QUERY).graph({ entity: "user", fields: ["email"], filters: { id: req.auth_context.actor_id } })`, passes `req.method`, the original query string and `req.body`, then `res.status(status).json(body)`.
  - Browser-facing errors: `{ message, code? }` exactly as the game sent them; 503 `{ message: "The game server isn't configured (GAME_API_URL, GAME_ADMIN_KEY)" }`; 502 `{ message: "Can't reach the game server" }`.
  - `/admin/*` routes are authenticated by Medusa by default; add no middleware.

- [ ] **Step 1: Write the failing unit tests** for `callGame` with a stub `fetchImpl`:

```ts
it("sends the key and email, keeps the query string and JSON body", async () => {
  const seen: any[] = []
  const fetchImpl = (async (url: string, init: any) => { seen.push({ url, init }); return new Response('{"ok":true}', { status: 200 }) }) as any
  const r = await callGame({ email: "a@example.com", method: "POST", path: "/rooms/3", search: "?x=1", body: { track: "short" }, env: ENV, fetchImpl })
  expect(r).toEqual({ status: 200, body: { ok: true } })
  expect(seen[0].url).toBe("http://game.test/api/admin/rooms/3?x=1")
  expect(seen[0].init.headers).toMatchObject({ "x-admin-key": KEY, "x-admin-email": "a@example.com", "content-type": "application/json" })
  expect(JSON.parse(seen[0].init.body)).toEqual({ track: "short" })
})
it("passes the game's error status and body through", async () => { /* 403 { message, code: "not_admin" } → same */ })
it("answers 503 when not configured and 502 when the game server is unreachable", async () => { /* env {} → 503; fetchImpl throws → 502 */ })
it("never puts the key in a response body", async () => { /* for 200, 403, 502, 503: JSON.stringify(r.body) does not contain KEY */ })
```

- [ ] **Step 2: Run:** `cd apps/backend && npm run test:unit -- src/lib/__tests__/game-client.unit.spec.ts` → FAIL (module not found).
- [ ] **Step 3: Implement `callGame` and `forward`, then the 15 route files.** A GET sends no body; the timeout is 15 s (`AbortSignal.timeout(15_000)` → 502).
- [ ] **Step 4: Run** the unit test (PASS), then `npm run build && npm run lint` (exit 0).
- [ ] **Step 5: Manual check:** with the game dev server running (`ADMIN_SERVICE_KEY` set) and Medusa `npm run dev`, sign in at `http://localhost:9000/app` with a Medusa user whose email is on the game team, then in the browser console `await (await fetch("/admin/game/me", { credentials: "include" })).json()` → `{ admin: { role: ... } }`.
- [ ] **Step 6: Commit:** `git add -A && git commit -m "Admin API routes that forward to the game server"`

---

### Task 5: Medusa admin: shared client, formatting, rules form, team gate

**Files (under `apps/backend/src/admin`):**
- Create: `lib/game-api.ts`, `lib/format.ts`, `lib/rules-form.ts`, `lib/use-game-me.ts`, `components/game-gate.tsx`
- Test: `lib/__tests__/rules-form.unit.spec.ts`

**Interfaces:**
- Produces:
  - `class GameApiError extends Error { status: number; code?: string }`; `gameApi<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T>` (fetches `/admin/game${path}` with `credentials: "include"`, throws `GameApiError` with the server's `message`/`code`).
  - `format.ts`: `coins(cents)`, `secs(ms)`, `dateTime(ms|iso)`, `PHASES` (label + `@medusajs/ui` StatusBadge color: betting green, closed orange, racing red, settled blue, void grey), `TRACK_INFO` (copy of `src/admin/format.ts` in ballrace: Short "15–30 s", Medium "30–45 s", Long "45–60 s" with their `detail` lines), `MARBLES` (1 Ember … 7 Aurora), `ROLE_LABEL`, `ROLE_HINT`. No emoji characters.
  - `rules-form.ts`: a copy of ballrace `src/admin/rules-form.ts` (`FIELDS`, `toText`, `fromText`, `show`, `expectedReturn`, `RuleKey`), adapted to Medusa style (it is framework-free, so the copy is mechanical).
  - `useGameMe(): { admin: GameAdmin | null; isLoading: boolean; error: GameApiError | null; can(role: "viewer" | "admin" | "owner"): boolean }` (react-query key `["game-me"]`, 60 s stale time).
  - `<GameGate>{children}</GameGate>`: loading spinner; on `not_admin` the copy "You're not on the marble race team. Ask an owner to add {email}." (email from Medusa's `/admin/users/me`); on `disabled` "Your marble race access is turned off."; on 502/503 "Can't reach the game server." plus the message; else children.

- [ ] **Step 1: Write the failing test** `rules-form.unit.spec.ts`: `fromText("payouts_pct", "3, 1.5, 1.1")` equals `[300, 150, 110]`; `toText("max_bet_per_round", 500000)` equals `"5000"`; `fromText("bet_seconds", "abc")` throws.
- [ ] **Step 2: Run:** `npm run test:unit -- src/admin/lib/__tests__/rules-form.unit.spec.ts` → FAIL.
- [ ] **Step 3: Implement the five files.**
- [ ] **Step 4: Run** the test (PASS) and `npm run build && npm run lint` (exit 0).
- [ ] **Step 5: Commit:** `git add -A && git commit -m "Admin: game API client, formatting, rules form, team gate"`

---

### Task 6: Medusa admin: Rooms overview and Room page

**Files:**
- Create: `src/admin/routes/game/page.tsx` (sidebar: `defineRouteConfig({ label: "Marble Race", icon: <an @medusajs/icons icon> })`), `src/admin/routes/game/rooms/[id]/page.tsx`

**Interfaces:**
- Consumes: Task 4 routes; Task 5 `gameApi`, `GameGate`, `useGameMe`, `format`, `rules-form`.
- Behaviour to match ballrace `src/admin/views/OverviewView.vue` and `RoomView.vue`:
  - Overview, polled every 3 s: engine state (warning banner when not running), totals (staked, house net, edge, players, online), rooms table (name + "{Track} track" + "own rules", status with betting countdown, round, watching, jackpot, best run, staked, house net, on/off `Switch` for admins), **Add room** (admin).
  - Room page, polled every 3 s (rounds every 5 s): header status, track, round, watching; **Edit** drawer (name, track `Select` with `TRACK_INFO` options and the hint "Changing the track clears this room's Best Run record (…). The jackpot stays." when it changes and a record exists, on/off); **Room rules** drawer (fields from `FIELDS` except `start_balance`, empty = game rule shown as placeholder); **Reset Best Run** confirm (`usePrompt` from `@medusajs/ui`); stats panel; recent rounds table (result hidden while betting).
  - Write controls render only when `can("admin")`. Every mutation error shows `toast.error(message)`.

- [ ] **Step 1:** Build both pages.
- [ ] **Step 2: Verify:** `npm run build && npm run lint` exit 0; in the browser as an admin: toggle a room off and on, change Room 1's track to Long (toast "Room saved. The new track starts with its next round."), set a room's betting window override to 20 then clear it, reset Best Run. As a viewer: no Switch, Edit, Room rules, Reset or Add room controls.
- [ ] **Step 3: Commit:** `git add -A && git commit -m "Admin: rooms overview and room page"`

---

### Task 7: Medusa admin: Rules page

**Files:**
- Create: `src/admin/routes/game/rules/page.tsx` (`defineRouteConfig({ label: "Game rules" })`, shown under Marble Race; no `nested` value applies, so place it as `routes/game/rules`)

**Interfaces:**
- Consumes: `GET/PUT /rules` (`{ rules, defaults, version, updatedAt, expected_return }`, PUT `{ rules, version, note }`), `GET /rules/history`, `POST /rules/history/:id/restore` (`{ version }`).
- Behaviour to match `RulesView.vue`: form of every `FIELDS` entry with hints and suffixes; live "house edge" from `expected_return`; optional note; Save sends the loaded `version`; a 409 shows "Someone saved the rules since you opened them. Reload to see their version." with a Reload button; history table (version, when, who, note, **Restore** for admins, confirm first).

- [ ] **Step 1:** Build the page.
- [ ] **Step 2: Verify:** build + lint exit 0; save a change with a note; open the page in two tabs, save in one, save in the other → the 409 message; restore the previous version.
- [ ] **Step 3: Commit:** `git add -A && git commit -m "Admin: game rules and saved versions"`

---

### Task 8: Medusa admin: Players and Player pages

**Files:**
- Create: `src/admin/routes/game/players/page.tsx` (`label: "Players"`), `src/admin/routes/game/players/[id]/page.tsx`

**Interfaces:**
- Consumes: `GET /players?q&limit&offset` (rows include `account`: email or null), `GET /players/:id` (player, ledger, bets), `POST /players/:id/adjust` (`{ amount: coins (+/-), note }`).
- Behaviour to match `PlayersView.vue` / `PlayerView.vue`: search box (debounced 300 ms), "Guest" or account email, balance, created, last seen; pagination 50 per page; player page with balance, ledger (reason, amount, balance after, round, admin, note) and bets; **Credit / debit** drawer for admins (amount in coins, required note); a debit below zero shows the game's 400 message.

- [ ] **Step 1:** Build both pages.
- [ ] **Step 2: Verify:** build + lint exit 0; search finds an `@example.com` account; credit 10 coins with a note, then the ledger row shows your email; debit more than the balance → error toast, balance unchanged.
- [ ] **Step 3: Commit:** `git add -A && git commit -m "Admin: players and player ledger"`

---

### Task 9: Medusa admin: Activity and Team pages

**Files:**
- Create: `src/admin/routes/game/activity/page.tsx` (`label: "Activity"`), `src/admin/routes/game/team/page.tsx` (`label: "Team"`)

**Interfaces:**
- Consumes: `GET /activity?before&limit`, `GET/POST /team`, `POST /team/:id` (`{ name?, role?, disabled? }`).
- Behaviour:
  - Activity matches `ActivityView.vue`: newest first, "Load more" with `before`, who, action, target, details (changed fields from → to).
  - Team (owner only; others see "Only owners manage the team."): list email, name, role, status (Active / Off), last seen; **Add** drawer (email, name, role with `ROLE_HINT`), role select and on/off per row; the last-owner rule's 400 message as a toast. Above the table: "Team members sign in with a Medusa admin account using the same email. Invite them in Settings → Users."

- [ ] **Step 1:** Build both pages.
- [ ] **Step 2: Verify:** build + lint exit 0; add `viewer@example.com` as viewer, create the Medusa user (`npx medusa user -e viewer@example.com -p <pw>`), sign in as them: overview loads, no write controls, Team says owners only; demote the only owner → error toast.
- [ ] **Step 3: Commit:** `git add -A && git commit -m "Admin: activity log and team"`

---

### Task 10: Game server: remove the Vue portal and Neon Auth admin sign-in

**Files:**
- Delete: `src/admin/` (whole Vue app), `admin.html`
- Modify: `server/admin-api.ts` (remove `/session`, `/login`, `/logout`, `/team/:id/sign-out` and the cookie path in `handle`; header comment lists the service-key contract), `server/admins.ts` (remove `signIn`, `current`, `logout`, session helpers, `COOKIE`, `SESSION_MS`; `active` becomes `last_seen_at is not null`; `bootstrap` unchanged), `server/app.ts` (`/admin` and `/admin/*`: 302 to `ADMIN_PORTAL_URL` when set, else a 404 text "The admin portal has moved to the Medusa admin."), `server/index.ts` (`ADMIN_PORTAL_URL`), `vite.config.ts` (drop `admin` input, the `/admin` dev rewrite, `@vitejs/plugin-vue`; add the same redirect in the dev middleware), `package.json` via `npm uninstall vue vue-router @vitejs/plugin-vue vue-tsc` (build and typecheck scripts use `tsc --noEmit`), `scripts/admin.ts` (help text: team members sign in through Medusa), `tests/admin.test.ts` (drop the Neon Auth admin sign-in tests; all admin route tests use the service-key client), `tools/account-e2e.mjs` (drop the admin portal section), `README.md` (Admin section: Medusa admin, env vars, adding a team member), `.env.example`, `render.yaml` (`ADMIN_PORTAL_URL`)

**Interfaces:**
- Consumes: Task 2 service-key path (now the only admin auth).
- Produces: game server with no admin UI; Neon Auth used for player accounts only.

- [ ] **Step 1: Update the tests first:** `GET /admin` → 302 with `location` equal to `ADMIN_PORTAL_URL`; without it → 404 containing "moved to the Medusa admin"; `POST /api/admin/login` → 404; a request with only a cookie → 401.
- [ ] **Step 2: Run:** `npx vitest run tests/admin.test.ts` → the new tests FAIL.
- [ ] **Step 3:** Make the removals and edits above.
- [ ] **Step 4: Verify:** `npm run build` exit 0; `npx vitest run` all pass; `node tools/account-e2e.mjs http://localhost:5173` all player checks pass; `grep -rn "vue\|admin.html" --include=*.ts --include=*.json --include=*.html . | grep -v node_modules` prints nothing relevant.
- [ ] **Step 5: Commit:** `git add -A && git commit -m "Remove the Vue admin portal; admins use the Medusa admin"`

---

### Task 11: End-to-end check and deploy notes

**Files:**
- Create: `ballrace-medusa-server/tools/admin-e2e.mjs` (Playwright, same launch options as ballrace `tools/account-e2e.mjs`; usage `node tools/admin-e2e.mjs <medusa url> <owner email> <owner password> <viewer email> <viewer password>`)
- Modify: `ballrace-medusa-server/README.md` (replace the starter text with: what this is, env vars, `npm run backend:dev`, creating admin users, how the game team works, deploying)

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Write the e2e script** with these checks: owner signs in at `/app/login`; the sidebar has "Marble Race"; the rooms table lists the game's rooms (count equals `GET <game>/api/game/rooms`); turning Room 2 off shows it off on the game's `/api/game/rooms` within 5 s, then back on; the Rules page saves a note-only change and history gains a row; the viewer sees no `Switch` and no "Add room"; a Medusa user not on the team sees the not-on-team message; no page errors.
- [ ] **Step 2: Run** against both dev servers. Expected: all checks PASS.
- [ ] **Step 3: Deploy notes in the README:** Render web service for `apps/backend` (build `npm ci && npm run build`, start `cd .medusa/server && npm ci --omit=dev && npm run start`; at least 2 GB RAM; Medusa's own database (`DATABASE_URL`); `REDIS_URL` recommended; `JWT_SECRET`, `COOKIE_SECRET`, `ADMIN_CORS`, `AUTH_CORS` set to the Medusa URL; `GAME_API_URL` = the game's Render URL; `GAME_ADMIN_KEY` = the game's `ADMIN_SERVICE_KEY`). The game service sets `ADMIN_SERVICE_KEY` and `ADMIN_PORTAL_URL=<medusa url>/app`. Creating the services is the user's job in the Render dashboard.
- [ ] **Step 4: Commit:** `git add -A && git commit -m "Admin end-to-end check and deploy notes"`
