# Marble Derby — Race Room

A 3D marble-race betting room, inspired by tabletop marble-race videos
(a wooden track with deflectors, peg fields, snake grooves, spiral drops, glass jars, steel rails and a spiral funnel at the finish, plus live commentary).
Bets use **demo coins** only; there is no real money. Without a server it plays as a single-player room in the browser; with the game server (`server/`, below) there are 40 shared rooms, run from the Medusa admin.

```
npm install
npm run dev        # http://localhost:5173 (single-player room until DATABASE_URL is set, see below)
npm run build      # game and race simulation, for `npm start`
```

## The room

Rounds run back to back, about 75 s each:

1. **Betting, 15 s.** The same 7 marbles race every round, numbered 1–7. Pick a chip (10 / 50 / 100 / 500) and a bet method: **Single** (tap marbles to stake on them; you can back any number) or **Correct result** (tap 2 to 7 marbles in finishing order, then **Bet**; you can hold several sequences). Stakes leave your balance as you place them. **Cancel bet** returns them all, **Rebet** places your bets from your last round in the room again (while you have none), and **×2** doubles every stake. Each card shows that marble's 1st-place count and median finishing place.
2. **Race, about 45–55 s.** The betting sheet closes, a 3-2-1 countdown runs and the race plays.
3. **Results, 7 s.** The full finishing order with times, what each bet returned, and your net for the round. Then the next round opens.

| Rule | Detail |
|---|---|
| **Payout: Single** | A bet returns stake ×3 if its marble finishes 1st, ×1.5 for 2nd, ×1.1 for 3rd. 4th–7th lose the stake. |
| **Payout: Correct result** | The picks must finish in exactly that order, starting from 1st place. 2 marbles return stake ×20, 3 ×101, 4 ×363, 5 ×999, 6 ×2000, 7 ×4000; anything else loses. (Every order is equally likely, so 6 and 7 picks win in the same races.) |
| **Best Run jackpot** | Starts at 200; 4% of every bet in every round is added. When a race's winning time beats the fastest winning time on record, the jackpot is shared by stake among everyone with a Single bet on that winner (your own stake ÷ everyone's on the winner, in whole cents rounded down), then resets to 200 plus the cents that rounding left over. Correct result bets feed the jackpot but don't share it. If nobody backed the winner the record still updates and the jackpot rolls over. The very first race only sets the record. In this single-player room "everyone" is you: you get the whole jackpot and it resets to 200. |
| **History** (📊) | Per marble: 1st-place count, win %, and median finishing place over all rounds; the Best Run record; the last 10 rounds with your net. On the game server the dialog also has **My bets**: your bets round by round, newest first (20 rounds a page, **Show more** for older ones). |
| **Balance** | Demo coins, starting at 1,000, saved in `localStorage`. A **+1,000 demo coins** button appears when you can't afford the smallest chip, and History has a reset. Bets on a round that never finished (page closed mid-round) are refunded on the next load. |

This is the single-player room (`src/local.js`). The shared rooms run on the game server, which draws each round's result, holds the balances and the shared jackpot, and sends the race to every player in the room, since anything decided on the client can be tampered with.

## How a race works

**The result is decided before the race starts; the race is an animation of that result.**

