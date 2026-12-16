import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { io } from 'https://cdn.jsdelivr.net/npm/socket.io-client@4.7.5/dist/socket.io.esm.min.js';
import {
  SCORE_LIMIT, GUN_NAME, PLAYER, BOUNDS, SLOTS, DEFAULT_LOADOUT, PARTS, MELEE,
  clamp, sanitizeLoadout, computeStats
} from './shared.js';

// ---------- WebAudio procedural SFX ----------
let audioCtx = null;
function ensureAudio() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
}
function playShotSFX(suppressed = false, loud = 1) {
  try {
    ensureAudio();
    const now = audioCtx.currentTime;
    const dur = suppressed ? 0.07 : 0.14;
    const buf = audioCtx.createBuffer(1, Math.floor(audioCtx.sampleRate * dur), audioCtx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (audioCtx.sampleRate * (suppressed ? 0.018 : 0.038)));
    }
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = suppressed ? 750 : 2800;
    const gain = audioCtx.createGain();
    gain.gain.value = clamp((suppressed ? 0.16 : 0.35) * loud, 0.05, 0.6);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(audioCtx.destination);
    src.start(now);
  } catch (_) {}
}
function playHitSFX(hs = false) {
  try {
    ensureAudio();
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(hs ? 1320 : 880, now);
    osc.frequency.exponentialRampToValueAtTime(hs ? 1760 : 520, now + 0.06);
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.07);
  } catch (_) {}
}
function playSwingSFX() {
  try {
    ensureAudio();
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(110, now + 0.12);
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.14);
  } catch (_) {}
}

// ---------- GLB Loader ----------
const loader = new GLTFLoader();
const glbCache = new Map();
function loadGLB(url) {
  if (glbCache.has(url)) return glbCache.get(url);
  const p = new Promise((resolve, reject) => {
    loader.load(url, gltf => resolve(gltf.scene), undefined, reject);
  }).catch(() => null);
  glbCache.set(url, p);
  return p;
}
const weaponGLB = file => file ? loadGLB(`/assets/weapons/${file}.glb`) : Promise.resolve(null);
const meleeGLB = file => file ? loadGLB(`/assets/melee/${file}.glb`) : Promise.resolve(null);
const mapGLB = () => loadGLB('/assets/map/dock_map.glb');

// ---------- DOM refs ----------
const $ = id => document.getElementById(id);
const menuEl = $('menu'), hudEl = $('hud'), loadingEl = $('loading');
const slotsEl = $('slots'), statsEl = $('stats'), partInfoEl = $('partinfo');
const nameInput = $('name'), roomInput = $('room'), startBtn = $('start'), roomsEl = $('rooms');
const gameCanvas = $('game'), previewCanvas = $('preview');
const hpNumEl = $('hpnum'), hpFillEl = $('hpfill'), ammoCurEl = $('ammocur'), ammoMaxEl = $('ammomax');
const wnameEl = $('wname'), sightInfoEl = $('sightinfo'), myKillsEl = $('mykills'), limitEl = $('limit');
const leadEl = $('lead'), killFeedEl = $('killfeed'), bannerEl = $('banner'), respawnEl = $('respawn');
const noticeEl = $('notice'), pingEl = $('ping'), scoreBoardEl = $('scoreboard'), matchEndEl = $('matchend');
const pauseEl = $('pause'), hitMarkerEl = $('hitmarker'), dotReticleEl = $('dotreticle');
const scopeEl = $('scope'), damageEl = $('damage'), crossHairEl = $('crosshair');

// ---------- state ----------
let loadout = sanitizeLoadout(JSON.parse(localStorage.getItem('ds_loadout') || 'null') || DEFAULT_LOADOUT);
let activeTab = 'gun';
let activeWeaponSlot = 0; // 0: rifle, 1: knife, 2: katana
let mapData = { colliders: [], spawns: [{ x: 0, y: 0, z: 0, yaw: 0 }] };
let solidBoxes = [];

let socket = null, myId = null, roomCode = 'PUBLIC', matchState = 'play';
let myKills = 0, myHp = 100, myAmmo = 30, myMag = 30, alive = false, reloading = false;
let adsHeld = false, adsProgress = 0, firingHeld = false, nextLocalFire = 0, nextLocalMelee = 0;
let recoilPitch = 0, recoilYaw = 0, hitMarkerTimer = 0, swingAnim = 0;
let pos = [0, 0, 0], vel = [0, 0, 0], yaw = 0, pitch = 0, grounded = false, crouch = false;
let lastStateSent = 0, lastPing = 0;
const remotePlayers = new Map();
const tracers = [];

