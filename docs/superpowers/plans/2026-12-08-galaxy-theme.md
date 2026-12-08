# Galaxy Theme Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The marble race takes on the galaxy look of the sword-forging game:
- the 7 marbles become 7 planets;
- the track is a Milky Way board floating under a nebula sky with twinkling stars;
- rails and obstacles are dark metal with a soft glow;
- the UI uses sword-forging's palette, panels and fonts.

Nothing about the races themselves changes.

**Architecture:** Visual only, all drawn in code on canvases, as the game already does.
- A pinned-recording test is added first, so every later task proves the races are unchanged.
- The planets live in `src/data.js` (display data), `src/textures.js` (`planetTexture`) and `src/marbles.js`.
- The space backdrop lives in a new `src/space.js`, adapted from sword-forging's `src/smithy.js`. The race scene and
  the start use it.
- Track materials switch to a Milky Way board texture and to metal and glow materials in `src/track.js`.
- The UI is restyled in `src/style.css` and `ball-race.html`.

**Tech Stack:** three.js, canvas 2D textures, plain JS (src/), CSS, vitest; Playwright for screenshots.

**Spec:** `docs/superpowers/specs/2026-12-08-galaxy-theme-design.md`

## Global Constraints

- **Branch:** `galaxy` in `.claude/worktrees/galaxy`, from `diagonal-spike` f7e62f5. Commit locally. Never push or
  merge.
- **Visual only:** no change to physics, course layout, the start roll, timing, payouts, betting or fairness.
- **Ids:** the server's marble ids and the field order stay (`ember`, `riptide`, `moss`, `sol`, `jam`, `obsidian`,
  `aurora`, numbers 1–7):

  | No. | Id | Planet |
  |---|---|---|
  | 1 | `ember` | Mercury |
  | 2 | `riptide` | Venus |
  | 3 | `moss` | Earth |
  | 4 | `sol` | Mars |
  | 5 | `jam` | Jupiter |
  | 6 | `obsidian` | Saturn |
  | 7 | `aurora` | Neptune |

- **Determinism:** visual code never draws from `Course.rand` or the simulation's streams. New textures use their own
  seeded `rng` (`src/rng.js`). Every recording-pinned number stays: the fingerprints pinned in Task 1, and the
  `roll-stats` and `race-stats` output.
- **Headless:** the course is also built on the server with a stand-in canvas (`makeCanvas` in `src/textures.js` returns
  a no-op context when there is no DOM). New texture code must run headless without throwing.
- **No downloads:** no image or font files, and no web-font download. Use sword-forging's stack:
  `"Orbitron", "Exo 2", "Eurostile", "Segoe UI", system-ui, -apple-system, sans-serif` for titles, and
  `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif` for text.
- **Palette** (from sword-forging `src/style.css`):
  - `--accent #9b8cff`, `--accent-hi #c8f1ff`, `--glow #5fd8ff`;
  - `--ink #e8ecff`, `--muted #959cc9`;
  - `--panel rgba(9,10,30,.86)`, `--line rgba(140,150,255,.28)`;
  - `--title linear-gradient(90deg, #d4f6ff, #b9a8ff 60%, #e7b8ff)`;
  - the page background `#03030f`;
  - the coin stays gold.
- **Phones:**
  - the sky at most 2048×1024;
  - each star layer one draw call (Points);
  - no post-processing;
  - draw calls during a race at most today's + 10%.
- **Rarity goes.** Each planet has its own `accent` colour, used where rarity colours were (name tags, the finish
  burst).
- **Removed:** the 8 unused roster marbles and the old marble patterns.
- **Style:** match `src/` (single quotes, semicolons, comments that say what is). No new dependencies.
- **Never:** print or edit `.env`, or touch ports 5173 or 5200–5205. You may start a dev server on 5199 for
  screenshots or the determinism tool, and stop it after.
- **Screenshots and the browser half of `tools/determinism-test.mjs`** need
  `source /home/pc/orca/projects/ballrace/.claude/worktrees/elevator-start/.superpowers/sdd/_env/env.sh` first (it sets
  `LD_LIBRARY_PATH` and `CHROME_PATH`). `tools/shot.mjs <url> <out.png> [waitMs] [js]` takes a screenshot.

