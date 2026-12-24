// 克尔测地线的数值验证。运行：npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import * as K from '../src/kerr.js';

const near = (v, ref, tol, msg) => assert.ok(Math.abs(v - ref) <= tol, `${msg}: 得到 ${v}，参考 ${ref}，容差 ${tol}`);
const len = (v) => Math.hypot(...v);
const H_LIVE = 0.26;   // 实时默认档使用的步长系数（最粗的一档）

// 参考值：a, 外视界, ISCO, 光子轨道同向/逆向, b 同向/逆向
const REF = [
  [0, 2.0, 6.0, 3.0, 3.0, 5.1962, -5.1962],
  [0.6, 1.8, 3.8291, 2.1889, 3.6298, 3.8385, -6.3156],
  [0.9, 1.4359, 2.3209, 1.5579, 3.9103, 2.8444, -6.8323],
];

test('特征半径与参考表一致', () => {
  for (const [a, rh, ri, rp, rm, bp, bm] of REF) {
    near(K.outerHorizon(a), rh, 6e-5, `a=${a} 视界`);
    near(K.isco(a), ri, 6e-5, `a=${a} ISCO`);
    near(K.photonOrbit(a), rp, 6e-5, `a=${a} 同向光子轨道`);
    near(K.photonOrbit(a, false), rm, 6e-5, `a=${a} 逆向光子轨道`);
    near(K.criticalB(a), bp, 1.1e-4, `a=${a} b 同向`);
    near(K.criticalB(a, false), bm, 1.1e-4, `a=${a} b 逆向`);
  }
});

function camera(a, r, theta = Math.PI / 2, phi = 0.4) {
  const x = K.ksPosition(r, theta, phi, a);
  const u = K.staticObserver(x, a);
  return { x, tet: K.tetrad(x, u, a, x.map((q) => -q), theta > 0.1 ? [0, 0, 1] : [1, 0, 0]) };
}
const shoot = (cam, n, a, opt) => {
  const P = K.photonFromView(cam.tet, n);
  return { P, E: -P[0], p: P.slice(1), ...K.trace(cam.x, P.slice(1), -P[0], a, opt) };
};
// 在赤道面内二分阴影边界，返回两侧的 b = L/E
function shadowEdges(a, opt, r = 40) {
  const cam = camera(a, r);
  return [-1, 1].map((s) => {
    let lo = 0, hi = 0.4;
    for (let i = 0; i < 40; i++) {
      const m = (lo + hi) / 2;
      const o = shoot(cam, [s * Math.sin(m), 0, Math.cos(m)], a, opt);
      assert.notEqual(o.fate, 'lost', `a=${a} 光线耗尽步数`);
      if (o.fate === 'hole') lo = m; else hi = m;
    }
    const P = K.photonFromView(cam.tet, [s * Math.sin(lo), 0, Math.cos(lo)]);
    return K.angularMomentum(cam.x, P.slice(1)) / -P[0];
  }).sort((p, q) => q - p);
}

test('阴影边界误差 < 0.5%（最粗的实时步长，单精度）', () => {
  for (const a of [0, 0.3, 0.6, 0.9]) {
    const [bp, bm] = shadowEdges(a, { h: H_LIVE, fp32: true });
    near(bp / K.criticalB(a), 1, 0.005, `a=${a} 同向`);
    near(bm / K.criticalB(a, false), 1, 0.005, `a=${a} 逆向`);
  }
});

test('a = 0.99 单独检查：边界误差 < 0.5%，且加密一倍后结果不变', () => {
  const c = shadowEdges(0.99, { h: H_LIVE, fp32: true });
  const f = shadowEdges(0.99, { h: H_LIVE / 2, maxSteps: 4000 });
  near(c[0] / K.criticalB(0.99), 1, 0.005, '同向');
  near(c[1] / K.criticalB(0.99, false), 1, 0.005, '逆向');
  near(c[0], f[0], 1e-3, '步长收敛（同向）');
  near(c[1], f[1], 1e-3, '步长收敛（逆向）');
});

