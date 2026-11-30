# Marble Derby — Grand Prix

A 3D marble-race prototype, inspired by tabletop marble-race videos
(a wooden track with deflectors, peg fields, snake grooves, spiral drops, glass jars, steel rails and a spiral funnel at the finish, plus live commentary).

```
npm install
npm run dev        # http://localhost:5173
npm run build      # static build in dist/
```

## How a race works

**The result is decided before the race starts; the race is an animation of that result.**

1. **Draw.** Opening the lineup draws 5 marbles and their finishing order. You can supply the order yourself instead: `?result=nova,sol,ember,mint,jam` (applies to the first race after page load), or `__game.goLineup({ result: [...] })`. The ids are the lineup, in finishing order (2–5 marbles).
2. **Pre-simulate.** The course is built and the race is simulated silently with cannon-es at 120 Hz. Every marble has identical physics. Every body's position and rotation are recorded at 60 Hz, along with finishes, stalls and collision clacks. This takes about 6 s on a desktop CPU, so the next race is prepared ahead of time: at page load and while the results screen is up. **START** unlocks when it's ready. **New lineup** draws and simulates a fresh race.
3. **Cast.** The bodies are ranked by how they finished. The body that came k-th gets the look of the marble the result puts k-th.
4. **Play back.** The recording is played back with the countdown, chase camera, commentary and standings. The finishing order is always the drawn result.

| Piece | Design |
|---|---|
| **Roster** | 15 original marbles, each with its own procedural look (swirl, cat's-eye, crackle glass, galaxy, gold metal, prism glass) and a title. Rarity is only a cosmetic tier, used for tag colours. |
| **Lineup** | 5 marbles drawn from the roster. **New lineup** draws again. Tap a marble to pick your winner; during the race the camera can follow your pick. |
| **Course** | A zig-zag tower of 5 levels. The levels alternate between two side-by-side columns and directions, joined by 4 banked hairpin turns, and end at the golden spiral funnel. 18 obstacle modules are spread over the levels: each of the 11 types appears at least once and the Spiral Drop at least twice, never the same module twice in a row. Each level is padded with a plain straight to the same length, so the hairpins line up at both ends of the tower. A race runs about 2¼–2½ minutes. |
| **Pace** | A pace governor in the pre-simulation keeps every section at about the same speed. Every tick, each marble's speed along the track is nudged toward a cruising pace of 2.2 units/s, so obstacles deflect marbles but can't stall or rocket them. Each marble's target drifts ±12% over time, so the pack stays close but the lead keeps changing hands. In the spiral bowls a separate governor holds each marble near orbital speed for its radius and lets it creep inward at a rate drawn afresh for each bowl. Each marble laps a mid-course Spiral Drop 1–3½ times and the finish bowl 3–7 times, and drops through the hole at its own point. `?pace=N` sets the cruising speed and `?pace=0` turns the governor off. |
| **Stats** | Saved to `localStorage`: races, correct picks, wins per marble, last winner. |

### Course modules (`src/track.js`)

| Module | What it does |
|---|---|
| **Starting gate** | Marbles wait behind a chopstick gate that lifts on GO. |
| **Wedge Gauntlet** | Staggered white triangle deflectors. |
| **Peg Forest** | A Galton-board field of pegs. |
| **S-Bend Slalom** | Alternating baffles set at a glancing angle, so marbles weave through rather than stopping dead. |
| **Block Party** | Scattered toy blocks. |
| **Chopstick Bridge** | Three lanes of chopstick rails over a gap. The outer lanes slowly widen; marbles that fall land on a slow felt tray. |
| **Felt Buffer** | A high-damping felt strip. |
| **Speedway** | A steeper straight (15.5°). |
| **Snake Grooves** | Three fixed serpentine lanes carved side by side. Each marble picks a lane at the mouth and follows its wiggle to the end. The wiggle's size and wavelength vary per course, and the walls are slick so the curves steer without braking. |
| **Spiral Drop** | A guide wall sends everyone into the left lane, which feeds a carved wooden spiral bowl tangentially (the rim is open along the whole near side, so a stray that hops the guide still rolls in). Marbles lap it, fall through the hole onto a catch board below, and carry on to the next module. At the lip the orbit is braked so nobody circles the hole for long. |
| **Marble Jar** | Two glass jars full of small marbles stand off-centre on the board, on alternating sides; the racers go round them. The narrow gap beside each jar is still 1½ marbles wide, so nobody gets pinned. |
| **Steel Rails** | Steel rods propped on yellow sponge cubes, laid diagonally across the board in a zig-zag. Each runs from one rail to just past the centre, so marbles ride it, roll off the open end and get caught by the next one heading back. The rods sit at marble-centre height and are slick, so marbles ride them rather than hopping over. |
| **Hairpin** | A 180° turn to the other column that drops 2 units and is banked mid-turn. The floor is a smooth trimesh, and the walls are a separate low-friction body so marbles riding them keep their speed. The chase camera swings round with the marbles. |
| **Straight** | Plain filler that evens out the level lengths. |
| **Final chute + Golden Spiral** | Marbles enter the bowl tangentially, lap it 3–7 times and drop through the hole into the finish cup. Finish order is the order they drop. |

### Presentation

| Feature | Details |
|---|---|
| **Race** | A cinematic orbit of the starting grid, a 3-2-1 countdown and a chase camera that follows the leader (or toggle to follow your pick). An overhead view takes over at the spiral. The HUD shows live standings and name tags, and yellow subtitle-style commentary covers lead changes, zone entries, stuck marbles and finishes. |
| **Audio** | All sound effects are synthesized with WebAudio; there are no audio files. |

Marbles occasionally get wedged, just as they do on a real track. A stall detector hops them toward the centre, and if they're still stuck it bumps them forward. These happen during the pre-simulation, so they are part of the recording. Every race also has hard time limits.

## Debug / test tools

The `?ts=N` URL parameter plays the race back N× faster. `?course=spiral,x,snake,…` fixes the module at each position (`x` = random), to test a module in a given spot. When a race starts, the browser console logs its finishing order and course. The `tools/` scripts drive the game headlessly with Playwright:

| Script | What it checks |
|---|---|
| `tools/stall-test.mjs` | Runs N races. Reports pre-simulation time, finish times, stalls and respawns, and checks that each results screen matches the drawn result. |
| `tools/course-test.mjs` | Runs N races (optionally with a fixed `course`). Reports pre-simulation time, finishes, respawns, route shortcuts, laps and seconds in each Spiral Drop, and pace by module. |
| `tools/race-test.mjs` | Captures screenshots across a full race. |
| `tools/persist-test.mjs` | Runs a race with a `?result=` order, checks it is shown as given and that stats persist across a reload, and captures the gallery and a landscape layout. |

These scripts expect a running `npm run dev -- --port 5199` and Playwright's Chromium with its system libraries (`npx playwright install --with-deps chromium`). Set `CHROME_PATH` to use a different Chromium binary. Rendering is software WebGL (SwiftShader), so the scripts use `?ts` to keep playback fast.
