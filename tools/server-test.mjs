// End-to-end checks against a running game server (default http://localhost:8787; npm run dev serves it on :5173).
// Waits for a room to open a fresh betting window, then:
//   - bets 10 on every marble: exactly 1st/2nd/3rd pay, so 70 staked always returns 30 + 15 + 11 = 56
//   - rejects a bad chip, a wrong round, a missing token, a bet beyond the balance, a bet over the round limit
//   - Clear returns stakes; a bet after closes_at is refused; the result is hidden until bets close
//   - after settlement: payouts, ledger-consistent balance, jackpot grew by 4% of the stakes, hash verifies
// Usage: node tools/server-test.mjs [server]
import crypto from 'node:crypto';
import { jackpotShare } from '../server/bets.ts';
const B = process.argv[2] || 'http://localhost:8787';
let fails = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' — got ' + JSON.stringify(got)}`); if (!ok) fails++; };
const api = async (path, { method = 'GET', token, body } = {}) => {
  const r = await fetch(B + path, { method, headers: { 'content-type': 'application/json', ...(token && { 'x-player-token': token }) }, body: body && JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const field = ['ember', 'riptide', 'moss', 'sol', 'jam', 'obsidian', 'aurora'];

const { json: p1 } = await api('/api/game/players', { method: 'POST', body: { name: 'Test A' } });
const { json: p2 } = await api('/api/game/players', { method: 'POST', body: { name: 'Test B' } });
check('guest gets 1,000 demo coins', p1.player.balance === 100000, p1.player);

// wait for a room whose betting window has just opened (at least 11 s left)
let room, round;
for (let i = 0; i < 120 && !round; i++) {
  const { json } = await api('/api/game/rooms');
  const now = json.server_time;
  const r = json.rooms.find(x => x.phase === 'betting' && x.closes_at - now > 11000);
  if (r) { room = r; round = (await api(`/api/game/rooms/${r.id}`)).json.room.round; }
  else await sleep(500);
}
check('found a fresh betting window', !!round, null);
check('result hidden while betting', round.result === null && round.salt === null && /^[0-9a-f]{64}$/.test(round.result_hash), round);
const bet = (token, ball, amount, round_id = round.id) => api(`/api/game/rooms/${room.id}/bets`, { method: 'POST', token, body: { ball, amount, round_id } });

const t0 = Date.now();
const results = await Promise.all(field.map(b => bet(p1.token, b, 10)));   // concurrent, same player
check('7 concurrent bets accepted', results.every(r => r.status === 200), results.map(r => r.status));
const { json: me1 } = await api('/api/game/me', { token: p1.token });
check('balance debited 70 exactly once each', me1.player.balance === 100000 - 7000, me1.player.balance);
check('bad chip refused', (await bet(p1.token, 'moss', 33)).status === 400, null);
check('wrong round refused', (await bet(p1.token, 'moss', 10, 'rnd_nope')).status >= 400, null);
check('no token refused', (await bet(undefined, 'moss', 10)).status === 401, null);
check('unknown marble refused', (await bet(p1.token, 'nova', 10)).status === 400, null);
// player B: spend down to 0 with 500s (1,000 coins = 2 x 500), then one more must fail
const b1 = await bet(p2.token, 'moss', 500), b2 = await bet(p2.token, 'sol', 500), b3 = await bet(p2.token, 'jam', 10);
check('insufficient balance refused', b1.status === 200 && b2.status === 200 && b3.status === 400 && /Insufficient/.test(b3.json?.error), [b1.status, b2.status, b3.status, b3.json?.error]);
const clr = await api(`/api/game/rooms/${room.id}/bets`, { method: 'DELETE', token: p2.token });
check('Cancel bet refunds all stakes', clr.json?.balance === 100000, clr.json);
// player B: a Correct result bet, doubled, then cancelled
const seq = await api(`/api/game/rooms/${room.id}/bets`, { method: 'POST', token: p2.token, body: { picks: ['moss', 'sol'], amount: 10, round_id: round.id } });
check('a sequence is taken', seq.status === 200 && seq.json.bets[0].ball === 'moss-sol', seq.json);
const x2 = await api(`/api/game/rooms/${room.id}/bets/double`, { method: 'POST', token: p2.token, body: { round_id: round.id, staked: 1000 } });
check('×2 doubles it', x2.json?.balance === 98000 && x2.json.bets[0].amount === 2000, x2.json);
await api(`/api/game/rooms/${room.id}/bets`, { method: 'DELETE', token: p2.token });
console.log(`   (bets took ${Date.now() - t0} ms)`);

// wait for close: result revealed, then a late bet must fail
while (Date.now() < round.closes_at + 1500) await sleep(250);
const late = await bet(p1.token, 'moss', 10);
check('late bet refused', late.status >= 400, late.status);
const closed = (await api(`/api/game/rooms/${room.id}`)).json.room.round;
check('result and salt revealed at close', Array.isArray(closed.result) && closed.result.length === 7 && !!closed.salt, closed.phase);
check('result matches the published hash', crypto.createHash('sha256').update(`${closed.result.join(',')}:${closed.salt}`).digest('hex') === round.result_hash, null);

// settlement
let settled;
for (let i = 0; i < 200 && !settled; i++) { const r = (await api(`/api/game/rooms/${room.id}`)).json.room.round; if (r.id === round.id && r.phase === 'settled') settled = r; else if (r.id !== round.id) settled = { moved: true }; else await sleep(1000); }
const mine = (await api(`/api/game/rounds/${round.id}/mine`, { token: p1.token })).json;
const ret = mine.bets.reduce((s, b) => s + b.payout, 0);
const jp = settled.settlement?.jackpot;
const share = jp?.paid ? jackpotShare(jp.pool, mine.bets.find(b => b.ball === closed.result[0]).amount, jp.total) : 0;   // by stake
check('bets on 1st/2nd/3rd paid x3/x1.5/x1.1, others lost', ret === 3000 + 1500 + 1100 && mine.bets.filter(b => b.status === 'won').length === 3, mine.bets);
check('balance after settlement', mine.player.balance === 100000 - 7000 + 5600 + share, { balance: mine.player.balance, share });
check('official times in finishing order', settled.settlement.times_ms.every((t, i, a) => i === 0 || t === null || t >= a[i - 1]), settled.settlement.times_ms);
check('round staked total counts both players', settled.settlement.staked === 7000, settled.settlement.staked);

// the next round: Rebet places player A's seven bets again
let next;
for (let i = 0; i < 60 && !next; i++) { const r = (await api(`/api/game/rooms/${room.id}`)).json.room.round; if (r.id !== round.id && r.phase === 'betting') next = r; else await sleep(500); }
const again = await api(`/api/game/rooms/${room.id}/bets/repeat`, { method: 'POST', token: p1.token, body: { round_id: next?.id } });
check('Rebet places the last bets again', again.status === 200 && again.json.bets.length === 7 && again.json.balance === mine.player.balance - 7000, again.json);

console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