// ---- V1 的史瓦西积分器（照抄 v1 标签下 blackhole.frag 的公式）----
function v1Trace(pos, dir, stepScale = 0.02) {
  const acc = (x, h2) => { const r2 = x[0] ** 2 + x[1] ** 2 + x[2] ** 2; const k = (-3 * h2) / (r2 * r2 * Math.sqrt(r2)); return x.map((q) => q * k); };
  const ad = (u, v, s) => u.map((q, i) => q + s * v[i]);
  let x = [...pos], v = [...dir];
  const c = [x[1] * v[2] - x[2] * v[1], x[2] * v[0] - x[0] * v[2], x[0] * v[1] - x[1] * v[0]];
  const h2 = c[0] ** 2 + c[1] ** 2 + c[2] ** 2;
  for (let i = 0; i < 20000; i++) {
    const r = len(x);
    if (r < 2.02) return { fate: 'hole' };
    if (r > 400 && x[0] * v[0] + x[1] * v[1] + x[2] * v[2] > 0) return { fate: 'sky', x, v };
    const d = (stepScale * r) / len(v) * Math.min(Math.max((r - 2) * 1.2, 0.25), 1);
    const k1x = v, k1v = acc(x, h2);
    const k2x = ad(v, k1v, d / 2), k2v = acc(ad(x, k1x, d / 2), h2);
    const k3x = ad(v, k2v, d / 2), k3v = acc(ad(x, k2x, d / 2), h2);
    const k4x = ad(v, k3v, d), k4v = acc(ad(x, k3x, d), h2);
    x = x.map((q, j) => q + (d / 6) * (k1x[j] + 2 * k2x[j] + 2 * k3x[j] + k4x[j]));
    v = v.map((q, j) => q + (d / 6) * (k1v[j] + 2 * k2v[j] + 2 * k3v[j] + k4v[j]));
  }
  return { fate: 'lost' };
}

test('a = 0 时与 V1 的史瓦西结果逐光线一致', () => {
  const r0 = 30, cam = camera(0, r0, 1.43);
  const nr = cam.x.map((q) => q / r0), obs = Math.sqrt(1 - 2 / r0);
  let sky = 0, hole = 0;
  for (let i = 0; i < 60; i++) {
    const ax = ((i * 0.7548776662) % 1 - 0.5) * 0.9, ay = ((i * 0.5698402909) % 1 - 0.5) * 0.6;
    const n = [ax, ay, 1].map((q) => q / Math.hypot(ax, ay, 1));
    const k = shoot(cam, n, 0, { h: 0.1, rEsc: 400, maxSteps: 4000 });
    // V1 的相机：平直标架 + 径向分量乘 √(1−2/r)
    const e = [cam.tet.right, cam.tet.up].map((v) => { const s = v.slice(1), m = len(s); return s.map((q) => q / m); });
    let d = [0, 1, 2].map((j) => n[0] * e[0][j] + n[1] * e[1][j] - n[2] * nr[j]);
    const dr = d[0] * nr[0] + d[1] * nr[1] + d[2] * nr[2];
    d = d.map((q, j) => q + (obs - 1) * dr * nr[j]);
    const o = v1Trace(cam.x, d);
    assert.equal(k.fate, o.fate, `光线 ${i}`);
    if (k.fate === 'sky') {
      sky++;
      const u = k.v.map((q) => q / len(k.v)), w = o.v.map((q) => q / len(o.v));
      const ang = len(u.map((q, j) => q - w[j]));
      near(ang, 0, 2e-3, `光线 ${i} 出射方向（弧度）`);
    } else hole++;
  }
  assert.ok(sky > 20 && hole > 3, `样本覆盖两种结局 sky=${sky} hole=${hole}`);
});

