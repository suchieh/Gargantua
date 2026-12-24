// =====================================================================
//  克尔时空的几何与测地线（双精度，CPU 侧）
//
//  单位制 G = c = M = 1，自转轴沿 +z，a = J/M²（0 ≤ a < 1）。
//  坐标：内向 Kerr–Schild 笛卡尔坐标 (t, x, y, z)，视界处没有坐标奇点。
//      g_μν = η_μν + 2H l_μ l_ν ,  l_μ = (1, l)
//      H = r³ / (r⁴ + a²z²)
//      l = ( (r x + a y)/(r²+a²), (r y − a x)/(r²+a²), z/r )
//      x + i y = (r + i a) e^{iφ} sinθ ,  z = r cosθ
//
//  哈密顿量 𝓗 = ½[ −E² + |p|² − 2H w² ],  w = E + l·p  （p_t = −E）
//
//  src/shaders/trace.frag 里的 GLSL 与这里逐式对应；相机标架与坠落轨迹只在这里计算。
//  test/kerr.test.js 针对本文件做数值验证，tools/gpu-check.mjs 验证显卡上的结果。
// =====================================================================

// ---------------------------------------------------------------------
//  特征半径
// ---------------------------------------------------------------------
export const outerHorizon = (a) => 1 + Math.sqrt(1 - a * a);
export const innerHorizon = (a) => 1 - Math.sqrt(1 - a * a);

// 最内稳定圆轨道（Bardeen, Press & Teukolsky 1972）
export function isco(a, prograde = true) {
  const z1 = 1 + Math.cbrt(1 - a * a) * (Math.cbrt(1 + a) + Math.cbrt(1 - a));
  const z2 = Math.sqrt(3 * a * a + z1 * z1);
  const s = Math.sqrt((3 - z1) * (3 + z1 + 2 * z2));
  return 3 + z2 + (prograde ? -s : s);
}

// 赤道面圆光子轨道
export function photonOrbit(a, prograde = true) {
  return 2 * (1 + Math.cos((2 / 3) * Math.acos(prograde ? -a : a)));
}

// 赤道面临界冲击参数 b = L/E（同向为正，逆向为负）
export function criticalB(a, prograde = true) {
  const r = photonOrbit(a, prograde);
  // 圆光子轨道满足 (r²+a²−ab)² = Δ(b−a)²，取对应分支
  const s = prograde ? 1 : -1;
  return s * 3 * Math.sqrt(r) - a;
}

// 与黑洞同向的圆轨道角速度
export const omegaCircular = (r, a) => 1 / (Math.pow(r, 1.5) + a);

// ISCO 圆轨道的守恒量；ISCO 以内的气体带着它们自由坠落
export function circularEL(r, a) {
  const q = Math.sqrt(1 - 3 / r + (2 * a) / Math.pow(r, 1.5));
  return {
    E: (1 - 2 / r + a / Math.pow(r, 1.5)) / q,
    L: (Math.sqrt(r) * (1 - (2 * a) / Math.pow(r, 1.5) + (a * a) / (r * r))) / q,
  };
}

// 赤道面坠落气体在 Kerr–Schild 坐标下的四维速度分量 (u^t, u^r, u^φ)
// 写成对 Δ → 0 没有 0/0 的形式，因此可以一直算到视界以内
export function plungeVelocity(r, a, E, L) {
  const S = r * r;
  const D = r * r - 2 * r + a * a;
  const P = E * (r * r + a * a) - a * L;
  const K = r * r + (L - a * E) ** 2;
  const sq = Math.sqrt(Math.max(P * P - D * K, 0));
  const k = K / (P + sq);              // = (P − √R)/Δ
  return {
    ut: (-a * (a * E - L) + P + 2 * r * k) / S,
    ur: -sq / S,
    uphi: (-(a * E - L) + a * k) / S,
  };
}

