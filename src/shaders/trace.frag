// =====================================================================
//  克尔时空逐像素光线追踪（公式与 src/kerr.js 逐式对应，说明见那里）
//  输出 0：盘的辐射 rgb + 天空的权重（透过率 × 是否逃逸）
//  输出 1：天球上的出射方向 xyz（零向量 = 没有逃逸） + 纯黑洞阴影的比例
// =====================================================================
layout(location = 0) out vec4 outDisk;
layout(location = 1) out vec4 outDir;

uniform vec4  u_view;        // 本视口在目标中的原点 xy 与尺寸 zw（像素）
uniform vec2  u_jitter;      // 亚像素抖动（像素）
uniform vec4  u_proj;        // ndc → 视线：xy 比例，zw 偏移
uniform vec3  u_camX;        // 相机位置（KS 笛卡尔）
uniform vec4  u_pU, u_pR, u_pT, u_pF;   // 相机标架的协变分量：u、右、上、前
uniform float u_camR;
uniform float u_ph;          // 同向圆光子轨道半径
uniform float u_capture;     // 捕获余量
uniform float u_h;           // 步长系数
uniform int   u_maxSteps;
uniform int   u_sub;         // 每步在盘内的最大采样数
uniform int   u_ringSS;      // 临界曲线附近的超采样数
uniform float u_rEsc;
uniform float u_noise;       // 每帧变化的抖动相位
uniform int   u_flags;       // 1 盘  2 调试 g  4 调试临界区

uniform mediump sampler2DArray u_disk;
uniform sampler2D u_bbLUT;
uniform sampler2D u_detail;
uniform vec2  u_lnr;         // 切片的 ln r 范围
uniform vec4  u_slice;       // Δt、可用切片序号下限、上限、层数
uniform float u_time;
uniform float u_rin, u_rout;
uniform float u_thick;       // 半厚 / 半径
uniform float u_bright, u_temp, u_doppler, u_opacity, u_gamma;
uniform float u_texel;       // 切片一个像素对应的 Δ(ln r)

struct Ray { vec3 x; vec3 p; };

// 哈密顿方程右端；返回 dt/dλ，并带出 r 与 w
float rhs(vec3 x, vec3 p, float E, out vec3 dx, out vec3 dp, out float r, out float w) {
  float a = u_a, a2 = a * a;
  float R2 = dot(x, x) - a2;
  float r2 = 0.5 * (R2 + sqrt(R2 * R2 + 4.0 * a2 * x.z * x.z));
  r = sqrt(r2);
  float A = 1.0 / (r2 + a2), D = 1.0 / (r2 * r2 + a2 * x.z * x.z), ir = 1.0 / r;
  float H = r2 * r * D;
  vec3 l = vec3((r * x.x + a * x.y) * A, (r * x.y - a * x.x) * A, x.z * ir);
  w = E + dot(l, p);
  vec3 gr = vec3(H * x.xy, r * x.z * (r2 + a2) * D);
  float S = dot(x.xy, p.xy), N = r * S - a * (x.x * p.y - x.y * p.x);
  float s = S * A - 2.0 * r * N * A * A - x.z * p.z * ir * ir;
  vec3 e = vec3((r * p.x - a * p.y) * A, (r * p.y + a * p.x) * A, p.z * ir);
  float h = 3.0 * r2 * D - 4.0 * r2 * r2 * r2 * D * D;
  float hz = -2.0 * a2 * x.z * r2 * r * D * D;
  float k1 = w * w, k2 = 2.0 * H * w;
  dx = p - k2 * l;
  dp = (k1 * h + k2 * s) * gr + k2 * e;
  dp.z += k1 * hz;
  return E + k2;
}

vec3 bbColor(float T, out float Y) {
  vec4 c = textureLod(u_bbLUT, vec2(clamp(log(T / 1000.0) / log(40.0), 0.0, 1.0), 0.5), 0.0);
  Y = c.a * smoothstep(600.0, 1300.0, T);
  return c.rgb;
}

float sliceHalfHeight(float r) { return u_thick * r * pow(r / 10.0, 0.10); }

// 在切片中的查找坐标：发光时刻前后两片，各自沿气体流线转到该时刻
struct Look { float r, lr, om, zeta, f, low; vec3 c0, c1; };