// 被捕获的光线贴近视界时动量发散（KS 坐标的固有性质），那一两步之后就会被终止、
// 不再影响画面，所以漂移只在同向光子轨道以外统计；逃逸光线则全程统计。
function drift(a, h) {
  const cam = camera(a, 28, 1.35), rph = K.photonOrbit(a), m = { H: 0, L: 0, Q: 0, n: 0 };
  for (let i = 0; i < 150; i++) {
    const ax = ((i * 0.7548776662) % 1 - 0.5) * 0.8, ay = ((i * 0.5698402909) % 1 - 0.5) * 0.8;
    const v = [ax, ay, 1].map((q) => q / Math.hypot(ax, ay, 1));
    const P = K.photonFromView(cam.tet, v), E = -P[0], p0 = P.slice(1);
    const L0 = K.angularMomentum(cam.x, p0), Q0 = K.carterQ(cam.x, p0, E, a);
    const s2 = L0 * L0 + Math.abs(Q0) + E * E;
    K.trace(cam.x, p0, E, a, {
      h, onStep: (x, p) => {
        if (K.ksRadius(x, a) < rph) return;
        m.H = Math.max(m.H, Math.abs(K.hamiltonian(x, p, E, a)) / (E * E + p[0] ** 2 + p[1] ** 2 + p[2] ** 2));
        m.L = Math.max(m.L, Math.abs(K.angularMomentum(x, p) - L0) / Math.sqrt(s2));
        m.Q = Math.max(m.Q, Math.abs(K.carterQ(x, p, E, a) - Q0) / s2);
        m.n++;
      },
    });
  }
  return m;
}
test('沿光线的守恒量漂移：哈密顿量、角动量、卡特常数（能量按构造精确守恒）', () => {
  for (const a of [0, 0.6, 0.9, 0.99]) {
    const c = drift(a, H_LIVE), f = drift(a, H_LIVE / 2);
    console.log(`  a=${a}: ΔH ${c.H.toExponential(1)}  ΔL ${c.L.toExponential(1)}  ΔQ ${c.Q.toExponential(1)} ｜ 步长减半 ΔL ${f.L.toExponential(1)}（${c.n} 步）`);
    near(c.H, 0, 3e-3, `a=${a} 哈密顿量`);
    near(c.L, 0, 5e-3, `a=${a} 角动量`);
    near(c.Q, 0, 1e-2, `a=${a} 卡特常数`);
    for (const k of 'HLQ') near(f[k], 0, 5e-4, `a=${a} 步长减半后 ${k}`);
    assert.ok(f.L < c.L / 6, `a=${a} 步长减半后漂移应明显下降（四阶方法）：${c.L} → ${f.L}`);
  }
});

test('红移：a = 0 圆轨道气体与 V1 的解析式一致', () => {
  const cam = camera(0, 30, 1.4), r = 8, phi = 1.1;
  const om = K.omegaCircular(r, 0), x = K.ksPosition(r, Math.PI / 2, phi, 0);
  const g = K.ksGeom(x, 0);
  const P = K.photonFromView(cam.tet, [0.2, 0.05, 0.978]);
  const E = -P[0], L = K.angularMomentum(cam.x, P.slice(1));
  const xi = [1, -om * x[1], om * x[0], 0];
  const ut = 1 / Math.sqrt(-K.contract(K.lower(xi, g), xi));
  const gv2 = 1 / (ut * (E - om * L));
  const gv1 = Math.sqrt(1 - 3 / r) / (1 - (om * L) / E) / Math.sqrt(1 - 2 / 30);
  near(gv2 / gv1, 1, 1e-10, 'g');
});