// ---------------------------------------------------------------------
//  Kerr–Schild 度规
// ---------------------------------------------------------------------
export function ksRadius(x, a) {
  const R2 = x[0] * x[0] + x[1] * x[1] + x[2] * x[2] - a * a;
  return Math.sqrt(0.5 * (R2 + Math.sqrt(R2 * R2 + 4 * a * a * x[2] * x[2])));
}

export function ksGeom(x, a) {
  const r = ksRadius(x, a);
  const r2 = r * r, A = r2 + a * a;
  const H = (r2 * r) / (r2 * r2 + a * a * x[2] * x[2]);
  return { r, H, l: [(r * x[0] + a * x[1]) / A, (r * x[1] - a * x[0]) / A, x[2] / r] };
}

export function ksPosition(r, theta, phi, a) {
  const s = Math.sin(theta), c = Math.cos(phi), n = Math.sin(phi);
  return [s * (r * c - a * n), s * (r * n + a * c), r * Math.cos(theta)];
}

// 四维矢量写成 [t, x, y, z]
export function lower(v, g) {
  const lv = v[0] + g.l[0] * v[1] + g.l[1] * v[2] + g.l[2] * v[3];
  const k = 2 * g.H * lv;
  return [-v[0] + k, v[1] + k * g.l[0], v[2] + k * g.l[1], v[3] + k * g.l[2]];
}
export const contract = (cov, con) => cov[0] * con[0] + cov[1] * con[1] + cov[2] * con[2] + cov[3] * con[3];

// ---------------------------------------------------------------------
//  观察者
// ---------------------------------------------------------------------
// 静止观察者（只存在于能层之外）
export function staticObserver(x, a) {
  const g = ksGeom(x, a);
  const k = 1 - 2 * g.H;
  if (k <= 0) throw new Error('能层以内不存在静止观察者');
  return [1 / Math.sqrt(k), 0, 0, 0];
}

// 无穷远静止释放的下落者：E = 1, L = 0, Q = 0，沿固定 θ 下落
//   ρ² dr/dτ = −√(2r(r²+a²))
export function rainObserver(r, theta, phi, a) {
  const s2 = Math.sin(theta) ** 2;
  const S = r * r + a * a * Math.cos(theta) ** 2;
  const P = r * r + a * a;
  const sq = Math.sqrt(2 * r * P);
  const k = P / (P + sq);              // = (P − √R)/Δ，视界处有限
  const ut = (-a * a * s2 + P + 2 * r * k) / S;
  const ur = -sq / S;
  const uphi = (-a + a * k) / S;
  const x = ksPosition(r, theta, phi, a);
  const l = ksGeom(x, a).l;            // ∂x/∂r = l
  return { x, u: [ut, ur * l[0] - uphi * x[1], ur * l[1] + uphi * x[0], ur * l[2]], ut, ur, uphi };
}

// 由四维速度 u 构造正交归一标架（Gram–Schmidt）
// 返回 forward / right / up 三条空间腿；forward 默认沿“径向向内”
export function tetrad(x, u, a, fwdHint, upHint) {
  const g = ksGeom(x, a);
  const basis = [u];
  const signs = [-1];
  const make = (hint) => {
    let v = [0, hint[0], hint[1], hint[2]];
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < basis.length; i++) {
        const c = contract(lower(basis[i], g), v) * signs[i];
        v = v.map((q, k) => q - c * basis[i][k]);
      }
    }
    const n = Math.sqrt(contract(lower(v, g), v));
    v = v.map((q) => q / n);
    basis.push(v); signs.push(1);
    return v;
  };
  const fwd = make(fwdHint);
  const up = make(upHint);
  const right = make(cross(fwdHint, upHint));
  return { u, fwd, up, right, g };
}

const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];

// 视线方向 n = (右, 上, 前) → 到达相机的光子协变动量 p_μ，归一化为观察者测得频率 1
export function photonFromView(tet, n) {
  const p = tet.u.map((q, k) => q - n[0] * tet.right[k] - n[1] * tet.up[k] - n[2] * tet.fwd[k]);
  return lower(p, tet.g);
}