// ---------- preload assets & map_data.json ----------
async function initAssets() {
  try {
    const res = await fetch('/assets/map/map_data.json');
    if (res.ok) mapData = await res.json();
  } catch (_) {}
  solidBoxes = (mapData.colliders || []).filter(c => c.tag === 'solid');

  const preloadList = [mapGLB(), loadGLB('/assets/weapons/receiver.glb')];
  for (const s of SLOTS) {
    for (const id of Object.keys(PARTS[s.key])) {
      if (PARTS[s.key][id].file) preloadList.push(weaponGLB(PARTS[s.key][id].file));
    }
  }
  for (const k of Object.keys(MELEE)) preloadList.push(meleeGLB(MELEE[k].file));
  await Promise.all(preloadList);

  startBtn.disabled = false;
  startBtn.textContent = '전투 참가';
  refreshRooms();
}

async function refreshRooms() {
  try {
    const res = await fetch('/rooms');
    if (!res.ok) return;
    const list = await res.json();
    roomsEl.innerHTML = '<span>방 목록:</span>';
    if (!list.length) {
      const s = document.createElement('span');
      s.textContent = '활성 방 없음';
      roomsEl.appendChild(s);
      return;
    }
    for (const r of list) {
      const b = document.createElement('button');
      b.textContent = `${r.code} (${r.players}/${r.max})`;
      b.onclick = () => { roomInput.value = r.code; };
      roomsEl.appendChild(b);
    }
  } catch (_) {}
}

// ---------- customizer UI & 3D preview ----------
function renderCustomizer() {
  slotsEl.innerHTML = '';
  for (const slot of SLOTS) {
    const wrap = document.createElement('div');
    wrap.className = 'slot';
    const h4 = document.createElement('h4');
    h4.textContent = slot.label;
    wrap.appendChild(h4);

    const opts = document.createElement('div');
    opts.className = 'opts';
    for (const [id, part] of Object.entries(PARTS[slot.key])) {
      const btn = document.createElement('button');
      btn.className = 'opt' + (loadout[slot.key] === id ? ' on' : '');
      btn.innerHTML = `${part.name}<small>${part.weight.toFixed(2)}kg</small>`;
      btn.onmouseenter = () => {
        partInfoEl.innerHTML = `<b>${part.name}</b> (${part.weight.toFixed(2)}kg) — ${part.desc}`;
      };
      btn.onclick = () => {
        loadout[slot.key] = id;
        localStorage.setItem('ds_loadout', JSON.stringify(loadout));
        renderCustomizer();
        rebuildPreview();
        if (socket && socket.connected) socket.emit('loadout', loadout);
      };
      opts.appendChild(btn);
    }
    wrap.appendChild(opts);
    slotsEl.appendChild(wrap);
  }
  renderStats();
}

function renderStats() {
  const st = computeStats(loadout);
  const baseSt = computeStats(DEFAULT_LOADOUT);
  const rows = [
    ['데미지', st.damage, baseSt.damage, 80, ''],
    ['연사력 (RPM)', st.rpm, baseSt.rpm, 1000, ''],
    ['사거리', st.range, baseSt.range, 160, 'm'],
    ['탄창', st.mag, baseSt.mag, 70, '발'],
    ['조준 속도', Number(st.adsTime.toFixed(2)), Number(baseSt.adsTime.toFixed(2)), 0.6, 's', true],
    ['재장전 시간', Number(st.reload.toFixed(2)), Number(baseSt.reload.toFixed(2)), 4.0, 's', true],
    ['무게', st.weight, baseSt.weight, 8.0, 'kg', true],
  ];

  let html = '';
  for (const [label, val, baseVal, maxV, unit, lowerBetter] of rows) {
    const pct = clamp((val / maxV) * 100, 3, 100);
    const diff = +(val - baseVal).toFixed(2);
    let badge = '';
    if (Math.abs(diff) > 0.001) {
      const good = lowerBetter ? diff < 0 : diff > 0;
      badge = `<em class="${good ? 'up' : 'dn'}">${diff > 0 ? '+' : ''}${diff}${unit}</em>`;
    }
    html += `<div class="stat"><div class="row"><span>${label} ${badge}</span><b>${val}${unit}</b></div><div class="bar"><i style="width:${pct}%"></i></div></div>`;
  }
  html += `<h3>패시브 요약</h3><ul id="passives">`;
  html += `<li>이동 속도 배율: ${(st.moveMult * 100).toFixed(0)}% · 조준 이동: ${(st.adsMove * 100).toFixed(0)}%</li>`;
  html += `<li>발사음: ${st.noise === 0 ? '소음기 은폐 (미니맵/소리 감소)' : st.noise > 1 ? '증폭됨' : '기본'}</li>`;
  for (const slot of SLOTS) {
    const p = PARTS[slot.key][loadout[slot.key]];
    if (p.desc.includes('[패시브]')) html += `<li><b>${p.name}:</b> ${p.desc.replace('[패시브]', '').trim()}</li>`;
  }
  html += `</ul>`;
  statsEl.innerHTML = html;
}

