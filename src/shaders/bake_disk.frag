// =====================================================================
//  盘面湍流的“时间切片”烘焙
//
//  每个切片是某一坐标时刻 u_time 的盘面图样，坐标为（φ, ln r）。
//  气体只做一件事：以 Ω(r) 转动。所有结构都在随气体转动的坐标里定义，
//  较差转动自己把团块拉成拖尾的旋臂和细丝——丝状纹理不是画出来的，是剪切出来的。
//
//  为了不让图样无限缠紧，每个团块都有寿命。寿命与当地轨道周期成正比，
//  沿 ln r 分成许多环带，各环带周期不同、相位随机，所以不会出现整盘同步的“呼吸”。
//
//  输出：R = 密度（对数编码），G = 热斑
// =====================================================================
uniform float u_time;
uniform vec2  u_lnr;        // ln r 的范围
in vec2 v_uv;
out vec4 fragColor;

const float ZONE = 0.30;    // 环带宽度（ln r）
const float LIFE = 0.95;    // 寿命 / 当地轨道周期

// 一代图样。q = (φ₀ / 2π, ln r)，φ₀ 是诞生时刻的方位角
vec3 pattern(vec2 q, int seed) {
  // 卷曲：低频位移场让细丝打弯、断裂
  vec2 w = vec2(pnoise(vec2(q.x * 9.0, q.y * 2.6 + 3.1), 9, seed + 11),
                pnoise(vec2(q.x * 9.0, q.y * 2.6 + 7.9), 9, seed + 12));
  vec2 w2 = vec2(pnoise(vec2(q.x * 31.0, q.y * 8.0), 31, seed + 13),
                 pnoise(vec2(q.x * 31.0, q.y * 8.0 + 4.4), 31, seed + 14));
  q += w * vec2(0.020, 0.11) + w2 * vec2(0.006, 0.030);
  // 大尺度团块
  float big = 0.9 * pnoise(vec2(q.x * 3.0, q.y * 1.4), 3, seed) + 0.6 * pnoise(vec2(q.x * 7.0, q.y * 3.0), 7, seed + 1);
  // 中尺度
  float mid = 0.55 * pnoise(vec2(q.x * 9.0, q.y * 7.0), 9, seed + 2)
            + 0.42 * pnoise(vec2(q.x * 17.0, q.y * 19.0), 17, seed + 3)
            + 0.28 * pnoise(vec2(q.x * 31.0, q.y * 49.0), 31, seed + 4);
  // 细丝：脊状噪声，细的一级只长在粗的一级附近
  float r1 = 1.0 - abs(pnoise(vec2(q.x * 9.0, q.y * 13.0), 9, seed + 5));
  float r2 = 1.0 - abs(pnoise(vec2(q.x * 19.0, q.y * 37.0), 19, seed + 6));
  float r3 = 1.0 - abs(pnoise(vec2(q.x * 37.0, q.y * 96.0), 37, seed + 7));
  r1 *= r1; r1 *= r1; r2 *= r2; r2 *= r2; r3 *= r3; r3 *= r3;
  float fil = 0.50 * (r1 - 0.42) + 0.46 * (r2 - 0.42) * (0.55 + r1) + 0.34 * (r3 - 0.42) * (0.5 + r2);
  return vec3(big, mid, fil);
}

void main() {
  float phi = v_uv.x;                                    // φ / 2π
  float lr = mix(u_lnr.x, u_lnr.y, v_uv.y), r = exp(lr);
  float om = gasOmega(r) / TAU;

  float z = lr / ZONE, kz = floor(z), fz = z - kz;
  fz = fz * fz * (3.0 - 2.0 * fz);
  vec3 n = vec3(0.0);
  float s2 = 0.0;
  for (int i = 0; i < 2; i++) {
    float k = kz + float(i), wz = i == 0 ? 1.0 - fz : fz;
    if (wz < 0.002) continue;
    float rk = max(exp(k * ZONE), u_isco);
    float P = LIFE * TAU * (rk * sqrt(rk) + u_a);
    vec3 h = hash3(ivec3(int(k), 71, 5));
    for (int j = 0; j < 2; j++) {
      float ph = u_time / P + h.x + 0.5 * float(j);
      float cyc = floor(ph), tau = ph - cyc;
      float w = sin(PI * tau); w *= w * wz;
      // 诞生时就带一点拖尾，之后被较差转动继续拉长
      float q = phi - om * (tau + 0.12) * P + h.y;
      int seed = (int(k) + 40) * 977 + int(mod(cyc, 4096.0)) * 61 + j * 31;
      n += w * pattern(vec2(q, lr), seed);
      s2 += w * w;
    }
  }
  n /= sqrt(max(s2, 1e-4));                               // 保持方差，交叉淡化时不变灰

  // 对数正态：亮丝真的亮，缝真的暗
  float L = 1.25 * n.x + 0.85 * n.y + 1.9 * n.z;
  float dens = exp(1.25 * L - 0.60);

  // 热斑：各自生成、被剪切成弧、变淡消失
  float heat = 0.0;
  for (int s = 0; s < 14; s++) {
    vec3 a = hash3(ivec3(s, 3, 911));
    // 内圈多、外圈少
    float r0b = u_isco * exp(mix(0.10, 1.45, (float(s) + a.x) / 14.0));
    float P = TAU * (r0b * sqrt(r0b) + u_a) * mix(2.0, 3.0, a.y);
    float ph = u_time / P + a.z, cyc = floor(ph), tau = ph - cyc;
    vec3 b = hash3(ivec3(s, int(mod(cyc, 4096.0)), 353));
    float r0 = r0b * exp((b.x - 0.5) * 0.10);
    float env = smoothstep(0.0, 0.10, tau) * (1.0 - smoothstep(0.45, 1.0, tau));
    float d = phi - b.y - om * tau * P;
    d = (d - floor(d + 0.5)) * TAU;
    float sr = mix(0.030, 0.055, b.z), sp = mix(0.10, 0.22, a.y);
    float e = (lr - log(r0)) / sr;
    float core = exp(-0.5 * (e * e + d * d / (sp * sp)));
    float tail = 0.35 * exp(-0.5 * (e * e * 0.35 + d * d / (sp * sp * 6.0)));
    heat += env * (core + tail) * mix(0.5, 1.0, a.x);
  }
  heat *= 0.65 + 0.5 * clamp(dens, 0.0, 1.6);
  fragColor = vec4(sqrt(clamp(dens / 6.0, 0.0, 1.0)), clamp(heat, 0.0, 1.0), 0.0, 1.0);
}