Look locate(vec3 x, float ts) {
  Look k;
  float a = u_a, R2 = dot(x, x) - a * a;
  k.r = sqrt(0.5 * (R2 + sqrt(R2 * R2 + 4.0 * a * a * x.z * x.z)));
  k.zeta = x.z / sliceHalfHeight(k.r);
  k.lr = log(k.r);
  k.om = gasOmega(k.r);
  float v = (k.lr - u_lnr.x) / (u_lnr.y - u_lnr.x);
  float phi = (atan(x.y, x.x) - atan(a, k.r)) / TAU;
  float n = clamp(floor(ts / u_slice.x), u_slice.y, u_slice.z - 1.0);
  k.f = clamp(ts / u_slice.x - n, 0.0, 1.0);
  float d0 = k.om * (ts - n * u_slice.x) / TAU, d1 = d0 - k.om * u_slice.x / TAU;
  // 不同高度看到略微错开的图样，形成层次和视差
  float tw = k.zeta * 0.004, tr = k.zeta * 0.006;
  k.c0 = vec3(phi - d0 + tw, v + tr, mod(n, u_slice.w));
  k.c1 = vec3(phi - d1 + tw, v + tr, mod(n + 1.0, u_slice.w));
  k.low = mix(textureLod(u_disk, k.c0, 5.0).r, textureLod(u_disk, k.c1, 5.0).r, k.f);
  return k;
}
// 到表面的归一化高度：< 1 在盘内。低频密度决定当地厚度，所以表面有起伏
// 盘的外缘参差不齐：低频密度高的地方伸得远，低的地方早早断开
float outerEdge(Look k) {
  float q = (k.r - u_rin) / (u_rout - u_rin);
  float e = 1.0 - smoothstep(0.40, 1.0, q + 0.58 * (0.40 - k.low));
  return e * e * (1.0 - smoothstep(0.62, 0.95, q));
}
float surfaceZ(Look k) { return abs(k.zeta) / ((0.35 + 1.75 * k.low) * (0.12 + 0.88 * sqrt(outerEdge(k)))); }

// 盘的一次体积采样：返回 (密度, 热斑, 气体测得的频率, 覆盖度)
vec4 diskSample(vec3 x, Look k, float zz, float E, float L, float lod) {
  float r = k.r, f = k.f, lr = k.lr, zeta = k.zeta, om = k.om, low = k.low;
  vec3 c0 = k.c0, c1 = k.c1;
  vec2 q = mix(textureLod(u_disk, c0, lod).rg, textureLod(u_disk, c1, lod).rg, f);
  // 微细节：一格覆盖 φ 的 1/4 圈、ln r 的 0.09，所以细丝沿轨道方向拉得很长
  const vec2 DS = vec2(4.0, 11.0);
  float dl = lod + 1.7, lrv = lr + zeta * 0.004;
  float dt0 = textureLod(u_detail, vec2(c0.x, lrv) * DS, dl).r, dt1 = textureLod(u_detail, vec2(c1.x, lrv + 0.07) * DS, dl).r;
  float det = (mix(dt0, dt1, f) - 0.5) / sqrt(f * f + (1.0 - f) * (1.0 - f));
  float vert = smoothstep(0.0, 0.45, 1.0 - zz * zz);

  float dens = q.x * q.x * 6.0 * exp(1.7 * det);
  // 边缘：外缘逐渐散开，内缘在 ISCO 以内按坠落稀释
  float outer = outerEdge(k);
  float inner = r >= u_rin ? 1.0 : max(exp(-5.0 * (u_rin - r) / max(u_rin - u_rp, 0.05)) - 0.0067, 0.0);
  dens *= outer * inner;

  // ---- 频移 g = ν_观察 / ν_气体；相机处频率已归一为 1 ----
  float a = u_a, r2 = r * r;
  float HH = r2 * r / (r2 * r2 + a * a * x.z * x.z);
  vec2 l = vec2(r * x.x + a * x.y, r * x.y - a * x.x) / (r2 + a * a);
  float nuGas;
  if (r >= u_isco) {
    // 圆轨道：u = u^t (∂t + Ω ∂φ)，u^t 由当地度规归一化
    float lx = 1.0 + om * (l.y * x.x - l.x * x.y);
    float n2 = 1.0 - om * om * dot(x.xy, x.xy) - 2.0 * HH * lx * lx;
    nuGas = (E - om * L) / sqrt(max(n2, 1e-3));
  } else {
    vec3 u = plungeU(r);
    // p_i u^i = u^r (l·p) + u^φ L；l·p 用零测条件不方便，直接由调用者给出的 p 计算
    nuGas = 0.0;
  }
  return vec4(dens * vert, q.y, nuGas, vert * outer * inner);
}

