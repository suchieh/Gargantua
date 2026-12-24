// 相机：把（倾角、方位角、距离）或一段坠落轨迹变成着色器需要的标架
import { ksPosition, ksGeom, staticObserver, rainObserver, tetrad, lower, contract } from './kerr.js';

const DEG = Math.PI / 180;

// 在标架内旋转：先偏航（向右为正）、再俯仰（向上为正）、最后横滚
function rotate(tet, yaw, pitch, roll) {
  const mix = (a, b, c, s) => a.map((v, k) => c * v + s * b[k]);
  let { fwd, right, up } = tet;
  let c = Math.cos(yaw), s = Math.sin(yaw);
  [fwd, right] = [mix(fwd, right, c, s), mix(right, fwd, c, -s)];
  c = Math.cos(pitch); s = Math.sin(pitch);
  [fwd, up] = [mix(fwd, up, c, s), mix(up, fwd, c, -s)];
  c = Math.cos(roll); s = Math.sin(roll);
  [right, up] = [mix(right, up, c, s), mix(up, right, c, -s)];
  return { ...tet, fwd, right, up };
}

function pack(x, r, tet, look) {
  const t = rotate(tet, look.yaw || 0, look.pitch || 0, look.roll || 0);
  const lo = (v) => lower(v, t.g);
  return { x, r, u: tet.u, pU: lo(t.u), pR: lo(t.right), pT: lo(t.up), pF: lo(t.fwd) };
}

// ∂x/∂θ 的反方向作为“上”，对所有倾角（含 0° 与 180°）连续
function upHint(theta, phi, r, a) {
  const e = 1e-4, p = ksPosition(r, theta + e, phi, a), q = ksPosition(r, theta - e, phi, a);
  return p.map((v, k) => (q[k] - v) / (2 * e));
}

// 静止观察者：orbit = { incl, azim, dist }（角度制），look = { yaw, pitch, roll }（弧度）
export function orbitCamera(a, orbit, look = {}) {
  const th = Math.min(Math.max(orbit.incl, 0), 180) * DEG, ph = orbit.azim * DEG, r = orbit.dist;
  const x = ksPosition(r, th, ph, a);
  const tet = tetrad(x, staticObserver(x, a), a, x.map((v) => -v), upHint(th, ph, r, a));
  return pack(x, r, tet, look);
}

// 下落观察者。blend ∈ [0,1]：0 = 当地静止，1 = 完全的自由落体速度（用于起步时平滑松手）
export function fallingCamera(a, { r, theta, phi }, look = {}, blend = 1) {
  const o = rainObserver(r, theta, phi, a);
  let u = o.u;
  if (blend < 1) {
    // 在静止系里把三维速度按比例缩小，再重新归一化
    const s = staticObserver(o.x, a), g = ksGeom(o.x, a);
    const gam = -contract(lower(s, g), u);
    const v = u.map((q, k) => (q / gam - s[k]) * blend);          // 静止系中的三维速度
    const v2 = contract(lower(v, g), v), G = 1 / Math.sqrt(1 - v2);
    u = s.map((q, k) => G * (q + v[k]));
  }
  const l = ksGeom(o.x, a).l;
  const inward = blend < 1 ? l.map((q, k) => -(q * blend + (o.x[k] / Math.hypot(...o.x)) * (1 - blend))) : l.map((q) => -q);
  const tet = tetrad(o.x, u, a, inward, upHint(theta, phi, r, a));
  return { ...pack(o.x, r, tet, look), ut: o.ut, ur: o.ur, uphi: o.uphi };
}
