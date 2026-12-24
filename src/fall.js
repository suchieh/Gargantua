// =====================================================================
//  坠入：从无穷远静止释放的观察者（E = 1, L = 0, Q = 0），固定极角 θ
//      ρ² dr/dτ = −√(2r(r²+a²))
//  坐标时间 t 与方位角 φ 由四维速度沿轨迹积分得到（Kerr–Schild 坐标，视界处有限）。
//
//  放映节奏是剪辑，不是物理：r 随放映时间大致按指数缩小，靠近视界时放慢。
//  盘面看到的时刻始终用轨迹上真实的 t，所以越靠近视界，盘的转动看上去越慢——那是慢镜头。
// =====================================================================
import { outerHorizon, innerHorizon, rainObserver } from './kerr.js';
import { fallingCamera } from './camera.js';

const N = 3000;
export const START_R = 42;
export const START_THETA = 63;       // 度。从盘面斜上方落下，沿途不会碰到盘
const FADE_OUT = 2.4, BLACK = 2.0;
const smooth = (x) => { x = Math.min(Math.max(x, 0), 1); return x * x * (3 - 2 * x); };

export class Fall {
  constructor(a, phi0) {
    this.a = a;
    this.theta = (START_THETA * Math.PI) / 180;
    this.rp = outerHorizon(a);
    const rm = innerHorizon(a);
    this.rEnd = Math.max(rm + 0.12 * (this.rp - rm), 0.42);      // 到内视界之前结束
    const x0 = Math.log(START_R), x1 = Math.log(this.rEnd), dx = (x1 - x0) / N;
    this.r = new Float64Array(N + 1); this.t = new Float64Array(N + 1); this.phi = new Float64Array(N + 1);
    this.tau = new Float64Array(N + 1); this.s = new Float64Array(N + 1);
    const rate = (r) => {
      const slow = smooth((r - this.rp) / 3.2);                   // 视界附近放慢
      const ease = 0.12 + 0.88 * smooth((x0 - Math.log(r)) / 0.32); // 起步
      return (0.112 + 0.118 * slow) * ease;                       // |d ln r / ds|
    };
    const f = (r) => { const o = rainObserver(r, this.theta, 0, a); return [(r * o.ut) / o.ur, (r * o.uphi) / o.ur, r / o.ur, -1 / rate(r)]; };
    this.r[0] = START_R; this.phi[0] = phi0;
    let p = f(START_R);
    for (let i = 1; i <= N; i++) {
      const r = Math.exp(x0 + dx * i), m = f(Math.exp(x0 + dx * (i - 0.5))), q = f(r);
      const simpson = (k) => (dx / 6) * (p[k] + 4 * m[k] + q[k]);
      this.r[i] = r;
      this.t[i] = this.t[i - 1] + simpson(0);
      this.phi[i] = this.phi[i - 1] + simpson(1);
      this.tau[i] = this.tau[i - 1] + simpson(2);
      this.s[i] = this.s[i - 1] + simpson(3);
      p = q;
    }
    this.fallTime = this.s[N];
    this.duration = this.fallTime + BLACK;                        // 放映总长（秒）
    this.horizonAt = this.at(null, this.rp).s;
  }

  // 按放映时间 s（或按半径 r）取轨迹上的状态
  at(s, r = null) {
    const key = r === null ? this.s : this.r, up = r === null;
    const v = r === null ? Math.min(s, this.fallTime) : r;
    let lo = 0, hi = N;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (up ? key[m] <= v : key[m] >= v) lo = m; else hi = m; }
    const f = (v - key[lo]) / (key[hi] - key[lo] || 1);
    const mix = (arr) => arr[lo] + (arr[hi] - arr[lo]) * Math.min(Math.max(f, 0), 1);
    return { s: mix(this.s), r: mix(this.r), t: mix(this.t), phi: mix(this.phi), tau: mix(this.tau) };
  }

  // 相机、盘面时刻与淡出
  state(s, look) {
    const q = this.at(s);
    const blend = smooth(s / 3.5);                                // 松手：从当地静止平滑过渡到自由落体速度
    const cam = fallingCamera(this.a, { r: q.r, theta: this.theta, phi: q.phi }, look, blend);
    // 自动曝光：越往下，前方的盘越亮、身后的星空越红越暗，像人眼一样缓慢适应
    const E = -(cam.pU[0] - cam.pF[0]);                           // 视线中心的光子能量：1/E 就是星光的频移
    const f = ((1 + Math.cos(look.yaw || 0) * Math.cos(look.pitch || 0)) / 2) ** 2;
    const ahead = 1 - 0.55 * smooth((16 - q.r) / 13);
    const gain = Math.exp((1 - f) * (0.7 * smooth((30 - q.r) / 20) + 1.9 * Math.log(Math.max(E, 1))) + f * Math.log(ahead));
    return {
      ...q, cam, gain,
      diskTime: q.t - q.r + START_R,                              // 着色器会再加回相机半径，见 trace.frag
      inside: q.r < this.rp,
      fade: 1 - smooth((s - (this.fallTime - FADE_OUT)) / FADE_OUT),
    };
  }
}
