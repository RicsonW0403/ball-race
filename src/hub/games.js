// What the games hub (/) shows. Edit this file to rename the site, change the ticker or the
// popup, or add games. A game with a `url` gets a PLAY button; one without is shown as "Coming soon".
// A game hosted as its own service has `launch` (its id in PLATFORM_GAMES) instead: PLAY asks this server for a
// one-time link to it, and it shows as Coming soon until the server lists it in /api/status `games`.
import ballRaceArt from './art/ball-race.jpg';

export const SITE = {
  name: 'MINI GAMES',
  ticker: 'Marble Derby is live: pick a marble, place your bets and watch the race! New games are on the way.',
};

// Shown before a game opens. Cancel stays on the hub; the confirm button opens the game.
export const ENTER_POPUP = {
  title: 'Claim Bonus Before Play',
  text: 'Please make a deposit to claim the bonus, once you enter the game, bonus will be forfeited.',
  cancel: 'Cancel',
  confirm: 'Enter Game',
};

// art: an image, or (for tiles without one) an emoji on a gradient.
export const GAMES = [
  { id: 'ball-race', title: 'Marble Derby', tag: 'LIVE', url: '/ball-race', art: ballRaceArt, live: '/api/game/rooms' },
  { id: 'sword-forging', title: 'Sword Forging', tag: 'NEW', launch: 'sword-forging', emoji: '⚔️', bg: ['#3a2416', '#d6b46a'] },
  { id: 'lucky-wheel', title: 'Lucky Wheel', emoji: '🎡', bg: ['#7f00ff', '#e100ff'] },
  { id: 'dice-duel', title: 'Dice Duel', emoji: '🎲', bg: ['#11998e', '#38ef7d'] },
  { id: 'plinko', title: 'Plinko Drop', emoji: '🔻', bg: ['#2193b0', '#6dd5ed'] },
  { id: 'scratch', title: 'Scratch Card', emoji: '🎟️', bg: ['#ee0979', '#ff6a00'] },
];
