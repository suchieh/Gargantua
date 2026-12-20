#version 300 es
// =====================================================================
//  史瓦西黑洞逐像素光线追踪
//  几何单位制：G = c = M = 1，事件视界 r = 2，光子球 r = 3，ISCO r = 6
//
//  光线方程：在史瓦西时空中，零测地线的空间轨迹可以写成
//      d²x/dλ² = -3 · M · h² · x / |x|⁵ ,    h = |x × dx/dλ|（守恒）
//  这是比内轨道方程 u'' + u = 3Mu²（u = 1/r）在三维笛卡尔坐标下的等价形式，
//  空间路径与广义相对论给出的完全一致（不是弱场近似）。我们用 RK4 自适应步长积分。
// =====================================================================
precision highp float;
precision highp int;

uniform vec2  u_resolution;   // 整幅图像的像素尺寸（分块渲染时也是整幅）
uniform vec3  u_camPos;
uniform vec3  u_camRight;
uniform vec3  u_camUp;
uniform vec3  u_camFwd;
uniform float u_tanHalfFov;
uniform float u_obsFactor;    // sqrt(1 - 2/r_obs)：静止观察者的局部时间流逝因子
uniform float u_time;         // 坐标时间（单位 M）
uniform float u_diskIn;
uniform float u_diskOut;
uniform float u_diskBright;
uniform float u_diskTemp;     // 盘最热处的静止系温度（开尔文）
uniform float u_diskTempLum;  // 该温度黑体的视觉亮度（相对 6500K）
uniform float u_doppler;      // 0 = 关闭红移/多普勒，1 = 物理值
uniform float u_starBright;
uniform float u_stepScale;    // 步长 = stepScale · r
uniform int   u_maxSteps;
uniform int   u_spp;          // 每像素采样数（导出时 > 1）
uniform float u_seed;
uniform int   u_jitter;       // 1 = 每帧亚像素抖动（时间累积抗锯齿）
uniform int   u_flags;        // bit0: 显示吸积盘  bit1: 显示星空  bit2: 调试（显示红移因子 g）
uniform vec3  u_galDir;       // 背景星系方向（用来演示爱因斯坦环）
uniform sampler2D u_bbLUT;    // 黑体辐射色度查找表（亮度归一化的线性 sRGB）

out vec4 fragColor;

const float PI = 3.14159265358979;
const float TAU = 6.28318530717959;
const float BB_TMIN = 1000.0;
const float BB_TMAX = 40000.0;

// ---------------------------------------------------------------------
//  哈希与噪声
// ---------------------------------------------------------------------
uvec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 hash33i(ivec3 p) {
  return vec3(pcg3d(uvec3(p + 65536))) * (1.0 / 4294967295.0);
}

// 三维梯度噪声，输出约在 [-1, 1]
float gnoise(vec3 p) {
  vec3 ip = floor(p);
  vec3 f = p - ip;
  ivec3 i = ivec3(ip);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n000 = dot(hash33i(i + ivec3(0,0,0)) * 2.0 - 1.0, f - vec3(0,0,0));
  float n100 = dot(hash33i(i + ivec3(1,0,0)) * 2.0 - 1.0, f - vec3(1,0,0));
  float n010 = dot(hash33i(i + ivec3(0,1,0)) * 2.0 - 1.0, f - vec3(0,1,0));
  float n110 = dot(hash33i(i + ivec3(1,1,0)) * 2.0 - 1.0, f - vec3(1,1,0));
  float n001 = dot(hash33i(i + ivec3(0,0,1)) * 2.0 - 1.0, f - vec3(0,0,1));
  float n101 = dot(hash33i(i + ivec3(1,0,1)) * 2.0 - 1.0, f - vec3(1,0,1));
  float n011 = dot(hash33i(i + ivec3(0,1,1)) * 2.0 - 1.0, f - vec3(0,1,1));
  float n111 = dot(hash33i(i + ivec3(1,1,1)) * 2.0 - 1.0, f - vec3(1,1,1));
  return 1.6 * mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
                   mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z);
}

