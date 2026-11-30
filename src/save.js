// Local stats only: races watched, correct winner picks, wins per marble.
const KEY = 'marble-derby-save-v2';
try { localStorage.removeItem('marble-gacha-save-v1'); } catch { /* old gacha save is obsolete */ }

function fresh() {
  return { races: 0, correct: 0, wins: {}, lastWinner: null };
}

export const save = load();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...fresh(), ...JSON.parse(raw) };
  } catch { /* corrupt save -> start fresh */ }
  return fresh();
}

export function persist() {
  localStorage.setItem(KEY, JSON.stringify(save));
}

export function resetSave() {
  localStorage.removeItem(KEY);
  Object.assign(save, fresh());
  persist();
}
