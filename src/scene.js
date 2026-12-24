// 参数、预设机位，以及“参数 → 渲染场景”的换算
import { isco } from './kerr.js';
import { orbitCamera } from './camera.js';
import { SKY } from './renderer.js';

export const DEFAULTS = {
  a: 0.9,
  incl: 81, azim: 270, dist: 27, fov: 44, roll: -9, panX: 0.10, panY: -0.03,
  diskTemp: 9800, diskBright: 1, doppler: 1, bloom: 1, exposure: 1, starBright: 1,
  rin: 1, rout: 17, thick: 0.024, speed: 1, quality: 'auto',
};

// 机位只含镜头参数，切换时平滑移动
export const PRESETS = [
  { id: 'default', name: '默认', cam: { incl: 81, azim: 270, dist: 27, fov: 44, roll: -9, panX: 0.10, panY: -0.03 } },
  { id: 'top', name: '正面俯视', cam: { incl: 14, azim: 252, dist: 31, fov: 46, roll: 0, panX: 0, panY: 0 } },
  { id: 'edge', name: '侧视', cam: { incl: 88.6, azim: 270, dist: 27, fov: 38, roll: 0, panX: 0, panY: 0 } },
  { id: 'close', name: '近景', cam: { incl: 79, azim: 232, dist: 11.5, fov: 58, roll: -5, panX: -0.16, panY: 0.10 } },
  { id: 'below', name: '盘下仰视', cam: { incl: 117, azim: 306, dist: 22, fov: 50, roll: 10, panX: -0.06, panY: 0.04 } },
];

// 远星系：以默认机位的视线为参照摆放，让主星系落在黑洞背后附近，形成弧
{
  const c = orbitCamera(DEFAULTS.a, DEFAULTS);
  const f = c.x.map((v) => -v / Math.hypot(...c.x));
  const r = [-f[1], f[0], 0], rl = Math.hypot(...r), R = r.map((v) => v / rl);
  const U = [R[1] * f[2] - R[2] * f[1], R[2] * f[0] - R[0] * f[2], R[0] * f[1] - R[1] * f[0]];
  const at = (x, y, z = 1) => { const v = f.map((q, k) => q * z + x * R[k] + y * U[k]), l = Math.hypot(...v); return v.map((q) => q / l); };
  // 银河斜穿默认画面，与盘面的倾斜方向交叉；银心在左上方
  const mix = (x, y, z) => { const v = f.map((q, k) => x * R[k] + y * U[k] + z * q), l = Math.hypot(...v); return v.map((q) => q / l); };
  SKY.galN = mix(0.62, 0.78, -0.16);
  SKY.galC = at(-0.60, 0.42);
  SKY.galaxies = [at(-0.05, 0.10), at(0.42, -0.30), at(-0.55, 0.20), at(0.3, 0.5, -1), at(-0.8, -0.1, -0.6)];
}

export function projection(P, aspect) {
  const t = Math.tan((P.fov * Math.PI) / 360);
  return [t * aspect, t, -P.panX * t * aspect, -P.panY * t];
}

export function sceneBase(P, time, flags = {}) {
  return {
    time, rout: P.rout, thick: P.thick,
    diskBright: P.diskBright, diskTemp: P.diskTemp, doppler: P.doppler, opacity: 13.0, gamma: 0.58,
    bloom: P.bloom, exposure: P.exposure, starBright: P.starBright,
    showDisk: true, showSky: true, fade: 1, debug: 0, ...flags,
  };
}

export const innerEdge = (P, a) => isco(a) * P.rin;

export function orbitScene(P, time, aspect, flags) {
  const s = sceneBase(P, time, flags);
  s.views = [{ a: P.a, rin: innerEdge(P, P.a), cam: orbitCamera(P.a, P, { roll: (P.roll * Math.PI) / 180 }), proj: projection(P, aspect), rect: [0, 0, 1, 1] }];
  return s;
}

// 自旋 0 / 0.9 对照：左右两半同机位、同参数，只有自旋不同
export function compareScene(P, time, aspect, flags, spins = [0, 0.9]) {
  const s = sceneBase(P, time, flags);
  const Q = { ...P, panX: 0, panY: 0, roll: 0, fov: Math.min(P.fov * 1.4, 100) };   // 半幅画面窄，放宽视场
  s.views = spins.map((a, i) => ({
    a, rin: innerEdge(P, a), cam: orbitCamera(a, Q), proj: projection(Q, aspect / 2), rect: [i / 2, 0, 0.5, 1],
  }));
  return s;
}

// 坠入画面
export function fallScene(P, fall, s, look, t0, fov, aspect, flags) {
  const q = fall.state(s, look);
  const S = sceneBase(P, t0 + q.diskTime, { fade: q.fade, ...flags });
  S.exposure *= q.gain;
  const t = Math.tan((fov * Math.PI) / 360);
  S.views = [{ a: fall.a, rin: innerEdge(P, fall.a), cam: q.cam, proj: [t * aspect, t, 0, 0], rect: [0, 0, 1, 1] }];
  return { scene: S, state: q };
}