float fbm3(vec3 p, int oct) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 6; i++) {
    if (i >= oct) break;
    s += a * gnoise(p);
    p = p * 2.03 + vec3(1.7, 9.2, 3.1);
    a *= 0.5;
  }
  return s;
}

// 黑体色度（亮度为 1）
vec3 blackbody(float T) {
  float u = clamp(log(T / BB_TMIN) / log(BB_TMAX / BB_TMIN), 0.0, 1.0);
  return textureLod(u_bbLUT, vec2(u, 0.5), 0.0).rgb;
}
// 黑体辐射（线性 sRGB），亮度为该温度黑体的视觉亮度（相对 6500K）
vec3 blackbodyRadiance(float T) {
  float u = log(T / BB_TMIN) / log(BB_TMAX / BB_TMIN);
  vec4 c = textureLod(u_bbLUT, vec2(clamp(u, 0.0, 1.0), 0.5), 0.0);
  return c.rgb * c.a * step(0.0, u);
}

// ---------------------------------------------------------------------
//  吸积盘
// ---------------------------------------------------------------------

// 盘面湍流纹理：在 (ln r, φ) 上取样，径向频率远高于角向 → 沿轨道方向拉伸的丝状结构。
// 角向用 (cos φ, sin φ) 嵌入三维噪声，保证 φ = ±π 处没有接缝。
float diskTurbulence(float r, float phi, float seed) {
  float lr = log(r);
  vec3 p = vec3(cos(phi) * 0.9, sin(phi) * 0.9, lr * 17.0) + seed * vec3(17.13, 5.71, 3.37);
  // 低频域扭曲：让丝状结构在径向上弯折、交织，看起来像湍流
  vec3 pw = p * vec3(0.7, 0.7, 0.2);
  vec3 w = vec3(gnoise(pw), gnoise(pw + 7.3), gnoise(pw * 1.3 + 3.1));
  p += w * vec3(0.6, 0.6, 1.8);
  // 分形噪声：大尺度的团块和细碎的条纹
  float s = 0.0, a = 0.5;
  vec3 q = p;
  for (int i = 0; i < 6; i++) {
    s += a * gnoise(q);
    q = q * vec3(2.0, 2.0, 2.15) + vec3(3.1, 1.7, 5.3);
    a *= 0.5;
  }
  // 脊状噪声：细而亮的丝
  float rf = 1.0 - abs(gnoise(p * vec3(1.4, 1.4, 2.6) + 11.0));
  rf *= rf; rf *= rf;
  float rf2 = 1.0 - abs(gnoise(p * vec3(2.9, 2.9, 5.5) + 23.0));
  rf2 *= rf2; rf2 *= rf2;
  return s + 0.32 * (rf - 0.3) + 0.18 * (rf2 - 0.3);
}

// 两层交替淡入淡出的开普勒流动纹理：
// 每层纹理都严格按 Ω(r) = r^-3/2 随时间旋转（内快外慢），
// 但较差自转会把纹理越卷越细，所以每隔一个周期换一套新纹理，两层错开半个周期交叉淡化。
float diskDensity(float r, float phi) {
  float omega = pow(r, -1.5);
  float period = TAU * pow(max(u_diskIn, 3.0), 1.5) * 1.2;
  float n = 0.0, wsum2 = 0.0;
  for (int k = 0; k < 2; k++) {
    float ph = u_time / period + 0.5 * float(k);
    float cyc = floor(ph);
    float tau = ph - cyc;
    float w = 1.0 - abs(2.0 * tau - 1.0);
    float phi0 = phi - omega * tau * period;   // 随气体一起转动的纹理坐标
    n += w * diskTurbulence(r, phi0, mod(cyc, 97.0) * 2.0 + float(k));
    wsum2 += w * w;
  }
  n /= sqrt(max(wsum2, 1e-4));                 // 保持方差，交叉淡化时不发灰
  // 径向的宽环带（类似电影里的条纹层次）
  float bands = gnoise(vec3(log(r) * 7.0, 0.5, 2.0)) * 0.35;
  float d = clamp(0.5 + 1.3 * n + bands, 0.0, 1.0);
  return d * d * (3.0 - 2.0 * d);
}