vec3 hermite(float s, vec3 x, vec3 m0, vec3 xn, vec3 m1) {
  float s2 = s * s, s3 = s2 * s;
  return (2.0 * s3 - 3.0 * s2 + 1.0) * x + (s3 - 2.0 * s2 + s) * m0 + (3.0 * s2 - 2.0 * s3) * xn + (s3 - s2) * m1;
}

void traceRay(vec2 px, float dith, out vec3 col, out float T, out vec3 dir, out float esc, out float crit) {
  vec2 ndc = (px - u_view.xy) / u_view.zw * 2.0 - 1.0;
  vec3 n = normalize(vec3(ndc * u_proj.xy + u_proj.zw, 1.0));
  vec4 P = u_pU - n.x * u_pR - n.y * u_pT - n.z * u_pF;
  float E = -P.x, L, a = u_a;
  vec3 x = u_camX, p = P.yzw;
  L = x.x * p.y - x.y * p.x;
  col = vec3(0.0); T = 1.0; dir = vec3(0.0); esc = 0.0; crit = 0.0;
  float t = 0.0, sweep = 0.0, path = 0.0, order = -1.0;
  bool wasIn = false, inside = false;
  float stepL = 0.0, carry = 0.0;
  float camInside = step(u_camR, u_rp);
  if (camInside > 0.5 && 2.0 * u_rp * E - a * L <= 0.0) return;     // 视界以内：来自过去视界一侧，黑

  vec3 v0, f0; float r0, w0;
  float dt0 = rhs(x, p, E, v0, f0, r0, w0);
  float pixAng = 2.0 * u_proj.y / u_view.w;
  // 离临界曲线几个像素以内才算“临界”，需要加密采样：
  //   被捕获的光线在光子轨道附近的径向速度满足 ṙ² ≈ 2 δb/b；逃逸的光线绕行角 ≈ 2.7 − ln(δb/b)
  float db = clamp(2.5 * pixAng * u_camR / 5.2, 0.004, 0.2);
  float rdT = sqrt(2.0 * db) * 1.5, rdMin = 1e3, swT = clamp(2.7 - log(db), 4.0, 6.4);

  for (int i = 0; i < 1500; i++) {
    if (i >= u_maxSteps) break;
    float r = r0;
    float D = r * r - 2.0 * r + a * a;
    bool outgoing = r > u_rp && w0 * D > E * (r * r + a * a) - a * L;
    if (outgoing && r < u_rp + u_capture) { crit = max(crit, rdT - rdMin); break; }
    float speed = length(v0);
    float rd = -dot(x, v0) / r;
    if (outgoing && r < 7.0) rdMin = min(rdMin, abs(rd) / E);
    if (r > u_rEsc && rd > 0.0) { esc = step(0.0, E);  crit = sweep - swT; break; }

    float far = 1.0 + min(r * 0.05, 1.5);
    float k = max(speed / (r * far), 0.6 * length(f0) / length(p));   // 第二项：能层里 E ≈ 0 的光线
    if (outgoing) k += 1.8 * abs(rd) / max(r - u_rp, 1e-3);
    float d = -u_h / k;

    vec3 v1, f1, v2, f2, v3, f3; float rr, ww;
    float t1 = rhs(x + 0.5 * d * v0, p + 0.5 * d * f0, E, v1, f1, rr, ww);
    float t2 = rhs(x + 0.5 * d * v1, p + 0.5 * d * f1, E, v2, f2, rr, ww);
    float t3 = rhs(x + d * v2, p + d * f2, E, v3, f3, rr, ww);
    vec3 xn = x + d / 6.0 * (v0 + 2.0 * (v1 + v2) + v3);
    vec3 pn = p + d / 6.0 * (f0 + 2.0 * (f1 + f2) + f3);
    float dtS = d / 6.0 * (dt0 + 2.0 * (t1 + t2) + t3);
    vec3 vn, fn; float rn, wn;
    float dtn = rhs(xn, pn, E, vn, fn, rn, wn);
    float seg = length(xn - x);
    sweep += seg * sqrt(max(1.0 - pow(dot(xn - x, x + xn) / (seg * length(x + xn) + 1e-9), 2.0), 0.0)) / max(0.5 * length(x + xn), 1e-3);

    // ---- 这一步与盘的薄层相交的部分 ----
    float rlo = min(r, rn), rhi = max(r, rn);
    if ((u_flags & 1) != 0 && rlo < u_rout && rhi > u_rp) {
      float zm = 2.0 * sliceHalfHeight(min(rhi, u_rout));
      float za = x.z, zb = xn.z, dz = zb - za;
      float s0 = 0.0, s1 = 1.0;
      if (abs(dz) > 1e-5) {
        float q0 = (-zm - za) / dz, q1 = (zm - za) / dz;
        s0 = max(min(q0, q1), 0.0); s1 = min(max(q0, q1), 1.0);
      } else if (abs(za) > zm) s1 = -1.0;
      bool isIn = s1 > s0;
      if (isIn && !wasIn) order += 1.0;             // 第几次穿过盘：0 = 直接像，1 = 次级像，2 起是光子环
      wasIn = isIn;
      if (!isIn) inside = false;
      float tBase = u_time + u_camR + t;
      if (isIn) {
        // 盘外用粗步寻找表面，进入表面时二分定位，再从表面起用逐渐变大的步长积分。
        // 光球很薄，这样既不漏采样，也没有步进抖动造成的网纹。
        float hh = sliceHalfHeight(clamp(0.5 * (r + rn), u_rp, u_rout));
        float coarse = 0.55 * hh, len = seg * (s1 - s0);
        coarse = max(coarse, len / float(u_sub));
        vec3 m0 = v0 * d, m1 = vn * d;
        float l = inside ? carry : coarse * dith, last = 0.0;
        float lm = za * zb < 0.0 ? clamp((-za / dz - s0) / (s1 - s0), 0.0, 1.0) * len : -1.0;
        for (int j = 0; j < 40; j++) {
          if (j >= 2 * u_sub + 2) break;
          if (!inside && lm > last && lm < l) l = lm;      // 粗步不许越过盘的中面：外缘再薄也不会漏掉
          if (l > len) {
            // 每一段的终点也要测一次，否则恰好落在两步之间的表面会晚一步才发现，盘上就出现细斜线
            if (inside || last >= len) break;
            l = len;
          }
          vec3 q = hermite(mix(s0, s1, l / len), x, m0, xn, m1);
          float s = mix(s0, s1, l / len);
          Look k = locate(q, tBase + dtS * s);
          float zz = surfaceZ(k);
          bool valid = zz < 1.0 && k.r < u_rout && k.r > u_rp;
          if (!inside) {
            if (!valid) { last = l; l += coarse; continue; }
            float lo = last, hi = l;
            for (int b = 0; b < 5; b++) {
              float m = 0.5 * (lo + hi), sm = mix(s0, s1, m / len);
              if (surfaceZ(locate(hermite(sm, x, m0, xn, m1), tBase + dtS * sm)) < 1.0) hi = m; else lo = m;
            }
            inside = true;
            stepL = 0.10 * hh;
            l = hi + stepL * 0.5;
            continue;
          }
          if (!valid) { inside = false; last = l; l += coarse; continue; }
          float rq = k.r, ds = stepL;
          l += stepL;
          stepL = min(stepL * 1.5, coarse);
          float dist = path + seg * s;
          float lod = log2(max(pixAng * dist / (rq * u_texel), 1.0)) * 0.9 - 0.5 + 1.2 * order * order;
          vec4 g4 = diskSample(q, k, zz, E, L, lod);
          if (g4.w <= 1e-4) continue;
          float nu = g4.z;
          if (rq < u_isco) {
            vec3 u = plungeU(rq);
            vec3 pq = mix(p, pn, s);
            vec3 lq = vec3((rq * q.x + a * q.y) / (rq * rq + a * a), (rq * q.y - a * q.x) / (rq * rq + a * a), q.z / rq);
            nu = E * u.x - u.y * dot(lq, pq) - u.z * L;
          }
          float gs = clamp(1.0 / max(nu, 1e-3), 0.02, 8.0);
          float ge = pow(gs, u_doppler);

          // ---- 温度剖面：内侧最热，向外按幂律下降 ----
          float xr = u_rin / max(rq, u_rin);
          // 吸积率相同时，自旋越小内缘越远、引力能释放得越少，盘就越冷
          float prof = pow(xr, 0.92) * pow(2.3209 / u_rin, 0.55) * pow(max(1.0 - 0.72 * sqrt(xr), 0.0), 0.25) * 1.375 + 0.035;
          float dens = g4.x, heat = g4.y;
          float Tem = u_temp * prof * (0.90 + 0.10 * min(dens, 2.0) + 0.22 * heat);
          float Y; vec3 c = bbColor(ge * Tem, Y);
          float em = pow(Y, u_gamma) * (0.045 + 0.75 * dens * sqrt(dens) + 3.0 * heat);
          // 调色：较冷的气体向深红偏一点（黑体本色在低亮度下会显得发棕）
          c = pow(max(c, 0.0), vec3(1.0, 1.0, 1.0) + vec3(0.0, 0.62, 0.80) * smoothstep(4800.0, 1700.0, ge * Tem));
          // 外盘逐渐稀薄，边缘成为透出星光的深红残丝
          float tau = u_opacity * mix(1.0, 0.22, smoothstep(0.25, 0.85, (rq - u_rin) / (u_rout - u_rin))) * (dens + 0.6 * heat + 0.16 * g4.w) * ds / sliceHalfHeight(rq);
          float ex = exp(-tau);
          if ((u_flags & 2) != 0) { c = vec3(max(gs - 1.0, 0.0), 0.1, max(1.0 - gs, 0.0)) * 2.0; em = 1.0; }
          col += T * c * em * u_bright * (1.0 - ex);
          T *= ex;
          if (T < 0.003) break;
        }
        carry = inside ? max(l - len, 0.0) : 0.0;                     // 跨段时接着原来的位置走，不重新起步
        if (T < 0.003) { T = 0.0; crit = max(crit, sweep - 4.0); break; }
      }
    }
    t += dtS; path += seg;
    x = xn; p = pn; v0 = vn; f0 = fn; r0 = rn; w0 = wn; dt0 = dtn;
  }
  if (esc > 0.5) {
    // 剩余偏折用弱场解析式补上：Δα = (2M/b)(1 − r̂·v̂)，指向黑洞
    vec3 dv = normalize(-v0);
    vec3 eb = x - dot(x, dv) * dv;
    float bl = length(eb);
    dir = normalize(dv - (2.0 / bl) * (1.0 - dot(normalize(x), dv)) * (eb / bl));
  }
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec2 px = gl_FragCoord.xy + u_jitter;
  float dith = fract(hash12(gl_FragCoord.xy) + u_noise);
  vec3 col, dir; float T, esc, crit;
  traceRay(px, dith, col, T, dir, esc, crit);

  float sky = T * esc, hole = T * (1.0 - esc);

  // 光子环：绕行角度很大的光线，相邻像素差异巨大。在这里（且只在这里）加密采样。
  if (crit > 0.0 && u_ringSS > 1) {
    for (int s = 1; s < u_ringSS; s++) {
      vec2 o = fract(vec2(0.5) + float(s) * vec2(0.7548776662466927, 0.5698402909980532)) - 0.5;
      vec3 c2, d2; float T2, e2, k2;
      traceRay(px + o, fract(dith + float(s) * 0.618034), c2, T2, d2, e2, k2);
      col += c2; sky += T2 * e2; hole += T2 * (1.0 - e2);
      if (esc < 0.5 && e2 > 0.5) { dir = d2; esc = 1.0; }
    }
    float w = 1.0 / float(u_ringSS);
    col *= w; sky *= w; hole *= w;
  }
  if ((u_flags & 4) != 0 && crit > 0.0) col += vec3(0.0, 0.6, 0.2);
  outDisk = vec4(min(col, vec3(200.0)), sky);
  outDir = vec4(dir, hole);
}