## Review Focus

1. **A planet against the dark board at race size:** each planet must stand out from the Milky Way board. Task 1 tests
   the contrast of each planet's accent and mean colour against the board's base colour; Task 4's screenshots show it.
2. **Slow and boost strips on the Milky Way board:** they must stay readable. Task 2 keeps their textures bright and
   checks them in its screenshots.
3. **Old bets in the history** must show the planet that now holds that number, never a missing name. Task 3 checks the
   history and results views, which read names from `fieldById` by id.
4. **Same races as before:** Task 1's pinned fingerprints, re-run after every task, plus `roll-stats` and
   `race-stats` in Task 4.
5. **A mid-range phone during a race:** draw calls are measured in Task 2 (renderer.info) against the Task 1 baseline.

---

### Task 1: Pin the races, and seven planets

**Files:**
- Create: `tests/galaxy.test.ts`
- Modify: `src/data.js` (FIELD display data; remove ROSTER extras and RARITY)
- Modify: `src/textures.js` (`planetTexture`; remove `marbleTexture`'s old patterns)
- Modify: `src/marbles.js` (`makeMarble` for planets; drop `rarityColor`)
- Modify: `src/scenes/race.js` (tags and burst use `accent`)
- Modify: README Field row

**Interfaces:**
- Produces:
  - `FIELD[i] = { id, no, name, title, accent: '#rrggbb', look: { base: '#rrggbb', ... } }`. The ids and order are as in
    Global Constraints.
  - `fieldById` stays.
  - `planetTexture(def): THREE.CanvasTexture` (cached per id, deterministic, headless-safe).
  - `makeMarble(def, radius = 0.2): THREE.Group` (same signature as today).
  - `BOARD_BASE = '#…'`: the Milky Way board's base colour, exported from `src/textures.js` for Task 2 and this
    task's contrast test.

- [ ] **Step 1: Write the pinning test first.** Add it to `tests/galaxy.test.ts` and record the values on the
  unchanged code:

```ts
it('the races are the same as before the galaxy theme (pinned fingerprints)', async () => {
  // fingerprint() from src/sim/core.js for RaceSim({ seed, order: drawCourse(rng(seed), { track }), track }).run({ sliceMs: Infinity })
  // seeds/tracks: [3,'short'], [7,'medium'], [11,'long']; values recorded at f7e62f5 and pasted as literals
  expect(await fp(3, 'short')).toEqual(PINNED.short)
  expect(await fp(7, 'medium')).toEqual(PINNED.medium)
  expect(await fp(11, 'long')).toEqual(PINNED.long)
})
```

  Run it: it must PASS on the unchanged code. This is the guard every later task keeps green.

- [ ] **Step 2: Write the failing planet tests:**

```ts
it('the field is the seven planets in order from the Sun, on the same ids and numbers', () => {
  expect(FIELD.map(m => [m.no, m.id, m.name])).toEqual([[1,'ember','Mercury'],[2,'riptide','Venus'],[3,'moss','Earth'],[4,'sol','Mars'],[5,'jam','Jupiter'],[6,'obsidian','Saturn'],[7,'aurora','Neptune']])
  expect(FIELD.map(m => m.id)).toEqual(SERVER_FIELD)   // server/rules.ts FIELD
})
it('every planet has its own accent, and each stands out from the board', () => {
  // accents pairwise distinct (RGB distance ≥ 60); contrast ratio (WCAG relative luminance) of accent vs BOARD_BASE ≥ 3
})
it('no rarity is left in the field data', () => { for (const m of FIELD) expect(m).not.toHaveProperty('rarity') })
```

  Run: `npx vitest run tests/galaxy.test.ts`. Expected: FAIL on names and accents.

- [ ] **Step 3: Implement the data, `planetTexture` and `makeMarble`:**
  - The looks follow the spec:
    - Mercury: grey and cratered;
    - Venus: pale yellow cloud swirls;
    - Earth: blue with green/brown land and white cloud;
    - Mars: rust with dark patches and a polar cap;
    - Jupiter: cream and orange bands with a red spot;
    - Saturn: pale gold bands, with its rings painted on as a band;
    - Neptune: deep blue with a dark spot.
  - Use one equirectangular canvas per planet (512×256 is enough), drawn with `rng(seed per id)`.
  - Use one physical material, with a little clearcoat so it reads as a marble.
  - `BOARD_BASE` is the board's base colour, which Task 2 uses.
  - Replace `RARITY[m.def.rarity].color` in `race.js` (the tags and the finish burst) with `m.def.accent`.
  - Delete the unused roster marbles and old patterns.

- [ ] **Step 4: Run the checks.** Run `npx vitest run tests/galaxy.test.ts` (expected: PASS, the pinned test
  included), then `npm test` (expected: all pass).

- [ ] **Step 5: Screenshot one planet of each kind** in a race (desktop, local mode on a 5199 dev server) and keep it
  for the report.

- [ ] **Step 6: Commit**

```bash
git add tests/galaxy.test.ts src/data.js src/textures.js src/marbles.js src/scenes/race.js README.md
git commit -m "Galaxy: the seven planets (same ids and numbers), and the races pinned"
```

---

### Task 2: Space around a Milky Way track

**Files:**
- Create: `src/space.js` (sky and stars, adapted from `/home/pc/orca/projects/sword-forging/src/smithy.js`
  `nebulaCanvas` and `buildSky`)
- Modify: `src/textures.js` (`milkyWayTexture`, `metalTexture` if needed)
- Modify: `src/track.js` (board, rail and obstacle materials; the ramp, bends, funnel; no room floor or legs)
- Modify: `src/scenes/race.js` (background, fog, lights, sky)
- Modify: `src/scenes/start.js` (only if it sets its own background or lights)
- Test: `tests/galaxy.test.ts`

**Interfaces:**
- Consumes: Task 1's `BOARD_BASE` and the pinned-fingerprint test.
- Produces:
  - `buildSky(scene): { update(dt) }` in `src/space.js`: the nebula sphere plus three star layers that twinkle out of
    step, with fog off on them.
  - `milkyWayTexture(): THREE.CanvasTexture` in `src/textures.js`: base `BOARD_BASE`, with a band of stars and
    violet/cyan haze running along the board's length (texture v axis). It is repeated per board and shared.

- [ ] **Step 1: Write the failing tests:**

```ts
it('the course draws nothing from its own stream for looks: same layout and fingerprints', () => { /* the pinned test stays green; plus: Course built with seed 5 on each track, course.rand() next value equals PINNED_NEXT[track], recorded at f7e62f5 before any change */ })
it('no room floor and no trestle legs are drawn; floorY is still set', () => { /* build a Course in a THREE.Scene: no mesh using tileTex; course.floorY finite */ })
it('builds headless', () => { /* new RaceSim({ seed: 1, order, track: 'long' }) in node does not throw */ })
```

  Record `PINNED_NEXT` on the unchanged code before Step 3. Run: expected FAIL on the floor/legs test.

- [ ] **Step 3: Build it:**
  - Board materials: `matBoard` and the bends' and hairpin's floors, the start board, the run-in and the ramp take
    `milkyWayTexture`.
  - Rails, `matDark`, `matStick`, `matGroove` and `matWhite` become dark metal with a faint emissive edge glow, in
    sword-forging hues.
  - Felt becomes a dark violet nebula felt.
  - Slow and boost strips stay bright and readable.
  - The finish funnel bowl becomes dark metal; its gold ring stays gold.
  - Remove the room floor mesh and the trestle legs. Keep `floorY` for whatever reads it.
  - Race scene:
    - `scene.background = new THREE.Color(0x03030f)`;
    - fog dark or removed, so the sky isn't fogged;
    - `buildSky`, updated each frame;
    - cool lights, keeping the shadow-casting sun.
  - The start (ramp, gate and pen) gets the same materials.

- [ ] **Step 4: Measure draw calls.**
  - Expose `renderer.info.render.calls` through the existing `window.__game` debug handle (local mode), or read it
    from the eval argument of `tools/shot.mjs`.
  - Measure on a Long race 10 s in, before (at the Task 1 commit) and after.
  - Expected: after ≤ before × 1.1.
  - Record both in the report.

- [ ] **Step 5: Run the checks.** Run `npx vitest run tests/galaxy.test.ts` and `npm test` (expected: all pass,
  pinned fingerprints included). Take screenshots, desktop and phone (420×860): betting, the roll, a race on a
  straight, a bend, the finish funnel. Check them against Review Focus 1–2.

- [ ] **Step 6: Commit**

```bash
git add src/space.js src/textures.js src/track.js src/scenes/race.js src/scenes/start.js tests/galaxy.test.ts
git commit -m "Galaxy: a Milky Way track floating under a nebula sky"
```

---

### Task 3: Galaxy UI

**Files:**
- Modify: `src/style.css` (palette, panels, star background, title gradient, fonts)
- Modify: `ball-race.html` (title/logo text and any inline colours)
- Modify: `src/app.js` and `src/scenes/*.js` only where they set inline colours or copy for the old look
- Test: `tests/galaxy.test.ts`

**Interfaces:**
- Consumes: Task 1's `FIELD[].accent`.
- Produces: CSS variables named as in sword-forging (`--accent`, `--accent-hi`, `--glow`, `--ink`, `--muted`,
  `--panel`, `--line`, `--title`, `--stars`, `--font`, `--ui`), used throughout `style.css`.

- [ ] **Step 1: Write the failing test:**

```ts
it('the stylesheet is galaxy: sword-forging palette and fonts, no old toy colours', () => {
  const css = readFileSync('src/style.css', 'utf8')
  for (const v of ['--accent: #9b8cff', '--glow: #5fd8ff', '--ink: #e8ecff', '--panel: rgba(9, 10, 30, .86)']) expect(css).toContain(v)
  expect(css).toContain('"Orbitron"')
  for (const old of ['#fff7ea', '#e8344e', '"Nunito"']) expect(css).not.toContain(old)
})
```

  Run: expected FAIL.

- [ ] **Step 2: Restyle.** Restyle every screen the race page has:
  - the top bar and balance;
  - the betting sheet and its marble rows (with the planet thumbnails from `marbles.js`);
  - the countdown and HUD;
  - standings and name tags (each tag edged in its planet's `accent`);
  - commentary captions;
  - results and the history.

  Use sword-forging's panel look (`--panel`, `--line`, 1px borders, glow on the selected pick). Keep gold for coins
  and payouts. Check that the history and results show planet names for old bets (Review Focus 3); they read
  `fieldById`.

- [ ] **Step 3: Run the checks.** Run `npx vitest run tests/galaxy.test.ts` and `npm test` (expected: all pass).
  Take screenshots, desktop and phone, of every screen listed in Step 2.

- [ ] **Step 4: Commit**

```bash
git add src/style.css ball-race.html src/app.js src/scenes tests/galaxy.test.ts
git commit -m "Galaxy: the UI in sword-forging's palette, panels and fonts"
```

---

### Task 4: Prove the races unchanged, docs, screenshots

**Files:**
- Modify: `README.md` (rows that describe the look: Field, Course, the obstacles' looks, Camera if it mentions the
  room, UI)

- [ ] **Step 1: Run every check:**
  - `npm run build:sim`;
  - `npx tsc --noEmit`;
  - `npm test` (all pass);
  - `node tools/roll-stats.mjs --n all`: exit 0, with the summary line equal to f7e62f5's (`30618 rolls; last p50 3.57
    p99 4.75 max 5.43; gap 0.0615 …; stuck 0; S-curves 2.3%`; plan times may differ);
  - `node tools/race-stats.mjs --gate all`: exit 0, with the same obstacle and spread numbers as f7e62f5;
  - `node tools/determinism-test.mjs`, with env.sh sourced and a dev server on 5199.
- [ ] **Step 2: Update the README** rows that describe the old look, so they describe the galaxy look.
- [ ] **Step 3: Take the final screenshot set**, desktop and phone: betting, the roll, a race (straight, bend,
  obstacle), the finish, results. Save it to `.superpowers/sdd/galaxy-shots/`.
- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "Galaxy: README describes the new look"
```