const prevRenderer = new THREE.WebGLRenderer({ canvas: previewCanvas, antialias: true, alpha: true });
prevRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
const prevScene = new THREE.Scene();
const prevCamera = new THREE.PerspectiveCamera(45, 2, 0.05, 50);
prevCamera.position.set(0.85, 0.25, 1.15);
prevCamera.lookAt(0, 0, 0);
prevScene.add(new THREE.AmbientLight(0xffffff, 1.1));
const prevDir = new THREE.DirectionalLight(0xffe6b8, 2.0);
prevDir.position.set(2, 3, 2);
prevScene.add(prevDir);
const prevRoot = new THREE.Group();
prevScene.add(prevRoot);

async function buildWeaponGroup(lo) {
  const g = new THREE.Group();
  const rec = await loadGLB('/assets/weapons/receiver.glb');
  if (rec) g.add(rec.clone(true));

  const barrelPart = PARTS.barrel[lo.barrel];
  const tipX = (barrelPart && barrelPart.tip) || 0.445;

  for (const slot of SLOTS) {
    const part = PARTS[slot.key][lo[slot.key]];
    if (!part || !part.file) continue;
    const mesh = await weaponGLB(part.file);
    if (!mesh) continue;
    const clone = mesh.clone(true);
    if (slot.key === 'muzzle') clone.position.set(tipX, 0.02, 0);
    g.add(clone);
  }
  return g;
}

async function rebuildPreview() {
  prevRoot.clear();
  if (activeTab === 'gun') {
    prevRoot.add(await buildWeaponGroup(loadout));
  } else if (activeTab === 'knife') {
    const m = await meleeGLB(MELEE[1].file);
    if (m) prevRoot.add(m.clone(true));
  } else if (activeTab === 'katana') {
    const m = await meleeGLB(MELEE[2].file);
    if (m) prevRoot.add(m.clone(true));
  }
}

document.querySelectorAll('.tabs button').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('.tabs button').forEach(b => b.classList.remove('on'));
    btn.classList.add('on');
    activeTab = btn.dataset.tab;
    rebuildPreview();
  };
});

let draggingPreview = false, prevMouse = { x: 0, y: 0 };
previewCanvas.onmousedown = e => { draggingPreview = true; prevMouse = { x: e.clientX, y: e.clientY }; };
window.addEventListener('mouseup', () => { draggingPreview = false; });
window.addEventListener('mousemove', e => {
  if (!draggingPreview) return;
  prevRoot.rotation.y += (e.clientX - prevMouse.x) * 0.01;
  prevRoot.rotation.x = clamp(prevRoot.rotation.x + (e.clientY - prevMouse.y) * 0.008, -1.2, 1.2);
  prevMouse = { x: e.clientX, y: e.clientY };
});
previewCanvas.onwheel = e => {
  e.preventDefault();
  prevCamera.position.z = clamp(prevCamera.position.z + e.deltaY * 0.0015, 0.55, 2.5);
};

// ---------- main 3D game scene ----------
const renderer = new THREE.WebGLRenderer({ canvas: gameCanvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x131b24);
scene.fog = new THREE.FogExp2(0x131b24, 0.008);

const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.08, 250);
camera.rotation.order = 'YXZ';
scene.add(camera);

scene.add(new THREE.AmbientLight(0x9bb0c9, 1.0));
const sun = new THREE.DirectionalLight(0xfff0d4, 2.2);
sun.position.set(25, 45, 20);
scene.add(sun);

const viewModelHolder = new THREE.Group();
camera.add(viewModelHolder);

async function updateViewModel() {
  viewModelHolder.clear();
  if (activeWeaponSlot === 0) {
    const gun = await buildWeaponGroup(loadout);
    gun.scale.setScalar(0.55);
    gun.rotation.set(0, -Math.PI / 2, 0);
    gun.position.set(0.24, -0.22, -0.45);
    viewModelHolder.add(gun);
  } else {
    const spec = MELEE[activeWeaponSlot];
    const m = await meleeGLB(spec.file);
    if (m) {
      const c = m.clone(true);
      c.scale.setScalar(0.55);
      c.position.set(0.28, -0.24, -0.42);
      c.rotation.set(0.2, -0.4, 0);
      viewModelHolder.add(c);
    }
  }
}

