// ===== DOCK STRIKE shared data (used by BOTH server and client) =====
export const TICK_MS = 50;
export const SCORE_LIMIT = 5;
export const MAX_PLAYERS = 10;
export const GUN_NAME = 'DK-7 하버 라이플';
export const PLAYER = { R: 0.36, H: 1.75, HC: 1.15, EYE: 1.62, EYEC: 1.05, STEP: 0.42,
  WALK: 5.0, SPRINT: 7.4, CROUCH: 2.7, JUMP: 6.0, GRAV: 17, MAXHP: 100 };
export const BOUNDS = { x0: -49.4, x1: 49.4, z0: -39.4, z1: 19.3 };

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export const SLOTS = [
  { key: 'barrel',    label: '총열' },
  { key: 'handguard', label: '핸드가드' },
  { key: 'grip',      label: '손잡이' },
  { key: 'stock',     label: '개머리판' },
  { key: 'mag',       label: '탄창' },
  { key: 'muzzle',    label: '총구' },
  { key: 'sight',     label: '조준경' },
];

export const DEFAULT_LOADOUT = { barrel: 'std', handguard: 'std', grip: 'std', stock: 'std', mag: 'm30', muzzle: 'none', sight: 'iron' };

// mod fields: damage/range/adsTime/reload/rpm (additive) | dmgMul/recoil/hip/ads (multiplicative)
//             mag/noise/adsMove/sway/zoom (set)
const P = (name, file, weight, desc, mod = {}, extra = {}) => ({ name, file, weight, desc, mod, ...extra });

export const PARTS = {
  barrel: {
    std:   P('표준 총열 16"', 'barrel_std', 0.55, '기본 총열. 균형 잡힌 성능.', {}, { tip: 0.445 }),
    long:  P('롱 총열 20"', 'barrel_long', 0.85, '[패시브] 데미지 +4, 사거리 +45m, 반동 -4%. 조준이 +0.02초 느려짐.', { damage: 4, range: 45, adsTime: 0.02, recoil: 0.96 }, { tip: 0.585 }),
    short: P('숏 총열 10"', 'barrel_short', 0.35, '[패시브] 조준 -0.03초, 정조준 집탄 -20%. 데미지 -4, 사거리 -35m.', { damage: -4, range: -35, adsTime: -0.03, ads: 1.2 }, { tip: 0.325 }),
  },
  handguard: {
    std:  P('표준 레일 핸드가드', 'handguard', 0.45, '[패시브] 반동 -3%.', { recoil: 0.97 }),
    none: P('핸드가드 제거', null, 0.10, '[패시브] 경량화: 조준 -0.02초. 반동 +8%.', { recoil: 1.08, adsTime: -0.02 }),
  },
  grip: {
    std:  P('표준 권총 그립', 'grip_std', 0.12, '기본 그립.', {}),
    none: P('그립 제거', null, 0.0, '[패시브] 최경량. 반동 +6%, 지향사격 집탄 -10%.', { recoil: 1.06, hip: 1.1 }),
  },
  stock: {
    std:     P('표준 개머리판', 'stock_std', 0.55, '기본 개머리판.', {}),
    compact: P('컴팩트 개머리판', 'stock_compact', 0.30, '[패시브] 조준 -0.025초, 가벼움. 반동 +14%.', { recoil: 1.14, adsTime: -0.025 }),
    heavy:   P('헤비 개머리판', 'stock_heavy', 1.05, '[패시브] 반동 -18%. 조준 +0.035초, 무거움.', { recoil: 0.82, adsTime: 0.035 }),
    none:    P('개머리판 제거', null, 0.0, '[패시브] 최경량·초고속 조준(-0.04초). 반동 +35%.', { recoil: 1.35, adsTime: -0.04, hip: 1.2 }),
  },
  mag: {
    m20: P('20발 경량 탄창', 'mag_20', 0.45, '[패시브] 장전 -0.35초, 가벼움. 장탄수 20.', { mag: 20, reload: -0.35 }),
    m30: P('30발 표준 탄창', 'mag_30', 0.62, '기본 탄창. 장탄수 30.', { mag: 30 }),
    m60: P('60발 대용량 탄창', 'mag_60', 1.35, '[패시브] 장탄수 60. 장전 +0.8초, 조준 +0.015초.', { mag: 60, reload: 0.8, adsTime: 0.015 }),
  },
  muzzle: {
    none: P('총구 장치 없음', null, 0.0, '기본 총구.', {}, { len: 0 }),
    supp: P('소음기', 'suppressor', 0.55, '[패시브] 발사음 은폐(미니 노출 없음), 반동 -8%. 데미지 -7%, 사거리 -8m.', { dmgMul: 0.93, range: -8, recoil: 0.92, noise: 0, adsTime: 0.012 }, { len: 0.205 }),
    comp: P('보정기', 'compensator', 0.20, '[패시브] 수직 반동 -18%. 발사음 +40%.', { recoil: 0.82, noise: 1.4 }, { len: 0.06 }),
  },
  sight: {
    iron:     P('아이언 사이트', null, 0.0, '철제 조준기. 가장 빠르고 가볍지만 확대 없음.', { zoom: 1.2 }, { c: 0.0505, adsZ: 0.30, kind: 'iron', label: '1.2x' }),
    reddot:   P('레드닷 사이트', 'sight_reddot', 0.10, '[패시브] 조준 +0.01초, 지향사격 집탄 -5%.', { adsTime: 0.01, hip: 0.95, zoom: 1.25 }, { c: 0.073, adsZ: 0.26, kind: 'dot', label: '도트 1x' }),
    holo:     P('홀로그래픽 사이트', 'sight_holo', 0.20, '[패시브] 조준 +0.02초, 정조준 집탄 -8%.', { adsTime: 0.02, ads: 0.92, zoom: 1.3 }, { c: 0.077, adsZ: 0.26, kind: 'holo', label: '홀로 1x' }),
    acog4x:   P('ACOG 4x', 'sight_acog4x', 0.45, '[패시브] 4배율. 조준 +0.06초, 조준 이동 -10%.', { adsTime: 0.06, zoom: 4, adsMove: 0.62, sway: 0.1 }, { c: 0.079, adsZ: 0.22, kind: 'scope', label: '4x' }),
    scope6x:  P('6x 정밀 스코프', 'sight_scope6x', 0.60, '[패시브] 6배율. 조준 +0.10초, 조준 이동 -18%, 약한 흔들림.', { adsTime: 0.10, zoom: 6, adsMove: 0.55, sway: 0.4, ads: 0.9 }, { c: 0.084, adsZ: 0.24, kind: 'scope', label: '6x' }),
    scope8x:  P('8x 마크스맨 스코프', 'sight_scope8x', 0.80, '[패시브] 8배율. 조준 +0.14초, 조준 이동 -30%, 흔들림.', { adsTime: 0.14, zoom: 8, adsMove: 0.45, sway: 0.7, ads: 0.85 }, { c: 0.088, adsZ: 0.26, kind: 'scope', label: '8x' }),
    scope16x: P('16x 스나이퍼 스코프', 'sight_scope16x', 1.10, '[패시브] 16배율. 조준 +0.22초, 조준 이동 -50%, 강한 흔들림(웅크리면 감소).', { adsTime: 0.22, zoom: 16, adsMove: 0.32, sway: 1.0, ads: 0.75 }, { c: 0.096, adsZ: 0.28, kind: 'scope', label: '16x' }),
  },
};