// ---------------------------------------------------------------------
//  零测地线
// ---------------------------------------------------------------------
export function rhs(x, p, E, a, out) {
  const [X, Y, Z] = x, [px, py, pz] = p;
  const a2 = a * a;
  const R2 = X * X + Y * Y + Z * Z - a2;
  const r2 = 0.5 * (R2 + Math.sqrt(R2 * R2 + 4 * a2 * Z * Z));
  const r = Math.sqrt(r2);
  const A = 1 / (r2 + a2), D = 1 / (r2 * r2 + a2 * Z * Z), ir = 1 / r;
  const H = r2 * r * D;
  const lx = (r * X + a * Y) * A, ly = (r * Y - a * X) * A, lz = Z * ir;
  const w = E + lx * px + ly * py + lz * pz;
  // ∇r
  const gx = H * X, gy = H * Y, gz = r * Z * (r2 + a2) * D;
  // ∇(l·p) = s·∇r + 显式部分
  const S = X * px + Y * py, N = r * S - a * (X * py - Y * px);
  const s = S * A - 2 * r * N * A * A - Z * pz * ir * ir;
  const ex = (r * px - a * py) * A, ey = (r * py + a * px) * A, ez = pz * ir;
  // ∇H = h·∇r + (0,0,hz)
  const h = 3 * r2 * D - 4 * r2 * r2 * r2 * D * D;
  const hz = -2 * a2 * Z * r2 * r * D * D;
  const k1 = w * w, k2 = 2 * H * w, c = k1 * h + k2 * s;
  out.dx = [px - k2 * lx, py - k2 * ly, pz - k2 * lz];
  out.dp = [c * gx + k2 * ex, c * gy + k2 * ey, c * gz + k2 * ez + k1 * hz];
  out.dt = E + k2;
  out.r = r; out.w = w; out.H = H;
  return out;
}

export function hamiltonian(x, p, E, a) {
  const g = ksGeom(x, a);
  const w = E + g.l[0] * p[0] + g.l[1] * p[1] + g.l[2] * p[2];
  return 0.5 * (-E * E + p[0] ** 2 + p[1] ** 2 + p[2] ** 2 - 2 * g.H * w * w);
}
export const angularMomentum = (x, p) => x[0] * p[1] - x[1] * p[0];
export function carterQ(x, p, E, a) {
  const r = ksRadius(x, a);
  const c = x[2] / r, s = Math.sqrt(Math.max(1 - c * c, 1e-300));
  const L = angularMomentum(x, p);
  const pth = (c / s) * (x[0] * p[0] + x[1] * p[1]) - r * s * p[2];
  return pth * pth + c * c * (-a * a * E * E + (L * L) / (s * s));
}

// 步长规则（着色器里同一条）：返回仿射参数步长。
//   切向：每步转过的角度约为 h（远处放宽）；
//   径向：只对“逼近过去视界”的光线生效，每步把到视界的距离缩小固定比例。
//   动量：能层里 E ≈ 0 的光线几乎停住，坐标速度很小而动量变化很快，再按动量的相对变化率限一次步长。
export function affineStep(r, rp, speed, rdot, outgoing, h, dpRel = 0) {
  const far = 1 + Math.min(r / 20, 1.5);
  let k = Math.max(speed / (r * far), 0.6 * dpRel);
  if (outgoing) k += (1.8 * rdot) / Math.max(r - rp, 1e-3);
  return h / k;
}

// a > 0.9 时同向光子轨道迅速贴近视界，步长逐渐收紧到一半（a = 0.99 单独验证过）
export const spinRefine = (a) => 1 - 0.5 * Math.min(Math.max((a - 0.9) / 0.09, 0), 1);