function makeNameTag(name) {
  const cvs = document.createElement('canvas');
  cvs.width = 256;
  cvs.height = 64;
  const ctx = cvs.getContext('2d');
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(16, 12, 224, 40);
  ctx.font = 'bold 24px sans-serif';
  ctx.fillStyle = '#ffb020';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(name, 128, 33);
  const tex = new THREE.CanvasTexture(cvs);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
  sp.scale.set(1.4, 0.35, 1);
  sp.position.y = 2.05;
  return sp;
}

function createRemoteMesh(name) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.65, 1.35, 0.45),
    new THREE.MeshStandardMaterial({ color: 0xd9534f })
  );
  body.position.y = 0.675;
  const head = new THREE.Mesh(
    new THREE.BoxGeometry(0.36, 0.36, 0.36),
    new THREE.MeshStandardMaterial({ color: 0xf0ad4e })
  );
  head.position.y = 1.53;
  const tag = makeNameTag(name);
  g.add(body, head, tag);
  g.userData = { body, head, tag };
  return g;
}

function spawnTracer(start, end, isSuppressed) {
  const mat = new THREE.LineBasicMaterial({ color: isSuppressed ? 0x88ccff : 0xffc844, transparent: true, opacity: 0.9 });
  const geo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(...start),
    new THREE.Vector3(...end),
  ]);
  const line = new THREE.Line(geo, mat);
  scene.add(line);
  tracers.push({ line, ttl: 0.08 });
}

// ---------- collision & movement ----------
function collidesAt(x, y, z, h) {
  if (x - PLAYER.R < BOUNDS.x0 || x + PLAYER.R > BOUNDS.x1 || z - PLAYER.R < BOUNDS.z0 || z + PLAYER.R > BOUNDS.z1) return true;
  if (y < 0) return true;
  const mn = [x - PLAYER.R, y, z - PLAYER.R];
  const mx = [x + PLAYER.R, y + h, z + PLAYER.R];
  for (const c of solidBoxes) {
    if (mn[0] < c.max[0] && mx[0] > c.min[0] && mn[1] < c.max[1] && mx[1] > c.min[1] && mn[2] < c.max[2] && mx[2] > c.min[2]) {
      return true;
    }
  }
  return false;
}

const keys = new Set();
window.addEventListener('keydown', e => {
  if (menuEl && !menuEl.classList.contains('hidden')) return;
  keys.add(e.code);
  if (e.code === 'KeyR' && activeWeaponSlot === 0 && alive && !reloading && myAmmo < myMag) {
    reloading = true;
    noticeEl.textContent = '재장전 중…';
    socket?.emit('reload');
  }
  if (e.code === 'Digit1') switchWeapon(0);
  if (e.code === 'Digit2') switchWeapon(1);
  if (e.code === 'Digit3') switchWeapon(2);
  if (e.code === 'Tab') { e.preventDefault(); scoreBoardEl.classList.remove('hidden'); }
  if (e.code === 'Escape') togglePause();
});
window.addEventListener('keyup', e => {
  keys.delete(e.code);
  if (e.code === 'Tab') scoreBoardEl.classList.add('hidden');
});

function switchWeapon(slot) {
  if (activeWeaponSlot === slot) return;
  activeWeaponSlot = slot;
  reloading = false;
  adsHeld = false;
  noticeEl.textContent = '';
  document.querySelectorAll('#wslots span').forEach(el => {
    el.classList.toggle('on', Number(el.dataset.w) === slot);
  });
  updateHUDWeapon();
  updateViewModel();
}

function updateHUDWeapon() {
  if (activeWeaponSlot === 0) {
    wnameEl.textContent = GUN_NAME;
    ammoCurEl.textContent = myAmmo;
    ammoMaxEl.textContent = `/ ${myMag}`;
    const sight = PARTS.sight[loadout.sight];
    sightInfoEl.textContent = sight ? `${sight.name} (${sight.label || ''})` : '';
  } else {
    const m = MELEE[activeWeaponSlot];
    wnameEl.textContent = m.name;
    ammoCurEl.textContent = '∞';
    ammoMaxEl.textContent = '';
    sightInfoEl.textContent = `기본 ${m.damage} · 배후 ${m.backstab}`;
  }
}