test('ISCO 以内的坠落气体：u·u = −1，且在 ISCO 处与圆轨道衔接', () => {
  for (const a of [0, 0.6, 0.9, 0.99]) {
    const ri = K.isco(a), { E, L } = K.circularEL(ri, a);
    for (const r of [ri, 0.8 * ri + 0.2 * K.outerHorizon(a), K.outerHorizon(a) * 1.0001]) {
      const x = K.ksPosition(r, Math.PI / 2, 0.7, a), g = K.ksGeom(x, a), v = K.plungeVelocity(r, a, E, L);
      const u = [v.ut, v.ur * g.l[0] - v.uphi * x[1], v.ur * g.l[1] + v.uphi * x[0], 0];
      near(K.contract(K.lower(u, g), u), -1, 1e-6, `a=${a} r=${r}`);
      if (r === ri) near(v.uphi / v.ut, K.omegaCircular(ri, a), 1e-5, `a=${a} Ω 连续`);
    }
  }
});

test('下落观察者：u·u = −1、E = 1、L = 0，θ 不变；轨迹满足测地线方程', () => {
  for (const a of [0, 0.6, 0.9, 0.99]) {
    for (const r of [500, 30, 6, K.outerHorizon(a), 0.5 * (K.outerHorizon(a) + K.innerHorizon(a)) + 0.1]) {
      const o = K.rainObserver(r, 1.1, 0.3, a), g = K.ksGeom(o.x, a), c = K.lower(o.u, g);
      near(K.contract(c, o.u), -1, 1e-9, `a=${a} r=${r} 归一化`);
      near(-c[0], 1, 1e-9, `a=${a} r=${r} 能量`);
      near(K.angularMomentum(o.x, c.slice(1)), 0, 1e-9, `a=${a} r=${r} 角动量`);
      const S = r * r + a * a * Math.cos(1.1) ** 2;
      near(S * o.ur, -Math.sqrt(2 * r * (r * r + a * a)), 1e-9 * S, '径向方程');
      // u·∇u = 0：用协变形式 du_i/dτ = −∂𝓗/∂x^i 检查（数值差分）
      const e = 1e-5 * r, o2 = K.rainObserver(r + o.ur * e, 1.1, 0.3 + o.uphi * e, a), o1 = K.rainObserver(r - o.ur * e, 1.1, 0.3 - o.uphi * e, a);
      const c2 = K.lower(o2.u, K.ksGeom(o2.x, a)), c1 = K.lower(o1.u, K.ksGeom(o1.x, a));
      const f = K.rhs(o.x, c.slice(1), 1, a, {});
      for (let j = 0; j < 3; j++) near((c2[j + 1] - c1[j + 1]) / (2 * e), f.dp[j], 1e-5 * (1 + Math.abs(f.dp[j])), `a=${a} r=${r} 测地线分量 ${j}`);
    }
  }
});

test('标架正交归一，视界以内同样成立', () => {
  const a = 0.9;
  for (const r of [20, 3, 1.4359, 1.0, 0.7]) {
    const o = K.rainObserver(r, 1.1, 2.0, a), l = K.ksGeom(o.x, a).l;
    const t = K.tetrad(o.x, o.u, a, l.map((q) => -q), [0, 0, 1]);
    const e = [t.u, t.fwd, t.up, t.right];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      near(K.contract(K.lower(e[i], t.g), e[j]), i === j ? (i ? 1 : -1) : 0, 1e-8, `r=${r} e${i}·e${j}`);
    }
  }
});

test('穿过视界前后画面连续：同一视线的结局与出射方向不突变', () => {
  const a = 0.9, th = 1.1, rp = K.outerHorizon(a);
  const look = (r, n) => {
    const o = K.rainObserver(r, th, 0.5, a), l = K.ksGeom(o.x, a).l;
    const t = K.tetrad(o.x, o.u, a, l.map((q) => -q), [0, 0, 1]);
    const P = K.photonFromView(t, n);
    const s = K.trace(o.x, P.slice(1), -P[0], a, { h: 0.15 });
    return { fate: s.fate, d: s.v && s.v.map((q) => q / len(s.v)) };
  };
  let sky = 0, hole = 0;
  for (let i = 0; i < 120; i++) {
    const z = 1 - (2 * (i + 0.5)) / 120, q = Math.sqrt(1 - z * z), f = i * 2.399963;
    const n = [q * Math.cos(f), q * Math.sin(f), z];
    const A = look(rp + 1e-4, n), B = look(rp - 1e-4, n);
    assert.equal(A.fate, B.fate, `视线 ${i}`);
    assert.notEqual(A.fate, 'lost');
    if (A.fate === 'sky') { sky++; near(len(A.d.map((v, j) => v - B.d[j])), 0, 0.02, `视线 ${i} 方向`); } else hole++;
  }
  assert.ok(sky > 40 && hole > 10, `sky=${sky} hole=${hole}`);
  // 回头（背离黑洞）一定看得到外面的天空
  assert.equal(look(rp * 0.8, [0, 0, -1]).fate, 'sky');
});

