// Server logic smoke test: two clients, headshot, kill, score to 5, match end.
import { spawn } from 'child_process';
import { io } from 'socket.io-client';
const PORT = 3911;
const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT, TEST_MODE: '1', TEST_NOCOL: '1' }, stdio: 'inherit' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const ok = (c, msg) => { console.log((c ? '  PASS ' : '  FAIL ') + msg); if (!c) failed++; };
const done = () => { srv.kill(); process.exit(failed ? 1 : 0); };
setTimeout(() => { console.log('TIMEOUT'); failed++; done(); }, 25000);

await sleep(900);
const mk = name => new Promise(res => {
  const s = io(`http://localhost:${PORT}`, { transports: ['websocket'] });
  const ev = { hit: [], kill: [], over: null, spawn: 0, start: 0, scores: null };
  s.on('hit', h => ev.hit.push(h)); s.on('kill', k => ev.kill.push(k));
  s.on('match_end', m => ev.over = m); s.on('match_start', () => ev.start++);
  s.on('selfspawn', () => ev.spawn++); s.on('scores', x => ev.scores = x);
  s.on('connect', () => s.emit('join', { name, room: 'T1', loadout: { sight: 'scope8x', muzzle: 'supp', barrel: 'long', bogus: 'x' } }, () => res({ s, ev })));
});
const A = await mk('Alice'), B = await mk('Bob');
await sleep(300);
ok(A.ev.spawn >= 1 && B.ev.spawn >= 1, 'both players spawned');
const tp = (c, pos) => c.s.emit('debug_tp', { pos });
const shootAtB = () => A.s.emit('shoot', { o: [0, 1.62, 0], d: [0, 0, -1] });

tp(A, [0, 0, 0]); tp(B, [0, 0, -10]);
A.s.emit('state', { p: [0, 0, 0], yaw: 0, pitch: 0, w: 0 });
await sleep(1900);            // spawn protection (2.5s) expires
tp(A, [0, 0, 0]); tp(B, [0, 0, -10]);
await sleep(200);
shootAtB(); await sleep(250);
ok(A.ev.hit.length === 1 && A.ev.hit[0].hs === true, 'headshot registered');
ok(A.ev.hit[0] && A.ev.hit[0].dmg > 50, `headshot damage > 50 (got ${A.ev.hit[0] && A.ev.hit[0].dmg})`);
shootAtB(); await sleep(250);
ok(A.ev.kill.length === 1, 'kill event after 2nd shot');
await sleep(150);
shootAtB(); await sleep(150);
ok(A.ev.hit.length === 2, 'dead player cannot be hit again');

// play to 5 kills
for (let k = 1; k < 5 && !A.ev.over; k++) {
  await sleep(2900 > 0 ? 600 : 0);                 // respawn 300ms in TEST_MODE + protection 2.5s
  await sleep(2500);
  tp(A, [0, 0, 0]); tp(B, [0, 0, -10]); await sleep(150);
  shootAtB(); await sleep(130); shootAtB(); await sleep(200);
}
ok(A.ev.over && A.ev.over.winner.name === 'Alice', 'match ends at 5 kills, Alice wins');
await sleep(1800);
ok(A.ev.start >= 1, 'new match starts automatically');
const bad = { s: A.s };
A.s.emit('loadout', { sight: 'nope' });
done();