1. **Draw.** When the betting window opens, the 7 marbles' finishing order is drawn at random. For testing, `?result=sol,moss,jam,ember,riptide,obsidian,aurora` fixes the first round's order (all 7 ids).
2. **Pre-simulate.** The course is built (in the single-player room drawn at random for the track; on the game server it is the room's fixed course with a new seed each round) and the race is simulated silently with cannon-es at 120 Hz, during the betting window. Every marble has identical physics. Every body's position and rotation are recorded at 60 Hz, along with finishes, stalls and collision clacks. This takes about 2–6 s on a desktop CPU. Meanwhile the marbles stand on the grid in number order; when it's done they hop to the slots the simulation used.
3. **Cast.** The bodies are ranked by how they finished. The body that came k-th gets the look of the marble the result puts k-th.
4. **Play back.** The recording is played back with the countdown, chase camera, commentary and standings. The finishing order is always the drawn result. The browser console logs the order and course before the race starts.

| Piece | Design |
|---|---|
| **Field** | 7 fixed marbles: 1 Ember, 2 Riptide, 3 Moss, 4 Sol, 5 Jam, 6 Obsidian, 7 Aurora (from a roster of 15 original marbles, each with its own procedural look). |
| **Tracks** | Every room runs one of three tracks (`TRACKS` in `server/courses.ts`), set per room in the Medusa admin. Rooms take turns when created: Room 1 Short, Room 2 Medium, Room 3 Long, Room 4 Short… Each course has one **slow zone** (pace ÷2) and one or two **boost pads** (pace ×2) among its obstacles, never two zones side by side (so a course with few obstacles may start or end with one; a Long course always starts with an obstacle); the shorter the race, the fewer obstacles. A zone is a strip a third of the track wide, at a random spot across the track each round. **The whole race finishes inside its track's window**: the winner no sooner than it opens, the last marble no later than it closes. Before a round opens, the server simulates the room's course with a drawn seed; a race that doesn't fit (a marble still running at the end of the window, or a winner too fast) is never shown: it draws another seed and simulates again. The next round's race is prepared while the current one plays, so this adds no wait. Paces and course lengths are tuned so most races fit first time. Measured with the one-row start and the run-up, 8 seeds per course over every allowed Short and Medium course and 213 allowed Long ones (spread over its lengths, then a fresh uniform draw): Short (1 obstacle, 1 level, 1 boost pad, pace 2.7) 100% of races fit, Medium (2 obstacles over 3 levels, 2 boost pads, pace 3.3) 98%, Long (4 obstacles over 3 levels including one Spiral Drop, 2 boost pads, pace 3.0) 90%, about 1.1 tries on average. Every Short, Medium and Long course measured fits at least 8, 6 and 4 seeds of 8. Long's lower limit went from 75 to 78 with the run-up: Long courses of 76–77 opening with the Snake Grooves or a Spiral Drop and then a boost pad had their winners in too early. Races measured (5th–95th percentile): Short 17–22 s winner / 22–27 s last; Medium 32–38 / 37–44 s; Long 45–52 / 52–59 s. Local mode checks its routes the same way. |
| **Room courses** (`server/courses.ts`) | A room's course is a list of pieces (the obstacles and the two zones), stored in `race_rooms.course`. The room runs that course every round and only the seed is redrawn, so the layout of obstacles stays and the race changes. The rules: the track's number of obstacles (Short 1, Medium 2, Long 4 with one Spiral Drop), each obstacle at most once, one slow zone, the track's boost pads (1, 2, 2), no two zones side by side, a Long course starting with an obstacle rather than a zone ("Long courses start with an obstacle"; Short and Medium courses can only start with a zone, and do), and a length the track can race (`run`, the horizontal length of the levels, the start board's run-up included: Medium up to 70 units, Long 78–86; Short has no limit), checked by `courseError`, which answers with the reason (the counts are checked first, then the Long start, then the length). A room whose saved course is no longer allowed (for example a Long course saved before the start rule, or one shorter than 78) runs its track's default course instead; the saved course stays in the database. `courseEstimate` gives when the last marble is expected home (a whole second and a range); its weights are fitted to simulated races, so after a change to the physics or to a module run `node tools/course-estimate.mjs --fit`, paste the table it prints into `courses.ts`, then run the script again without `--fit` to see how close it is (with the current weights: within 0.4 s on average on Short, 0.4 s on Medium and 0.7 s on Long). Every room starts with a default course for its track (`defaultCourse`: three per track, taken in turns by room position). The Long defaults changed with the start rule and the 78 limit (two started with a slow zone, the third was 75.5 long): now Chopstick Bridge, Steel Rails, boost, Spiral Drop, slow, Block Party, boost (83.2); Peg Forest, boost, Wedge Gauntlet, boost, S-Bend Slalom, Spiral Drop, slow (78.4); Steel Rails, boost, Marble Jar, slow, Snake Grooves, boost, Spiral Drop (84.6), each fitting 23–24 of 24 seeds. Short and Medium defaults are unchanged (24 of 24 each). Changing a room's course or track clears its Best Run record (the jackpot stays), because times on another course don't compare; a changed track without a course resets the course to the track's default. |
| **Course** | A zig-zag tower of levels (1 or 3), 4.5 units wide (wide enough to fill the camera's view), joined by banked hairpin turns, ending at the golden spiral funnel. A game-server room runs its fixed course (**Room courses** above); in the single-player room, as on the server before room courses, the obstacles are drawn at random for each round, without repeats, never the same module twice in a row. Each level is padded with a plain straight to the same length, so the hairpins line up at both ends of the tower. Every board meets the next flush, hairpins included: no step down and no slot under the joint. The visible floors and rails are mitred where the slope changes (cut upright next to a hairpin), so no gap shows from any side; the Chopstick Bridge's felt tray and the Spiral Drop's catch board run on to the joint and meet the next board level. `tests/tracks.test.ts` casts rays down either side of every joint to pin it. Rounds from before tracks (7 obstacle modules, no zones) still replay as they were. |
| **Pace** | A pace governor in the pre-simulation keeps every section at about the same speed. Every tick, each marble's speed along the track is nudged toward a cruising pace of 3.0 units/s, so obstacles deflect marbles but can't stall or rocket them. Each marble's target drifts ±12% over time, so the pack stays close but the lead keeps changing hands. Off the gate the drift is off: it fades in between 1 and 3.5 s, so every marble leaves the gate at the same speed and the pack stays level for about 2 s before the race opens up. In the spiral bowls a separate governor holds each marble near orbital speed for its radius and lets it creep inward at a rate drawn afresh for each bowl: about one lap (3–6 s) in a Spiral Drop and about two (4–9 s) in the finish bowl. At each hole's lip the orbit is braked so nobody circles it for long. `?pace=N` sets the cruising speed and `?pace=0` turns the governor off. |
| **No launching** | Obstacles are 0.42 high, taller than a marble. Marble-to-marble knocks are soft (restitution 0.15), and upward speed is capped at 1.1 units/s (a hop of about 0.06), so a collision in the pack can't carry a marble over an obstacle. The stall detector's deliberate hop is exempt for half a second. |
| **No riding** | A marble can't climb onto another: the pace governor won't push a marble into the one right in front of it (it matches that marble's speed instead), and two touching marbles with one clearly above the other are eased apart sideways each tick until both are back on the board (`tools/stack-test.mjs` measures it). |
| **Shortcut guard** | A marble that leaves the track and lands further along the route is put back where it left, so nobody can win by skipping part of the course. |

### Course modules (`src/track.js`)

| Module | What it does |
|---|---|
| **Starting gate** | All 7 marbles wait side by side in one row behind a chopstick gate that lifts on GO (0.62 apart, centre to centre: the row spans 3.7 of the track's 4.5), so every marble starts the same distance from the finish. The start board runs on 6.8 past the gate as a plain run-up (`START_RUN_UP` in `src/track.js`): the pack reaches the first piece about 2.4–2.7 s after GO, level and spread across the track, so no marble gets to a slow zone or a boost pad, or an obstacle, ahead of the others. The betting view and the countdown stand far enough back that the whole row is on screen. |
| **Wedge Gauntlet** | Staggered rows of white triangle deflectors (three, then two with angled deflectors off both walls), so there is no clear lane along the rails. |
| **Peg Forest** | A Galton-board field of thick pegs, rows of five and six (half-pegs set into the walls); every gap is about 1.5 marbles wide. |
| **S-Bend Slalom** | Alternating baffles from each wall reaching 0.6 past the centreline at a glancing angle (inner end downhill), so marbles have to weave from side to side. |
| **Block Party** | Toy blocks in staggered rows across the full width (three, then two with deflectors off both walls), turned so a corner points uphill. Every gap is at least 0.6 (1.5 marbles): a gap about one marble wide would jam. |
| **Chopstick Bridge** | Four lanes of chopstick rails over a gap. The outer lanes slowly widen; marbles that fall land on a slow felt tray. |
| **Slow Zone** | A red and white striped strip (4 units long, a third of the track wide, at a random spot across it) under a SLOW ÷2 sign: the pace governor's target is halved while a marble is on it, and it brakes harder there, so marbles cross at about half speed (1.6 units/s measured against 3.2 on plain boards). |
| **Boost Pad** | A blue strip with yellow chevrons (5 units long, a third of the track wide, at a random spot across it) under a BOOST ×2 sign: the target pace is doubled and pushed harder, so marbles cross at about double speed (5.5–5.9 units/s measured). |
| **Felt Buffer**, **Speedway** | No longer drawn (the slow zone and boost pads replaced them); they still build so older rounds replay. |
| **Snake Grooves** | Five fixed serpentine lanes carved side by side. Each marble picks a lane at the mouth and follows its wiggle to the end. The wiggle's size and wavelength vary per course, and the walls are slick so the curves steer without braking. |
| **Spiral Drop** | A guide wall sends everyone into the left lane, which feeds a carved wooden spiral bowl tangentially (the rim is open along the whole near side, so a stray that hops the guide still rolls in). The bowl is carved into a square plate boxed in down to a catch board, with a tunnel mouth at the back. Marbles lap it, fall through the hole (wide enough that two can't wedge across it) onto the catch board, and carry on to the next module. |
| **Marble Jar** | Glass jars full of small marbles in three rows: a pair, one in the middle between angled wall deflectors, then a pair again. No clear lane past them; the gaps beside the walls are 0.55. |
| **Steel Rails** | Steel rods propped on yellow sponge cubes, laid diagonally across the board in a zig-zag. Each runs from one rail to just past the centre, so marbles ride it, roll off the open end and get caught by the next one heading back. The rods sit at marble-centre height and are slick, so marbles ride them rather than hopping over. |
| **Hairpin** | A 180° turn to the other column that drops 2 units and is banked mid-turn. The floor is a smooth trimesh, and the walls are a separate low-friction body so marbles riding them keep their speed. The chase camera swings round with the marbles. |
| **Straight** | Plain filler that evens out the level lengths. |
| **Final chute + Golden Spiral** | Marbles enter the bowl tangentially, lap it about twice and drop through the hole into the finish cup. Finish order is the order they drop. |

### Presentation

| Feature | Details |
|---|---|
| **Race** | The starting grid during betting, a 3-2-1 countdown and a chase camera that follows the leader (or toggle to follow the marble you staked most on). An overhead view takes over at the spiral. The HUD shows live standings with marble numbers (a ★ and a red row mark a marble you have a Single bet on; finish times and the timer have 2 decimals) and name tags; if you have Correct result bets, columns **B1** to **B3** beside the standings show up to 3 of them, biggest stake first: beside each marble's row, the place you picked it for in that bet (1, 2, 3…, moving with the marble as the standings change), and nothing beside a marble that isn't in it. Yellow subtitle-style commentary covers lead changes, zone entries, stuck marbles and finishes. While the pack leaves the gate level (until two marbles are a marble's width apart along the course), the standings hold the gate order (by number) and there are no lead-change calls; lead calls start once the pack has spread and the pace drift is fully in (3.5 s), so the first call after "And they're off!" is the first piece's (`src/scenes/start.js`). |
| **Camera** | The chase camera stays near the track's centreline, following only a quarter of its marble's sideways position, so the wide track fills the frame and the neighbouring column stays out of view. The next level comes into view in each hairpin. Off the gate, while the pack is a level row on the run-up, it aims at the middle of the row and stands back just far enough that all seven marbles are on screen (on a phone; in landscape they already are), then eases into the usual chase over 1.2 s once the pack opens up or reaches the first piece. |
| **Layout** | Portrait: the betting sheet slides up from the bottom and the grid is framed above it. Landscape: the sheet is a right-hand column. |
| **Audio** | All sound effects are synthesized with WebAudio; there are no audio files. |

Marbles occasionally get wedged, just as they do on a real track. A stall detector hops them toward the centre, and if they're still stuck it bumps them forward. These happen during the pre-simulation, so they are part of the recording. Every race also has hard time limits.

## Game server: 40 rooms + admin API (`server/`)

A small Node server (TypeScript, run directly by Node 24, no framework; laid out like Draw Tycoon's) serves the games hub at `/`, the game at `/ball-race`, runs the shared rooms, and serves the admin API for the Medusa admin (`/admin` redirects there). Everything lives in Postgres. When the server runs the rooms (`GET /api/status` says `game: true`), the client opens on a lobby of rooms; without a database it falls back to the single local room. `/ball-race?mode=local` forces the local room.

**Games hub** (`/`, `index.html`, `src/hub/`): a grid of games. PLAY opens a confirmation popup, then the game. The site name, ticker, popup text and the list of games (a game without a `url` shows as Coming soon) are in `src/hub/games.js`. The hub forwards old `/#room=N` links to `/ball-race#room=N`; visiting `/ball-race` directly skips the popup. A game hosted as its own service (Sword Forging) has `launch` instead of `url`: it shows PLAY once `/api/status` lists it in `games` (Coming soon otherwise), and confirming the popup asks this server for a one-time link to the game as this browser's player (`src/wallet.js`, the same guest or account as Marble Derby), then opens it. If that fails, the popup stays open with the reason. See Platform: launch and wallet API.

**How a server round works.** Each room loops on its own. A worker thread simulates each round's race before the round opens (the next one while the current one plays), using the room's course with a seed drawn until its race fits the track's time window. When the round opens, the server draws the finishing order from a crypto RNG, keeps it secret and publishes `sha256(order + salt)`, so players can verify it afterwards. The simulation is the same code as the browser's (`src/sim/core.js`, bundled to `server/sim/dist/sim.mjs` by `npm run build:sim`). When bets close, the order and salt are revealed. The race plays from `race_starts_at`, and every player in the room plays back **the server's recording**, about 120 KB per round. The server then settles: payouts by place, a share of stakes into the room's jackpot, and the Best Run check (a new record pays the jackpot to the Single bets on the winner, by stake).

Why ship a recording? Each JavaScript engine is fully repeatable on its own, but Node and Chromium already differ in the 10th decimal place about 12 s into a race (different V8 versions), and physics amplifies that into a different race. `tools/determinism-test.mjs` shows it.

| Piece | Details |
|---|---|
| **Data** (`server/db.ts`, `server/store.ts`) | Tables, all starting with `race_` so the game can share a database: `race_rooms` (name, on/off, track, course, rule overrides, jackpot, Best Run record), `race_rounds` (seed, course, secret result + hash, rules snapshot, phase, official times, totals), `race_bets`, `race_players` (a guest's wallet, or a Neon Auth account's), `race_ledger` (every balance change), `race_config_revisions` (every saved version of the rules, with who saved it), `race_admins` (the team), `race_admin_log`, and `race_admin_sessions` (unused now: sign-in moved to the Medusa admin; the table is left in place). Created on start. Money is integer cents. Balances change only through one conditional SQL update (it can't go negative, even with concurrent bets) plus a ledger row. |
| **Engine** (`server/engine.ts`) | Starts with the server unless `GAME_ENGINE=off`; run it on exactly one server instance. It creates 40 rooms on first start (each with its track's default course), staggers their rounds, and simulates in a worker-thread pool. On start it voids rounds a restart interrupted and refunds their bets (a deploy's SIGTERM stops the rooms first). On start it also clears every Best Run record set on a course other than its room's current one (the jackpots stay), in case an older server was still running when a room's course changed. The first start after room courses are deployed gives every existing room its track's default course and clears its old Best Run record once, because that record was set on random courses (the jackpots stay). Rule and course changes apply from each room's next round. |
| **Rules** (`server/rules.ts`) | Betting/countdown/results times, payouts by place and for Correct result (2 to 7 marbles), chips, per-round stake limit, jackpot start and share, new-player coins. Every field is range-checked on save, for the global rules and for room overrides. |
| **Player API** (`/api/game/*`, `server/game-api.ts`) | `POST /api/game/players` (guest + token), `GET /api/game/me`, `GET /api/game/me/bets` (your bet record, newest rounds first, 20 a page, `?before=<round id>` for older ones), `GET /api/game/rooms`, `GET /api/game/rooms/:id`, `GET /api/game/rooms/:id/events` (server-sent events: room state on every phase change, heartbeat every 15 s), `POST`/`DELETE /api/game/rooms/:id/bets` (`{ picks, amount, round_id }`: one marble or a sequence; `POST …/bets/double` and `…/bets/repeat` are ×2 and Rebet), `GET /api/game/rooms/:id/history`, `GET /api/game/rounds/:id/recording`, `GET /api/game/rounds/:id/mine`, `POST /api/game/account`. Guests send their token in `x-player-token`; signed-in players send their Neon Auth token as `Authorization: Bearer` (see Player accounts). Same address as the game, so no CORS. |
| **Admin API** (`server/admin-api.ts`) | What the Medusa admin dashboard shows and does. **Rooms**: engine status, rounds, total staked, house net, players and wallet totals, every room live (phase, countdown, round, watchers, jackpot, best run, staked, house net) with on/off switches and **Add room**. **Room** page: rename, on/off, track, course (**Edit course**) with its estimated end, room rules, **Reset Best Run**, recent rounds (result, times, money). Endpoints for courses: `GET /api/admin/courses` (the pieces and what each track takes), `GET /api/admin/courses/check?track=&course=id,id` (the reason a course is refused, or its estimate), and `POST /api/admin/rooms/:id` takes `course` (a list of piece ids) next to `track`; each room in the room list and detail carries its `course` and `estimate`. **Game rules**: edit with the resulting house edge; every saved version, who saved it, and **Restore**. **Players**: search, each player's ledger and bets, credit or debit coins. **Activity**: every change made by the team and who made it. **Team** (owners): admin accounts. |

### Neon (database and sign-in)

The app is set up on Neon project `red-shadow-41572363`, branch `production` (`neon.ts` declares Postgres and Neon Auth; `.neon` links the folder). `neon env pull` writes the connection details into `.env`:

| Variable | Used for |
|---|---|
| `DATABASE_URL_UNPOOLED` | The server's database connection (direct). Preferred over `DATABASE_URL` because the room engine holds a session-level advisory lock and creates tables on start, which Neon's pooler (PgBouncer, transaction mode) would break. The server is one long-running process with a pool of 10, so it doesn't need the pooler. The driver stays `postgres` (postgres.js). |
| `DATABASE_URL` | The pooled connection string; used only when the direct one isn't set. |
| `NEON_AUTH_BASE_URL`, `NEON_AUTH_JWKS_URL` | Neon Auth (managed Better Auth): player accounts. The URL is public: browsers sign in there directly, and `/api/status` hands it to them. |

How sign-in works: the browser signs in with Neon Auth (`@neon/auth`, `src/auth-client.ts`) and gets a JWT (EdDSA, 15 minutes) as its session token. It sends that to this server as `Authorization: Bearer`, and `server/auth.ts` checks it against Neon Auth's published keys (JWKS). The page's Content Security Policy allows `connect-src` to the Neon Auth origin. Neon Auth's own tables live in the `neon_auth` schema of the same database.

For production, add the site's address to Neon Auth's trusted domains (`neon neon-auth domain add https://your-app.onrender.com`; localhost is allowed already) and set up your own email sender (Neon Auth's shared sender is for development: https://neon.com/docs/auth/production-checklist).

### Player accounts

Players start as guests, as before. The 👤 button signs in or creates an account (email and password, via Neon Auth). The first time an account signs in, it takes over that browser's guest wallet, coins and history, and the guest token stops working. On any other device, signing in opens the same wallet (that device's own guest wallet is left alone, never merged). Signing out gives the browser a new guest wallet. A forgotten password is reset with a code Neon Auth emails. If Neon Auth ends the session mid-game, the game asks to sign in again (or play as a guest) instead of quietly switching wallets. Players don't need to verify their email.

### Platform: launch and wallet API (`server/platform.ts`, `server/platform-api.ts`)

Games can also run as their own services, with their own repo, server and database (Sword Forging is the first).
This server is then their **platform**: it owns the hub, the players, accounts and the wallet, and the game
moves coins only through the wallet API below, so a player has one balance across every game. Marble Derby
itself still runs inside this server and uses the wallet directly.

`PLATFORM_GAMES` names the hosted games (JSON). Unset or empty, every route here answers 404 and the hub
shows such a game as Coming soon. Anything wrong in it (bad JSON, a duplicate id, a bad url, a key under 32
characters) turns the whole list off with one `[platform]` warning in the log.

```
PLATFORM_GAMES='[{ "id": "sword-forging", "url": "https://sword.example.com", "key": "<openssl rand -hex 32>" }]'
```

| Route | Who | What |
|---|---|---|
| `POST /api/platform/launch` `{ game }` | the player (guest token or bearer, as `/api/game/*`) | `{ url }`: the game's address with `?launch=<token>`, a one-time token valid 2 minutes, for that game only |
| `POST /api/wallet/launch/redeem` `{ token }` | the game's server | `{ player: { id, name }, balance }`; 404 `bad_launch` for a used, expired or other game's token |
| `GET /api/wallet/players/:id` | the game's server | `{ player: { id, name }, balance }`; 404 `no_player` |
| `POST /api/wallet/debit` `{ player_id, tx_id, amount, ref }` | the game's server | takes `amount` cents → `{ balance_after, duplicate }` |
| `POST /api/wallet/credit` (the same body) | the game's server | pays `amount` cents → `{ balance_after, duplicate }` |

- **Game requests** carry `x-game-id` and `x-game-key` (compared in constant time); a missing or wrong key is
  401 `bad_game_key`. They skip the per-IP rate limit, since a game server makes every player's calls from one address.
- **Idempotent:** a debit or credit is stored under (game, `tx_id`), one row in `race_wallet_tx`. Repeating it
  with the same player, kind and amount answers as the first time with `duplicate: true` and moves nothing, even
  when the repeats arrive at the same moment; different details under a used `tx_id` are 409 `tx_conflict`. A
  game's tx ids are unique across all its players (Sword Forging uses `buy:<session>` and `cashout:<session>`), so
  a game retries a call it lost the answer to with the same `tx_id`.
- **Errors:** 400 `bad_request` (`amount` a whole number of cents from 1 to 10^12; `tx_id` 1–100 of letters, digits,
  `:`, `_`, `-`; `ref` at most 100 characters); 400 `insufficient_balance`, which is not stored, so the same `tx_id`
  can be tried again; 404 `no_player`.
- **Ledger:** every movement is a `race_ledger` row with reason `game_debit` or `game_credit` and the note
  `<game>: <ref>` (for example `sword-forging: session 42`), through the same `moveMoney` as bets.
- `/api/status` lists the hosted games a player can launch in `games` (empty without a database).

### Admin accounts

The game server has no admin pages. The team runs it from the **Medusa admin** dashboard, a separate project that calls this server's `/api/admin/*` (server to server). Team members sign in at the Medusa admin with a Medusa account that uses the same email as their entry on the team here. Roles:

| Role | Can |
|---|---|
| **Owner** | Everything, including the team: add members, change roles, disable accounts |
| **Admin** | Game rules, rooms, player balances |
| **Viewer** | See everything, change nothing |

- **`ADMIN_SERVICE_KEY`:** the shared secret the Medusa admin sends as `x-admin-key` (set the same long random value there, e.g. `openssl rand -hex 32`), with `x-admin-email` naming the team member it acts for. Unset, every admin request is refused (401 `bad_key`). Requests with the key skip the per-IP rate limit.
- **`ADMIN_PORTAL_URL`:** where `/admin` redirects to (the Medusa admin's address). Unset, `/admin` is a 404 saying the portal has moved.
- **First owner:** on a start with no admin accounts, the server makes `ADMIN_EMAIL` the owner.
- **Adding a team member:** an owner adds them in the Medusa admin, or run `npm run admin -- add you@example.com [owner|admin|viewer] [name]`. They sign in at the Medusa admin with a Medusa account using that email. `npm run admin -- list` shows the team and `-- enable you@example.com` turns a disabled account back on.
- **Protection:** the server checks the key (constant-time), then reads the team member by email on every request, so a role change or a disabled account takes effect at once. The last owner can't be demoted or disabled. Writes are JSON only. Players still sign in with Neon Auth; that is separate.

### Running it locally

```bash
npm install
npm run db          # local Postgres (no install needed); keep it running, copy the URL it prints
cp .env.example .env   # then set DATABASE_URL and ADMIN_EMAIL (or `neon env pull` for Neon + Neon Auth)
npm run dev         # hub + game + rooms + admin API on http://localhost:5173 (game at /ball-race)
npm test            # money, bets, settlement, accounts, admin service key and roles, against a throwaway Postgres (Neon Auth is a stand-in)
npm run build && npm start   # production server on http://localhost:8787
```

`npm run dev` uses the database in `.env`, which is now Neon's `production` branch, and runs the rooms there. Only one server runs the rooms on a database (see Deploying), so before production uses that branch, point local work at a Neon development branch (`neon checkout dev --create`, then `neon env pull`) or set `GAME_ENGINE=off` locally.

Without `DATABASE_URL`, `npm run dev` still works: the game runs as the single local room and the admin API is off. Every enabled room runs around the clock, even with nobody watching (about 46,000 round rows a day for 40 rooms), and rounds aren't pruned yet, so switch off the rooms you don't need.

### Deploying

`render.yaml` is a Blueprint for one Docker web service (`Dockerfile`) in Render's Singapore region, next to Neon in `ap-southeast-1`. Set `DATABASE_URL_UNPOOLED` (Neon's direct connection string, the host without `-pooler`; the room engine holds a database lock that a connection pooler breaks), `DATABASE_URL`, `NEON_AUTH_BASE_URL` and `NEON_AUTH_JWKS_URL` from `neon env pull`, `ADMIN_EMAIL` for the first owner, `ADMIN_SERVICE_KEY` (the shared secret the Medusa admin sends; at least 32 random characters, the server warns at startup when it is shorter) and `ADMIN_PORTAL_URL` (the Medusa admin's address, `<medusa url>/app`). Add the service's address to Neon Auth's trusted domains.

The Blueprint lists these keys with `sync: false`, so Render asks for their values only when it creates the service. On an existing service, a key added to `render.yaml` later (such as `ADMIN_SERVICE_KEY` and `ADMIN_PORTAL_URL`) does not appear by itself: add it by hand under the service's Environment in the Render dashboard.

Rollout of the Medusa admin (in this order):

1. Deploy the Medusa admin (the `games-admin` repo; its README has the Render settings).
2. Set the same key on both services: the game's `ADMIN_SERVICE_KEY` = Medusa's `GAME_ADMIN_KEY`. On the game also set `ADMIN_PORTAL_URL=<medusa url>/app`, and Medusa's `GAME_API_URL` to the game's address.
3. Create the Medusa users for the team emails, so no team email is left unclaimed on the Medusa side: in the Medusa service's shell, `npx medusa user -e <email> -p <password>` for each (the owners first), and hand each person their password privately. The dashboard's Invite only works once the game runs this branch (only game owners can invite, and Medusa asks the game who is an owner), so before the merge the CLI is the way; after it, owners invite from the dashboard and each invite can only be accepted with its own email.
4. Merge to `main`. The game auto-deploys `main`, and that deploy removes the old `/admin` portal (it redirects to `ADMIN_PORTAL_URL`).

Rules and fields the game gains (such as the Correct result payouts, or room courses): deploy the game first, then `games-admin`. The game keeps its current value when an older admin saves rules without the new field; an older game refuses a save that contains it, or ignores the field (a room's `course`: it saves the rest and answers 200).

Players with the game open during a deploy that changes courses should reload the page: the course layout changes, so a page from before the deploy can draw a race in the wrong place.

Only one server runs the rooms on a database at a time (a Postgres advisory lock). During a deploy the new server waits until the old one has stopped; stopping voids and refunds the rounds it had open, so the lobby pauses for a few seconds. A second server on the same database just waits, so dev and production must never share a database. 40 rooms need about one CPU core for the race simulations, so the Blueprint asks for the `standard` plan; smaller plans can't keep up unless you switch rooms off. `docker compose up --build` runs the same image locally with its own Postgres.

## Debug / test tools

URL parameters: `?ts=N` plays the race back N× faster; `?bettime=N` sets the betting window in seconds; `?result=…` fixes the first round's order; `?course=spiral,x,snake,…` fixes the module at each position in the single-player room (`x` = random); `?track=short|medium|long` picks the track (default long); `?modules=N` instead draws the course from before tracks with N obstacle modules. `window.__game` exposes `placeBet(id, amount)`, `clearBets()`, `closeBets()`, `newRound()` and the round state. The `tools/` scripts drive the game headlessly with Playwright:

| Script | What it checks |
|---|---|
| `tools/bet-test.mjs` | The betting rules end to end with a fixed order: payouts, stakes, 4% into the jackpot, the jackpot paying out on a new record and rolling over otherwise, history and median place, and refunds of open bets after a reload. |
| `tools/stall-test.mjs` | Plays N full rounds. Reports pre-simulation time, finish times, stalls, respawns and shortcuts, and checks that the race and the settlement both follow the drawn order. |
| `tools/course-test.mjs` | Runs N races (optionally with a fixed `course`). Reports pre-simulation time, finishes, respawns, route shortcuts, laps and seconds in each Spiral Drop, seconds in the finish bowl, and pace by module. |
| `tools/server-test.mjs` | Against a running game server (`node tools/server-test.mjs http://localhost:8787`): guest wallets, 7 concurrent bets, bad chip / wrong round / no token / insufficient funds / Clear / late bet, hidden-then-revealed result matching its hash, payouts by place and the balance after settlement. |
| `tools/remote-test.mjs` | Server mode in the browser (dev server with `DATABASE_URL` set): lobby, a bet placed from the UI, playback in step with the server's clock, a second player joining mid-race at the same moment with the same cast, and the results balance matching the server. |
| `tools/account-e2e.mjs` | Neon Auth in a real browser against a running server and the real Neon Auth branch (`node tools/account-e2e.mjs http://localhost:8787`): guest → account (coins move), reload, dead guest token, a bet as the account (when that server runs the rooms), sign out and back in, wrong password, the page CSP. It creates `@example.com` users in Neon Auth. |
| `tools/course-estimate.mjs` | How close the estimated end of a course (`courseEstimate`) comes to simulated races, on 20 random allowed courses per track. `--fit` prints a fresh weight table to paste into `server/courses.ts` after a change to the physics or a module (see Room courses above). |
| `tools/stack-test.mjs` | Marbles riding on top of each other: seconds stacked per race and where. |
| `tools/determinism-test.mjs` | The same seed and course give the same race every time in Node and in Chromium (with other races in between and after a reload); reports that Node and Chromium differ from each other. |
| `tools/shot.mjs` | Opens a URL and saves a screenshot. |

These scripts expect a running `npm run dev -- --port 5199` (the local-room ones open `/ball-race?mode=local`, so they work with or without a database) and Playwright's Chromium with its system libraries (`npx playwright install --with-deps chromium`). Set `CHROME_PATH` to use a different Chromium binary. Rendering is software WebGL (SwiftShader), so the scripts use `?ts` to keep playback fast.