function togglePause(force) {
  const show = force !== undefined ? force : pauseEl.classList.contains('hidden');
  pauseEl.classList.toggle('hidden', !show);
  if (show) {
    document.exitPointerLock?.();
    adsHeld = false;
    firingHeld = false;
  } else {
    gameCanvas.requestPointerLock?.();
  }
}

$('resume').onclick = () => togglePause(false);
$('editgun').onclick = () => {
  togglePause(false);
  document.exitPointerLock?.();
  hudEl.classList.add('hidden');
  menuEl.classList.remove('hidden');
  renderCustomizer();
  rebuildPreview();
};
$('quit').onclick = () => {
  socket?.disconnect();
  socket = null;
  pauseEl.classList.add('hidden');
  hudEl.classList.add('hidden');
  menuEl.classList.remove('hidden');
  refreshRooms();
};

gameCanvas.addEventListener('mousedown', e => {
  if (!hudEl || hudEl.classList.contains('hidden') || !pauseEl.classList.contains('hidden')) return;
  if (document.pointerLockElement !== gameCanvas) {
    gameCanvas.requestPointerLock?.();
  }
  if (e.button === 0) {
    firingHeld = true;
    tryAction();
  } else if (e.button === 2 && activeWeaponSlot === 0) {
    adsHeld = true;
  }
});
window.addEventListener('mouseup', e => {
  if (e.button === 0) firingHeld = false;
  if (e.button === 2) adsHeld = false;
});
gameCanvas.addEventListener('contextmenu', e => e.preventDefault());

window.addEventListener('mousemove', e => {
  if (document.pointerLockElement !== gameCanvas) return;
  const sens = adsHeld ? 0.0014 / Math.max(1, computeStats(loadout).zoom * 0.45) : 0.0022;
  yaw -= e.movementX * sens;
  pitch = clamp(pitch - e.movementY * sens, -1.55, 1.55);
});

function getAimRay() {
  const st = computeStats(loadout);
  const spread = adsHeld ? st.adsSpread : st.hipSpread;
  const dir = new THREE.Vector3(0, 0, -1);
  const euler = new THREE.Euler(pitch + recoilPitch, yaw + recoilYaw, 0, 'YXZ');
  dir.applyEuler(euler);
  dir.x += (Math.random() - 0.5) * spread;
  dir.y += (Math.random() - 0.5) * spread;
  dir.z += (Math.random() - 0.5) * spread;
  dir.normalize();
  const origin = [camera.position.x, camera.position.y, camera.position.z];
  return { origin, dir: [dir.x, dir.y, dir.z] };
}

function tryAction() {
  if (!alive || matchState !== 'play' || !socket) return;
  const t = performance.now();
  const st = computeStats(loadout);
  if (activeWeaponSlot === 0) {
    if (reloading || myAmmo <= 0 || t < nextLocalFire) return;
    nextLocalFire = t + 60000 / st.rpm;
    myAmmo = Math.max(0, myAmmo - 1);
    ammoCurEl.textContent = myAmmo;
    recoilPitch += 0.014 * st.recoil;
    recoilYaw += (Math.random() - 0.5) * 0.01 * st.recoil;
    const { origin, dir } = getAimRay();
    socket.emit('shoot', { o: origin, d: dir });
    playShotSFX(st.noise === 0, st.noise);
    spawnTracer([pos[0], pos[1] + 1.4, pos[2]], [origin[0] + dir[0] * 40, origin[1] + dir[1] * 40, origin[2] + dir[2] * 40], st.noise === 0);
  } else {
    const m = MELEE[activeWeaponSlot];
    if (t < nextLocalMelee) return;
    nextLocalMelee = t + m.cd;
    swingAnim = 0.22;
    playSwingSFX();
    const { dir } = getAimRay();
    socket.emit('melee', { w: activeWeaponSlot, d: dir });
  }
}