// 返回盘在该交点的发射颜色（已乘 alpha）与 alpha。
// ell = 光子沿盘转动方向的比角动量 L/E（守恒量）
vec4 shadeDisk(vec3 p, vec3 dirLocal, float ell) {
  float r = length(p.xz);
  float phi = atan(p.z, p.x);

  // ---- 温度剖面（Novikov–Thorne / Shakura–Sunyaev 薄盘）----
  // T ∝ r^{-3/4} (1 - sqrt(r_in / r))^{1/4}，在 r = 49/36 r_in 处最热
  float x = u_diskIn / r;
  float f = pow(x, 0.75) * pow(max(1.0 - sqrt(x), 0.0), 0.25);
  const float FMAX = 0.48795;
  float Tem = u_diskTemp * f / FMAX;

  // ---- 红移因子 g = ν_obs / ν_em ----
  // 气体做开普勒圆轨道：Ω = r^{-3/2}，u^t = 1/sqrt(1 - 3/r)
  // g = sqrt(1 - 3/r) / (1 - Ω·ℓ) / sqrt(1 - 2/r_obs)
  // 同时包含引力红移、横向多普勒（时间膨胀）、纵向多普勒（朝向/远离）
  float omega = pow(r, -1.5);
  float g = sqrt(max(1.0 - 3.0 / r, 1e-4)) / (1.0 - omega * ell) / u_obsFactor;
  float gEff = pow(g, u_doppler);

  // 黑体谱经红移后仍是黑体，温度变为 T_obs = g·T_em（I_ν/ν³ 是洛伦兹不变量）。
  // 因此观测到的颜色和视觉亮度直接取温度为 T_obs 的黑体即可——
  // 这同时包含了多普勒增亮（总辐射 ∝ g⁴）以及可见光波段的颜色偏移。
  float Tobs = gEff * Tem;

  // ---- 湍流密度与不透明度 ----
  float dens = diskDensity(r, phi);
  // 内外边缘柔化
  float edge = smoothstep(u_diskIn, u_diskIn + 0.6, r) * (1.0 - smoothstep(u_diskOut * 0.72, u_diskOut, r));
  // 薄平板的光学厚度随入射角变大（掠射时更不透明）
  float mu = max(abs(dirLocal.y), 0.06);
  float tau = 2.2 * (0.18 + dens) * edge / mu;
  float alpha = 1.0 - exp(-tau);

  // 亮度相对“盘最热处黑体”归一化：调盘温只改颜色，不改整体亮度
  vec3 S = blackbodyRadiance(Tobs) / u_diskTempLum * u_diskBright * (0.2 + 1.4 * dens * dens);
  if ((u_flags & 4) != 0) {
    // 调试：红色 = 蓝移(g>1)，蓝色 = 红移(g<1)，绿色 = 交点半径
    return vec4(vec3(max(g - 1.0, 0.0) * 3.0, (r - u_diskIn) / (u_diskOut - u_diskIn), max(1.0 - g, 0.0) * 3.0) * 0.3, 1.0);
  }
  return vec4(S * alpha, alpha);
}

