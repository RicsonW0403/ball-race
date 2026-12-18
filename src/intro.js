// The start screen, over the game as it opens: the logo, what the game is in three cards, and START.
// It is only a cover: the session, the rooms and the race behind it start without waiting for it.
import { FIELD, fieldById } from './data.js';
import { planetHtml } from './marbles.js';
import { settings, setSetting } from './settings.js';
import { sfx } from './sfx.js';

const el = () => document.getElementById('intro');
const card = (top, title, text) => `<div class="intro-card"><div class="intro-top">${top}</div><h3>${title}</h3><p>${text}</p></div>`;

// v: { payouts: [x3, x1.5, ...] | null, jackpot (text) | null }: what isn't known yet is left out (setIntroJackpot fills it in later)
export function showIntro({ payouts = null, jackpot = null } = {}) {
  if (!settings.intro) return;
  const places = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th'];
  el().innerHTML = `
    <div class="intro-sky" aria-hidden="true">${['jam', 'aurora', 'moss'].map((id, i) => `<span class="far far${i + 1}">${planetHtml(fieldById[id])}</span>`).join('')}</div>
    <div class="intro-logo"><i class="orbit" aria-hidden="true"></i><h1 class="gold">MARBLE DERBY</h1><div class="galaxy">GALAXY</div></div>
    <div class="intro-cards">
      ${card(['sol', 'moss', 'obsidian'].map(id => planetHtml(fieldById[id])).join(''), 'Pick your planet',
        `${FIELD.length} planet marbles race every round.<br><b>${payouts ? payouts.map((m, i) => `${places[i]} ×${m}`).join(' · ') : 'Every planet has the same chance'}</b>`)}
      ${card(`<b class="gold intro-jp">${jackpot ?? '★'}</b>`, 'Best Run jackpot', 'Back the winner when it beats the record time, and share the pool.')}
      ${card(['ember', 'riptide', 'jam', 'aurora'].map(id => planetHtml(fieldById[id])).join(''), 'Race to the spiral', 'A long way down through space, and a golden spiral at the finish.')}
    </div>
    <button class="start-btn" id="start-btn">START</button>
    <label class="intro-skip"><input type="checkbox" id="intro-skip"> Don't show this screen again</label>
    <span class="intro-foot">18+ · Play responsibly</span>`;
  el().hidden = false;
  el().querySelector('#intro-skip').onchange = e => setSetting('intro', !e.target.checked);
  el().querySelector('#start-btn').onclick = () => { sfx.go(); hideIntro(); };
}

export const setIntroJackpot = text => { const b = el().querySelector('.intro-jp'); if (b) b.textContent = text; };

export function hideIntro() {
  if (el().hidden) return;
  el().classList.add('off');
  setTimeout(() => { el().hidden = true; el().classList.remove('off'); el().innerHTML = ''; }, 400);
}