// ---------- socket connection ----------
function connectAndJoin() {
  loadingEl.classList.remove('hidden');
  socket = io({ transports: ['websocket', 'polling'] });

  socket.on('welcome', data => {
    myId = data.id;
    roomCode = data.room;
    matchState = data.state;
    limitEl.textContent = data.limit || SCORE_LIMIT;
    myKills = 0;
    myKillsEl.textContent = '0';
    remotePlayers.clear();
    for (const p of data.players || []) addRemotePlayer(p);
    renderScoreboard(data.scores || []);
    menuEl.classList.add('hidden');
    hudEl.classList.remove('hidden');
    loadingEl.classList.add('hidden');
    gameCanvas.requestPointerLock?.();
  });

  socket.on('joined', p => addRemotePlayer(p));
  socket.on('left', ({ id }) => {
    const rp = remotePlayers.get(id);
    if (rp) { scene.remove(rp.mesh); remotePlayers.delete(id); }
  });

  socket.on('selfspawn', d => {
    pos = [...d.pos];
    vel = [0, 0, 0];
    yaw = d.yaw || 0;
    pitch = 0;
    alive = true;
    reloading = false;
    myHp = d.hp;
    myAmmo = d.ammo;
    myMag = d.mag;
    loadout = sanitizeLoadout(d.loadout || loadout);
    respawnEl.classList.add('hidden');
    noticeEl.textContent = '';
    updateHPUI();
    updateHUDWeapon();
    updateViewModel();
  });

  socket.on('spawn', d => {
    if (d.id === myId) return;
    const rp = remotePlayers.get(d.id);
    if (rp) {
      rp.pos = [...d.pos];
      rp.targetPos = [...d.pos];
      rp.yaw = d.yaw || 0;
      rp.targetYaw = d.yaw || 0;
      rp.alive = true;
      rp.mesh.visible = true;
    }
  });

  socket.on('snap', snap => {
    const nowPerf = performance.now();
    if (nowPerf - lastPing > 1000) {
      lastPing = nowPerf;
      const t0 = nowPerf;
      socket.emit('pingx', () => { pingEl.textContent = `${Math.round(performance.now() - t0)} ms`; });
    }
    for (const row of snap.p || []) {
      const [id, x, y, z, pyaw, ppitch, pcr, pw, php, palive] = row;
      if (id === myId) continue;
      let rp = remotePlayers.get(id);
      if (!rp) rp = addRemotePlayer({ id, name: id.slice(0, 6), pos: [x, y, z], yaw: pyaw, alive: !!palive });
      rp.targetPos = [x, y, z];
      rp.targetYaw = pyaw;
      rp.pitch = ppitch;
      rp.crouch = !!pcr;
      rp.w = pw;
      rp.hp = php;
      rp.alive = !!palive;
      rp.mesh.visible = rp.alive;
    }
  });

  socket.on('fire', f => {
    if (f.id === myId) return;
    spawnTracer(f.o, f.end, !!f.sup);
    playShotSFX(!!f.sup, f.loud ?? 1);
  });

  socket.on('hit', h => {
    hitMarkerTimer = 0.14;
    hitMarkerEl.classList.add('show');
    hitMarkerEl.classList.toggle('hs', !!h.hs);
    playHitSFX(!!h.hs);
    if (h.kill) {
      myKills++;
      myKillsEl.textContent = String(myKills);
    }
  });

  socket.on('damaged', d => {
    myHp = d.hp;
    updateHPUI();
    damageEl.classList.add('flash');
    setTimeout(() => damageEl.classList.remove('flash'), 120);
  });

  socket.on('kill', k => {
    const kName = k.killer === myId ? (nameInput.value || '나') : (remotePlayers.get(k.killer)?.name || k.killer.slice(0, 6));
    const vName = k.victim === myId ? (nameInput.value || '나') : (remotePlayers.get(k.victim)?.name || k.victim.slice(0, 6));
    const div = document.createElement('div');
    div.className = 'kf' + (k.killer === myId || k.victim === myId ? ' me' : '');
    div.textContent = `${kName} [${k.weapon}${k.hs ? ' · HS' : ''}] ${vName}`;
    killFeedEl.prepend(div);
    setTimeout(() => div.remove(), 4500);

    if (k.victim === myId) {
      alive = false;
      adsHeld = false;
      firingHeld = false;
      respawnEl.classList.remove('hidden');
      respawnEl.textContent = '전사했습니다 — 곧 리스폰됩니다';
    }
  });

  socket.on('ammo', a => {
    myAmmo = a.ammo;
    reloading = false;
    noticeEl.textContent = '';
    ammoCurEl.textContent = myAmmo;
  });

  socket.on('loadout_ok', d => {
    loadout = sanitizeLoadout(d.loadout);
    myMag = d.stats.mag;
    updateHUDWeapon();
    updateViewModel();
  });

  socket.on('scores', sc => renderScoreboard(sc));

  socket.on('match_end', m => {
    matchState = 'ended';
    matchEndEl.classList.remove('hidden');
    let rows = m.scores.map((s, i) => `<tr><td>${i + 1}</td><td>${s.name}</td><td>${s.kills}</td><td>${s.deaths}</td></tr>`).join('');
    matchEndEl.innerHTML = `<h2>승리: ${m.winner.name}</h2><table><thead><tr><th>#</th><th>플레이어</th><th>킬</th><th>데스</th></tr></thead><tbody>${rows}</tbody></table><div class="nx">다음 라운드가 곧 시작됩니다…</div>`;
  });

  socket.on('match_start', m => {
    matchState = 'play';
    myKills = 0;
    myKillsEl.textContent = '0';
    matchEndEl.classList.add('hidden');
    bannerEl.textContent = 'MATCH START';
    bannerEl.classList.add('show');
    setTimeout(() => bannerEl.classList.remove('show'), 1400);
    renderScoreboard(m.scores || []);
  });

  socket.on('correct', c => {
    if (c?.pos) pos = [...c.pos];
  });

  socket.emit('join', {
    name: nameInput.value.trim(),
    room: roomInput.value.trim(),
    loadout,
  });
}

