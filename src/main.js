import * as THREE from 'three';
import { ROSTER, byId } from './data.js';
import { save, persist, resetSave } from './save.js';
import { marbleThumb } from './marbles.js';
import { updateTweens, anim, clearTweens } from './anim.js';
import { sfx, toggleMute, isMuted } from './sfx.js';
import { MODULE_INFO, LEVELS } from './track.js';
import { HomeScene } from './scenes/home.js';
import { RaceScene, COURSE_MODULES } from './scenes/race.js';

// ---------- renderer & loop ----------
const canvas = document.getElementById('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scenes = { home: new HomeScene(renderer), race: new RaceScene(renderer) };
let active = scenes.home;

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  for (const s of Object.values(scenes)) s.resize(w, h);
}
addEventListener('resize', resize);
resize();

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  updateTweens(dt);
  active.update(dt);
  renderer.render(active.scene, active.camera);
});

// ---------- UI helpers ----------
const $ = s => document.querySelector(s);
const screens = ['home', 'collection', 'lineup', 'results'];
let current = 'home';
const backTargets = { collection: 'home', lineup: 'home' };

function show(name) {
  current = name;
  for (const s of screens) $('#screen-' + s).classList.toggle('on', s === name);
  $('#back-btn').hidden = !backTargets[name];
}

function setScene(name) {
  active = scenes[name];
}

const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const ordinal = n => ['1st', '2nd', '3rd', '4th', '5th'][n - 1] || `${n}th`;

// ---------- HOME ----------
function goHome() {
  setScene('home');
  const def = byId[save.lastWinner] || ROSTER[Math.floor(Math.random() * ROSTER.length)];
  scenes.home.setRacer(def);
  $('#home-racer').innerHTML = save.lastWinner ? `
    <div class="sk">Last winner</div>
    <div class="nm">🏆 ${def.name}</div>
    <div class="sk">${def.title}</div>` : `
    <div class="nm">${def.name}</div>
    <div class="sk">${def.title}</div>`;
  $('#home-stats').textContent = `${save.races} races · ${save.correct} correct picks`;
  show('home');
}

$('#go-race').onclick = () => { sfx.click(); goLineup(); };
$('#go-collection').onclick = () => { sfx.click(); goCollection(); };
$('#back-btn').onclick = () => { sfx.click(); goHome(); };
const muteBtn = $('#mute-btn');
muteBtn.textContent = isMuted() ? '🔇' : '🔊';
muteBtn.onclick = () => { muteBtn.textContent = toggleMute() ? '🔇' : '🔊'; };

// ---------- MARBLES (gallery) ----------
let selected = null;
function goCollection() {
  setScene('home');
  selected = selected || save.lastWinner || ROSTER[0].id;
  renderCollection();
  show('collection');
}

function renderCollection() {
  $('#coll-grid').innerHTML = ROSTER.map(d => `
    <button class="card ${d.id === selected ? 'sel' : ''}" data-id="${d.id}">
      ${save.wins[d.id] ? `<span class="wins">🏆 ${save.wins[d.id]}</span>` : ''}
      <img src="${marbleThumb(d)}"><div class="nm">${d.name}</div>
    </button>`).join('');
  $('#coll-grid').querySelectorAll('.card').forEach(c => c.onclick = () => { sfx.click(); selected = c.dataset.id; renderCollection(); });
  const d = byId[selected], w = save.wins[d.id] || 0;
  scenes.home.setRacer(d);
  $('#coll-detail').innerHTML = `
    <h3>${d.name}</h3>
    <div class="ttl">${d.title}</div>
    <div class="ttl">🏆 ${w} win${w === 1 ? '' : 's'}</div>`;
}

// ---------- LINEUP ----------
// The lineup and finishing order are drawn before the race is shown. The race scene then simulates
// a course in the background and casts this result onto it (a few seconds), so the next race is
// prepared ahead of time: at boot and while the results are up. START unlocks once it is ready.
// A result can also be supplied: ?result=nova,sol,ember,mint,jam (first race only) or
// __game.goLineup({ result: [...] }). The ids given are the lineup, in finishing order.
const urlResult = new URLSearchParams(location.search).get('result')?.split(',').map(s => s.trim()).filter(Boolean);
let lineup = [], result = null, prediction = null, prepared = null;
let pending = null;   // { lineup, result, promise, ready } prepared but not raced yet

function validResult(ids) {
  return Array.isArray(ids) && ids.length >= 2 && ids.length <= 5 && new Set(ids).size === ids.length && ids.every(id => byId[id]);
}

// Draw a race (or take a given result) and start simulating it in the background.
function prepareRace(ids) {
  if (ids && !validResult(ids)) { console.warn('Ignoring invalid race result:', ids); ids = null; }
  const res = ids ? [...ids] : shuffle(ROSTER.map(d => d.id)).slice(0, 5);
  const lu = shuffle(res).map(id => byId[id]);   // the lineup is shown in a random order, not the result order
  const p = { lineup: lu, result: res, ready: false };
  p.promise = scenes.race.prepare({ lineup: lu, result: res });
  p.promise.then(ok => { p.ready = ok; if (ok && pending === p && current === 'lineup') setStartReady(true); });
  return (pending = p);
}

