# Galaxy theme: design

Status: draft for the user's approval (2026-12-08).

## Intent and why

The user asked on 2026-12-04 for the game's theme to become galaxy:

- "主题换成galaxy的，弹珠的就先把球都换成不同星球，ui也要改成galaxy的": change the theme to galaxy, turn the
  marbles into different planets, and make the UI galaxy too.
- 2026-12-08: "the race track will be textured like milky way, and just simply choose 7 planets. suit the theme from
  sword-forging project for the background etc".
- Of two ways to make the textures, they chose **drawn in code** over photo textures.

So the marble race should look like it belongs with the sword-forging game: one family of galaxy games.

## How it looks today

- **The 7 racing marbles** are `FIELD` in `src/data.js`: Ember, Riptide, Moss, Sol, Jam, Obsidian and Aurora, numbered
  1–7 for betting.
  - Each has a `pattern`, `colors`, a `rarity` (cosmetic tag colour and glow) and a `title`, all drawn in code
    (`src/textures.js` `marbleTexture`, `src/marbles.js` `makeMarble`).
  - The server knows only their ids (`server/rules.ts` `FIELD`). Bets, results and Best Run records store the ids.
- **The race world** (`src/track.js`, `src/scenes/race.js`):
  - wooden MDF boards, wooden rails and trestle legs, felt, white and dark wood obstacle materials, steel rods;
  - a tiled room floor and a cream background and fog (`0xe9e4da`);
  - warm sunlight;
  - all textures drawn on canvases in code.
- **The start** (`src/scenes/start.js`, `src/scenes/pour.js`, the ramp in `track.js`): the same wood look.
- **The UI** (`ball-race.html`, `src/style.css`): a warm toy look (cream, red and gold, the Nunito font), with the
  betting sheet, the HUD, name tags and results.

## The reference: sword-forging

The galaxy look is in `/home/pc/orca/projects/sword-forging`. It is all drawn in code:
- **`src/smithy.js`:**
  - `nebulaCanvas`: deep navy with soft violet/cyan nebula blobs along a band, and faint baked stars;
  - `buildSky`: the nebula on an inside-out sphere, plus three layers of bright stars twinkling out of step;
  - glow sprites.
- **`src/style.css`:**
  - `--accent #9b8cff`, `--accent-hi #c8f1ff`, `--glow #5fd8ff`, `--ink #e8ecff`, `--muted #959cc9`;
  - `--panel rgba(9,10,30,.86)`, `--line rgba(140,150,255,.28)`;
  - a CSS `--stars` background, the gradient `--title`, the Orbitron font for titles, and system-ui for text;
  - the coin stays gold.

## Goals

1. **Seven planets.** The field becomes Mercury, Venus, Earth, Mars, Jupiter, Saturn and Neptune.
   - Uranus is left out: it is plain, and too close to Neptune.
   - Each marble is recognisable at race size by colour and pattern, drawn in code:
     - Mercury: grey and cratered;
     - Venus: pale yellow cloud swirls;
     - Earth: blue with green/brown land and white cloud;
     - Mars: rust red with dark patches and a polar cap;
     - Jupiter: cream and orange bands with a red spot;
     - Saturn: pale gold bands with its rings painted on as a band;
     - Neptune: deep blue with a dark spot.
   - Names, titles and the betting sheet show the planets.
2. **A Milky Way track.** Every board the marbles run on is a dark board with a band of stars and violet/cyan haze
   running along it:
   - the straights, bends, zone boards, the start board, the run-in and the ramp;
   - the obstacle boards themselves.
   - Slow and boost strips stay readable on top of it.
3. **Space around the track, as in sword-forging:**
   - a nebula sky with twinkling stars replaces the cream background and fog;
   - the tiled floor and the wooden trestle legs go, and the track floats in space;
   - the lighting is cool, so the planets read well.
4. **Rails, obstacles, the ramp and the finish funnel** get a dark metal and soft glow look that matches. Each
   obstacle keeps its shape and stays recognisable. The finish funnel's gold ring can stay gold, like the coin.
5. **The UI goes galaxy**, using sword-forging's palette, panels, star background, title gradient and fonts:
   - the betting sheet, the HUD, name tags, the results and the countdown;
   - rarity tag colours give way to one look per planet.

## Non-goals