// 捕获半径。逆向追踪、正在向内走的光线，折返点只可能在同向圆光子轨道 r_ph 以外，
// 所以一旦低于 r_ph 就注定看到黑洞；取视界与 r_ph 之间的一处停下，
// 给 ISCO 以内坠落气体留出最后一点可见区间。
export const captureMargin = (a) => Math.min(0.08, 0.5 * (photonOrbit(a) - outerHorizon(a)));

// 从 (x, p) 逆着时间积分。返回 { fate: 'sky' | 'hole' | 'lost', ... }
//
// 终止判据：记 Δ = r²−2r+a²，P = E(r²+a²) − aL，则 w = (P ± √R)/Δ，
// “+”对应从（过去）视界附近向外的光子——逆向追踪时它无限逼近视界而不穿过，w → ∞；
// “−”对应从外面落进来的光子，w 有限，逆向追踪时能正常穿出视界。
// 所以在视界附近只要 wΔ > P 就可以判定“看到的是黑洞”，不必等步数耗尽。
export function trace(x0, p0, E, a, { h = 0.1, maxSteps = 2000, rEsc = 100, onStep = null, fp32 = false } = {}) {
  const rp = outerHorizon(a), eps = captureMargin(a);
  h *= spinRefine(a);
  let x = [...x0], p = [...p0], t = 0;
  const L = angularMomentum(x0, p0);
  const R = fp32 ? (v) => v.map(Math.fround) : (v) => v;
  // 视界以内：来自外部的光子必须满足 P(r₊) > 0，否则来自过去视界一侧，是黑的
  if (ksRadius(x, a) < rp && 2 * rp * E - a * L <= 0) return { fate: 'hole', steps: 0, x, p, t };
  // E ≤ 0 的光子只能产生在能层里，不可能来自天空
  const fromSky = E > 0;
  const k1 = {}, k2 = {}, k3 = {}, k4 = {};
  const add = (u, v, s) => [u[0] + s * v[0], u[1] + s * v[1], u[2] + s * v[2]];
  let rmin = Infinity;
  for (let i = 0; i < maxSteps; i++) {
    rhs(x, p, E, a, k1);
    const r = k1.r;
    rmin = Math.min(rmin, r);
    if (r < rp + eps) {
      const D = r * r - 2 * r + a * a;
      const P = E * (r * r + a * a) - a * L;
      if (r > rp && k1.w * D > P) return { fate: 'hole', steps: i, x, p, t, rmin };
    }
    const vr = -(x[0] * k1.dx[0] + x[1] * k1.dx[1] + x[2] * k1.dx[2]);
    if (r > rEsc && vr > 0) return { fate: fromSky ? 'sky' : 'hole', steps: i, x, p, t, v: k1.dx.map((q) => -q), rmin };
    const D = r * r - 2 * r + a * a;
    const out = r > rp && k1.w * D > E * (r * r + a * a) - a * L;
    // dr/dλ = ∇r·dx/dλ，这里用 ∇r ≈ x/r 即可（只影响步长）
    const d = -affineStep(r, rp, Math.hypot(...k1.dx), Math.abs(vr) / r, out, h, Math.hypot(...k1.dp) / Math.hypot(...p));
    rhs(add(x, k1.dx, d / 2), add(p, k1.dp, d / 2), E, a, k2);
    rhs(add(x, k2.dx, d / 2), add(p, k2.dp, d / 2), E, a, k3);
    rhs(add(x, k3.dx, d), add(p, k3.dp, d), E, a, k4);
    const c = d / 6;
    x = R(x.map((q, j) => q + c * (k1.dx[j] + 2 * k2.dx[j] + 2 * k3.dx[j] + k4.dx[j])));
    p = R(p.map((q, j) => q + c * (k1.dp[j] + 2 * k2.dp[j] + 2 * k3.dp[j] + k4.dp[j])));
    t += c * (k1.dt + 2 * k2.dt + 2 * k3.dt + k4.dt);
    if (onStep) onStep(x, p, t);
  }
  return { fate: 'lost', steps: maxSteps, x, p, t, rmin };
}