function prefetch() {
  if (pending || active === scenes.race) return;
  const ids = urlResult && !prefetch.usedUrl ? (prefetch.usedUrl = true, urlResult) : null;
  prepareRace(ids);
}

function setStartReady(ok) {
  const btn = $('#start-race');
  btn.disabled = !ok; btn.textContent = ok ? 'START RACE' : 'Building course…';
}

function goLineup({ result: given, reroll = false } = {}) {
  setScene('home');
  if (given || reroll || !pending) prepareRace(given);
  ({ lineup, result } = pending);
  prepared = pending.promise;
  prediction = null;
  scenes.home.setRacer(lineup[0]);
  $('#lineup-course').textContent = `Gate → ${COURSE_MODULES} obstacle zones · ${LEVELS - 1} hairpins → Golden Spiral`;
  renderLineup();
  show('lineup');
  setStartReady(pending.ready);
}

function renderLineup() {
  $('#lineup-list').innerHTML = lineup.map(d => `
    <button class="lu ${prediction === d.id ? 'picked' : ''}" data-id="${d.id}">
      <img src="${marbleThumb(d)}">
      <div class="info">${d.name} <small>${d.title}</small></div>
      <span class="pick">${prediction === d.id ? '🏆 My pick' : 'Pick'}</span>
    </button>`).join('');
  $('#lineup-list').querySelectorAll('.lu').forEach(b => b.onclick = () => {
    sfx.click(); prediction = prediction === b.dataset.id ? null : b.dataset.id; renderLineup();
  });
}

$('#start-race').onclick = () => { sfx.click(); startRace(); };
$('#reroll').onclick = () => { sfx.click(); goLineup({ reroll: true }); };

async function startRace() {
  const p = prepared;
  if (!p || !(await p) || p !== prepared || current !== 'lineup') return;
  pending = null;
  logResult();
  for (const s of screens) $('#screen-' + s).classList.remove('on');
  current = 'race';
  $('#back-btn').hidden = true;
  setScene('race');
  scenes.race.play({ prediction, onDone: showResults });
}

// Print the finishing order to the console before playback starts, as proof the race is decided up front.
function logResult() {
  const levels = scenes.race.course?.levels;
  const lines = result.map((id, i) => `  ${ordinal(i + 1).padEnd(4)} ${byId[id].name} (${id})${id === prediction ? '  ← your pick' : ''}`);
  console.log([
    `[Marble Derby] Race ${save.races + 1}: result decided before the start`,
    ...lines,
    levels ? `  Course: ${levels.map(lv => lv.map(m => MODULE_INFO[m].name).join(' → ')).join(' ↩ ')}` : null,
  ].filter(Boolean).join('\n'));
}

// ---------- RESULTS ----------
let lastResult = null;
function showResults({ ranking, modules, levels }) {
  lastResult = { ranking, modules };
  const winner = ranking[0];
  const pick = ranking.find(r => r.isPick);
  save.races++;
  save.wins[winner.def.id] = (save.wins[winner.def.id] || 0) + 1;
  save.lastWinner = winner.def.id;
  if (pick?.place === 1) save.correct++;
  persist();
  const medal = ['🥇', '🥈', '🥉', '4', '5'];
  $('#screen-results').innerHTML = `
    <div class="res-panel">
      <h2>🏆 ${winner.def.name} wins!</h2>
      ${ranking.map(r => `
        <div class="res-row ${r.isPick ? 'me' : ''} ${r.place === 1 ? 'w' : ''}">
          <span class="pl">${medal[r.place - 1]}</span><img src="${marbleThumb(r.def)}">
          <span class="nm">${r.isPick ? '★ ' : ''}${r.def.name}</span>
          <span class="tm">${r.time != null ? r.time.toFixed(2) + 's' : 'DNF'}</span>
        </div>`).join('')}
      ${pick ? `<div class="rewards"><div><span>Your pick: ${pick.def.name}</span><span>${pick.place === 1 ? '✓ Called it!' : `${ordinal(pick.place)} place`}</span></div></div>` : ''}
      <p style="font-size:12px;opacity:.6;text-align:center;margin:10px 0">Course: ${levels.map(lv => lv.map(m => MODULE_INFO[m].name).join(' → ')).join(' ↩ ')}</p>
      <div class="res-actions">
        <button class="btn" id="res-home">Home</button>
        <button class="btn primary" id="res-again">Race again</button>
      </div>
    </div>`;
  // The winner takes the turntable behind the results, which frees the race scene to prepare the next race.
  scenes.race.exit();
  setScene('home');
  scenes.home.setRacer(winner.def);
  show('results');
  prefetch();
  $('#res-home').onclick = () => { sfx.click(); goHome(); };
  $('#res-again').onclick = () => { sfx.click(); goLineup(); };
}

// ---------- boot ----------
goHome();
prefetch();

// Debug/test hooks (used by headless checks; harmless in production).
window.__game = {
  save, scenes, goHome, goLineup, goCollection, startRace, resetSave, anim, clearTweens,
  setPrediction(id) { prediction = id; renderLineup(); },
  get current() { return current; }, get result() { return result; }, get prepared() { return prepared; },
  get courseOrder() { return scenes.race.order; }, get lastResult() { return lastResult; },
};