// ---------------------------------------------------------------------
//  背景星空（程序化，按像素在天球上的覆盖范围做抗锯齿）
// ---------------------------------------------------------------------
void cubeFace(vec3 d, out int face, out vec2 uv) {
  vec3 a = abs(d);
  if (a.x >= a.y && a.x >= a.z) { face = d.x > 0.0 ? 0 : 1; uv = vec2(d.z, d.y) / a.x; }
  else if (a.y >= a.z)          { face = d.y > 0.0 ? 2 : 3; uv = vec2(d.x, d.z) / a.y; }
  else                          { face = d.z > 0.0 ? 4 : 5; uv = vec2(d.x, d.y) / a.z; }
  uv = atan(uv) * (4.0 / PI);   // 等角立方体映射，格子大小更均匀
}
vec3 cubeDir(int face, vec2 uvEA) {
  vec2 uv = tan(uvEA * (PI / 4.0));
  vec3 d;
  if (face == 0)      d = vec3( 1.0, uv.y, uv.x);
  else if (face == 1) d = vec3(-1.0, uv.y, uv.x);
  else if (face == 2) d = vec3(uv.x,  1.0, uv.y);
  else if (face == 3) d = vec3(uv.x, -1.0, uv.y);
  else if (face == 4) d = vec3(uv.x, uv.y,  1.0);
  else                d = vec3(uv.x, uv.y, -1.0);
  return normalize(d);
}

// 一层星星：每个格子最多一颗，位置限制在格子中部，因此只需检查本格（无接缝）。
// sigma = 像素在天球上的覆盖角（由屏幕导数得到），星点按高斯核展开并保持总通量；
// 当覆盖角大于格子时（强去放大区，如阴影边缘），平滑过渡到该层的平均亮度，避免闪烁噪点。
vec3 starLayer(vec3 d, float fp, float N, float prob, float fluxScale, float layerId, float bandBoost) {
  int face; vec2 uv;
  cubeFace(d, face, uv);
  vec2 g = (uv * 0.5 + 0.5) * N;
  vec2 cell = min(floor(g), vec2(N - 1.0));
  vec3 h = hash33i(ivec3(int(cell.x), int(cell.y), face * 131 + int(layerId) * 1009));
  vec3 h2 = hash33i(ivec3(int(cell.y) + 7, int(cell.x) + 3, face * 17 + int(layerId) * 3001 + 5));
  float cellAng = (PI * 0.5) / N;

  float p = prob * bandBoost;
  // 亮度服从幂律分布：少量亮星，大量暗星
  float flux = fluxScale * pow(h2.x, 6.0) * 6.0;
  float T = mix(2800.0, 11000.0, pow(h2.y, 1.6));
  vec3 col = blackbody(T);

  float present = step(h.x, p);
  vec2 sUV = ((cell + 0.25 + 0.5 * h.yz) / N) * 2.0 - 1.0;
  vec3 sd = cubeDir(face, sUV);
  float th = length(d - sd);
  float sStar = 0.00018;
  float sig2 = sStar * sStar + fp * fp;
  float point = flux * exp(-th * th / (2.0 * sig2)) / (TAU * sig2) * present;

  // 平均亮度（用于覆盖角过大时）
  float meanFlux = fluxScale * 6.0 / 7.0;           // E[6·u^6] = 6/7
  float avg = p * meanFlux / (cellAng * cellAng);
  float w = smoothstep(0.10, 0.30, sqrt(sig2) / cellAng);
  return mix(col * point, vec3(1.0, 0.93, 0.85) * avg, w);
}

mat3 rotY(float a) { float c = cos(a), s = sin(a); return mat3(c, 0, -s, 0, 1, 0, s, 0, c); }
mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1, 0, 0, 0, c, s, 0, -s, c); }

