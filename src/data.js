// Game data: marble roster and the fixed racing field. All marbles are original characters.
// Rarity is only a cosmetic tier now (tag colours, glow); every marble rolls the same in a race.

export const RARITY = {
  C:   { key: 'C',   label: 'Common',    color: '#9fb3c8', glow: 0x9fb3c8 },
  R:   { key: 'R',   label: 'Rare',      color: '#4aa8ff', glow: 0x4aa8ff },
  SR:  { key: 'SR',  label: 'Epic',      color: '#c27bff', glow: 0xc27bff },
  SSR: { key: 'SSR', label: 'Legendary', color: '#ffcc33', glow: 0xffcc33 },
};

// pattern: solid | swirl | cateye | speckle | crackle | galaxy | metal | glass | iris
export const ROSTER = [
  // Commons
  { id: 'pebble',  name: 'Pebble',  rarity: 'C', pattern: 'solid',   colors: ['#8f939b', '#6d7179'], title: 'The Reliable One' },
  { id: 'mint',    name: 'Mint',    rarity: 'C', pattern: 'solid',   colors: ['#7fe0bb', '#5cc39b'], title: 'Cool Under Pressure' },
  { id: 'brick',   name: 'Brick',   rarity: 'C', pattern: 'speckle', colors: ['#c4643c', '#e9a07c'], title: 'Built Different' },
  { id: 'puddle',  name: 'Puddle',  rarity: 'C', pattern: 'solid',   colors: ['#5aa9e6', '#3d86c4'], title: 'Splashy Rookie' },
  { id: 'butter',  name: 'Butter',  rarity: 'C', pattern: 'solid',   colors: ['#f4d65e', '#dcb93a'], title: 'Smooth Operator' },
  // Rares
  { id: 'ember',   name: 'Ember',   rarity: 'R', pattern: 'swirl',   colors: ['#ff5a1f', '#ffd36b'], title: 'Hot Streak' },
  { id: 'riptide', name: 'Riptide', rarity: 'R', pattern: 'swirl',   colors: ['#1f6fff', '#bfe8ff'], title: 'Rides the Current' },
  { id: 'moss',    name: 'Moss',    rarity: 'R', pattern: 'cateye',  colors: ['#2f8f4e', '#e8ffcf'], title: 'Quiet Grinder' },
  { id: 'jam',     name: 'Jam',     rarity: 'R', pattern: 'speckle', colors: ['#8e2a5c', '#ffb3d9'], title: 'Sticky Situation' },
  // Epics
  { id: 'obsidian', name: 'Obsidian', rarity: 'SR', pattern: 'crackle', colors: ['#14151b', '#8fa4d6'], title: 'Volcanic Glass' },
  { id: 'aurora',   name: 'Aurora',   rarity: 'SR', pattern: 'iris',    colors: ['#7ef0ff', '#d58bff'], title: 'Northern Light' },
  { id: 'coral',    name: 'Coral Queen', rarity: 'SR', pattern: 'cateye', colors: ['#ff6f61', '#fff2c7'], title: 'Reef Royalty' },
  // Legendaries
  { id: 'nova',    name: 'Nova',    rarity: 'SSR', pattern: 'galaxy', colors: ['#0b0f3a', '#9b7bff'], title: 'Born of a Star' },
  { id: 'sol',     name: 'Sol',     rarity: 'SSR', pattern: 'metal',  colors: ['#ffcf4a', '#ff8a1c'], title: 'The Gilded Sun' },
  { id: 'prism',   name: 'Prism',   rarity: 'SSR', pattern: 'glass',  colors: ['#e8fbff', '#ff5ec8'], title: 'Light Bender' },
];

export const byId = Object.fromEntries(ROSTER.map(m => [m.id, m]));

// The fixed field: the same 7 marbles race every round, numbered 1–7 for betting.
export const FIELD = ['ember', 'riptide', 'moss', 'sol', 'jam', 'obsidian', 'aurora'].map((id, i) => ({ ...byId[id], no: i + 1 }));
export const fieldById = Object.fromEntries(FIELD.map(m => [m.id, m]));
