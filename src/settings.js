// What the player chose in the menu's Settings, kept on this device.
// (storage may be blocked, in the hub's frame say: then a choice lasts as long as the page)
const KEY = 'marble-derby-ui';
const DEFAULTS = {
  volume: 100,        // 0 to 100, of every sound
  intro: true,        // the start screen when the game opens
  camera: 'leader',   // what the race camera starts on: 'leader', or 'mine' (the marble you backed most)
  space: true,        // the space bar presses Confirm bet
};

export const settings = { ...DEFAULTS };
try {
  const kept = JSON.parse(localStorage.getItem(KEY) || '{}');
  for (const k of Object.keys(DEFAULTS)) if (typeof kept?.[k] === typeof DEFAULTS[k]) settings[k] = kept[k];
} catch { /* storage blocked, or not ours: the defaults */ }

export function setSetting(key, value) {
  settings[key] = value;
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* storage blocked */ }
}