vec3 skyColor(vec3 d, float fp) {
  // 银河带：一条倾斜的大圆
  vec3 galN = normalize(vec3(0.25, 0.9, -0.35));
  float b = dot(d, galN);
  float band = exp(-b * b / 0.035);
  float bandWide = exp(-b * b / 0.25);

  vec3 col = vec3(0.0);
  // 星光（三层：密集暗星、中等、稀疏亮星）
  float boost = 1.0 + 2.5 * band;
  col += starLayer(d, fp, 150.0, 0.55, 6.0e-8, 1.0, boost);
  col += starLayer(d, fp, 60.0,  0.55, 3.0e-7, 2.0, mix(1.0, boost, 0.5));
  col += starLayer(d, fp, 22.0,  0.35, 2.5e-6, 3.0, 1.0);

  // 银河弥散光与尘埃带
  float neb = fbm3(d * 3.0, 4) * 0.5 + 0.5;
  float dust = smoothstep(0.45, 0.75, fbm3(d * 7.0 + 11.0, 4) * 0.5 + 0.5);
  vec3 milky = vec3(0.55, 0.62, 0.85) * band * (0.4 + 0.9 * neb) * (1.0 - 0.75 * dust * band)
             + vec3(0.6, 0.45, 0.35) * bandWide * 0.08 * neb;
  col += milky * 0.03;

  // 远处星系（放在默认视角黑洞的正后方，便于看到爱因斯坦环）
  vec3 gz = normalize(u_galDir);
  vec3 gx = normalize(cross(gz, vec3(0.3, 1.0, 0.1)));
  vec3 gy = cross(gz, gx);
  float cz = dot(d, gz);
  if (cz > 0.9) {
    vec2 q = vec2(dot(d, gx), dot(d, gy)) / max(cz, 1e-3);
    // 倾斜的盘状星系：椭圆 + 旋臂
    vec2 e = vec2(q.x, q.y * 2.2);
    float rr = length(e);
    float ang = atan(e.y, e.x);
    float arms = 0.5 + 0.5 * cos(2.0 * ang - 9.0 * log(rr + 0.004));
    float core = exp(-rr * rr / (2.0 * 0.006 * 0.006));
    float disc = exp(-rr / 0.03) * (0.25 + 0.75 * arms) * (0.75 + 0.5 * fbm3(vec3(e * 60.0, 1.0), 3));
    col += vec3(1.0, 0.82, 0.62) * core * 1.5 + vec3(0.75, 0.78, 1.0) * disc * 0.35;
  }
  return col * u_starBright;
}

// ---------------------------------------------------------------------
//  光线追踪主体（从相机向时间反方向追踪）
// ---------------------------------------------------------------------
vec3 accel(vec3 x, float h2) {
  float r2 = dot(x, x);
  return -3.0 * h2 * x / (r2 * r2 * sqrt(r2));   // M = 1
}

