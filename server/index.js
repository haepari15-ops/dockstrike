import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { computeStats, sanitizeLoadout, MELEE, SCORE_LIMIT, PLAYER, BOUNDS, MAX_PLAYERS, TICK_MS, GUN_NAME, rayAABB } from '../public/js/shared.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const TEST = !!process.env.TEST_MODE;
const RESPAWN_MS = TEST ? 300 : 3000;
const END_MS = TEST ? 1200 : 9000;

// ---------- map data (colliders / spawns exported from Blender) ----------
let MAP = { colliders: [], spawns: [{ x: 0, y: 0, z: 0, yaw: 0 }] };
try { MAP = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/map/map_data.json'), 'utf8')); }
catch (e) { console.warn('[warn] map_data.json not found, running without colliders'); }
const SOLID = process.env.TEST_NOCOL ? [] : MAP.colliders.filter(c => c.tag === 'solid');

// ---------- http ----------
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' }, pingInterval: 10000, pingTimeout: 20000 });
const rooms = new Map();
app.disable('x-powered-by');
app.get('/health', (req, res) => res.json({ ok: true, rooms: rooms.size }));
app.get('/rooms', (req, res) => res.json([...rooms.values()].map(r => ({ code: r.code, players: r.players.size, max: MAX_PLAYERS, state: r.state }))));
app.use('/assets', express.static(path.join(ROOT, 'assets'), { maxAge: '1h' }));
app.use(express.static(path.join(ROOT, 'public')));

// ---------- helpers ----------
const now = () => Date.now();
const r2 = v => Math.round(v * 100) / 100;
const r3 = v => Math.round(v * 1000) / 1000;
const fin = v => typeof v === 'number' && Number.isFinite(v);
const vlen = v => Math.hypot(v[0], v[1], v[2]);
function norm(v) { const l = vlen(v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
function vec3(a) { return Array.isArray(a) && a.length === 3 && a.every(fin) ? [a[0], a[1], a[2]] : null; }
function safeName(s) { s = String(s || '').replace(/[<>&"'`\\]/g, '').trim().slice(0, 14); return s || 'Player' + (100 + Math.floor(Math.random() * 900)); }
function safeRoom(s) { s = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12); return s || 'PUBLIC'; }
const eyeOf = p => [p.pos[0], p.pos[1] + (p.crouch ? PLAYER.EYEC : PLAYER.EYE), p.pos[2]];

function pub(p) {
  return { id: p.id, name: p.name, loadout: p.loadout, kills: p.kills, deaths: p.deaths, alive: p.alive, hp: p.hp, pos: p.pos, yaw: p.yaw, w: p.w, crouch: p.crouch };
}
function scores(room) {
  return [...room.players.values()].map(p => ({ id: p.id, name: p.name, kills: p.kills, deaths: p.deaths })).sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
}
const sendScores = room => io.to(room.code).emit('scores', scores(room));

// ---------- spawning ----------
function spawnPlayer(room, p) {
  p.loadout = p.pending || p.loadout; p.pending = null;
  p.stats = computeStats(p.loadout);
  p.hp = PLAYER.MAXHP; p.alive = true; p.ammo = p.stats.mag; p.reloadingUntil = 0; p.w = 0; p.crouch = false; p.pitch = 0;
  const others = [...room.players.values()].filter(o => o !== p && o.alive);
  const list = MAP.spawns && MAP.spawns.length ? MAP.spawns : [{ x: 0, y: 0, z: 0, yaw: 0 }];
  let best = list[0], bd = -1;
  for (const s of list) {
    let md = 1e9;
    for (const o of others) md = Math.min(md, Math.hypot(o.pos[0] - s.x, o.pos[2] - s.z));
    md += Math.random() * 8;
    if (md > bd) { bd = md; best = s; }
  }
  p.pos = [best.x, 0, best.z]; p.yaw = best.yaw; p.protectUntil = now() + 2500; p.lastState = now();
  io.to(room.code).emit('spawn', { id: p.id, pos: p.pos, yaw: p.yaw, loadout: p.loadout });
  p.socket.emit('selfspawn', { pos: p.pos, yaw: p.yaw, hp: p.hp, ammo: p.ammo, mag: p.stats.mag, loadout: p.loadout });
}

// ---------- combat ----------
function worldBlocked(o, d, maxT) {
  for (const c of SOLID) { const t = rayAABB(o, d, c.min, c.max, maxT); if (t !== null && t < maxT) return true; }
  return false;
}
function castRay(room, shooter, o, d, max) {
  let best = { t: max, kind: null };
  for (const c of SOLID) { const t = rayAABB(o, d, c.min, c.max, best.t); if (t !== null && t < best.t) best = { t, kind: 'world' }; }
  const tnow = now();
  for (const v of room.players.values()) {
    if (v === shooter || !v.alive || tnow < v.protectUntil) continue;
    const h = v.crouch ? PLAYER.HC : PLAYER.H;
    const mn = [v.pos[0] - 0.4, v.pos[1], v.pos[2] - 0.4], mx = [v.pos[0] + 0.4, v.pos[1] + h, v.pos[2] + 0.4];
    const t = rayAABB(o, d, mn, mx, best.t);
    if (t !== null && t < best.t) { const hy = o[1] + d[1] * t; best = { t, kind: 'player', target: v, head: hy > v.pos[1] + h - 0.3 }; }
  }
  return best;
}
function applyDamage(room, att, vic, dmg, hs, wname) {
  vic.hp -= dmg;
  const dead = vic.hp <= 0;
  att.socket.emit('hit', { id: vic.id, dmg: Math.round(dmg), hs, hp: Math.max(0, Math.round(vic.hp)), kill: dead });
  vic.socket.emit('damaged', { from: att.pos, by: att.id, dmg: Math.round(dmg), hp: Math.max(0, Math.round(vic.hp)) });
  if (dead) {
    vic.alive = false; vic.deaths++; att.kills++; vic.respawnAt = now() + RESPAWN_MS; vic.reloadingUntil = 0;
    io.to(room.code).emit('kill', { killer: att.id, victim: vic.id, weapon: wname, hs });
    sendScores(room);
    if (att.kills >= SCORE_LIMIT && room.state === 'play') endMatch(room, att);
  }
}
function endMatch(room, winner) {
  room.state = 'ended'; room.nextMatchAt = now() + END_MS;
  io.to(room.code).emit('match_end', { winner: { id: winner.id, name: winner.name }, scores: scores(room), nextIn: END_MS });
}
function startMatch(room) {
  room.state = 'play';
  for (const p of room.players.values()) { p.kills = 0; p.deaths = 0; spawnPlayer(room, p); }
  io.to(room.code).emit('match_start', { scores: scores(room) });
}

// ---------- sockets ----------
io.on('connection', socket => {
  let room = null, me = null;

  socket.on('join', (m, ack) => {
    if (me) return;
    m = m || {};
    const code = safeRoom(m.room);
    let r = rooms.get(code);
    if (!r) { r = { code, players: new Map(), state: 'play', nextMatchAt: 0 }; rooms.set(code, r); }
    if (r.players.size >= MAX_PLAYERS) { socket.emit('join_error', 'room_full'); return; }
    room = r;
    me = { id: socket.id, socket, name: safeName(m.name), loadout: sanitizeLoadout(m.loadout), pending: null,
      kills: 0, deaths: 0, alive: false, hp: 0, pos: [0, 0, 0], yaw: 0, pitch: 0, crouch: false, ads: false, w: 0, ammo: 0,
      reloadingUntil: 0, nextFire: 0, nextMelee: 0, protectUntil: 0, respawnAt: 0, lastState: now(), stats: computeStats(m.loadout) };
    socket.join(code);
    r.players.set(me.id, me);
    socket.emit('welcome', { id: me.id, room: code, limit: SCORE_LIMIT, state: r.state, gun: GUN_NAME,
      players: [...r.players.values()].filter(p => p !== me).map(pub), scores: scores(r) });
    socket.to(code).emit('joined', pub(me));
    spawnPlayer(r, me);
    sendScores(r);
    if (typeof ack === 'function') ack(true);
  });

  socket.on('state', s => {
    if (!me || !me.alive || !s) return;
    const p = vec3(s.p); if (!p) return;
    const t = now(), dt = Math.min(0.5, Math.max(0.01, (t - me.lastState) / 1000)); me.lastState = t;
    const maxD = 12 * dt + 1.2;
    if (Math.hypot(p[0] - me.pos[0], p[2] - me.pos[2]) > maxD || Math.abs(p[1] - me.pos[1]) > 12 * dt + 4) {
      socket.emit('correct', { pos: me.pos }); return;
    }
    me.pos = [Math.min(BOUNDS.x1, Math.max(BOUNDS.x0, p[0])), Math.max(0, p[1]), Math.min(BOUNDS.z1, Math.max(BOUNDS.z0, p[2]))];
    if (fin(s.yaw)) me.yaw = s.yaw;
    if (fin(s.pitch)) me.pitch = Math.max(-1.6, Math.min(1.6, s.pitch));
    me.crouch = !!s.cr; me.ads = !!s.ads;
    const w = s.w | 0;
    if (w >= 0 && w <= 2) { if (w !== me.w) me.reloadingUntil = 0; me.w = w; }
  });

  socket.on('shoot', m => {
    if (!me || !me.alive || room.state !== 'play' || me.w !== 0 || !m) return;
    const t = now();
    if (me.reloadingUntil > t || me.ammo <= 0) return;
    const gap = 60000 / me.stats.rpm;
    if (t < me.nextFire - gap * 0.5) return;
    me.nextFire = Math.max(me.nextFire, t - gap * 0.5) + gap;
    me.ammo--;
    let o = vec3(m.o), d = vec3(m.d); if (!o || !d || vlen(d) < 0.5) return;
    d = norm(d);
    const eye = eyeOf(me);
    if (Math.hypot(o[0] - eye[0], o[1] - eye[1], o[2] - eye[2]) > 3) o = eye;
    const hit = castRay(room, me, o, d, 300);
    const end = [r2(o[0] + d[0] * hit.t), r2(o[1] + d[1] * hit.t), r2(o[2] + d[2] * hit.t)];
    socket.to(room.code).emit('fire', { id: me.id, o: o.map(r2), d: d.map(r3), end, hit: hit.kind, sup: me.stats.noise === 0, loud: me.stats.noise });
    if (hit.kind === 'player') {
      const st = me.stats;
      let dmg = st.damage * (hit.head ? st.headMult : 1);
      const dist = hit.t;
      if (dist > st.range) dmg *= 0.55; else if (dist > st.range * 0.6) dmg *= 1 - 0.3 * (dist - st.range * 0.6) / (st.range * 0.4);
      applyDamage(room, me, hit.target, Math.max(5, dmg), hit.head, GUN_NAME);
    }
  });

  socket.on('melee', m => {
    if (!me || !me.alive || room.state !== 'play' || !m) return;
    const M = MELEE[m.w | 0]; if (!M) return;
    const t = now();
    if (t < me.nextMelee) return;
    me.nextMelee = t + M.cd * 0.9; me.w = m.w | 0;
    socket.to(room.code).emit('swing', { id: me.id, w: me.w });
    let d = vec3(m.d); if (!d) return; d = norm(d);
    const eye = eyeOf(me);
    let best = null, bs = -1;
    for (const v of room.players.values()) {
      if (v === me || !v.alive || t < v.protectUntil) continue;
      const c = [v.pos[0], v.pos[1] + 0.9, v.pos[2]];
      const to = [c[0] - eye[0], c[1] - eye[1], c[2] - eye[2]], dist = vlen(to);
      if (dist > M.range + 0.5) continue;
      const dot = (to[0] * d[0] + to[1] * d[1] + to[2] * d[2]) / (dist || 1);
      if (dot < 0.55) continue;
      if (worldBlocked(eye, norm(to), dist)) continue;
      const sc = dot - dist * 0.02;
      if (sc > bs) { bs = sc; best = v; }
    }
    if (best) {
      const f = [-Math.sin(best.yaw), -Math.cos(best.yaw)];
      const al = Math.hypot(d[0], d[2]) || 1;
      const back = (d[0] / al) * f[0] + (d[2] / al) * f[1] > 0.35;
      applyDamage(room, me, best, back ? M.backstab : M.damage, back, M.name);
    }
  });

  socket.on('reload', () => {
    if (!me || !me.alive || me.w !== 0) return;
    const t = now();
    if (me.reloadingUntil > t || me.ammo >= me.stats.mag) return;
    me.reloadingUntil = t + me.stats.reload * 1000;
    io.to(room.code).emit('reload', { id: me.id, dur: me.stats.reload });
  });

  socket.on('loadout', lo => {
    if (!me) return;
    me.pending = sanitizeLoadout(lo);
    socket.emit('loadout_ok', { loadout: me.pending, stats: computeStats(me.pending) });
  });

  socket.on('pingx', cb => { if (typeof cb === 'function') cb(); });
  if (TEST) socket.on('debug_tp', m => { if (me && vec3(m.pos)) { me.pos = m.pos; me.protectUntil = 0; } });

  socket.on('disconnect', () => {
    if (!room || !me) return;
    room.players.delete(me.id);
    io.to(room.code).emit('left', { id: me.id });
    if (room.players.size === 0) rooms.delete(room.code); else sendScores(room);
  });
});

// ---------- game loop ----------
setInterval(() => {
  const t = now();
  for (const room of rooms.values()) {
    for (const p of room.players.values()) {
      if (p.reloadingUntil && t >= p.reloadingUntil) { p.reloadingUntil = 0; p.ammo = p.stats.mag; p.socket.emit('ammo', { ammo: p.ammo }); }
      if (!p.alive && room.state === 'play' && p.respawnAt && t >= p.respawnAt) { p.respawnAt = 0; spawnPlayer(room, p); }
    }
    if (room.state === 'ended' && t >= room.nextMatchAt) startMatch(room);
    if (room.players.size) {
      io.to(room.code).emit('snap', { t, p: [...room.players.values()].map(p => [p.id, r2(p.pos[0]), r2(p.pos[1]), r2(p.pos[2]), r3(p.yaw), r3(p.pitch), p.crouch ? 1 : 0, p.w, Math.max(0, Math.round(p.hp)), p.alive ? 1 : 0, p.ads ? 1 : 0]) });
    }
  }
}, TICK_MS);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`[DOCK STRIKE] http://localhost:${PORT}  (colliders: ${SOLID.length}, spawns: ${(MAP.spawns || []).length})`));
