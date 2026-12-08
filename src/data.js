// Game data: the fixed racing field, seven planets, numbered 1–7 for betting in order from the Sun.
// The ids are the server's (server/rules.ts FIELD) and are kept from the old marble field, so bets, history and
// records keep working: they no longer match the names (ember is Mercury, riptide Venus, and so on).
// accent: the planet's own colour, for its name tag and finish burst. look: the colours its texture is drawn in
// (src/textures.js planetTexture), by style.

export const FIELD = [
  { id: 'ember',    name: 'Mercury', title: 'Closest to the Sun', accent: '#b4b8c4',
    look: { style: 'cratered', base: '#8f8b87', light: '#b9b5ae', dark: '#5d5955' } },
  { id: 'riptide',  name: 'Venus',   title: 'Veiled in Cloud',    accent: '#eeda4c',
    look: { style: 'clouds', base: '#efcc4a', light: '#f8e48e', dark: '#cc9c30' } },
  { id: 'moss',     name: 'Earth',   title: 'The Blue Marble',    accent: '#4ab8ff',
    look: { style: 'earth', base: '#1c4cae', light: '#2f78d0', land: '#3d7f3a', desert: '#9a7b47', cloud: '#ffffff' } },
  { id: 'sol',      name: 'Mars',    title: 'The Red Planet',     accent: '#e8483a',
    look: { style: 'mars', base: '#c0532f', light: '#dc7a4c', dark: '#6e2e1e', cap: '#f4f1ec' } },
  { id: 'jam',      name: 'Jupiter', title: 'King of the Planets', accent: '#f59a4e',
    look: { style: 'bands', base: '#e2c69c', light: '#f4e7d0', dark: '#c8743c', deep: '#94502c', spot: '#c4402a' } },
  { id: 'obsidian', name: 'Saturn',  title: 'Lord of the Rings',  accent: '#dcb98a',
    look: { style: 'ringed', base: '#c9974e', light: '#e6c283', dark: '#9c6a3a', ring: '#f4e8cc', gap: '#3e2c1c' } },
  { id: 'aurora',   name: 'Neptune', title: 'Child of the Deep',  accent: '#6a72ff',
    look: { style: 'deep', base: '#2a4fd0', light: '#5a83ec', dark: '#16288a', spot: '#0e1a5a', cloud: '#dfe8ff' } },
].map((m, i) => ({ ...m, no: i + 1 }));
export const fieldById = Object.fromEntries(FIELD.map(m => [m.id, m]));