// 返回：col = 吸积盘累积的辐射，trans = 剩余透过率，dirOut = 逃逸方向，escaped = 是否飞向无穷远
void traceRay(vec3 pos, vec3 dir, out vec3 col, out float trans, out vec3 dirOut, out float escaped) {
  vec3 x = pos;
  vec3 v = dir;
  vec3 L = cross(x, v);
  float h2 = dot(L, L);
  float r0 = length(x);
  float rdot = dot(x, v) / r0;
  // 守恒“能量”：E² = ṙ² + (h²/r²)(1 - 2/r)，冲击参数 b = h / E
  float E = sqrt(rdot * rdot + h2 / (r0 * r0) * (1.0 - 2.0 / r0));
  // 前向传播光子关于盘转轴的比角动量（盘沿 +φ = atan(z,x) 方向转动，角动量指向 -y）
  float ell = L.y / E;

  col = vec3(0.0);
  trans = 1.0;
  escaped = 0.0;
  float rEsc = max(2.0 * r0, 60.0);
  bool diskOn = (u_flags & 1) != 0;

  for (int i = 0; i < 2000; i++) {
    if (i >= u_maxSteps) break;
    float r = length(x);
    float dl = u_stepScale * r / length(v);
    // 靠近视界时缩小步长
    dl *= clamp((r - 2.0) * 1.2, 0.25, 1.0);

    vec3 x0 = x;
    // RK4
    vec3 k1x = v,                    k1v = accel(x, h2);
    vec3 k2x = v + 0.5 * dl * k1v,   k2v = accel(x + 0.5 * dl * k1x, h2);
    vec3 k3x = v + 0.5 * dl * k2v,   k3v = accel(x + 0.5 * dl * k2x, h2);
    vec3 k4x = v + dl * k3v,         k4v = accel(x + dl * k3x, h2);
    x += dl / 6.0 * (k1x + 2.0 * k2x + 2.0 * k3x + k4x);
    v += dl / 6.0 * (k1v + 2.0 * k2v + 2.0 * k3v + k4v);

    // 穿过赤道面 y = 0 → 检查是否命中吸积盘
    if (diskOn && x0.y * x.y < 0.0) {
      float t = x0.y / (x0.y - x.y);
      vec3 p = mix(x0, x, t);
      float rp = length(p);
      // 忽略紧贴相机的交点：相机恰好处在盘平面内时，不把“自己脚下”的盘算进去
      if (rp > u_diskIn && rp < u_diskOut && dot(p - pos, p - pos) > 0.25) {
        vec4 c = shadeDisk(p, normalize(v), ell);
        col += trans * c.rgb;
        trans *= 1.0 - c.a;
        if (trans < 0.004) { trans = 0.0; break; }
      }
    }

    r = length(x);
    if (r < 2.02) break;                                   // 落入事件视界
    if (r > rEsc && dot(x, v) > 0.0) { escaped = 1.0; break; }  // 逃逸到远处
  }
  dirOut = normalize(v);
  if (escaped > 0.5) {
    // 逃逸半径之外剩余的偏折用弱场解析式补上：Δα = (2M/b)(1 - r̂·v̂)，方向指向黑洞
    vec3 eb = x - dot(x, dirOut) * dirOut;
    float bl = length(eb);
    dirOut = normalize(dirOut - (2.0 / bl) * (1.0 - dot(normalize(x), dirOut)) * (eb / bl));
  }
}

// R2 低差异序列，用于多重采样抖动
vec2 r2seq(float n) {
  return fract(vec2(0.5) + n * vec2(0.7548776662466927, 0.5698402909980532));
}

void main() {
  vec3 acc = vec3(0.0);
  float aspect = u_resolution.x / u_resolution.y;
  vec3 nObs = normalize(u_camPos);

  for (int s = 0; s < 64; s++) {
    if (s >= u_spp) break;
    vec2 jitter = (u_spp > 1 || u_jitter == 1) ? r2seq(float(s) + u_seed * float(u_spp)) - 0.5 : vec2(0.0);
    vec2 ndc = ((gl_FragCoord.xy + jitter) / u_resolution) * 2.0 - 1.0;
    vec3 d = normalize(u_camFwd + ndc.x * aspect * u_tanHalfFov * u_camRight + ndc.y * u_tanHalfFov * u_camUp);

    // 静止观察者的局部方向 → 坐标方向：径向分量乘 sqrt(1 - 2/r)
    // （这样得到的冲击参数 b = r sinα / sqrt(1-2/r) 与精确解一致）
    d += (u_obsFactor - 1.0) * dot(d, nObs) * nObs;

    vec3 col; float trans; vec3 dOut; float esc;
    traceRay(u_camPos, d, col, trans, dOut, esc);

    // 像素在天球上的覆盖角（经过透镜之后），用于星空抗锯齿
    float fp = 0.42 * max(length(dFdx(dOut)), length(dFdy(dOut)));
    fp = min(fp, 0.5);

    vec3 sky = vec3(0.0);
    if ((u_flags & 2) != 0 && esc > 0.5 && trans > 0.0) {
      // 星光对静止观察者也有引力蓝移（亮度 ∝ g⁴）
      float gs = pow(1.0 / u_obsFactor, u_doppler);
      sky = skyColor(dOut, fp) * gs * gs * gs * gs;
      if ((u_flags & 4) != 0) sky = vec3(0.05);   // 调试：均匀天空，阴影边界一目了然
    }
    acc += col + trans * sky;
  }
  fragColor = vec4(acc / float(u_spp), 1.0);
}