export const MELEE = {
  1: { id: 'knife',  name: '컴뱃 나이프', file: 'melee_knife',  damage: 42, backstab: 100, range: 2.1, cd: 450, move: 1.07 },
  2: { id: 'katana', name: '카타나',       file: 'melee_katana', damage: 68, backstab: 100, range: 3.0, cd: 950, move: 0.98 },
};

export const BASE = { damage: 30, rpm: 660, mag: 30, reload: 2.3, recoil: 1.0, hipSpread: 0.028, adsSpread: 0.0032,
  adsTime: 0.19, range: 90, headMult: 2.0, noise: 1, adsMove: 0.72, sway: 0, zoom: 1.2 };
export const BASE_WEIGHT = 3.9;
const RECEIVER_WEIGHT = 1.65;

export function sanitizeLoadout(lo) {
  const out = {};
  for (const { key } of SLOTS) {
    const id = lo && typeof lo[key] === 'string' ? lo[key] : null;
    out[key] = id && Object.prototype.hasOwnProperty.call(PARTS[key], id) ? id : DEFAULT_LOADOUT[key];
  }
  return out;
}

export function computeStats(loIn) {
  const lo = sanitizeLoadout(loIn);
  const s = { ...BASE };
  let weight = RECEIVER_WEIGHT, dmgMul = 1, recoilMul = 1, hipMul = 1, adsMul = 1;
  for (const { key } of SLOTS) {
    const p = PARTS[key][lo[key]], m = p.mod || {};
    weight += p.weight;
    if (m.damage) s.damage += m.damage;
    if (m.range) s.range += m.range;
    if (m.adsTime) s.adsTime += m.adsTime;
    if (m.reload) s.reload += m.reload;
    if (m.rpm) s.rpm += m.rpm;
    if (m.mag) s.mag = m.mag;
    if (m.dmgMul) dmgMul *= m.dmgMul;
    if (m.recoil) recoilMul *= m.recoil;
    if (m.hip) hipMul *= m.hip;
    if (m.ads) adsMul *= m.ads;
    if (m.noise !== undefined) s.noise = m.noise;
    if (m.adsMove !== undefined) s.adsMove = m.adsMove;
    if (m.sway !== undefined) s.sway = m.sway;
    if (m.zoom) s.zoom = m.zoom;
  }
  s.damage = Math.round(s.damage * dmgMul * 10) / 10;
  s.recoil = BASE.recoil * recoilMul;
  s.hipSpread = BASE.hipSpread * hipMul;
  s.adsSpread = BASE.adsSpread * adsMul;
  s.weight = Math.round(weight * 100) / 100;
  s.adsTime = Math.max(0.08, s.adsTime * (1 + 0.045 * (weight - BASE_WEIGHT)));   // heavier = slower aim
  s.moveMult = clamp(1 - 0.034 * (weight - BASE_WEIGHT), 0.8, 1.05);                // heavier = slower walk
  s.reload = Math.max(1.0, s.reload);
  return s;
}

export function rayAABB(o, d, mn, mx, maxT = Infinity) {
  let t0 = 0, t1 = maxT;
  for (let i = 0; i < 3; i++) {
    const inv = 1 / (d[i] || 1e-9);
    let a = (mn[i] - o[i]) * inv, b = (mx[i] - o[i]) * inv;
    if (a > b) { const t = a; a = b; b = t; }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1) return null;
  }
  return t0;
}