function addRemotePlayer(p) {
  if (remotePlayers.has(p.id)) return remotePlayers.get(p.id);
  const mesh = createRemoteMesh(p.name);
  const pPos = p.pos ? [...p.pos] : [0, 0, 0];
  mesh.position.set(...pPos);
  scene.add(mesh);
  const entry = {
    id: p.id,
    name: p.name || p.id.slice(0, 6),
    mesh,
    pos: pPos,
    targetPos: [...pPos],
    yaw: p.yaw || 0,
    targetYaw: p.yaw || 0,
    pitch: 0,
    crouch: false,
    alive: p.alive !== false,
  };
  remotePlayers.set(p.id, entry);
  return entry;
}

function updateHPUI() {
  hpNumEl.textContent = String(Math.max(0, Math.round(myHp)));
  hpFillEl.style.width = `${clamp(myHp, 0, 100)}%`;
}

function renderScoreboard(list) {
  let leadText = '';
  if (list.length >= 2) {
    leadText = `${list[0].name} 선두 (${list[0].kills}킬)`;
  } else if (list.length === 1) {
    leadText = `${list[0].name} (${list[0].kills}킬)`;
  }
  leadEl.textContent = leadText;

  const rows = list.map((s, idx) =>
    `<tr class="${s.id === myId ? 'me' : ''}"><td>${idx + 1}</td><td>${s.name}</td><td>${s.kills}</td><td>${s.deaths}</td></tr>`
  ).join('');
  scoreBoardEl.innerHTML = `<table><thead><tr><th>#</th><th>플레이어</th><th>킬</th><th>데스</th></tr></thead><tbody>${rows}</tbody></table>`;
}

startBtn.onclick = () => {
  if (startBtn.disabled) return;
  connectAndJoin();
};