test('远处的下落观察者与静止观察者画面几乎一致', () => {
  const a = 0.9, r = 4000, x = K.ksPosition(r, 1.1, 0, a);
  const l = K.ksGeom(x, a).l.map((q) => -q);
  const S = K.tetrad(x, K.staticObserver(x, a), a, l, [0, 0, 1]);
  const R = K.tetrad(x, K.rainObserver(r, 1.1, 0, a).u, a, l, [0, 0, 1]);
  const v = Math.sqrt(2 / r);
  for (const n of [[0.1, 0, 0.995], [0, 0.6, 0.8], [0.8, 0, -0.6]]) {
    const m = Math.hypot(...n), k = n.map((q) => q / m);
    const p = K.photonFromView(S, k), q = K.photonFromView(R, k);
    // 频率差与方向差都应是 O(v)，v = √(2/r) 是下落速度
    near(p[0] / q[0], 1, 1.5 * v, '频率');
    for (let j = 1; j < 4; j++) near(p[j] / p[0], q[j] / q[0], 1.5 * v, '方向');
  }
});

test('坠入途中每条视线的结局与径向势的解析判据一致（含能层与视界以内）', async () => {
  const { fallingCamera } = await import('../src/camera.js');
  const a = 0.9, rp = K.outerHorizon(a), T = Math.tan(Math.PI / 5);
  let wrong = 0, n = 0;
  for (const r of [12, 3, 1.6, 1.437, 1.43, 1.1, 0.8]) for (const yaw of [0, 1.6, Math.PI]) {
    const c = fallingCamera(a, { r, theta: 1.1, phi: 0 }, { yaw });
    for (let j = 0; j < 15; j++) for (let i = 0; i < 27; i++) {
      const v = [((i + 0.5) / 13.5 - 1) * T * 1.8, (1 - (j + 0.5) / 7.5) * T, 1], l = Math.hypot(...v);
      const P4 = c.pU.map((q, k) => q - (v[0] * c.pR[k] + v[1] * c.pT[k] + v[2] * c.pF[k]) / l);
      const E = -P4[0], p = P4.slice(1), L = K.angularMomentum(c.x, p), Q = K.carterQ(c.x, p, E, a);
      const R = (x) => (E * (x * x + a * a) - a * L) ** 2 - (x * x - 2 * x + a * a) * ((L - a * E) ** 2 + Q);
      const o = K.rhs(c.x, p, E, a, {});
      const outward = r > rp && o.w * (r * r - 2 * r + a * a) > E * (r * r + a * a) - a * L;
      let sky = E > 0 && (r > rp || 2 * rp * E - a * L > 0);
      for (let x = r * 1.0005; sky && x < 200; x *= 1.003) if (R(x) < 0) sky = false;      // 外面有势垒
      if (sky && outward) { sky = false; for (let k = 0; k < 2000 && !sky; k++) if (R(r - ((r - rp) * k) / 2000) < 0) sky = true; }   // 向内要能折返
      const f = K.trace(c.x, p, E, a, { h: 0.16, maxSteps: 1400, rEsc: 60 }).fate;
      n++;
      if ((f === 'sky') !== sky) wrong++;
    }
  }
  assert.ok(wrong / n < 0.003, `${wrong}/${n} 条视线判错`);     // 只允许边界上的个别像素
});