- No change to physics, course layout, the start roll, timing, payouts, betting or fairness. The theme is visual only.
- No change to the server's marble ids, so bets, history and records keep working.
- No new sounds or music.
- The mini-games hub page (`index.html`) is not part of this theme (my call).
- No image or font files that need a licence, and no web-font download. Sword-forging doesn't load Orbitron; it names
  it first in its stack (`"Orbitron", "Exo 2", "Eurostile", "Segoe UI", system-ui, …`) and falls back. Use the same
  stack. *(My call, checked against sword-forging.)*

## Anti-goals

- A race that is harder to follow: marbles that blend into the track, or a track too busy to see the obstacles.
  Contrast between planets, track and obstacles comes before prettiness.
- A slower game on phones: no frame-rate drop on a mid-range phone during a race.

## Constraints

- **Determinism.** Visual code must not draw from `Course.rand` or the simulation's streams. Today some visual
  details do (e.g. the zone strip's position, which is real layout). New textures use their own seeded generator, so
  every page draws the same picture and the course stream is unchanged.
  - The tests that pin the recording (`fingerprint`, roll-stats, race-stats) must give the same numbers before and
    after.
- **Same race recording.** The server ships recordings; old and new clients must play the same races.
- **Phones:**
  - canvas textures sized like today's (the sky up to 2048×1024, as in sword-forging);
  - no post-processing passes;
  - star twinkle done cheaply, as in sword-forging.
- **Ids:** `server/rules.ts` `FIELD` ids stay. Only `src/data.js` display data changes (name, title, look), plus any
  copy that names the old marbles (commentary, README).
- **Style:** match `src/` (single quotes, semicolons, comments that say what is). No new dependencies.

## Approaches

- **Drawn in code (chosen by the user).**
  - Canvas textures and materials built in code, like the rest of this game and sword-forging.
  - Reuse sword-forging's nebula sky and star layers by copying and adapting them (separate repos).
  - Stylised planets, no files to download or license.
- *Photo textures (NASA planet maps, a Milky Way photo):* rejected by the user. They mean heavier downloads on phones,
  and good Milky Way photos usually need a credit line.

## Decided after the builder check (my calls)

- **Planet per id and number.** Ids and the betting numbers 1–7 stay in today's `FIELD` order (`ember`, `riptide`,
  `moss`, `sol`, `jam`, `obsidian`, `aurora`). The planets take the numbers in order from the Sun:

  | No. | Id | Planet |
  |---|---|---|
  | 1 | `ember` | Mercury |
  | 2 | `riptide` | Venus |
  | 3 | `moss` | Earth |
  | 4 | `sol` | Mars |
  | 5 | `jam` | Jupiter |
  | 6 | `obsidian` | Saturn |
  | 7 | `aurora` | Neptune |

  The ids no longer match the names; a comment in `data.js` says so. Nothing about the race or the recording changes.
  Old bets and history show the planet now standing in that number's place, which is accepted since the theme is
  visual only.
- **Rarity goes.** It only colours the name tags and the finish burst (`race.js`, `marbles.js`). Each planet gets its
  own accent colour, used in those same places. The Common/Rare/Epic/Legendary labels aren't shown anywhere, so no UI
  copy changes.
- **The 8 unused roster marbles and the old marble patterns are removed.** Nothing else uses `ROSTER` beyond
  `data.js`, and the planets get their own drawing code.
- **The Milky Way band is drawn per board**, running along it in the direction of travel. It doesn't have to line up
  across joints; it reads as motion. This keeps textures small (one or a few shared canvases, repeated per board).
- **Acceptance:**
  - Draw calls during a race no more than today's + 10%.
  - The sky at most 2048×1024, and each star layer one draw call (points), as in sword-forging.
  - Every recording-pinned number (fingerprints, roll-stats, race-stats) unchanged.
  - The user signs off on the look from the test site and screenshots (desktop and phone: betting, the roll, a race,
    results).

## Left to the builder

- Exact planet textures and how the board's Milky Way band runs (along the track, so it reads as motion).
- The metal and glow materials for rails and obstacles, within the contrast anti-goal.
- How the start ramp, gate and pen look in the theme.
- Screenshots for the user before the build finishes (`tools/shot.mjs`): desktop and phone, betting, the roll, a
  race, results.