// ---------- main loop ----------
let lastFrame = performance.now();
function animate(nowPerf) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, (nowPerf - lastFrame) / 1000);
  lastFrame = nowPerf;

  if (!menuEl.classList.contains('hidden')) {
    prevRenderer.setSize(previewCanvas.clientWidth || 400, previewCanvas.clientHeight || 300, false);
    prevCamera.aspect = (previewCanvas.clientWidth || 400) / Math.max(1, previewCanvas.clientHeight || 300);
    prevCamera.updateProjectionMatrix();
    prevRenderer.render(prevScene, prevCamera);
    return;
  }

  if (firingHeld && alive && matchState === 'play' && activeWeaponSlot === 0) {
    tryAction();
  }

  if (hitMarkerTimer > 0) {
    hitMarkerTimer -= dt;
    if (hitMarkerTimer <= 0) hitMarkerEl.classList.remove('show');
  }

  if (swingAnim > 0) {
    swingAnim = Math.max(0, swingAnim - dt);
    viewModelHolder.rotation.x = -Math.sin((swingAnim / 0.22) * Math.PI) * 0.75;
  } else {
    viewModelHolder.rotation.x = 0;
  }

  recoilPitch *= Math.pow(0.001, dt);
  recoilYaw *= Math.pow(0.001, dt);

  const st = computeStats(loadout);
  crouch = keys.has('ControlLeft') || keys.has('ControlRight') || keys.has('KeyC');
  const h = crouch ? PLAYER.HC : PLAYER.H;
  const eyeH = crouch ? PLAYER.EYEC : PLAYER.EYE;

  if (alive && pauseEl.classList.contains('hidden')) {
    let moveF = 0, moveR = 0;
    if (keys.has('KeyW')) moveF += 1;
    if (keys.has('KeyS')) moveF -= 1;
    if (keys.has('KeyD')) moveR += 1;
    if (keys.has('KeyA')) moveR -= 1;

    const sprinting = !adsHeld && !crouch && keys.has('ShiftLeft') && moveF > 0;
    const meleeMove = activeWeaponSlot > 0 ? MELEE[activeWeaponSlot].move : st.moveMult;
    let speed = (sprinting ? PLAYER.SPRINT : crouch ? PLAYER.CROUCH : PLAYER.WALK) * meleeMove;
    if (adsHeld) speed *= st.adsMove;

    const fwdX = -Math.sin(yaw), fwdZ = -Math.cos(yaw);
    const rightX = Math.cos(yaw), rightZ = -Math.sin(yaw);
    let dx = fwdX * moveF + rightX * moveR;
    let dz = fwdZ * moveF + rightZ * moveR;
    const len = Math.hypot(dx, dz);
    if (len > 0) { dx = (dx / len) * speed * dt; dz = (dz / len) * speed * dt; }

    if (keys.has('Space') && grounded) {
      vel[1] = PLAYER.JUMP;
      grounded = false;
    }
    vel[1] -= PLAYER.GRAV * dt;

    if (!collidesAt(pos[0] + dx, pos[1], pos[2], h)) pos[0] += dx;
    if (!collidesAt(pos[0], pos[1], pos[2] + dz, h)) pos[2] += dz;

    const nextY = pos[1] + vel[1] * dt;
    if (nextY <= 0) {
      pos[1] = 0;
      vel[1] = 0;
      grounded = true;
    } else if (!collidesAt(pos[0], nextY, pos[2], h)) {
      pos[1] = nextY;
      grounded = false;
    } else {
      vel[1] = 0;
      grounded = true;
    }
  }

  adsProgress = clamp(adsProgress + (adsHeld ? 1 : -1) * (dt / Math.max(0.05, st.adsTime)), 0, 1);
  const sight = PARTS.sight[loadout.sight];
  const targetFov = adsHeld ? (75 / (st.zoom || 1.2)) : 75;
  camera.fov += (targetFov - camera.fov) * clamp(dt * 18, 0, 1);
  camera.updateProjectionMatrix();

  const useScope = adsHeld && sight?.kind === 'scope' && adsProgress > 0.65;
  scopeEl.style.display = useScope ? 'block' : 'none';
  viewModelHolder.visible = !useScope;
  dotReticleEl.style.display = adsHeld && sight?.kind === 'dot' ? 'block' : 'none';
  dotReticleEl.classList.toggle('holo', !!(adsHeld && sight?.kind === 'holo'));
  crossHairEl.style.setProperty('--g', `${Math.round(8 + (adsHeld ? 2 : 12) + Math.abs(recoilPitch) * 160)}px`);

  const swayAmt = adsHeld ? st.sway * (crouch ? 0.0012 : 0.0028) : 0;
  const swayX = Math.sin(nowPerf * 0.0024) * swayAmt;
  const swayY = Math.cos(nowPerf * 0.0018) * swayAmt * 0.7;

  camera.position.set(pos[0], pos[1] + eyeH, pos[2]);
  camera.rotation.y = yaw + recoilYaw + swayX;
  camera.rotation.x = pitch + recoilPitch + swayY;

  for (const rp of remotePlayers.values()) {
    rp.pos[0] += (rp.targetPos[0] - rp.pos[0]) * clamp(dt * 16, 0, 1);
    rp.pos[1] += (rp.targetPos[1] - rp.pos[1]) * clamp(dt * 16, 0, 1);
    rp.pos[2] += (rp.targetPos[2] - rp.pos[2]) * clamp(dt * 16, 0, 1);
    rp.mesh.position.set(...rp.pos);
    rp.mesh.rotation.y = rp.targetYaw;
    rp.mesh.scale.y = rp.crouch ? 0.68 : 1.0;
  }

  for (let i = tracers.length - 1; i >= 0; i--) {
    tracers[i].ttl -= dt;
    if (tracers[i].ttl <= 0) {
      scene.remove(tracers[i].line);
      tracers.splice(i, 1);
    }
  }

  if (socket && socket.connected && alive && nowPerf - lastStateSent >= 50) {
    lastStateSent = nowPerf;
    socket.emit('state', { p: pos, yaw, pitch, cr: crouch, ads: adsHeld, w: activeWeaponSlot });
  }

  renderer.render(scene, camera);
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

initAssets();
mapGLB().then(m => { if (m) scene.add(m); });
renderCustomizer();
rebuildPreview();
requestAnimationFrame(animate);
